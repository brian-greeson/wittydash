import { setTimeout as delay } from 'node:timers/promises';

const ENDPOINT = 'https://api.ecowitt.net/api/v3/device/real_time';
const POLL_INTERVAL_MS = 30_000;

let nextRequestAt = 0;
async function fetchEcowitt(url, timeout) {
  const now = Date.now();
  const scheduled = Math.max(now, nextRequestAt);
  nextRequestAt = scheduled + 1100;
  if (scheduled > now) await delay(scheduled - now);
  return fetch(url, { signal: AbortSignal.timeout(timeout), redirect: 'error' });
}

function deviceParameters() {
  const applicationKey = process.env.ECOWITT_APP_KEY?.trim();
  const apiKey = process.env.ECOWITT_API_KEY?.trim();
  const device = process.env.ECOWITT_DEVICE_MAC?.trim();
  if (!applicationKey && !apiKey && !device) return;

  const hexMac = device?.replace(/[:-]/g, '').toUpperCase();
  if (!applicationKey || !apiKey || !/^[0-9A-F]{12}$/.test(hexMac ?? '')) return;
  return new URLSearchParams({
    application_key: applicationKey,
    api_key: apiKey,
    mac: hexMac.match(/../g).join(':')
  });
}

let deviceInfo;
let refreshDeviceAt = 0;
export async function getEcowittDevice() {
  const parameters = deviceParameters();
  if (!parameters) return null;
  if (!deviceInfo || Date.now() >= refreshDeviceAt) {
    // Share one metadata request across viewers. Station settings rarely change.
    refreshDeviceAt = Infinity;
    const url = new URL('info', ENDPOINT);
    url.search = parameters;
    deviceInfo = fetchEcowitt(url, 2500)
      .then(response => response.ok ? response.json() : null)
      .then(body => body?.code === 0 ? body.data : null)
      .catch(() => null)
      .then(device => {
        refreshDeviceAt = Date.now() + (device ? 24 * 60 * 60_000 : POLL_INTERVAL_MS);
        return device;
      });
  }
  return deviceInfo;
}

export function startEcowittCloud(saveWindReading) {
  const parameters = deviceParameters();
  if (!parameters) {
    if (process.env.ECOWITT_APP_KEY || process.env.ECOWITT_API_KEY || process.env.ECOWITT_DEVICE_MAC) {
      console.error('Ecowitt cloud disabled: set ECOWITT_APP_KEY, ECOWITT_API_KEY and a valid ECOWITT_DEVICE_MAC');
    }
    return;
  }
  const mac = parameters.get('mac');
  const url = new URL(ENDPOINT);
  parameters.set('call_back', 'wind');
  parameters.set('wind_speed_unitid', '9');
  url.search = parameters;

  async function poll() {
    let error = 'Could not reach the Ecowitt API';
    try {
      const response = await fetchEcowitt(url, 10_000);
      if (!response.ok) {
        error = `Ecowitt API HTTP ${response.status}`;
        return;
      }
      error = 'Invalid response from the Ecowitt API';
      const body = await response.json();
      if (body?.code !== 0) {
        if (Number.isInteger(body?.code)) error = `Ecowitt API error code ${body.code}`;
        return;
      }
      const wind = body.data?.wind;
      const speed = wind?.wind_speed;
      const timestamp = Number(speed?.time);
      if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > Date.now() / 1000 + 60) {
        error = 'Ecowitt API has no valid wind observation timestamp';
        return;
      }

      error = 'Could not save Ecowitt cloud reading';
      const { rowCount } = await saveWindReading({
        windspeedmph: speed.value,
        windgustmph: wind.wind_gust?.value,
        winddir: wind.wind_direction?.value
      }, { id: `${mac}/${timestamp}`, observedAt: new Date(timestamp * 1000) });
      error = undefined;
      if (rowCount) console.log('Ecowitt cloud wind reading saved');
    } catch (err) {
      if (err.status === 400 || err.status === 503) error = err.message;
    } finally {
      if (error) console.error(error);
      setTimeout(poll, POLL_INTERVAL_MS).unref();
    }
  }

  console.log('Ecowitt cloud polling enabled');
  void poll();
}
