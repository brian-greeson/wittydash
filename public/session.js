export const MPH_TO_KNOTS = 0.86897624;

const $ = id => document.getElementById(id);
const preferenceKey = 'wind-station-session';
const defaultZones = { shred: 16, boost: 24 / MPH_TO_KNOTS };
const validSpeed = value => Number.isFinite(value) && value >= 0 && value <= 250;

function preferences() {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(preferenceKey));
  } catch {
    // The default settings also work without browser storage.
  }
  return {
    mode: saved?.mode === 'wing' ? 'wing' : 'kite',
    kite: validSpeed(saved?.kite?.shred) && validSpeed(saved.kite.boost) ? saved.kite : { ...defaultZones },
    wing: validSpeed(saved?.wing?.shred) && validSpeed(saved.wing.boost) ? saved.wing : { ...defaultZones }
  };
}

export function sessionStats({ rows, serverTime }, { shred, boost }) {
  const end = Date.parse(serverTime);
  const start = end - 30 * 60_000;
  const recent = rows
    .map(row => ({ ...row, time: Date.parse(row.received_at) }))
    .filter(row => row.time >= start && row.time <= end);
  let shredMs = 0;
  let lullMs = 0;
  for (let i = 1; i < recent.length; i++) {
    const previous = recent[i - 1];
    const ms = recent[i].time - previous.time;
    if (ms <= 0 || ms > 2 * 60_000 || !Number.isFinite(previous.speed)) continue;
    if (previous.speed >= shred) shredMs += ms;
    else lullMs += ms;
  }
  const availableGusts = recent.filter(row => Number.isFinite(row.gust));
  const last = recent.at(-1);
  return {
    shredMs,
    lullMs,
    boostCount: availableGusts.length ? availableGusts.filter(row => row.gust >= boost).length : null,
    gustSpread: Number.isFinite(last?.gust) && Number.isFinite(last.speed)
      ? Math.max(0, last.gust - last.speed) : null
  };
}

export function createSession({ getUnit, onOpen, onZonesChange }) {
  const settings = preferences();
  const dialog = $('session-dialog');
  const chip = $('session-chip');
  const fields = { shred: $('shred-min'), boost: $('boost-min') };
  let recent;
  let reading;
  let readingState;

  const scale = () => getUnit() === 'kt' ? MPH_TO_KNOTS : 1;
  const zones = () => settings[settings.mode];

  function renderChip() {
    const ripping = readingState === 'live' && Number.isFinite(reading?.speed) && reading.speed >= zones().shred;
    const text = ripping ? 'Ripping' : 'Session';
    if (chip.textContent !== text) {
      chip.textContent = text;
    }
    chip.dataset.ripping = String(ripping);
  }

  function renderStats() {
    if (!dialog.open) return;
    if (!recent?.rows.length) {
      for (const id of ['shred-time', 'lull-time', 'boost-count', 'gust-spread']) $(id).textContent = '—';
      const message = recent === null ? 'Recent readings unavailable'
        : recent ? 'No readings in the last 30 minutes' : 'Loading recent readings…';
      if ($('session-coverage').textContent !== message) $('session-coverage').textContent = message;
      return;
    }
    const stats = sessionStats(recent, zones());
    const minutes = ms => `${Math.round(ms / 60_000)} min`;
    const observed = stats.shredMs + stats.lullMs;
    $('shred-time').textContent = observed ? minutes(stats.shredMs) : '—';
    $('lull-time').textContent = observed ? minutes(stats.lullMs) : '—';
    $('boost-count').textContent = stats.boostCount == null ? '—'
      : `${stats.boostCount} ${stats.boostCount === 1 ? 'gust' : 'gusts'}`;
    $('gust-spread').textContent = stats.gustSpread == null ? '—'
      : `+${(stats.gustSpread * scale()).toFixed(1)} ${getUnit()}`;
    const coverage = `Last 30 min · ${minutes(observed)} observed`;
    if ($('session-coverage').textContent !== coverage) $('session-coverage').textContent = coverage;
  }

  function renderSettings() {
    const factor = scale();
    $('ride-mode').querySelectorAll('button').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.mode === settings.mode));
    });
    for (const key of ['shred', 'boost']) {
      fields[key].max = String(Math.floor(250 * factor * 100) / 100);
      fields[key].value = String(Number((zones()[key] * factor).toFixed(2)));
    }
    $('zone-status').textContent = '';
  }

  function persist() {
    try {
      localStorage.setItem(preferenceKey, JSON.stringify(settings));
    } catch {
      // Preferences remain available for this visit.
    }
    renderChip();
    renderStats();
    onZonesChange();
  }

  chip.addEventListener('click', () => {
    dialog.showModal();
    renderSettings();
    renderStats();
    onOpen();
  });
  $('session-info').addEventListener('click', () => $('session-help').showModal());

  $('ride-mode').addEventListener('click', event => {
    const mode = event.target.closest('button')?.dataset.mode;
    if (!mode || mode === settings.mode) return;
    settings.mode = mode;
    renderSettings();
    persist();
  });

  $('zone-form').addEventListener('submit', event => {
    event.preventDefault();
    const factor = scale();
    for (const key of ['shred', 'boost']) {
      const input = fields[key].valueAsNumber;
      const original = zones()[key];
      if (input !== Number((original * factor).toFixed(2))) zones()[key] = input / factor;
    }
    persist();
    $('zone-status').textContent = 'Wind zones saved';
  });

  return {
    zones,
    isOpen: () => dialog.open,
    setReading(nextReading, state) {
      reading = nextReading;
      readingState = state;
      renderChip();
    },
    setHistory(snapshot) {
      recent = snapshot;
      renderStats();
    },
    updateUnits() {
      if (dialog.open) renderSettings();
      renderStats();
    }
  };
}
