# Wind Station

A self-hosted dashboard for Ecowitt wind speed, gusts and direction. The app uses Node.js 24 LTS, Express 5, PostgreSQL and Chart.js 4.

## Run locally

With PostgreSQL running, create an empty database and set `DATABASE_URL` to its connection URL. Set `INGEST_TOKEN` to a random URL-safe value generated with `openssl rand -hex 24`. Set both variables in your shell or put them in a local, ignored `.env` file.

```sh
npm install
npm start
```

If using a file instead of exported variables, run `node --env-file=.env server.js` to start. Open `http://localhost:8080`. Set `PORT` to override the local port. The first wind data request creates the table and index if needed, so the database role must be able to create them.

## Deploy to DigitalOcean App Platform

1. Create a **Web Service** from `brian-greeson/wittydash`, branch `main`, with the repository root as the source directory.
2. Set the build command to `npm install`, the run command to `npm start`, and the HTTP port to `8080`. Under **Health Checks**, select HTTP and set the path to `/up` (or set `health_check.http_path: /up` in the app spec). Existing deployments can continue to use `/health`.
3. Attach a persistent PostgreSQL database. In **Settings → Web Service → Environment Variables**, verify that `DATABASE_URL` is available at **Run Time**. If App Platform has not added it, set its value to `${db.DATABASE_URL}`, replacing `db` with the attached database component name. For an external database, use its PostgreSQL connection string as an encrypted runtime variable. Set `INGEST_TOKEN` as a separate encrypted runtime variable.
4. After deployment, check that `https://YOUR_HOST/up` returns HTTP 200, then open the dashboard at `https://YOUR_HOST/`. Both health paths respond directly from the web service. The dashboard is publicly readable. The token protects ingestion.

For a DigitalOcean managed database with a private CA, add the runtime variable `PG_CA_CERT` with value `${db.CA_CERT}`. Replace `db` with the same database component name used for `DATABASE_URL`. For an external database, use its CA certificate PEM (literal or escaped newlines). The app uses that CA to verify the certificate and hostname even when the generated database URL includes `sslmode=require`.

The web service and `/up` start even when PostgreSQL is unconfigured or unavailable. When PostgreSQL is unavailable, `GET /api/wind` still returns HTTP 200 with empty readings and `storageAvailable: false`. The dashboard shows **Wind data unavailable** and keeps polling. PostgreSQL is needed to retrieve or save readings. HTTP uploads return 503 when storage is unavailable or `INGEST_TOKEN` is unset. The app does not buffer those uploads. If a database error reports `ENOTFOUND`, verify that `DATABASE_URL` resolves to the attached database's actual hostname and that the binding references the correct component. Save configuration changes and redeploy.

PostgreSQL stores all accepted observations for the life of the database. The app applies no automatic retention policy and writes no readings to the App Platform filesystem.

## Configure Ecowitt customized uploads

Use the device's **Weather Services → Customized** settings. For a device with HTTPS support in its customized uploader, enter:

| Field | Value |
| --- | --- |
| Customized upload | Enabled |
| Protocol type | Ecowitt |
| Server hostname | The assigned `YOUR_HOST.ondigitalocean.app` hostname, without a scheme or path |
| Path | `/api/wind/YOUR_TOKEN` |
| Transport | HTTPS, if the uploader exposes this setting |
| Port | `443` |
| Upload interval | Shortest supported by the device |

Replace `YOUR_TOKEN` with the exact runtime `INGEST_TOKEN`. HTTPS support depends on model and firmware. Entering port 443 alone does not enable TLS on a plain HTTP uploader.

