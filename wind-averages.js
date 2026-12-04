const minute = 60_000;
const staleMs = 5 * minute;

export function movingAverages(rawRows, chartRows, start, end, intervalMinutes) {
  if (!rawRows.length || end < start) return [];
  const readings = rawRows.map(row => ({ time: +row.received_at, speed: row.speed }));
  const times = new Set([start, end]);
  const interval = intervalMinutes * minute;
  for (let time = Math.ceil(start / interval) * interval; time < end; time += interval) {
    times.add(time);
  }
  for (const row of chartRows) times.add(+row.received_at);

  // Mark outages even when they fall between two scheduled chart points.
  for (let i = 1; i < readings.length; i++) {
    const gap = readings[i - 1].time + staleMs + 1;
    if (gap < readings[i].time) times.add(gap);
  }

  const windows = [10, 60].map(minutes => ({ duration: minutes * minute, first: 0, total: 0 }));
  let seen = 0;
  return [...times].filter(time => time >= start && time <= end).sort((a, b) => a - b).map(time => {
    while (seen < readings.length && readings[seen].time <= time) {
      for (const window of windows) window.total += readings[seen].speed;
      seen++;
    }
    const fresh = seen > 0 && time - readings[seen - 1].time <= staleMs;
    const [avg10, avg60] = windows.map(window => {
      while (window.first < seen && readings[window.first].time <= time - window.duration) {
        window.total -= readings[window.first++].speed;
      }
      const count = seen - window.first;
      return fresh && count >= 2 ? window.total / count : null;
    });
    return { time, avg10, avg60 };
  });
}
