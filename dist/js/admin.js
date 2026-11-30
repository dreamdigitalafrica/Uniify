'use strict';

const $ = id => document.getElementById(id);
const number = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const utcDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const views = {
  overview: { title: 'Overview', description: 'See who’s joining and how artists are using Uniify.' },
  artists: { title: 'Artist directory', description: 'Find artists and review their setup and recent activity.' },
  activation: { title: 'Activation', description: 'Follow artists from sign-up to their first meaningful action.' },
  releases: { title: 'Releases', description: 'Track release plans and roadmap progress across artist workspaces.' }
};
let page = 1;
let search = '';
let request;
let staffReady = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function api(action, { data, params, signal } = {}) {
  const response = await fetch('/api/auth/' + action + (params ? '?' + params : ''), {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    ...(data && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || 'Could not contact Uniify. Please try again.');
    error.status = response.status;
    throw error;
  }
  return result;
}

function showGate(message) {
  staffReady = false;
  $('dashboard').hidden = true;
  $('admin-nav').hidden = true;
  $('gate').hidden = false;
  $('gate-status').textContent = message;
  for (const id of ['recent', 'activity', 'funnel-steps', 'artist-rows', 'activation-kpis', 'activation-steps', 'cohort-rows', 'release-kpis', 'release-steps', 'roadmap-steps']) $(id).replaceChildren();
  for (const id of ['registered', 'hero-detail', 'activation-rate', 'page-count', 'report-status']) $(id).textContent = '';
  $('search').value = '';
  $('gate-controls').replaceChildren();
}

function signInLink() {
  const link = element('a', 'Sign in', 'button');
  link.href = '/signin?next=admin';
  $('gate-controls').append(link);
}

function authenticatorForm(factors, enrollment) {
  const form = element('form', undefined, 'mfa-form');
  const picker = element('select');
  picker.setAttribute('aria-label', 'Authenticator');
  for (const factor of factors) {
    const option = element('option', factor.name);
    option.value = factor.id;
    picker.append(option);
  }
  const label = element('label', 'Six-digit authenticator code');
  label.htmlFor = 'staff-code';
  const input = element('input');
  input.id = 'staff-code';
  input.inputMode = 'numeric';
  input.autocomplete = 'one-time-code';
  input.pattern = '[0-9]{6}';
  input.maxLength = 6;
  input.required = true;
  const button = element('button', 'Verify and continue', 'button');
  if (enrollment) {
    $('gate-controls').append(
      element('p', 'In your authenticator app, add a time-based account named Uniify Staff and enter this setup key.'),
      element('code', enrollment.secret, 'setup-code')
    );
  }
  if (factors.length > 1) form.append(picker);
  form.append(label, input, button);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    button.disabled = true;
    try {
      await api('staff-verify', { data: { factor: picker.value, code: input.value } });
      form.reset();
      await boot();
    } catch (error) {
      $('gate-status').textContent = error.message;
      input.value = '';
      input.focus();
    } finally {
      button.disabled = false;
    }
  });
  $('gate-controls').append(form);
}

async function boot() {
  showGate('Checking access…');
  $('signout').hidden = true;
  try {
    const access = await api('staff-access');
    $('signout').hidden = false;
    if (access.mfa) {
      staffReady = true;
      $('gate').hidden = true;
      $('dashboard').hidden = false;
      $('admin-nav').hidden = false;
      await load();
      return;
    }
    showGate('Verify your authenticator to continue.');
    if (access.factors.length) {
      authenticatorForm(access.factors);
      return;
    }
    $('gate-status').textContent = 'Set up an authenticator to access Uniify Admin.';
    const button = element('button', 'Set up authenticator', 'button');
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const enrollment = await api('staff-enroll', { data: {} });
        button.remove();
        authenticatorForm([{ id: enrollment.id, name: 'Uniify Staff' }], enrollment);
      } catch (error) {
        $('gate-status').textContent = error.message;
        button.disabled = false;
      }
    });
    $('gate-controls').append(button);
  } catch (error) {
    showGate(error.status === 401 ? 'Sign in with your Uniify staff account.' : error.message);
    signInLink();
  }
}

