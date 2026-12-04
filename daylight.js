import { getTimes } from 'suncalc';
import { getEcowittDevice } from './ecowitt-cloud.js';

const DEFAULT_TIME_ZONE = 'America/Cayman';

function coordinates(latitude, longitude) {
  if (latitude == null || longitude == null || latitude === '' || longitude === '') return null;
  const lat = Number(latitude);
  const lon = Number(longitude);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

export function daylightTimes(now, { lat, lon }, timeZone = DEFAULT_TIME_ZONE) {
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' });
  } catch {
    timeZone = DEFAULT_TIME_ZONE;
    formatter = new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' });
  }
  const offset = formatter.formatToParts(now).find(part => part.type === 'timeZoneName').value;
  const [, sign, hours, minutes] = offset.match(/^GMT([+-])(\d{2}):(\d{2})$/) ?? [];
  const offsetMinutes = hours ? (Number(hours) * 60 + Number(minutes)) * (sign === '-' ? -1 : 1) : 0;
  const { sunrise, sunset } = getTimes(now, lat, lon, 0, offsetMinutes);
  return sunrise && sunset && sunrise < sunset ? { start: sunrise, end: sunset, timeZone } : null;
}

export async function stationDaylight(now) {
  const configured = coordinates(process.env.STATION_LATITUDE?.trim(), process.env.STATION_LONGITUDE?.trim());
  const device = configured && process.env.STATION_TIMEZONE?.trim() ? null : await getEcowittDevice();
  const location = configured ?? coordinates(device?.latitude, device?.longitude);
  if (!location) return null;
  const timeZone = process.env.STATION_TIMEZONE?.trim() || device?.date_zone_id || DEFAULT_TIME_ZONE;
  return daylightTimes(now, location, timeZone);
}
