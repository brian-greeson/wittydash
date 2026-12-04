# Wind Station

Wind Station is a small, shareable dashboard for checking wind conditions before a wing or kite foiling session. It shows wind speed and gusts in mph, wind direction, and when the station last reported.

The station uploads to **Ecowitt.net**. Wind Station fetches the latest observation over HTTPS about every 30 seconds and saves it in PostgreSQL. The dashboard reads from PostgreSQL through an Express API. It uses Node.js 24, Chart.js 4, and plain HTML, CSS, and JavaScript.

## Connect your Ecowitt station

1. Enable the console's built-in **Ecowitt.net** service and confirm that the Ecowitt app shows recent readings. The console's **Customized** upload can be disabled.
2. Sign in to Ecowitt.net with the device owner's account. In **Private Center**, create an **Application Key** and an **API Key**. [Ecowitt API setup](https://doctest.ecowitt.net/getting-started/getting-started)
3. Copy the Wi-Fi console's MAC address from its Ecowitt.net device details. Supply the MAC and both keys as runtime variables.

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection URL |
| `ECOWITT_APP_KEY` | Ecowitt Application Key |
| `ECOWITT_API_KEY` | Ecowitt API Key |
| `ECOWITT_DEVICE_MAC` | Wi-Fi console MAC address, with or without colons |
| `PG_CA_CERT` | PostgreSQL CA certificate in PEM format when the database uses a private CA. Literal or escaped newlines are accepted. |
| `PORT` | Optional HTTP port. Defaults to `8080`. |

Keep the API keys and any database credentials in encrypted runtime settings or an ignored local `.env` file. The dashboard and its read-only API are publicly accessible.

## Run locally

Install Node.js 24 and create a PostgreSQL database. After cloning the repo, create a local `.env` file with the values above, then run:

```sh
npm ci
node --env-file=.env server.js
```

If the variables are already exported in your shell, run `npm start` after installing dependencies. Open [the local dashboard](http://localhost:8080/).

The database role needs permission to create the readings table and indexes, and to add the cloud sample ID column on first import. The dashboard and health checks can start with missing database or Ecowitt settings, which is useful for previewing the UI.

## Deploy to DigitalOcean App Platform

1. Create a **Web Service** from the GitHub repo, using branch `main` and the repository root.
2. Set the build command to `npm install`, run command to `npm start`, HTTP port to `8080`, and HTTP health check path to `/up`.
3. Attach PostgreSQL. In the web service's **Environment Variables**, use the automatically generated `DATABASE_URL` or bind it to `${db.DATABASE_URL}`. Replace `db` with the attached database component name. For a managed database with a private CA, also bind `PG_CA_CERT` to `${db.CA_CERT}`. [DigitalOcean database bindings](https://docs.digitalocean.com/products/app-platform/how-to/use-environment-variables/#databases)
4. Add the three Ecowitt variables with **Run Time** scope. Mark both keys **Encrypted**, save, and deploy.
5. Open the Live App URL. In **Runtime Logs**, look for `Ecowitt cloud polling enabled` and `Ecowitt cloud wind reading saved`. The latter confirms that a new observation reached PostgreSQL.

## What the dashboard shows

- The latest individual speed, gust, and direction, with the observation time in the viewer's local timezone. An observation is marked stale once it is five minutes old.
- Individual observations for **1h, 3h, 6h, 12h, and 24h**. The **7d** chart shows average speed and peak gust in five-minute buckets. The chart breaks the lines across missing data.
- Dashboard updates every five seconds. Ecowitt.net is checked independently about twice per minute per app instance. The app stores each device timestamp once and keeps saved readings in PostgreSQL. Cloud observations missed between checks aren't backfilled.

## Read-only endpoints

| Endpoint | What it returns |
| --- | --- |
| `GET /` | Wind dashboard |
| `GET /api/wind?hours=3` | Latest observation and the selected history range. Supported values are `1`, `3`, `6`, `12`, `24`, and `168`. |
| `GET /up` or `GET /health` | `200 OK` when the web process is responding |

## Troubleshooting

- **Station stale or no readings yet.** Check the timestamp in the Ecowitt app first. If it has a newer reading, confirm that the deployed service has the three Ecowitt runtime variables and look for Ecowitt errors in Runtime Logs.
- **Wind data unavailable.** The app can't read from PostgreSQL. Check the `DATABASE_URL` binding, `PG_CA_CERT` if required, and the database logs. The readings endpoint returns `storageAvailable: false` during a database failure. A green `/up` check confirms the web process is running.
- **`SELF_SIGNED_CERT_IN_CHAIN`.** Set `PG_CA_CERT` to the attached database's CA binding or its PEM certificate. The app uses it to verify the database certificate and hostname.
