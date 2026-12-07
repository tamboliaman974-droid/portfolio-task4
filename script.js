/* Weather Dashboard - Aminuddin Tamboli (Task 4)
 *
 * Data flow:  search text -> Geocoding API (city -> latitude/longitude)
 *                         -> Forecast API  (coordinates -> nested JSON weather data)
 *                         -> parse -> build DOM
 * Both calls use fetch() with async/await. Every failure path is turned into a
 * friendly message (see ApiError / friendlyMessage).
 */
'use strict';

/* ---------- Configuration ---------- */
const GEO_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const TIMEOUT_MS = 10000;          // give up on a request after 10 seconds
const REFRESH_MS = 10 * 60 * 1000; // auto-refresh every 10 minutes
const STORE_KEY = 'weather.v1';
const MAX_RECENT = 6;

const UNITS = {
  metric:   { temperature_unit: 'celsius',    wind_speed_unit: 'kmh', precipitation_unit: 'mm',   t: '°C', w: 'km/h', p: 'mm' },
  imperial: { temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch', t: '°F', w: 'mph',  p: 'in' },
};

/* WMO weather codes -> text + emoji (the emoji is decorative; the text is what screen readers read) */
const WEATHER_CODES = {
  0:  ['Clear sky', '☀️', '🌙', 'clear'],
  1:  ['Mainly clear', '🌤️', '🌙', 'clear'],
  2:  ['Partly cloudy', '⛅', '☁️', 'cloud'],
  3:  ['Overcast', '☁️', '☁️', 'cloud'],
  45: ['Fog', '🌫️', '🌫️', 'fog'],
  48: ['Freezing fog', '🌫️', '🌫️', 'fog'],
  51: ['Light drizzle', '🌦️', '🌧️', 'rain'],
  53: ['Drizzle', '🌦️', '🌧️', 'rain'],
  55: ['Heavy drizzle', '🌧️', '🌧️', 'rain'],
  56: ['Freezing drizzle', '🌧️', '🌧️', 'rain'],
  57: ['Heavy freezing drizzle', '🌧️', '🌧️', 'rain'],
  61: ['Light rain', '🌦️', '🌧️', 'rain'],
  63: ['Rain', '🌧️', '🌧️', 'rain'],
  65: ['Heavy rain', '🌧️', '🌧️', 'rain'],
  66: ['Freezing rain', '🌧️', '🌧️', 'rain'],
  67: ['Heavy freezing rain', '🌧️', '🌧️', 'rain'],
  71: ['Light snow', '🌨️', '🌨️', 'snow'],
  73: ['Snow', '🌨️', '🌨️', 'snow'],
  75: ['Heavy snow', '❄️', '❄️', 'snow'],
  77: ['Snow grains', '❄️', '❄️', 'snow'],
  80: ['Light rain showers', '🌦️', '🌧️', 'rain'],
  81: ['Rain showers', '🌧️', '🌧️', 'rain'],
  82: ['Violent rain showers', '🌧️', '🌧️', 'rain'],
  85: ['Light snow showers', '🌨️', '🌨️', 'snow'],
  86: ['Heavy snow showers', '❄️', '❄️', 'snow'],
  95: ['Thunderstorm', '⛈️', '⛈️', 'storm'],
  96: ['Thunderstorm with hail', '⛈️', '⛈️', 'storm'],
  97: ['Heavy thunderstorm', '⛈️', '⛈️', 'storm'],
  99: ['Thunderstorm with heavy hail', '⛈️', '⛈️', 'storm'],
};

/* ---------- State ---------- */
const state = {
  units: 'metric',
  place: null,     // { name, admin1, country, latitude, longitude }
  recent: [],      // recent places
  matches: [],     // other places that matched the last search
  controller: null,// AbortController of the request in flight
  requestId: 0,    // lets us ignore answers from outdated requests
  lastUpdated: 0,
  hasResults: false,
};

/* ---------- DOM ---------- */
const $ = (id) => document.getElementById(id);
const els = {
  form: $('search-form'), city: $('city'), formError: $('form-error'),
  units: $('units'), refresh: $('refresh'), locate: $('locate'),
  recentWrap: $('recent-wrap'), recent: $('recent'),
  status: $('status'), error: $('error'),
  results: $('results'), current: $('current'), metrics: $('metrics'),
  hourly: $('hourly'), daily: $('daily'),
  matchesWrap: $('matches-wrap'), matches: $('matches'),
};

/* ---------- Errors ---------- */
class ApiError extends Error {
  constructor(message, kind, status) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;   // offline | timeout | network | http | parse | not_found | cancelled
    this.status = status;
  }
}

