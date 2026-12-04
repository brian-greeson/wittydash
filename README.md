# Wind Station

A self-hosted dashboard for Ecowitt weather stations. It shows wind speed and gusts in mph or knots, wind direction on a compass, and recent history. Built with Node.js 24, Express, PostgreSQL, and Chart.js.

**Thrash Factor** shows how much stronger the latest gust is than the wind speed. A 24 mph gust in 16 mph wind is 50%. The dial runs from green at 0% to red at 100%, and the number can exceed 100%. Its arrow shows the change in percentage points from ten minutes earlier. The trend is unavailable when the latest reading is stale or there is no valid observation 10–12 minutes before it. Calm wind or missing readings show a dash.

## Configuration

Use the console's built-in Ecowitt.net upload service. Create both API keys in the Ecowitt.net account that owns the station. [Ecowitt API setup](https://doctest.ecowitt.net/getting-started/getting-started)

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection URL |
| `ECOWITT_APP_KEY` | Ecowitt Application Key |
| `ECOWITT_API_KEY` | Ecowitt API Key |
| `ECOWITT_DEVICE_MAC` | Console MAC address, with or without colons |
| `STATION_LATITUDE`, `STATION_LONGITUDE` | Optional coordinates for Daylight. Defaults to the station coordinates from Ecowitt. |
| `STATION_TIMEZONE` | Optional IANA time zone for Daylight. Defaults to the Ecowitt station time zone, with `America/Cayman` as a fallback. |
| `PG_CA_CERT` | Optional PEM certificate for a database that uses a private CA |
| `PORT` | HTTP listen port, default `8080` |

The PostgreSQL role must be able to create the readings table and indexes and run schema updates.

## Run locally

Set the variables in an ignored `.env` file, then run the app on [localhost:8080](http://localhost:8080/).

```sh
npm ci
node --env-file=.env server.js
```

## Deploy

Run Wind Station as a long-running Node.js 24 web service with persistent PostgreSQL. Set the environment variables at runtime.

- Install with `npm ci` and start with `npm start`.
- Route HTTP traffic to `PORT` and use `GET /up` for the health check.
- Check the service logs for `Ecowitt cloud wind reading saved` to confirm the first import.

## Polling and history

Wind Station polls Ecowitt.net about every 30 seconds and stores each device timestamp once. It ingests the latest snapshot, so readings missed between polls are not backfilled. The dashboard refreshes every five seconds and marks the station stale when the latest observation is at least five minutes old.

The dashboard defaults to **30m** and **mph**. A preference cookie remembers the selected range and units on return visits. **30m** and **1h** show individual observations. **3h**, **Daylight**, **24h**, and **7d** show average speed and peak gust in 2-minute, 10-minute, 15-minute, and hourly buckets, respectively. **Daylight** spans sunrise to sunset in the station time zone. The blue **10m avg** and violet **60m avg** lines use valid observations from their own trailing windows, including readings from before the visible range. Missing values are skipped. Each line breaks after a gap of at least its own window length and resumes after two valid readings.

`GET /api/wind?hours=3` returns the latest observation and history. Supported ranges in hours include `0.5` for 30 minutes. Use `GET /api/wind?range=daylight` for the sunrise and sunset window. The API returns individual observations by default, with five-minute buckets for the seven-day range. Add `view=chart` for the dashboard's bucket sizes and moving averages.

## Troubleshooting

- For **stale readings**, compare the dashboard's timestamp with Ecowitt.net. If Ecowitt.net is newer, check the service logs for API errors and verify the keys and MAC address.
- If the dashboard shows **Wind data unavailable**, check the database connection. For `SELF_SIGNED_CERT_IN_CHAIN`, set `PG_CA_CERT` to the database provider's CA certificate.