function status(artist) {
  if (!artist.verified) return 'Awaiting verification';
  return artist.onboarded ? 'Onboarded' : 'Setup pending';
}

function formatDate(value) {
  return value ? date.format(new Date(value)) : '—';
}

function overview({ totals, artists }) {
  $('registered').textContent = number.format(totals.registered);
  $('hero-detail').textContent = number.format(totals.onboarded) + ' completed onboarding';
  renderStats('activity', [
    ['Active in 7 days', totals.active7],
    ['Active in 30 days', totals.active30],
    ['Assessed', totals.assessed]
  ]);
  $('recent').replaceChildren(...artists.slice(0, 6).map(artist => {
    const row = element('li');
    const details = element('div');
    details.append(element('strong', artist.artist), element('p', status(artist), 'meta'));
    const time = element('time', formatDate(artist.createdAt), 'meta');
    time.dateTime = artist.createdAt;
    row.append(element('span', artist.artist.slice(0, 2).toUpperCase(), 'avatar'), details, time);
    return row;
  }));
  if (!artists.length) $('recent').append(element('li', 'No registrations in this period.', 'meta'));

  renderMeters('funnel-steps', activationSteps(totals), totals.registered);
  $('activation-rate').textContent = totals.eligible
    ? rate(totals.activatedEligible, totals.eligible) + ' activated among artists with a full 7-day window.'
    : 'Activation rate appears once artists have had a full 7-day window.';
}

function rate(value, total) {
  return total ? Math.round(value * 100 / total) + '%' : '—';
}

function renderStats(id, values) {
  $(id).replaceChildren(...values.map(([label, value]) => {
    const card = element('div');
    card.append(element('dt', label), element('dd', typeof value === 'number' ? number.format(value) : value));
    return card;
  }));
}

function renderMeters(id, values, total) {
  $(id).replaceChildren(...values.map(([name, count]) => {
    const item = element('li');
    const label = element('div', undefined, 'meter-label');
    label.append(element('span', name), element('strong', number.format(count)));
    const progress = element('progress');
    progress.setAttribute('aria-label', name);
    progress.max = total || 1;
    progress.value = count;
    item.append(label, progress);
    return item;
  }));
}

function activationSteps(totals) {
  return [
    ['Signed up', totals.registered], ['Email verified', totals.verified],
    ['Onboarding complete', totals.onboarded], ['First action in 7 days', totals.activated]
  ];
}

function activation(totals) {
  renderStats('activation-kpis', [
    ['7-day activation rate', rate(totals.activatedEligible, totals.eligible)],
    ['Activated in 7 days', totals.activated],
    ['Completed assessment', totals.assessed],
    ['Submitted check-in', totals.checkedIn]
  ]);
  renderMeters('activation-steps', activationSteps(totals), totals.registered);
  const rows = totals.weeks.map(cohort => {
    const row = element('tr');
    row.append(element('td', utcDate.format(new Date(cohort.week))), element('td', number.format(cohort.registered)),
      element('td', number.format(cohort.eligible)), element('td', number.format(cohort.activated)),
      element('td', rate(cohort.activated, cohort.eligible)));
    return row;
  });
  if (!rows.length) {
    const row = element('tr');
    const cell = element('td', 'No registrations in this period.');
    cell.colSpan = 5;
    row.append(cell);
    rows.push(row);
  }
  $('cohort-rows').replaceChildren(...rows);
}

function releases({ totals, roadmap }) {
  renderStats('release-kpis', [
    ['Saved releases', totals.total], ['Released', totals.released],
    ['Targets in next 30 days', totals.upcoming], ['Past target date', totals.pastDue]
  ]);
  const stages = [
    ['Planning', totals.planning], ['In production', totals.production], ['Scheduled', totals.scheduled],
    ['Released', totals.released], ['Archived', totals.archived]
  ];
  if (totals.other) stages.push(['Other status', totals.other]);
  renderMeters('release-steps', stages, totals.total);
  const tasks = [
    ['To do', roadmap.todo], ['In progress', roadmap.inProgress],
    ['Done', roadmap.done], ['Deferred', roadmap.deferred]
  ];
  renderMeters('roadmap-steps', tasks, tasks.reduce((sum, [,count]) => sum + count, 0));
}

