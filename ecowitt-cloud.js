const ENDPOINT = 'https://api.ecowitt.net/api/v3/device/real_time';
const POLL_INTERVAL_MS = 30_000;

export function startEcowittCloud(saveWindReading) {
  const applicationKey = process.env.ECOWITT_APP_KEY?.trim();
  const apiKey = process.env.ECOWITT_API_KEY?.trim();
  const device = process.env.ECOWITT_DEVICE_MAC?.trim();
  if (!applicationKey && !apiKey && !device) return;

  const hexMac = device?.replace(/[:-]/g, '').toUpperCase();
  if (!applicationKey || !apiKey || !/^[0-9A-F]{12}$/.test(hexMac ?? '')) {
    console.error('Ecowitt cloud disabled: set ECOWITT_APP_KEY, ECOWITT_API_KEY and a valid ECOWITT_DEVICE_MAC');
    return;
  }
  const mac = hexMac.match(/../g).join(':');
  const url = new URL(ENDPOINT);
  url.search = new URLSearchParams({
    application_key: applicationKey,
    api_key: apiKey,
    mac,
    call_back: 'wind',
    wind_speed_unitid: '9'
  });

  async function poll() {
    let error = 'Could not reach the Ecowitt API';
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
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