[DigitalOcean documents automatic HTTP-to-HTTPS upgrades](https://docs.digitalocean.com/products/app-platform/details/limits/). During an HTTP test, any `3xx` means the original POST did not reach this app. A station would need to follow the redirect, negotiate TLS and resend the same POST body. Some redirects can turn a POST into a GET, so confirm delivery on the dashboard. For an HTTP-only station, configure a relay on the trusted station network that accepts the same path over HTTP and forwards the POST body and content type directly to the app's HTTPS endpoint. In the station settings use the relay's hostname and listening port in place of the app hostname and port. Plain HTTP exposes the token on that network.

## Ecowitt.net cloud uploads

Use the console's built-in **Ecowitt.net** upload and confirm the station shows readings in the Ecowitt app. In Ecowitt.net, generate an **Application Key** and an **API Key** in your account's **Private Center**. Add these variables to the Wind Station web service at **Run Time** in DigitalOcean:

| Variable | Value |
| --- | --- |
| `ECOWITT_APP_KEY` | Ecowitt Application Key, encrypted |
| `ECOWITT_API_KEY` | Ecowitt API Key, encrypted |
| `ECOWITT_DEVICE_MAC` | The Wi-Fi console MAC shown on Ecowitt.net, with or without colons |

The app checks Ecowitt.net approximately every 30 seconds and stores the latest wind observation when it sees a new device timestamp. The timestamp remains the observation time, so repeated API responses and older cloud readings do not make the dashboard appear fresh. Cloud polling only retrieves snapshots, so observations missed between checks are not backfilled. The first cloud observation adds a deduplication column and index, so the database role needs permission to alter `wind_readings`.

After deploying, look for **Ecowitt cloud polling enabled** and **Ecowitt cloud wind reading saved** in Runtime Logs. To use cloud polling alone, disable Customized uploads on the console. The dashboard and `/up` remain available if Ecowitt.net has an outage.

## MQTT over secure WebSocket

This optional listener runs in the same web service as the dashboard. DigitalOcean handles public TLS. Set these **Run Time** variables on the web service:

| Variable | Value |
| --- | --- |
| `MQTT_USERNAME` | A username for the station |
| `MQTT_PASSWORD` | A separate secret stored as an encrypted runtime variable |
| `MQTT_TOPIC` | The exact Publish Topic shown on the station |
| `MQTT_WS_PATH` | Optional WebSocket path. Defaults to `/mqtt`. Set to `/` if the console uses only the root path. |

In **Weather Services → Customized**, choose **MQTT** and **MQTT over WebSocket**. The target is `wss://YOUR_HOST.ondigitalocean.app/mqtt` on port `443`. If your firmware shows separate host and path fields, enter the public app hostname and configured WebSocket path in those fields. Use the configured topic, username, and password, and a unique client ID. A 60-second keepalive is a starting point. Use the shortest upload interval supported by the device.

The console must support a secure WebSocket connection. The **MQTT over WebSocket** label alone does not confirm TLS, and using port `443` with a plain `ws://` client does not enable it. The WS3901B's exact WSS configuration and payload still need verification on the physical console.

The listener accepts MQTT 3.1 or 3.1.1 at QoS 0 or 1. Publish a JSON object such as `{"windspeedmph":14.2,"windgustmph":19.6,"winddir":68}` to the configured topic to test it. For a local test with no TLS proxy, connect to `ws://127.0.0.1:8080/mqtt` using test credentials. Check **Runtime Logs** for MQTT connection and publish results and the dashboard for the saved observation.

In **Runtime Logs**, `upgrade` reports WebSocket handshakes that reached the app, `connect` reports MQTT authentication, and `publish` reports whether the reading was stored. An `upgrade` failure at `/` can indicate a console that defaults to the root WebSocket path. Requests that are redirected or fail TLS at DigitalOcean's ingress never reach these app logs.

## Verify HTTP uploads and dashboard

Set `WIND_ORIGIN` to the local or deployed origin and export the matching `INGEST_TOKEN`. Send a form-encoded upload:

```sh
curl -sS -w '\nHTTP %{http_code}\n' "$WIND_ORIGIN/api/wind/$INGEST_TOKEN" \
  --data 'windspeedmph=14.2&windgustmph=19.6&winddir=68'
```

Expect `OK` and HTTP 200. For the deployed redirect check, repeat with an `http://` origin and leave redirect following disabled. Test uploads are retained as real observations. Confirm a physical station by checking that the last received timestamp advances after its next upload.

The dashboard polls every five seconds and updates the elapsed time every second. It marks readings stale after 60 seconds, so an upload interval of 60 seconds or more can show stale between uploads. HTTP and MQTT readings use the time of receipt. Cloud readings use the Ecowitt observation timestamp. All timestamps are displayed in the browser's local timezone. The 1h, 3h, 6h, 12h and 24h ranges plot individual readings. The 7d range shows the average speed and maximum gust for each five-minute bucket. Hover or touch the chart to inspect the values and sample count for each bucket. The headline metrics always show the latest individual observation.