function friendlyMessage(err) {
  if (!(err instanceof ApiError)) return 'Something went wrong. Please try again.';
  switch (err.kind) {
    case 'offline':   return 'You seem to be offline. Check your internet connection and try again.';
    case 'timeout':   return 'The weather service took too long to answer. Please try again.';
    case 'network':   return 'Could not reach the weather service. Check your connection and try again.';
    case 'not_found': return err.message;
    case 'parse':     return 'The weather service sent data in an unexpected format. Please try again later.';
    case 'http':
      if (err.status === 429) return 'Too many requests right now. Please wait a minute and try again.';
      if (err.status >= 500)  return 'The weather service is having problems (error ' + err.status + '). Please try again later.';
      return 'The request was rejected (error ' + err.status + '). Please check the city name.';
    default: return 'Something went wrong. Please try again.';
  }
}

/* ---------- Fetch helper: async/await + timeout + cancel + error handling ---------- */
async function fetchJson(url, outerSignal) {
  if (!navigator.onLine) throw new ApiError('offline', 'offline');

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, TIMEOUT_MS);
  const forwardAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort();
    else outerSignal.addEventListener('abort', forwardAbort, { once: true });
  }

  const asApiError = (err) => {
    if (err instanceof ApiError) return err;
    if (err && err.name === 'AbortError') {
      return timedOut ? new ApiError('timeout', 'timeout') : new ApiError('cancelled', 'cancelled');
    }
    return new ApiError('network', 'network');
  };

  try {
    const response = await fetch(url, { signal: controller.signal });
    let data = null;
    try {
      data = await response.json();
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      if (response.ok) throw new ApiError('bad json', 'parse');
    }
    if (!response.ok || (data && data.error === true)) {
      throw new ApiError((data && data.reason) || 'HTTP ' + response.status, 'http', response.status);
    }
    return data;
  } catch (err) {
    throw asApiError(err);
  } finally {
    clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener('abort', forwardAbort);
  }
}

/* ---------- API calls ---------- */
async function geocode(name, signal) {
  const params = new URLSearchParams({ name, count: '5', language: 'en', format: 'json' });
  const data = await fetchJson(GEO_URL + '?' + params, signal);
  // When nothing matches, the API leaves "results" out entirely.
  if (!data || !Array.isArray(data.results) || data.results.length === 0) {
    throw new ApiError('No city found for "' + name + '". Check the spelling or try a nearby city.', 'not_found');
  }
  return data.results.map((r) => ({
    name: r.name,
    admin1: r.admin1 || '',
    country: r.country || '',
    latitude: r.latitude,
    longitude: r.longitude,
  }));
}

async function getForecast(place, signal) {
  const u = UNITS[state.units];
  const params = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,surface_pressure,wind_speed_10m,wind_direction_10m',
    hourly: 'temperature_2m,weather_code,precipitation_probability',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset',
    timezone: 'auto',
    forecast_days: '5',
    temperature_unit: u.temperature_unit,
    wind_speed_unit: u.wind_speed_unit,
    precipitation_unit: u.precipitation_unit,
  });
  const data = await fetchJson(FORECAST_URL + '?' + params, signal);
  // Validate the nested structure before we trust it.
  if (!data || !data.current || !data.hourly || !data.daily ||
      !Array.isArray(data.hourly.time) || !Array.isArray(data.daily.time)) {
    throw new ApiError('missing fields', 'parse');
  }
  return data;
}

/* ---------- Formatting helpers ---------- */
const round = (n) => (typeof n === 'number' && isFinite(n) ? Math.round(n) : null);
const show = (n, suffix) => (round(n) === null ? '–' : round(n) + (suffix || ''));

function weatherInfo(code, isDay) {
  const [label, dayIcon, nightIcon, theme] = WEATHER_CODES[code] || ['Unknown', '❓', '❓', 'cloud'];
  return { label, icon: isDay === 0 ? nightIcon : dayIcon, theme };
}

