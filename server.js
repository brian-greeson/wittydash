import express from 'express';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { STATUS_CODES } from 'node:http';
import { resolve } from 'node:path';
import { stationDaylight } from './daylight.js';
import { startEcowittCloud } from './ecowitt-cloud.js';
import { movingAverages } from './wind-averages.js';
const {DATABASE_URL, PORT=8080, PG_CA_CERT}=process.env;
if (!DATABASE_URL?.trim()) {
  console.warn('Missing runtime environment variable: DATABASE_URL');
}
let pool;
let databaseReady;
function databaseOptions() {
  const options = {
    connectionString: DATABASE_URL,
    connectionTimeoutMillis: 3000,
    statement_timeout: 3000,
    // Bound the wait even if the database cannot return a timeout response.
    query_timeout: 3500
  };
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
  if (['/', '/index.html', '/app.js', '/gear.js', '/style.css', '/favicon.ico'].includes(path) || path.startsWith('/vendor/')) {
    return next();
  }

  // Log fixed route labels, including when a request fails before routing.
  let route = 'unmatched';
  if (['/api/wind', '/up', '/health'].includes(path)) route = path;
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
app.use('/vendor',express.static(resolve('node_modules/chart.js/dist')));
app.use(express.static(resolve('public')));
function number(value, max) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 && numeric <= max ? numeric : null;
}

const chartBucketMinutes = new Map([[3, 2], [6, 5], [12, 10], [24, 15], [168, 60]]);

let cloudSchemaReady;
async function saveWindReading(body, { id, observedAt }) {
  const speed = number(body.windspeedmph, 250);
  const gust = number(body.windgustmph, 250);
  const degrees = number(body.winddir, 360);
  const direction = degrees === 360 ? 0 : degrees;
  if (speed === null) throw Object.assign(new Error('Invalid windspeedmph'), { status: 400 });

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
  `, [speed, gust, direction, observedAt, id]);
}

app.get('/api/wind',async(req,res)=>{
  const daylight = req.query.range === 'daylight';
  const hours = Number(req.query.hours ?? 3);
  if ((req.query.range !== undefined && !daylight) ||
      (!daylight && ![0.5, 1, 3, 6, 12, 24, 168].includes(hours))) {
    res.locals.requestError = 'Unsupported history range';
    return res.sendStatus(400);
  }
  const chartView = req.query.view === 'chart';
  const bucketMinutes = chartView
    ? (daylight ? 10 : chartBucketMinutes.get(hours) ?? null)
    : (!daylight && hours === 168 ? 5 : null);
  res.set('Cache-Control', 'no-store');
  const now = new Date();
  const daylightWindow = daylight ? await stationDaylight(now) : null;
  if (daylight && !daylightWindow) {
    return res.json({ rows: [], latest: null, bucketMinutes, serverTime: now.toISOString(), daylightAvailable: false });
  }
  const start = daylightWindow?.start ?? new Date(now.getTime() - hours * 3600000);
  const end = daylightWindow?.end ?? now;
  try {
    const {rows} = bucketMinutes
      ? await queryWind(`
          SELECT to_timestamp(floor(extract(epoch from received_at) / $3::int) * $3::int) AS received_at,
            avg(speed) AS speed, max(gust) AS gust, NULL::real AS direction, count(*)::int AS samples
          FROM wind_readings WHERE received_at BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1
        `, [start, end, bucketMinutes * 60])
      : await queryWind('SELECT received_at,speed,gust,direction FROM wind_readings WHERE received_at BETWEEN $1 AND $2 ORDER BY received_at,id', [start, end]);
    const {rows: [current]} = await queryWind(`
      SELECT latest.received_at, latest.speed, latest.gust, latest.direction,
        (SELECT json_build_object('speed', prior.speed, 'gust', prior.gust)
          FROM wind_readings AS prior
          WHERE $1::boolean AND latest.speed > 0 AND latest.gust IS NOT NULL
            AND prior.received_at BETWEEN latest.received_at - INTERVAL '12 minutes'
              AND latest.received_at - INTERVAL '10 minutes'
            AND prior.speed > 0 AND prior.gust IS NOT NULL
          ORDER BY prior.received_at DESC, prior.id DESC LIMIT 1) AS thrash_baseline,
        (SELECT json_build_object('average', avg(recent.speed), 'peakGust', max(recent.gust),
            'samples', count(DISTINCT recent.received_at),
            'spanSeconds', extract(epoch FROM max(recent.received_at) - min(recent.received_at)))
          FROM wind_readings AS recent
          WHERE $1::boolean AND recent.received_at > latest.received_at - INTERVAL '10 minutes'
            AND recent.received_at <= latest.received_at) AS gear_wind
      FROM wind_readings AS latest ORDER BY latest.received_at DESC, latest.id DESC LIMIT 1
    `, [chartView]);
    const { thrash_baseline: thrashBaseline = null, gear_wind: gearWind = null, ...latest } = current ?? {};
    let averages;
    if (chartView) {
      const averageEnd = Math.min(+end, +now);
      const { rows: raw } = await queryWind(`
        SELECT received_at, speed FROM wind_readings
        WHERE received_at BETWEEN $1 AND $2 ORDER BY received_at, id
      `, [new Date(+start - 3_600_000), new Date(averageEnd)]);
      const interval = !bucketMinutes ? 1 : !daylight && hours === 168 ? 10 : Math.min(bucketMinutes, 5);
      averages = movingAverages(raw, rows, +start, averageEnd, interval);
    }
    res.json({rows, latest: current ? latest : null, bucketMinutes, serverTime: new Date().toISOString(), rangeStart: start, rangeEnd: end,
      ...(chartView ? { averages, thrashBaseline, gearWind } : {}),
      ...(daylightWindow ? { timeZone: daylightWindow.timeZone } : {})});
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
app.listen(Number(PORT), '0.0.0.0');
startEcowittCloud(saveWindReading);
