import { createSession, MPH_TO_KNOTS } from './session.js';

const $ = id => document.getElementById(id);
const directions = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const compass = degrees => directions[Math.round(degrees / 22.5) % directions.length];
const formatSpeed = value => value == null ? '—' : value.toFixed(1);
const clock = (time, timeZone) => new Date(time).toLocaleString(undefined, {
  timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit'
});
const shortTime = (time, timeZone) => new Date(time).toLocaleTimeString(undefined, {
  timeZone, hour: 'numeric', minute: '2-digit'
});

const unitStorageKey = 'wind-station-unit';
let unit = 'mph';
try {
  if (localStorage.getItem(unitStorageKey) === 'kt') unit = 'kt';
} catch {
  // The dashboard still works when storage is blocked.
}
const displaySpeed = mph => mph == null ? null : mph * (unit === 'kt' ? MPH_TO_KNOTS : 1);

let activeRange = '0.5';
let requestedRange = activeRange;
let chartTimeZone;
let rangeNote = '';
const rangeButtons = [...document.querySelectorAll('#ranges button')];
const moreRanges = $('more-ranges');
let latest = null;
let historyRows = [];
let historyBucketMinutes = null;
let offset = 0;
let failure = null;
let loading = false;
let loaded = false;
let sessionLoading = false;

const session = createSession({
  getUnit: () => unit,
  onOpen: () => requestedRange === '0.5' ? refresh() : refreshSessionHistory(),
  onZonesChange: () => chart.render()
});

const zoneGuides = {
  id: 'wind-zone-guides',
  beforeDatasetsDraw(plot) {
    if (!historyRows.length) return;
    const { ctx, chartArea: { left, right, top, bottom }, scales: { y } } = plot;
    const { shred, boost } = session.zones();
    const guides = [
      { value: shred, label: 'Shred zone', color: '#87ddd3', side: 'left' },
      { value: boost, label: 'Mega Boost', color: '#ffd199', side: 'right' }
    ];
    ctx.save();
    ctx.font = '11px system-ui, sans-serif';
    ctx.setLineDash([4, 4]);
    for (const { value, label, color, side } of guides) {
      const level = y.getPixelForValue(displaySpeed(value));
      if (level <= top || level >= bottom) continue;
      ctx.strokeStyle = color + '80';
      ctx.beginPath();
      ctx.moveTo(left, level);
      ctx.lineTo(right, level);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.textAlign = side;
      const fitsAbove = level - top >= 16;
      ctx.textBaseline = fitsAbove ? 'bottom' : 'top';
      ctx.fillText(label, side === 'left' ? left + 4 : right - 4, level + (fitsAbove ? -3 : 3));
    }
    ctx.restore();
  }
};

const chart = new Chart($('wind'), {
  type: 'line',
  plugins: [zoneGuides],
  data: {
    datasets: [
      { label: 'Wind speed', data: [], borderColor: '#52e0d0', backgroundColor: '#52e0d0', order: 1 },
      {
        label: 'Gust',
        data: [],
        borderColor: '#ffc47f',
        backgroundColor: '#ffc47f',
        fill: { target: 0, above: '#ffc47f26', below: 'transparent' },
        order: 1
      },
      {
        label: 'Wind trend', data: [], borderColor: '#dce7fb', borderDash: [6, 4],
        pointRadius: 0, pointHoverRadius: 0, spanGaps: true
      }
    ]
  },
  options: {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: 'nearest', axis: 'x', intersect: false },
    elements: { point: { radius: 1, hoverRadius: 6 }, line: { borderWidth: 2, tension: 0 } },
    plugins: {
      legend: {
        labels: {
          color: '#c1d3e4', usePointStyle: true, pointStyle: 'line',
          filter: (item, data) => item.datasetIndex !== 2 || data.datasets[2].data.length > 0,
          sort: (first, second) => first.datasetIndex - second.datasetIndex
        }
      },
      tooltip: {
        filter: item => item.datasetIndex !== 2,
        callbacks: {
          title: ([item]) => clock(item.parsed.x, chartTimeZone) + (item.raw.bucketMinutes ? ` · ${item.raw.bucketMinutes}-min bucket` : ''),
          label: item => `${item.dataset.label}: ${formatSpeed(item.parsed.y)} ${unit}`,
          afterBody: ([item]) => {
            const { direction, samples } = item.raw;
            if (samples != null) return `${samples} readings`;
            return direction == null ? '' : `From ${compass(direction)} · ${direction}°`;
          }
        }
      }
    },
    scales: {
      x: {
        type: 'linear',
        ticks: {
          color: '#aabed3',
          maxTicksLimit: 5,
          callback: value => activeRange === '168'
            ? new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric' })
            : shortTime(value, chartTimeZone)
        },
        grid: { color: '#30465d' }
      },
      y: {
        min: 0,
        ticks: { color: '#aabed3' },
        grid: { color: '#30465d' }
      }
    }
  }
});

