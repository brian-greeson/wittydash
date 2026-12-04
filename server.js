import express from 'express';
import pg from 'pg';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { STATUS_CODES } from 'node:http';
import { resolve } from 'node:path';
import { startEcowittCloud } from './ecowitt-cloud.js';
import { attachMqtt } from './mqtt.js';
const {DATABASE_URL, INGEST_TOKEN, PORT=8080, PG_CA_CERT}=process.env;
const missing = Object.entries({ DATABASE_URL, INGEST_TOKEN })
  .filter(([, value]) => !value?.trim())
  .map(([name]) => name);
if (missing.length) {
  console.warn(`Missing runtime environment variables: ${missing.join(', ')}`);
}
let pool;
let databaseReady;
function databaseOptions() {
  const options = { connectionString: DATABASE_URL, connectionTimeoutMillis: 3000 };
  if (!PG_CA_CERT?.trim()) return options;

  const url = new URL(DATABASE_URL);
  const ssl = { ca: PG_CA_CERT.replace(/\\n/g, '\n'), rejectUnauthorized: true };
  const cert = url.searchParams.get('sslcert');
  const key = url.searchParams.get('sslkey');
  if (cert) ssl.cert = readFileSync(cert, 'utf8');
  if (key) ssl.key = readFileSync(key, 'utf8');

  // node-postgres replaces the explicit ssl object when the URL supplies SSL options.
  const sslnegotiation = url.searchParams.get('sslnegotiation');
  if (sslnegotiation !== null) options.sslnegotiation = sslnegotiation;
  for (const param of ['ssl', 'sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'sslnegotiation']) {
    url.searchParams.delete(param);
  }
  return { ...options, connectionString: url.toString(), ssl };
}

async function queryWind(sql, params) {
  if (!DATABASE_URL?.trim()) {
    throw Object.assign(new Error('DATABASE_URL is missing'), { status: 503 });
  }
  try {
    pool ??= new pg.Pool(databaseOptions())
      .on('error', err => console.error('Idle database connection error', err.code ?? err.name));
    // Share schema initialization across requests and allow a retry after a failure.
    databaseReady ??= pool.query(`
      CREATE TABLE IF NOT EXISTS wind_readings (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        speed real NOT NULL,
        gust real,
        direction real
      );
      CREATE INDEX IF NOT EXISTS wind_received_idx ON wind_readings(received_at);
    `).catch(err => {
      databaseReady = undefined;
      throw err;
    });
    await databaseReady;
    return await pool.query(sql, params);
  } catch (err) {
    throw Object.assign(new Error(`Database request failed (${err.code ?? err.name})`), { status: 503 });
  }
}

const app=express(); app.disable('x-powered-by');
app.use((req, res, next) => {
  const path = req.path.toLowerCase().replace(/\/$/, '') || '/';
  if (['/', '/index.html', '/app.js', '/style.css', '/favicon.ico'].includes(path) || path.startsWith('/vendor/')) {
    return next();
  }

  // Log fixed route labels, including when a request fails before routing.
  let route = 'unmatched';
  if (['/api/wind', '/up', '/health'].includes(path)) route = path;
  else if (/^\/api\/wind\/[^/]+$/.test(path)) route = '/api/wind/:token';
  else if (path === '/api' || path.startsWith('/api/')) route = '/api/*';

  res.once('close', () => {
    const status = res.writableFinished ? res.statusCode : null;
    const error = status === null
      ? 'Request closed before the response finished'
      : res.locals.requestError ?? (status >= 400 ? STATUS_CODES[status] ?? 'Request failed' : undefined);
    const entry = JSON.stringify({ method: req.method, route, status, success: !error, error });
    if (error) console.error(entry);
    else console.log(entry);
  });
  next();
});
app.use(express.urlencoded({extended:false,limit:'16kb'}));
app.use('/vendor',express.static(resolve('node_modules/chart.js/dist')));
app.use(express.static(resolve('public')));
function number(value, max) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 && numeric <= max ? numeric : null;
}

