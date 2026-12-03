import express from 'express';
import pg from 'pg';
import { timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
const {DATABASE_URL, INGEST_TOKEN, PORT=8080, PG_CA_CERT}=process.env;
const missing = Object.entries({ DATABASE_URL, INGEST_TOKEN })
  .filter(([, value]) => !value?.trim())
  .map(([name]) => name);
if (missing.length) {
  throw new Error(`Missing required runtime environment variables: ${missing.join(', ')}`);
}
const pool = new pg.Pool({connectionString:DATABASE_URL, connectionTimeoutMillis:5000, ...(PG_CA_CERT ? {ssl:{ca:PG_CA_CERT.replace(/\\n/g,'\n'),rejectUnauthorized:true}} : {})});
pool.on('error', err => console.error('Idle database connection error', err.code ?? err.name));
await pool.query(`CREATE TABLE IF NOT EXISTS wind_readings (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, received_at timestamptz NOT NULL DEFAULT clock_timestamp(), speed real NOT NULL, gust real, direction real); CREATE INDEX IF NOT EXISTS wind_received_idx ON wind_readings(received_at);`);
const app=express(); app.disable('x-powered-by');
app.use(express.urlencoded({extended:false,limit:'16kb'}));
app.use('/vendor',express.static(resolve('node_modules/chart.js/dist')));
app.use(express.static(resolve('public')));
const number=(v,max)=>typeof v==='string' && v.trim()!=='' && Number.isFinite(Number(v)) && Number(v)>=0 && Number(v)<=max ? Number(v):null;
app.post('/api/wind/:token',async(req,res)=>{
 const a=Buffer.from(req.params.token), b=Buffer.from(INGEST_TOKEN);
 if(a.length!==b.length || !timingSafeEqual(a,b)) return res.sendStatus(403);
 const body=req.body??{}; const speed=number(body.windspeedmph,250),gust=number(body.windgustmph,250),direction=number(body.winddir,360);
 if(speed===null) return res.status(400).send('Invalid windspeedmph');
 await pool.query('INSERT INTO wind_readings(speed,gust,direction) VALUES($1,$2,$3)',[speed,gust,direction===360?0:direction]); res.send('OK');
});
app.get('/api/wind',async(req,res)=>{
 const hours=Number(req.query.hours??3); if(![1,3,6,12,24,168].includes(hours)) return res.sendStatus(400);
 const {rows}=hours===168 ? await pool.query(`SELECT to_timestamp(floor(extract(epoch from received_at)/300)*300) AS received_at, avg(speed) AS speed, max(gust) AS gust, NULL::real AS direction, count(*)::int AS samples FROM wind_readings WHERE received_at >= now()-$1*interval '1 hour' GROUP BY 1 ORDER BY 1`,[hours]) : await pool.query('SELECT received_at,speed,gust,direction FROM wind_readings WHERE received_at >= now()-$1*interval \'1 hour\' ORDER BY received_at,id',[hours]);
 const latest=(await pool.query('SELECT received_at,speed,gust,direction FROM wind_readings ORDER BY received_at DESC,id DESC LIMIT 1')).rows[0]??null;
 res.set('Cache-Control','no-store').json({rows,latest,bucketMinutes:hours===168?5:null,serverTime:new Date().toISOString()});
});
app.get(['/up', '/health'], (req, res) => res.status(200).send('OK'));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.status >= 400 && err.status < 500) return res.sendStatus(err.status);
  console.error('Request failed', err.code ?? err.name);
  res.status(500).send('Server error');
});
app.listen(Number(PORT),'0.0.0.0');