function updateUnits() {
  document.querySelectorAll('#units button').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.unit === unit));
  });
  document.querySelectorAll('[data-speed-unit]').forEach(label => { label.textContent = unit; });
  $('speed').textContent = formatSpeed(displaySpeed(latest?.speed));
  $('gust').textContent = formatSpeed(displaySpeed(latest?.gust));
}

function renderLatest() {
  updateUnits();
  const direction = latest?.direction;
  const hasDirection = Number.isFinite(direction);
  $('bearing').hidden = !hasDirection;
  if (hasDirection) $('bearing').style.setProperty('--bearing', `${direction}deg`);
  $('direction').textContent = hasDirection ? `From ${compass(direction)} · ${direction}°` : 'Direction unavailable';
  if (latest) $('reading-age').dateTime = latest.received_at;
  else $('reading-age').removeAttribute('datetime');
}

function fitWindTrend(points) {
  const readings = points.filter(({ x, y }) => Number.isFinite(x) && Number.isFinite(y));
  if (new Set(readings.map(({ x }) => x)).size < 3) return [];

  // Normalize elapsed time before fitting so uneven sampling uses actual timestamps.
  const start = readings[0].x;
  const end = readings.at(-1).x;
  const duration = end - start;
  const meanTime = readings.reduce((sum, { x }) => sum + (x - start) / duration, 0) / readings.length;
  const meanSpeed = readings.reduce((sum, { y }) => sum + y, 0) / readings.length;
  let covariance = 0;
  let variance = 0;
  for (const { x, y } of readings) {
    const timeDelta = (x - start) / duration - meanTime;
    covariance += timeDelta * (y - meanSpeed);
    variance += timeDelta ** 2;
  }
  const change = covariance / variance;
  const firstSpeed = meanSpeed - change * meanTime;
  return [{ x: start, y: firstSpeed }, { x: end, y: firstSpeed + change }];
}

function renderChart() {
  const [wind, gust, trend] = chart.data.datasets;
  [wind, gust].forEach((dataset, index) => {
    dataset.data = historyRows.map(row => ({
      x: Date.parse(row.received_at),
      y: displaySpeed(index ? row.gust : row.speed),
      direction: row.direction,
      samples: row.samples,
      bucketMinutes: historyBucketMinutes
    }));
  });
  trend.data = fitWindTrend(wind.data);
  const change = trend.data.length ? trend.data[1].y - trend.data[0].y : 0;
  const deadband = displaySpeed(0.5);
  const direction = change >= deadband ? 'rising' : change <= -deadband ? 'falling' : 'steady';
  const arrows = { rising: '↗', falling: '↘', steady: '→' };
  trend.label = `Wind trend ${arrows[direction]}`;
  $('wind').setAttribute('aria-label', trend.data.length
    ? `Wind speed and gust history. Wind trend ${direction}.`
    : 'Wind speed and gust history');
  chart.update('none');
}

function setStatus(message, state, ageText = '') {
  $('conditions').dataset.state = state;
  // Change the live region only when the status changes.
  if ($('status').textContent !== message) $('status').textContent = message;
  $('reading-age').textContent = ageText;
  session.setReading(latest, state);
}

function updateFreshness() {
  if (!latest) {
    setStatus(failure ?? (loaded ? 'No readings yet' : 'Connecting…'), failure ? 'error' : 'waiting');
    return;
  }

  const seconds = Math.max(0, Math.floor((Date.now() + offset - Date.parse(latest.received_at)) / 1000));
  const elapsed = seconds < 60 ? `${seconds}s`
    : seconds < 3600 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s`
      : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
  if (failure) setStatus(failure, 'error', `· Last known ${elapsed} ago`);
  else if (seconds >= 5 * 60) setStatus('Last known', 'stale', `· ${elapsed} ago`);
  else setStatus('Updated', 'live', `${elapsed} ago`);
}

function updateRangeFeedback() {
  const pending = loading && requestedRange !== activeRange;
  const label = rangeButtons.find(button => button.dataset.range === requestedRange).textContent;
  const message = pending && !rangeNote ? `Loading ${label}…` : rangeNote;
  if ($('range-status').textContent !== message) $('range-status').textContent = message;
  $('chart-region').setAttribute('aria-busy', String(pending));
}

function updateRangeSelection() {
  rangeButtons.forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.range === activeRange));
  });
  const longRange = activeRange === '24' || activeRange === '168';
  moreRanges.value = longRange ? activeRange : '';
  moreRanges.dataset.selected = String(longRange);
}

async function loadWind(query) {
  const response = await fetch(`/api/wind?${query}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(4500)
  });
  if (!response.ok) throw new Error();
  return response.json();
}