let cloudSchemaReady;
async function saveWindReading(body, cloudSample) {
  const speed = number(body.windspeedmph, 250);
  const gust = number(body.windgustmph, 250);
  const degrees = number(body.winddir, 360);
  const direction = degrees === 360 ? 0 : degrees;
  if (speed === null) throw Object.assign(new Error('Invalid windspeedmph'), { status: 400 });
  if (!cloudSample) {
    return queryWind('INSERT INTO wind_readings(speed,gust,direction) VALUES($1,$2,$3)', [speed, gust, direction]);
  }

  cloudSchemaReady ??= queryWind(`
    ALTER TABLE wind_readings ADD COLUMN IF NOT EXISTS ecowitt_sample_id text;
    CREATE UNIQUE INDEX IF NOT EXISTS wind_ecowitt_sample_idx
      ON wind_readings(ecowitt_sample_id) WHERE ecowitt_sample_id IS NOT NULL;
  `).catch(err => {
    cloudSchemaReady = undefined;
    throw err;
  });
  await cloudSchemaReady;
  return queryWind(`
    INSERT INTO wind_readings(speed, gust, direction, received_at, ecowitt_sample_id)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (ecowitt_sample_id) WHERE ecowitt_sample_id IS NOT NULL DO NOTHING
  `, [speed, gust, direction, cloudSample.observedAt, cloudSample.id]);
}

app.post('/api/wind/:token',async(req,res)=>{
 if (!INGEST_TOKEN?.trim()) {
   res.locals.requestError = 'INGEST_TOKEN is missing';
   return res.sendStatus(503);
 }
 const a=Buffer.from(req.params.token), b=Buffer.from(INGEST_TOKEN);
 if(a.length!==b.length || !timingSafeEqual(a,b)) {
   res.locals.requestError = 'Invalid ingestion token';
   return res.sendStatus(403);
 }
 try {
   await saveWindReading(req.body ?? {});
 } catch (err) {
   if (err.status !== 400) throw err;
   res.locals.requestError = err.message;
   return res.status(400).send(err.message);
 }
 res.send('OK');
});
app.get('/api/wind',async(req,res)=>{
  const hours = Number(req.query.hours ?? 3);
  if (![1, 3, 6, 12, 24, 168].includes(hours)) {
    res.locals.requestError = 'Unsupported history range';
    return res.sendStatus(400);
  }
  const bucketMinutes = hours === 168 ? 5 : null;
  res.set('Cache-Control', 'no-store');
  try {
    const {rows} = bucketMinutes
      ? await queryWind(`SELECT to_timestamp(floor(extract(epoch from received_at)/300)*300) AS received_at, avg(speed) AS speed, max(gust) AS gust, NULL::real AS direction, count(*)::int AS samples FROM wind_readings WHERE received_at >= now()-$1*interval '1 hour' GROUP BY 1 ORDER BY 1`, [hours])
      : await queryWind("SELECT received_at,speed,gust,direction FROM wind_readings WHERE received_at >= now()-$1*interval '1 hour' ORDER BY received_at,id", [hours]);
    const {rows: [latest = null]} = await queryWind('SELECT received_at,speed,gust,direction FROM wind_readings ORDER BY received_at DESC,id DESC LIMIT 1');
    res.json({rows, latest, bucketMinutes, serverTime: new Date().toISOString()});
  } catch (err) {
    if (err.status !== 503) throw err;
    res.locals.requestError = err.message;
    res.json({rows: [], latest: null, bucketMinutes, serverTime: new Date().toISOString(), storageAvailable: false});
  }
});
app.get(['/up', '/health'], (req, res) => res.status(200).send('OK'));
app.use((err, req, res, next) => {
  res.locals.requestError = err.status === 503
    ? err.message
    : err.type ?? err.code ?? err.name;
  if (res.headersSent) return next(err);
  if (err.status === 503) return res.set('Cache-Control', 'no-store').status(503).send('Wind data unavailable');
  if (err.status >= 400 && err.status < 500) return res.sendStatus(err.status);
  res.status(500).send('Server error');
});
const server = app.listen(Number(PORT), '0.0.0.0');
attachMqtt(server, saveWindReading).catch(err => {
  console.error('MQTT listener could not start', err.code ?? err.name);
});
startEcowittCloud(saveWindReading);