// The API gives local times like "2026-12-07T14:45" for the searched city's own time zone.
// Reading them as UTC and printing as UTC keeps the city's wall-clock time on any visitor's computer.
function fmtTime(iso, opts) {
  const d = new Date(iso + (iso.length <= 16 ? ':00Z' : 'Z'));
  return isNaN(d) ? '' : d.toLocaleString('en-IN', Object.assign({ timeZone: 'UTC' }, opts));
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const compass = (deg) => (typeof deg === 'number' ? COMPASS[Math.round(deg / 22.5) % 16] : '');

function placeLabel(p) {
  return [p.name, p.admin1, p.country].filter(Boolean).join(', ');
}

/* Small DOM builder. Text always goes in through textContent, never innerHTML. */
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.filter((c) => c != null));
  return el;
}

/* ---------- Persistence ---------- */
function loadStore() {
  try {
    const data = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    if (data.units in UNITS) state.units = data.units;
    if (Array.isArray(data.recent)) {
      state.recent = data.recent
        .filter((p) => p && typeof p.name === 'string' && isFinite(p.latitude) && isFinite(p.longitude))
        .slice(0, MAX_RECENT);
    }
  } catch (err) { /* ignore corrupted or blocked storage */ }
}

function saveStore() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ units: state.units, recent: state.recent }));
  } catch (err) { /* storage full or blocked: the app still works */ }
}

function rememberPlace(place) {
  const same = (a, b) => Math.abs(a.latitude - b.latitude) < 0.01 && Math.abs(a.longitude - b.longitude) < 0.01;
  state.recent = [place, ...state.recent.filter((p) => !same(p, place))].slice(0, MAX_RECENT);
  saveStore();
}

/* ---------- UI state helpers ---------- */
function setStatus(message) {
  els.status.textContent = message || '';
  els.status.hidden = !message;
}

function showError(message) {
  els.error.replaceChildren(h('p', { text: message }));
  els.error.hidden = false;
}

function clearError() {
  els.error.hidden = true;
  els.error.replaceChildren();
}

function setLoading(on) {
  els.results.setAttribute('aria-busy', String(on));
  els.results.classList.toggle('loading', on);
  els.refresh.disabled = on || !state.place;
  // The Search button stays enabled on purpose: a disabled default button blocks Enter-key
  // submission, and a newer search simply cancels the one in flight.
}

/* ---------- Render: parse nested JSON -> DOM ---------- */
function renderCurrent(place, data) {
  const c = data.current;
  const u = UNITS[state.units];
  const info = weatherInfo(c.weather_code, c.is_day);
  const today = data.daily;

  els.current.dataset.theme = info.theme + (c.is_day === 0 ? '-night' : '');
  els.current.replaceChildren(
    h('div', { class: 'current-top' },
      h('div', {},
        h('h2', { id: 'place-name', text: placeLabel(place) }),
        h('p', { class: 'local-time', text: 'Local time: ' + fmtTime(c.time, { weekday: 'long', hour: 'numeric', minute: '2-digit', hour12: true }) })
      )
    ),
    h('div', { class: 'current-main' },
      h('span', { class: 'big-icon', 'aria-hidden': 'true', text: info.icon }),
      h('p', { class: 'big-temp' },
        h('span', { class: 'visually-hidden', text: 'Temperature: ' }),
        document.createTextNode(show(c.temperature_2m)),
        h('span', { class: 'unit', text: u.t })
      ),
      h('div', { class: 'summary' },
        h('p', { class: 'condition', text: info.label }),
        h('p', { text: 'Feels like ' + show(c.apparent_temperature, u.t) }),
        h('p', { text: 'High ' + show(today.temperature_2m_max && today.temperature_2m_max[0], u.t) +
                       ' · Low ' + show(today.temperature_2m_min && today.temperature_2m_min[0], u.t) })
      )
    )
  );
}

