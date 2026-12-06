export const MPH_TO_KNOTS = 0.86897624;

const storageKey = 'wind-station-gear';
const sports = { wingfoil: 'Wingfoil', kitefoil: 'Kitefoil', twintip: 'Twin-tip' };
const starters = [
  { sport: 'wingfoil', name: '5 m² wing + freeride foil', min: 12, max: 27 },
  { sport: 'kitefoil', name: '10 m² kite + foil board', min: 12, max: 22 },
  { sport: 'twintip', name: '12 m² kite + twin-tip', min: 16, max: 24 }
];
const rangeNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const validWind = value => Number.isFinite(value) && value >= 0 && value <= 250;

function validSetup(setup) {
  return setup && Object.hasOwn(sports, setup.sport) && typeof setup.name === 'string' &&
    setup.name.trim() && setup.name.length <= 36 && validWind(setup.min) &&
    validWind(setup.max) && setup.min < setup.max;
}

function savedSetups() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(saved) && saved.every(validSetup)) return saved;
  } catch {
    // Starter ranges are available without storage.
  }
  return null;
}

export function suggestGear(readings, state, setups) {
  const { average, peakGust, samples, spanSeconds } = readings ?? {};
  if (state !== 'live' || !validWind(average) || !validWind(peakGust) || !(samples >= 3 && spanSeconds >= 120)) {
    return { matches: [], gustsAboveRange: false, available: false };
  }
  const withinAverage = setups.filter(({ min, max }) => average >= min && average <= max);
  const matches = withinAverage.filter(({ max }) => peakGust <= max);
  return { matches, gustsAboveRange: matches.length < withinAverage.length, available: true };
}

