const minute = 60_000;

export function movingAverages(rawRows, chartRows, start, end, intervalMinutes) {
  const readings = rawRows.map(row => ({ time: +row.received_at, speed: row.speed }))
    .filter(({ time, speed }) => Number.isFinite(time) && Number.isFinite(speed) && speed >= 0);
  if (!readings.length || end < start) return [];

  const windows = [10, 60].map(minutes => ({ duration: minutes * minute, first: 0, total: 0, ready: false }));
  const times = new Set([start, end]);
  const interval = intervalMinutes * minute;
  for (let time = Math.ceil(start / interval) * interval; time < end; time += interval) {
    times.add(time);
  }
  for (const row of chartRows) times.add(+row.received_at);

  // Insert a break when a window expires between scheduled chart points.
  for (let i = 0; i < readings.length; i++) {
    const nextTime = readings[i + 1]?.time ?? end;
    for (const { duration } of windows) {
      const expiry = readings[i].time + duration;
      if (expiry <= nextTime) times.add(expiry);
    }
  }

  let seen = 0;
  return [...times].filter(time => time >= start && time <= end).sort((a, b) => a - b).map(time => {
    while (seen < readings.length && readings[seen].time <= time) {
      const reading = readings[seen];
      const gap = reading.time - (readings[seen - 1]?.time ?? -Infinity);
      for (const window of windows) {
        window.total += reading.speed;
        // The second reading after a full-window outage starts the line again.
        window.ready = gap < window.duration;
      }
      seen++;
    }
    const [avg10, avg60] = windows.map(window => {
      while (window.first < seen && readings[window.first].time <= time - window.duration) {
        window.total -= readings[window.first++].speed;
      }
      const count = seen - window.first;
      return window.ready && count > 0 ? window.total / count : null;
    });
    return { time, avg10, avg60 };
  });
}