function renderMetrics(data) {
  const c = data.current;
  const u = UNITS[state.units];
  const dir = compass(c.wind_direction_10m);
  const tiles = [
    ['Humidity', show(c.relative_humidity_2m, '%'), ''],
    ['Wind speed', show(c.wind_speed_10m) + ' ' + u.w, dir ? 'from ' + dir : ''],
    ['Pressure', show(c.surface_pressure) + ' hPa', ''],
    ['Precipitation', (typeof c.precipitation === 'number' ? c.precipitation : 0) + ' ' + u.p, 'last hour'],
    ['Sunrise', data.daily.sunrise && data.daily.sunrise[0] ? fmtTime(data.daily.sunrise[0], { hour: 'numeric', minute: '2-digit', hour12: true }) : '–', ''],
    ['Sunset', data.daily.sunset && data.daily.sunset[0] ? fmtTime(data.daily.sunset[0], { hour: 'numeric', minute: '2-digit', hour12: true }) : '–', ''],
  ];
  els.metrics.replaceChildren(...tiles.map(([label, value, note]) =>
    h('div', { class: 'tile' },
      h('dt', { text: label }),
      h('dd', {}, h('span', { class: 'value', text: value }), note ? h('span', { class: 'note', text: note }) : null)
    )
  ));
}

function renderHourly(data) {
  const u = UNITS[state.units];
  const { time, temperature_2m: temps, weather_code: codes, precipitation_probability: rain } = data.hourly;
  // Find the hour we are in right now (compare "YYYY-MM-DDTHH")
  const nowHour = data.current.time.slice(0, 13);
  let start = time.findIndex((t) => t.slice(0, 13) >= nowHour);
  if (start < 0) start = 0;

  const items = [];
  for (let i = start; i < Math.min(start + 12, time.length); i++) {
    const hour = Number(time[i].slice(11, 13));
    const info = weatherInfo(codes[i], hour >= 6 && hour < 19 ? 1 : 0);
    items.push(h('li', { class: 'hour' },
      h('span', { class: 'hour-time', text: i === start ? 'Now' : fmtTime(time[i], { hour: 'numeric', hour12: true }) }),
      h('span', { class: 'hour-icon', 'aria-hidden': 'true', text: info.icon }),
      h('span', { class: 'visually-hidden', text: info.label + ', ' }),
      h('span', { class: 'hour-temp', text: show(temps[i], '°') }),
      h('span', { class: 'hour-rain', text: rain && rain[i] != null ? rain[i] + '% rain' : '' })
    ));
  }
  els.hourly.replaceChildren(...items);
}

function renderDaily(data) {
  const u = UNITS[state.units];
  const d = data.daily;
  els.daily.replaceChildren(...d.time.map((day, i) => {
    const info = weatherInfo(d.weather_code && d.weather_code[i], 1);
    const chance = d.precipitation_probability_max && d.precipitation_probability_max[i];
    return h('li', { class: 'day' },
      h('span', { class: 'day-name', text: i === 0 ? 'Today' : fmtTime(day + 'T00:00', { weekday: 'long' }) }),
      h('span', { class: 'day-icon', 'aria-hidden': 'true', text: info.icon }),
      h('span', { class: 'day-cond', text: info.label }),
      h('span', { class: 'day-rain', text: chance != null ? chance + '% rain' : '' }),
      h('span', { class: 'day-range' },
        h('span', { class: 'visually-hidden', text: 'High ' }),
        h('strong', { text: show(d.temperature_2m_max[i], u.t) }),
        h('span', { class: 'visually-hidden', text: ', low ' }),
        h('span', { class: 'low', text: ' / ' + show(d.temperature_2m_min[i], u.t) })
      )
    );
  }));
}

function placeButton(list, index) {
  const p = list[index];
  return h('li', {}, h('button', { type: 'button', class: 'chip', 'data-index': String(index), text: placeLabel(p) }));
}

function renderLists() {
  els.recentWrap.hidden = state.recent.length === 0;
  els.recent.replaceChildren(...state.recent.map((_, i) => placeButton(state.recent, i)));
  els.matchesWrap.hidden = state.matches.length === 0;
  els.matches.replaceChildren(...state.matches.map((_, i) => placeButton(state.matches, i)));
}

function renderAll(place, data) {
  renderCurrent(place, data);
  renderMetrics(data);
  renderHourly(data);
  renderDaily(data);
  renderLists();
  els.units.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.units === state.units)));
  els.results.hidden = false;
  state.hasResults = true;
}

/* ---------- Controller: load weather ---------- */
function beginRequest() {
  if (state.controller) state.controller.abort();   // cancel the previous request
  state.controller = new AbortController();
  state.requestId += 1;
  return { signal: state.controller.signal, id: state.requestId };
}

