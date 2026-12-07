const MPH_TO_KNOTS = 0.86897624;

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

const preferenceCookie = 'wind-station-preferences=';
const previousUnitKey = 'wind-station-unit';
const rangeButtons = [...document.querySelectorAll('#ranges button')];
const moreRanges = $('more-ranges');
const defaultRange = '0.5';

function readPreferences() {
  try {
    return document.cookie.split('; ').find(cookie => cookie.startsWith(preferenceCookie))
      ?.slice(preferenceCookie.length).split('~') ?? [];
  } catch {
    return [];
  }
}

const [savedUnit, savedRange] = readPreferences();
let unit = savedUnit === 'kt' ? 'kt' : 'mph';
let preferredRange = rangeButtons.some(button => button.dataset.range === savedRange) ? savedRange : defaultRange;

function savePreferences() {
  try {
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${preferenceCookie}${unit}~${preferredRange}; Max-Age=31536000; Path=/; SameSite=Lax${secure}`;
    if (readPreferences()[0] === unit) localStorage.removeItem(previousUnitKey);
  } catch {
    // Preferences still work for the current visit when storage is blocked.
  }
}

if (savedUnit !== 'mph' && savedUnit !== 'kt') {
  try {
    const previousUnit = localStorage.getItem(previousUnitKey);
    if (previousUnit === 'mph' || previousUnit === 'kt') {
      unit = previousUnit;
      savePreferences();
    }
  } catch {
    // First-time visitors can use the defaults without browser storage.
  }
}
const displaySpeed = mph => mph == null ? null : mph * (unit === 'kt' ? MPH_TO_KNOTS : 1);

let activeRange = defaultRange;
let requestedRange = preferredRange;
let chartTimeZone;
let rangeNote = '';
let latest = null;
let thrashBaseline = null;
let historyRows = [];
let historyBucketMinutes = null;
let historyAverages = [];
let offset = 0;
let failure = null;
let loading = false;
let loaded = false;
const windBoostBaseDecay = 0.5;
const windBoostStackDecay = 0.35;
let windBoostMph = 0;
let windBoostStartedAt = 0;
let windBoostDecay = windBoostBaseDecay;
let windBoostFrame = null;

const chart = new Chart($('wind'), {
  type: 'line',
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
        label: '10m avg', data: [], borderColor: '#7ddcff', backgroundColor: '#7ddcff', borderDash: [4, 3],
        pointRadius: 0, spanGaps: false
      },
      {
        label: '60m avg', data: [], borderColor: '#d1adff', backgroundColor: '#d1adff', borderDash: [8, 4],
        pointRadius: 0, spanGaps: false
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
          sort: (first, second) => first.datasetIndex - second.datasetIndex
        }
      },
      tooltip: {
        itemSort: (first, second) => first.datasetIndex - second.datasetIndex,
        callbacks: {
          title: ([item]) => clock(item.parsed.x, chartTimeZone) + (item.raw.bucketMinutes ? ` · ${item.raw.bucketMinutes}-min bucket` : ''),
          label: item => `${item.dataset.label}: ${formatSpeed(item.parsed.y)} ${unit}`,
          labelTextColor: item => item.datasetIndex >= 2 ? item.dataset.borderColor : undefined,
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

function remainingWindBoost(now) {
  const elapsedSeconds = (now - windBoostStartedAt) / 1000;
  return Math.max(0, windBoostMph - windBoostDecay * elapsedSeconds);
}

function renderWindSpeed() {
  const speed = latest?.speed;
  const boost = remainingWindBoost(performance.now());
  const text = formatSpeed(displaySpeed(speed == null ? null : speed + boost));
  const readout = $('speed');
  if (readout.textContent !== text) readout.textContent = text;
  const label = $('wind-boost-label');
  const boosted = speed != null && boost > 0;
  if (label.hidden === boosted) {
    label.hidden = !boosted;
    $('gust-reading').hidden = boosted;
  }
  return boosted;
}

function animateWindBoost() {
  windBoostFrame = renderWindSpeed() ? requestAnimationFrame(animateWindBoost) : null;
}

function updateUnits() {
  document.querySelectorAll('#units button').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.unit === unit));
  });
  document.querySelectorAll('[data-speed-unit]').forEach(label => { label.textContent = unit; });
  renderWindSpeed();
  $('gust').textContent = formatSpeed(displaySpeed(latest?.gust));
}

function thrashFactor({ speed, gust } = {}) {
  return speed > 0 && Number.isFinite(gust) ? Math.max(0, 100 * (gust - speed) / speed) : null;
}

function renderThrash(factor) {
  const thrash = $('thrash-factor');
  const dial = thrash.closest('.thrash');
  $('thrash-pointer').hidden = factor === null;
  thrash.textContent = factor === null ? '—' : `${Math.round(factor)}%`;
  thrash.classList.toggle('wide-value', factor >= 1000);
  if (factor === null) {
    dial.style.removeProperty('--thrash-color');
    dial.style.removeProperty('--thrash-angle');
  } else {
    const intensity = Math.min(factor, 100);
    // Move continuously through green, amber, and red at 0%, 50%, and 100%.
    const hue = intensity <= 50 ? 145 - 2.1 * intensity : 0.8 * (100 - intensity);
    dial.style.setProperty('--thrash-color', `hsl(${hue} 85% 68%)`);
    dial.style.setProperty('--thrash-angle', `${-125 + 2.5 * intensity}deg`);
  }
}

function renderThrashTrend(state) {
  const factor = thrashFactor(latest ?? undefined);
  const baseline = thrashFactor(thrashBaseline ?? undefined);
  let text = '— · 10m';
  let description = '10-minute change unavailable';
  if (state === 'live' && factor !== null && baseline !== null) {
    const change = factor - baseline;
    const points = Math.round(Math.abs(change));
    const direction = points === 0 ? '→' : change > 0 ? '↑' : '↓';
    text = `${direction} ${points} ${points === 1 ? 'pt' : 'pts'} · 10m`;
    description = points === 0 ? 'Steady over the last 10 minutes'
      : `${change > 0 ? 'Up' : 'Down'} ${points} percentage ${points === 1 ? 'point' : 'points'} over the last 10 minutes`;
  }
  const trend = $('thrash-change');
  const label = $('thrash-trend-label');
  if (trend.textContent !== text) trend.textContent = text;
  if (label.textContent !== description) label.textContent = description;
}

function renderLatest() {
  updateUnits();
  renderThrash(thrashFactor(latest ?? undefined));
  const direction = latest?.direction;
  const hasDirection = Number.isFinite(direction);
  $('bearing').hidden = !hasDirection;
  if (hasDirection) $('bearing').style.setProperty('--bearing', `${direction}deg`);
  $('direction').textContent = hasDirection ? `From ${compass(direction)} · ${direction}°` : 'Direction unavailable';
  if (latest) $('reading-age').dateTime = latest.received_at;
  else $('reading-age').removeAttribute('datetime');
}

function renderChart() {
  const [wind, gust, average10, average60] = chart.data.datasets;
  [wind, gust].forEach((dataset, index) => {
    dataset.data = historyRows.map(row => ({
      x: Date.parse(row.received_at),
      y: displaySpeed(index ? row.gust : row.speed),
      direction: row.direction,
      samples: row.samples,
      bucketMinutes: historyBucketMinutes
    }));
  });
  average10.data = historyAverages.map(({ time, avg10 }) => ({ x: time, y: displaySpeed(avg10) }));
  average60.data = historyAverages.map(({ time, avg60 }) => ({ x: time, y: displaySpeed(avg60) }));
  chart.update('none');
}

function setStatus(message, state, ageText = '') {
  $('conditions').dataset.state = state;
  const speed = latest?.speed;
  $('add-wind').hidden = state !== 'live' || !Number.isFinite(speed) || speed >= 13;
  if (windBoostFrame !== null && (state !== 'live' || !Number.isFinite(speed))) {
    cancelAnimationFrame(windBoostFrame);
    windBoostFrame = null;
    windBoostMph = 0;
    renderWindSpeed();
  }
  // Change the live region only when the status changes.
  if ($('status').textContent !== message) $('status').textContent = message;
  $('reading-age').textContent = ageText;
  renderThrashTrend(state);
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

    if (data.daylightAvailable === false) {
      rangeNote = 'Daylight times unavailable';
      if (!loaded) requestedRange = defaultRange;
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
    thrashBaseline = data.thrashBaseline;
    failure = null;
    loaded = true;
    renderLatest();

    historyRows = data.rows;
    historyBucketMinutes = data.bucketMinutes;
    historyAverages = data.averages ?? [];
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
    if (range === requestedRange) failure = 'Connection lost';
  } finally {
    loading = false;
    updateFreshness();
    if (range !== requestedRange) refresh();
    else updateRangeFeedback();
  }
}

$('add-wind').addEventListener('click', event => {
  if (event.currentTarget.hidden) return;
  const now = performance.now();
  windBoostMph = remainingWindBoost(now) + 1;
  windBoostStartedAt = now;
  // Each extra mph still stacked makes the combined boost fade faster.
  windBoostDecay = windBoostBaseDecay + windBoostStackDecay * (windBoostMph - 1);
  if (windBoostFrame === null) animateWindBoost();
  else renderWindSpeed();
});

$('units').addEventListener('click', event => {
  const nextUnit = event.target.closest('button')?.dataset.unit;
  if (!nextUnit || nextUnit === unit) return;
  unit = nextUnit;
  savePreferences();
  updateUnits();
  renderChart();
});

function requestRange(nextRange) {
  requestedRange = nextRange;
  preferredRange = nextRange;
  savePreferences();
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