async function refreshSessionHistory() {
  if (!session.isOpen() || sessionLoading) return;
  sessionLoading = true;
  try {
    const data = await loadWind('hours=0.5');
    session.setHistory(data.storageAvailable === false ? null : data);
  } catch {
    session.setHistory(null);
  } finally {
    sessionLoading = false;
  }
}

async function refresh() {
  if (loading) return;
  loading = true;
  const range = requestedRange;
  const daylight = range === 'daylight';
  updateRangeFeedback();

  try {
    const query = daylight ? 'range=daylight' : `hours=${range}`;
    const data = await loadWind(`${query}&view=chart`);
    if (range !== requestedRange) return;
    if (range === '0.5') session.setHistory(data.storageAvailable === false ? null : data);

    if (data.daylightAvailable === false) {
      rangeNote = 'Daylight times unavailable';
      return;
    }
    rangeNote = '';

    if (data.storageAvailable === false) {
      failure = 'Wind data unavailable';
      if (!latest) $('empty').textContent = 'Readings will appear when storage is available.';
      return;
    }

    const serverTime = Date.parse(data.serverTime);
    offset = serverTime - Date.now();
    latest = data.latest;
    failure = null;
    loaded = true;
    renderLatest();

    historyRows = data.rows;
    historyBucketMinutes = data.bucketMinutes;
    chart.data.datasets[0].label = data.bucketMinutes ? 'Avg wind' : 'Wind speed';
    chart.data.datasets[1].label = data.bucketMinutes ? 'Peak gust' : 'Gust';
    const rangeStart = Date.parse(data.rangeStart);
    const rangeEnd = Date.parse(data.rangeEnd);
    const bucketMs = data.bucketMinutes * 60000;
    chart.options.spanGaps = bucketMs || 2 * 60000;
    chart.options.scales.x.min = bucketMs ? Math.floor(rangeStart / bucketMs) * bucketMs : rangeStart;
    chart.options.scales.x.max = rangeEnd;
    activeRange = range;
    chartTimeZone = data.timeZone;
    renderChart();

    updateRangeSelection();

    if (daylight) {
      const times = `Sunrise ${shortTime(rangeStart, chartTimeZone)} · Sunset ${shortTime(rangeEnd, chartTimeZone)}`;
      $('empty').textContent = historyRows.length ? times : `No daylight readings yet. ${times}`;
    } else if (!historyRows.length) $('empty').textContent = 'No readings in this time range.';
    else $('empty').textContent = '';
  } catch {
    if (range === requestedRange) {
      failure = 'Connection lost';
      if (range === '0.5') session.setHistory(null);
    }
  } finally {
    loading = false;
    updateFreshness();
    if (range !== requestedRange) refresh();
    else {
      updateRangeFeedback();
      if (range !== '0.5') refreshSessionHistory();
    }
  }
}

$('units').addEventListener('click', event => {
  const nextUnit = event.target.closest('button')?.dataset.unit;
  if (!nextUnit || nextUnit === unit) return;
  unit = nextUnit;
  try {
    localStorage.setItem(unitStorageKey, unit);
  } catch {
    // Storage access is optional.
  }
  updateUnits();
  session.updateUnits();
  renderChart();
});

function requestRange(nextRange) {
  requestedRange = nextRange;
  rangeNote = '';
  updateRangeFeedback();
  refresh();
}

$('ranges').addEventListener('click', event => {
  const nextRange = event.target.closest('button')?.dataset.range;
  if (nextRange) requestRange(nextRange);
});

moreRanges.addEventListener('change', () => {
  const nextRange = moreRanges.value;
  updateRangeSelection();
  if (nextRange) requestRange(nextRange);
});

document.addEventListener('pointerdown', event => {
  if ($('chart-region').contains(event.target)) return;
  if (!chart.getActiveElements().length && !chart.tooltip.getActiveElements().length) return;
  chart.setActiveElements([]);
  chart.tooltip.setActiveElements([], { x: 0, y: 0 });
  chart.render();
}, { capture: true });

updateUnits();
setInterval(updateFreshness, 1000);
setInterval(refresh, 5000);
refresh();