async function loadWeather(place, { silent = false, signal, id } = {}) {
  if (!signal) ({ signal, id } = beginRequest());
  clearError();
  if (!silent) setStatus('Loading weather for ' + placeLabel(place) + '…');
  setLoading(true);
  try {
    const data = await getForecast(place, signal);
    if (id !== state.requestId) return;               // a newer search replaced this one
    state.place = place;
    state.lastUpdated = Date.now();
    rememberPlace(place);
    renderAll(place, data);
    setStatus('Weather updated for ' + placeLabel(place) + ' at ' + new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) + '.');
    if (!silent) els.results.focus({ preventScroll: false });
  } catch (err) {
    if (err instanceof ApiError && err.kind === 'cancelled') return;
    if (id !== state.requestId) return;
    setStatus('');
    showError(friendlyMessage(err));
    if (!state.hasResults) els.results.hidden = true;
    console.error('Weather request failed:', err);
  } finally {
    if (id === state.requestId) setLoading(false);
  }
}

async function searchCity(query) {
  const name = query.replace(/\s+/g, ' ').trim();
  if (name.length < 2) {
    els.formError.textContent = name ? 'Please type at least 2 letters.' : 'Please type a city name.';
    els.formError.hidden = false;
    els.city.setAttribute('aria-invalid', 'true');
    els.city.focus();
    return;
  }
  els.formError.hidden = true;
  els.city.removeAttribute('aria-invalid');

  const { signal, id } = beginRequest();
  clearError();
  setStatus('Searching for "' + name + '"…');
  setLoading(true);
  try {
    const places = await geocode(name, signal);       // step 1: city name -> coordinates
    if (id !== state.requestId) return;
    state.matches = places.slice(1);
    await loadWeather(places[0], { signal, id });     // step 2: coordinates -> weather
  } catch (err) {
    if (err instanceof ApiError && err.kind === 'cancelled') return;
    if (id !== state.requestId) return;
    setStatus('');
    showError(friendlyMessage(err));
    setLoading(false);
    console.error('City search failed:', err);
  }
}

function useMyLocation() {
  if (!('geolocation' in navigator)) {
    showError('Your browser does not support location. Please search for a city instead.');
    return;
  }
  setStatus('Finding your location…');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.matches = [];
      loadWeather({ name: 'My location', admin1: '', country: '', latitude: pos.coords.latitude, longitude: pos.coords.longitude });
    },
    (err) => {
      setStatus('');
      showError(err.code === 1
        ? 'Location permission was denied. Allow location access or search for a city instead.'
        : 'Could not find your location. Please search for a city instead.');
    },
    { timeout: 10000, maximumAge: 300000 }
  );
}

/* ---------- Event listeners ---------- */
els.form.addEventListener('submit', (event) => {
  event.preventDefault();
  searchCity(els.city.value);
});

els.city.addEventListener('input', () => {
  els.formError.hidden = true;
  els.city.removeAttribute('aria-invalid');
});

els.locate.addEventListener('click', useMyLocation);

els.refresh.addEventListener('click', () => { if (state.place) loadWeather(state.place); });

// Delegated: unit buttons
els.units.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-units]');
  if (!button || button.dataset.units === state.units) return;
  state.units = button.dataset.units;
  saveStore();
  els.units.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
  if (state.place) loadWeather(state.place);          // re-fetch in the new units
});

// Delegated: recent searches and "other matches" chips
function onChipClick(list) {
  return (event) => {
    const button = event.target.closest('button[data-index]');
    if (!button) return;
    const place = list()[Number(button.dataset.index)];
    if (!place) return;
    if (list() === state.matches) state.matches = state.matches.filter((p) => p !== place);
    else state.matches = [];
    loadWeather(place);
  };
}
els.recent.addEventListener('click', onChipClick(() => state.recent));
els.matches.addEventListener('click', onChipClick(() => state.matches));

// "Real-time": refresh every 10 minutes while the tab is visible, and when the user comes back
setInterval(() => {
  if (state.place && !document.hidden) loadWeather(state.place, { silent: true });
}, REFRESH_MS);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.place && Date.now() - state.lastUpdated > REFRESH_MS) {
    loadWeather(state.place, { silent: true });
  }
});
window.addEventListener('online', () => { if (state.place) loadWeather(state.place, { silent: true }); });

/* ---------- Start ---------- */
loadStore();
renderLists();
els.units.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.units === state.units)));
if (state.recent.length) {
  loadWeather(state.recent[0]);          // reopen the last city the visitor looked at
} else {
  setStatus('Search for a city to see its weather.');
}
