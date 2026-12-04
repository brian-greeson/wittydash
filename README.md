# Wind Station

A self-hosted dashboard that reads wind speed, gusts and direction from Ecowitt.net. The app uses Node.js 24 LTS, Express 5, PostgreSQL and Chart.js 4.

## Run locally

With PostgreSQL running, create an empty database and set `DATABASE_URL` to its connection URL. Set the cloud variables below to import observations. Set the variables in your shell or put them in a local, ignored `.env` file.

```sh
npm install
npm start
```

If using a file instead of exported variables, run `node --env-file=.env server.js` to start. Open `http://localhost:8080`. Set `PORT` to override the local port. The first wind data request creates the table and index if needed, so the database role must be able to create them.

## Deploy to DigitalOcean App Platform

1. Create a **Web Service** from `brian-greeson/wittydash`, branch `main`, with the repository root as the source directory.
2. Set the build command to `npm install`, the run command to `npm start`, and the HTTP port to `8080`. Under **Health Checks**, select HTTP and set the path to `/up` (or set `health_check.http_path: /up` in the app spec). Existing deployments can continue to use `/health`.
3. Attach a persistent PostgreSQL database. In **Settings → Web Service → Environment Variables**, verify that `DATABASE_URL` is available at **Run Time**. If App Platform has not added it, set its value to `${db.DATABASE_URL}`, replacing `db` with the attached database component name. For an external database, use its PostgreSQL connection string as an encrypted runtime variable. Set the Ecowitt variables listed below.
4. After deployment, check that `https://YOUR_HOST/up` returns HTTP 200, then open the dashboard at `https://YOUR_HOST/`. Both health paths respond directly from the web service. The dashboard is publicly readable.

For a DigitalOcean managed database with a private CA, add the runtime variable `PG_CA_CERT` with value `${db.CA_CERT}`. Replace `db` with the same database component name used for `DATABASE_URL`. For an external database, use its CA certificate PEM (literal or escaped newlines). The app uses that CA to verify the certificate and hostname even when the generated database URL includes `sslmode=require`.

The web service and `/up` start even when PostgreSQL is unconfigured or unavailable. When PostgreSQL is unavailable, `GET /api/wind` still returns HTTP 200 with empty readings and `storageAvailable: false`. The dashboard shows **Wind data unavailable** and keeps polling. PostgreSQL is needed to retrieve or save readings. If a database error reports `ENOTFOUND`, verify that `DATABASE_URL` resolves to the attached database's actual hostname and that the binding references the correct component. Save configuration changes and redeploy.

PostgreSQL stores all accepted observations for the life of the database. The app applies no automatic retention policy and writes no readings to the App Platform filesystem.

## Ecowitt.net cloud uploads

Use the console's built-in **Ecowitt.net** upload and confirm the station shows readings in the Ecowitt app. In Ecowitt.net, generate an **Application Key** and an **API Key** in your account's **Private Center**. Add these variables to the Wind Station web service at **Run Time** in DigitalOcean:

| Variable | Value |
| --- | --- |
| `ECOWITT_APP_KEY` | Ecowitt Application Key, encrypted |
| `ECOWITT_API_KEY` | Ecowitt API Key, encrypted |
| `ECOWITT_DEVICE_MAC` | The Wi-Fi console MAC shown on Ecowitt.net, with or without colons |

The app checks Ecowitt.net approximately every 30 seconds (about two requests per minute per app instance) and stores the latest wind observation when it sees a new device timestamp. The timestamp remains the observation time, so repeated API responses and older cloud readings do not make the dashboard appear fresh. Cloud polling only retrieves snapshots, so observations missed between checks are not backfilled. The first cloud observation adds a deduplication column and index, so the database role needs permission to alter `wind_readings`.

After deploying, look for **Ecowitt cloud polling enabled** and **Ecowitt cloud wind reading saved** in Runtime Logs. Use the built-in Ecowitt.net service on the console. The Customized upload setting can be disabled. The dashboard and `/up` remain available if Ecowitt.net has an outage.

## Dashboard

The dashboard polls every five seconds and updates the elapsed time every second. It marks readings stale after 60 seconds, so an upload interval of 60 seconds or more can show stale between uploads. New readings use the Ecowitt observation timestamp. All timestamps are displayed in the browser's local timezone. The 1h, 3h, 6h, 12h and 24h ranges plot individual readings. The 7d range shows the average speed and maximum gust for each five-minute bucket. Hover or touch the chart to inspect the values and sample count for each bucket. The headline metrics always show the latest individual observation.