function directory({ artists, totalArtists }) {
  const rows = artists.map(artist => {
    const row = element('tr');
    const name = element('td');
    name.append(element('strong', artist.artist), element('small', artist.email || '—'));
    const setup = element('td');
    setup.append(element('span', status(artist), 'tag'));
    const career = element('td');
    career.append(element('span', [artist.role, artist.stage].filter(Boolean).join(' · ') || '—'));
    if (artist.goal) career.append(element('small', artist.goal));
    row.append(name, setup, career, element('td', formatDate(artist.createdAt)), element('td', formatDate(artist.lastActivity)));
    return row;
  });
  if (!rows.length) {
    const row = element('tr');
    const cell = element('td', 'No artists match these filters.');
    cell.colSpan = 5;
    row.append(cell);
    rows.push(row);
  }
  $('artist-rows').replaceChildren(...rows);
  $('page-count').textContent = totalArtists
    ? ((page - 1) * 25 + 1) + '–' + ((page - 1) * 25 + artists.length) + ' of ' + number.format(totalArtists)
    : '0 artists';
  $('previous').disabled = page === 1;
  $('next').disabled = page * 25 >= totalArtists;
}

async function load() {
  if (!staffReady) return;
  request?.abort();
  const controller = new AbortController();
  request = controller;
  const hash = location.hash.slice(1);
  const view = Object.hasOwn(views, hash) ? hash : 'overview';
  const isDirectory = view === 'artists';
  $('page-title').textContent = views[view].title;
  $('page-description').textContent = views[view].description;
  for (const id of Object.keys(views)) $(id).hidden = id !== 'artists' || !isDirectory;
  $('artist-rows').replaceChildren();
  $('page-count').textContent = '';
  $('previous').disabled = $('next').disabled = true;
  for (const link of $('admin-nav').querySelectorAll('a')) {
    if (link.hash === '#' + view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  $('report-status').textContent = 'Loading report…';
  $('refresh-report').disabled = true;
  try {
    const params = new URLSearchParams({ days: $('period').value, page: isDirectory ? page : 1,
      q: isDirectory ? search : '', view });
    const result = await api('staff-dashboard', { params, signal: controller.signal });
    if (controller.signal.aborted) return;
    if (isDirectory) {
      const lastPage = Math.max(1, Math.ceil(result.totalArtists / 25));
      if (page > lastPage) { page = lastPage; return load(); }
      directory(result);
    } else {
      ({ overview, activation, releases })[view](result);
      $(view).hidden = false;
    }
    $('report-status').textContent = isDirectory ? '' : 'Based on artists who joined during the selected period.';
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error.status === 401 || error.status === 403) {
      showGate(error.message);
      signInLink();
      return;
    }
    $('report-status').textContent = error.message;
  } finally {
    if (!controller.signal.aborted) $('refresh-report').disabled = false;
  }
}

window.addEventListener('hashchange', () => {
  page = 1;
  if (staffReady) {
    load();
    $('page-title').focus({preventScroll:true});
    window.scrollTo(0, 0);
  }
});
$('refresh-report').addEventListener('click', load);
$('period').addEventListener('change', () => { page = 1; load(); });
$('search-form').addEventListener('submit', event => {
  event.preventDefault();
  search = $('search').value.trim();
  page = 1;
  load();
});
$('previous').addEventListener('click', () => { page--; load(); });
$('next').addEventListener('click', () => { page++; load(); });
$('signout').addEventListener('click', async () => {
  request?.abort();
  $('signout').disabled = true;
  showGate('Signing out…');
  try {
    await api('signout', { data: {} });
    location.replace('/signin?next=admin');
  } catch (error) {
    showGate(error.message);
  } finally {
    $('signout').disabled = false;
  }
});
boot();