export function createGearPanel() {
  const $ = id => document.getElementById(id);
  const sheet = $('gear-sheet');
  const opener = $('gear-button');
  const form = $('gear-form');
  const fields = $('gear-setups');
  let personal = savedSetups();
  let readings, state, unit, draftUnit;

  const setups = () => personal ?? starters;
  const factor = forUnit => forUnit === 'kt' ? MPH_TO_KNOTS : 1;
  const shown = (mph, forUnit = unit) => rangeNumber.format(mph * factor(forUnit));
  const inputValue = (mph, forUnit) => Math.round(mph * factor(forUnit) * 10) / 10;

  function render() {
    const gear = setups();
    const { matches, gustsAboveRange, available } = suggestGear(readings, state, gear);
    if (!personal && available) {
      const leadSport = readings.average < 14 ? 'kitefoil' : readings.average < 18 ? 'wingfoil' : 'twintip';
      const leadIndex = matches.findIndex(setup => setup.sport === leadSport);
      if (leadIndex > 0) matches.unshift(...matches.splice(leadIndex, 1));
    }
    const primary = matches[0];
    const tooLight = available && gear.length > 0 && gear.every(setup => readings.average < setup.min);
    const tooStrong = available && gear.length > 0 && gear.every(setup => readings.average > setup.max);
    $('gear-pill-text').textContent = primary ? `${sports[primary.sport]} · ${primary.name.split(' + ')[0]}`
      : !gear.length ? 'Set up your gear' : gustsAboveRange ? 'Gusts above range'
        : tooLight ? 'Too light for gear' : tooStrong ? 'Above gear ranges'
          : available ? 'No gear match' : 'What to grab';
    opener.dataset.match = String(Boolean(primary));
    if (!sheet.open || !form.hidden) return;

    const { average, peakGust, samples, spanSeconds } = readings ?? {};
    const conditions = $('gear-conditions');
    conditions.textContent = state === 'live' && validWind(average) && samples >= 3 && spanSeconds >= 120
      ? `10m avg ${shown(average)} ${unit} · ${validWind(peakGust) ? `peak gust ${shown(peakGust)} ${unit}` : 'peak gust unavailable'}` : '';
    conditions.hidden = !conditions.textContent;
    const notice = $('gear-notice');
    const message = state !== 'live' ? 'Waiting for fresh wind readings.'
      : !available ? 'Waiting for enough wind and gust readings.'
        : gustsAboveRange ? 'Recent gusts exceed the upper limit for ' + (personal ? 'some of your setups.' : 'some starter setups.')
          : !gear.length ? 'Add a setup to see what fits.'
            : !matches.length ? `The wind average is outside ${personal ? 'your saved' : 'the starter'} ranges.` : '';
    if (notice.textContent !== message) notice.textContent = message;
    notice.hidden = !message;
    notice.classList.toggle('gust-notice', gustsAboveRange);

    const list = $('gear-matches');
    // Preserve focus while the dashboard polls when the matching cards stay the same.
    const signature = JSON.stringify([matches, unit, personal !== null]);
    if (list.dataset.signature === signature) return;
    list.dataset.signature = signature;
    const cards = matches.map(setup => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'gear-card';
      const icon = document.createElement('span');
      icon.className = `gear-sport-icon ${setup.sport}`;
      icon.setAttribute('aria-hidden', 'true');
      const details = document.createElement('span');
      const sport = document.createElement('strong');
      sport.textContent = sports[setup.sport];
      const name = document.createElement('span');
      name.textContent = setup.name;
      const range = document.createElement('small');
      range.textContent = `${personal ? 'Your range' : 'Starter range'}: ${shown(setup.min)}–${shown(setup.max)} ${unit}`;
      details.append(sport, name, range);
      const arrow = document.createElement('span');
      arrow.textContent = '›';
      arrow.setAttribute('aria-hidden', 'true');
      card.append(icon, details, arrow);
      card.addEventListener('click', () => edit(setup));
      return card;
    });
    list.replaceChildren(...cards);
  }

  function showResults() {
    form.hidden = true;
    $('gear-results').hidden = false;
    $('gear-title').textContent = 'What to grab';
    render();
  }

  function addField(setup) {
    const group = $('gear-setup-template').content.firstElementChild.cloneNode(true);
    const name = group.querySelector('[name="name"]');
    const sport = group.querySelector('[name="sport"]');
    const min = group.querySelector('[name="min"]');
    const max = group.querySelector('[name="max"]');
    const updateLegend = () => { group.querySelector('legend').textContent = sports[sport.value]; };
    name.value = setup?.name ?? '';
    sport.value = setup?.sport ?? 'wingfoil';
    updateLegend();
    sport.addEventListener('change', updateLegend);
    for (const input of [min, max]) {
      input.max = Math.floor(250 * factor(draftUnit) * 10) / 10;
      if (setup) {
        input.value = inputValue(setup[input.name], draftUnit);
        input.dataset.original = setup[input.name];
      }
    }
    group.querySelectorAll('[data-gear-unit]').forEach(label => { label.textContent = draftUnit; });
    group.querySelector('[data-remove]').addEventListener('click', () => {
      group.remove();
      $('gear-add').focus();
    });
    fields.append(group);
    return name;
  }

  function edit(selected) {
    draftUnit = unit;
    fields.replaceChildren();
    let focus;
    for (const setup of setups()) {
      const name = addField(setup);
      if (setup === selected) focus = name;
    }
    $('gear-results').hidden = true;
    $('gear-title').textContent = 'Edit gear ranges';
    form.hidden = false;
    (focus ?? $('gear-close')).focus();
  }

  opener.addEventListener('click', () => {
    sheet.showModal();
    showResults();
  });
  $('gear-close').addEventListener('click', () => sheet.close());
  $('gear-edit').addEventListener('click', () => edit());
  $('gear-add').addEventListener('click', () => addField().focus());
  $('gear-cancel').addEventListener('click', () => {
    showResults();
    $('gear-edit').focus();
  });
  form.addEventListener('input', event => {
    const group = event.target.closest('fieldset');
    group?.querySelector('[name="name"]').setCustomValidity('');
    group?.querySelector('[name="max"]').setCustomValidity('');
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const next = [];
    for (const group of fields.children) {
      const name = group.querySelector('[name="name"]');
      const min = group.querySelector('[name="min"]');
      const max = group.querySelector('[name="max"]');
      const asMph = input => {
        const original = Number(input.dataset.original);
        return input.valueAsNumber === inputValue(original, draftUnit) ? original : input.valueAsNumber / factor(draftUnit);
      };
      const setup = { sport: group.querySelector('[name="sport"]').value, name: name.value.trim(), min: asMph(min), max: asMph(max) };
      if (!setup.name) {
        name.setCustomValidity('Enter a gear name.');
        name.reportValidity();
        return;
      }
      if (!validSetup(setup)) {
        max.setCustomValidity('Enter a maximum above the minimum.');
        max.reportValidity();
        return;
      }
      next.push(setup);
    }
    personal = next;
    try {
      localStorage.setItem(storageKey, JSON.stringify(personal));
    } catch {
      // Keep edits available for the rest of the visit.
    }
    showResults();
    $('gear-edit').focus();
  });
  return {
    update(nextReadings, nextState, nextUnit) {
      if (readings === nextReadings && state === nextState && unit === nextUnit) return;
      readings = nextReadings;
      state = nextState;
      unit = nextUnit;
      render();
    }
  };
}
