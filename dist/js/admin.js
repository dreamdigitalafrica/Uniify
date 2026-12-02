'use strict';

const $ = id => document.getElementById(id);
const number = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const utcDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const weekDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const views = {
  overview: { title: 'Overview', description: 'See who’s joining and how artists are using Uniify.' },
  artists: { title: 'Artist directory', description: 'Find artists and review their setup and recent activity.' },
  activation: { title: 'Activation', description: 'Follow artists from sign-up to their first meaningful action.' },
  releases: { title: 'Releases', description: 'Track release plans and roadmap progress across artist workspaces.' },
  'artist-record': { title: 'Artist record', description: '' },
  reviews: { title: 'Artist reviews', description: 'Read feedback submitted from the Uniify landing page.' },
  promotions: { title: 'Email promotions', description: 'Draft and preview promotional emails for your artist community.' }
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
  document.body.classList.remove('staff-ready', 'menu-open');
  for (const id of ['admin-sidebar', 'sidebar-toggle', 'quick-search']) $(id).hidden = true;
  $('gate-brand').hidden = false;
  activeDraft = null;
  $('campaign-form').reset();
  $('campaign-form').hidden = true;
  $('campaign-empty').hidden = false;
  $('campaign-heading').textContent = 'Email draft';
  $('campaign-status').textContent = '';
  if ($('campaign-preview').open) $('campaign-preview').close();
  for (const id of ['preview-subject', 'preview-message', 'promotion-count', 'review-admin-status', 'review-count']) $(id).textContent = '';
  for (const id of ['artist-content', 'promotion-list', 'overview-kpis', 'registration-trend', 'reviews-kpis', 'reviews-list']) $(id).replaceChildren();
  $('gate').hidden = false;
  $('gate-status').textContent = message;
  for (const id of ['recent', 'funnel-steps', 'artist-rows', 'activation-kpis', 'activation-steps', 'cohort-rows', 'release-kpis', 'release-steps', 'roadmap-steps']) $(id).replaceChildren();
  for (const id of ['activation-rate', 'page-count', 'report-status']) $(id).textContent = '';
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
      document.body.classList.add('staff-ready');
      for (const id of ['admin-sidebar', 'sidebar-toggle', 'quick-search']) $(id).hidden = false;
      $('gate-brand').hidden = true;
      syncSidebar();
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
  const parsed = new Date(value);
  if (!value || Number.isNaN(parsed.valueOf())) return '—';
  return (/^\d{4}-\d{2}-\d{2}$/.test(value) ? utcDate : date).format(parsed);
}

function overview({ totals, artists }) {
  renderStats('overview-kpis', [
    ['Artist registrations', totals.registered, 'users'], ['Onboarded artists', totals.onboarded, 'check-circle'],
    ['Active in 7 days', totals.active7, 'activity'], ['Career assessments', totals.assessed, 'grid']
  ]);
  const weeks = totals.registrationWeeks || [];
  const highest = Math.max(1, ...weeks.map(week => week.count));
  $('registration-trend').replaceChildren(...weeks.map(week => {
    const item = element('li');
    const when = formatDate(week.week);
    const count = element('strong', number.format(week.count));
    const bar = element('span', undefined, 'trend-bar');
    bar.style.setProperty('--height', week.count / highest * 100 + '%');
    bar.setAttribute('aria-hidden', 'true');
    const label = element('time', weekDate.format(new Date(week.week)));
    label.dateTime = week.week;
    label.setAttribute('aria-label', 'Week of ' + when);
    item.append(count, bar, label);
    return item;
  }));
  if (!weeks.length) $('registration-trend').append(element('li', 'No registrations in this period.', 'meta'));
  $('recent').replaceChildren(...artists.slice(0, 6).map(artist => {
    const row = element('li');
    const details = element('div');
    details.append(artistLink(artist), element('p', status(artist), 'meta'));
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
  $(id).replaceChildren(...values.map(([label, value, icon]) => {
    const card = element('div');
    if (icon) {
      const ns = 'http://www.w3.org/2000/svg';
      const glyph = document.createElementNS(ns, 'svg');
      glyph.setAttribute('aria-hidden', 'true');
      const use = document.createElementNS(ns, 'use');
      use.setAttribute('href', '/images/admin-icons.svg#' + icon);
      glyph.append(use);
      card.append(glyph);
    }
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
    name.append(artistLink(artist), element('small', artist.email || '—'));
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
  const artistId = hash.match(/^artists\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i)?.[1];
  const view = artistId ? 'artist-record' : Object.hasOwn(views, hash) && hash !== 'artist-record' ? hash : 'overview';
  const isPromotion = view === 'promotions';
  const isReviews = view === 'reviews';
  if (isReviews) {
    $('reviews-list').replaceChildren();
    $('review-count').textContent = '';
    $('reviews-previous').disabled = $('reviews-next').disabled = true;
  } else {
    $('review-admin-status').textContent = '';
  }
  const activeTab = artistId ? 'artists' : view;
  $('period').closest('label').hidden = Boolean(artistId || isPromotion || isReviews);
  $('artist-content').replaceChildren();
  const isDirectory = view === 'artists';
  $('page-title').textContent = views[view].title;
  $('page-description').textContent = views[view].description;
  for (const id of Object.keys(views)) $(id).hidden = id !== view || (!isDirectory && !isPromotion && !isReviews);
  $('artist-rows').replaceChildren();
  $('page-count').textContent = '';
  $('previous').disabled = $('next').disabled = true;
  for (const link of $('admin-nav').querySelectorAll('a')) {
    if (link.hash === '#' + activeTab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  $('report-status').textContent = 'Loading…';
  $('refresh-report').disabled = true;
  try {
    const params = new URLSearchParams({ days: $('period').value, page: isDirectory ? page : 1,
      q: isDirectory ? search : '', view });
    const action = artistId ? 'staff-artist' : isPromotion ? 'staff-promotions' : isReviews ? 'staff-reviews' : 'staff-dashboard';
    const filters = artistId ? new URLSearchParams({ id: artistId }) : isPromotion
      ? new URLSearchParams({ archived: archiveFilter, page: promotionPage }) : isReviews
        ? new URLSearchParams({ filter: $('review-filter').value, page: reviewPage }) : params;
    const result = await api(action, { params: filters, signal: controller.signal });
    if (controller.signal.aborted) return;
    if (isDirectory) {
      const lastPage = Math.max(1, Math.ceil(result.totalArtists / 25));
      if (page > lastPage) { page = lastPage; return load(); }
      directory(result);
    } else if (artistId) {
      artistRecord(result);
      $(view).hidden = false;
    } else if (isReviews) {
      const lastPage = Math.max(1, Math.ceil(result.matching / 15));
      if (reviewPage > lastPage) { reviewPage = lastPage; return load(); }
      renderReviews(result);
    } else if (isPromotion) {
      const lastPage = Math.max(1, Math.ceil(result.total / 12));
      if (promotionPage > lastPage) { promotionPage = lastPage; return load(); }
      renderPromotions(result);
    } else {
      ({ overview, activation, releases })[view](result);
      $(view).hidden = false;
    }
    $('report-status').textContent = isDirectory || artistId || isPromotion || isReviews ? '' : 'Based on artists who joined during the selected period.';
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
  if (!location.hash.startsWith('#artists')) page = 1;
  document.body.classList.remove('menu-open');
  syncSidebar();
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
function artistLink(artist) {
  if (!artist.id) return element('strong', artist.artist);
  const link = element('a', artist.artist, 'artist-link');
  link.href = '#artists/' + artist.id;
  return link;
}

function recordCard(title, content, note) {
  const card = element('section', undefined, 'report-card');
  card.append(element('h2', title));
  if (note) card.append(element('p', note, 'meta'));
  card.append(content);
  return card;
}

function recordTable(labels, rows, empty, caption) {
  if (!rows.length) return element('p', empty, 'meta record-empty');
  const box = element('div', undefined, 'table-box compact-table');
  box.tabIndex = 0;
  box.setAttribute('role', 'region');
  box.setAttribute('aria-label', caption);
  const table = element('table');
  const header = table.createTHead().insertRow();
  for (const label of labels) {
    const cell = element('th', label);
    cell.scope = 'col';
    header.append(cell);
  }
  const body = table.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) row.append(element('td', value ?? '—'));
  }
  box.append(table);
  return box;
}

function artistRecord(record) {
  const { profile, totals } = record;
  $('page-title').textContent = record.name;
  $('page-description').textContent = record.email || 'Email unavailable';
  const stats = element('dl', undefined, 'report-kpis');
  stats.id = 'artist-kpis';
  const grid = element('div', undefined, 'record-grid');
  const info = element('dl', undefined, 'record-fields');
  for (const [label, value] of [
    ['Account', status({ verified: record.verified, onboarded: Boolean(profile.onboardedAt) })],
    ['Joined', formatDate(record.createdAt)], ['Last sign-in', formatDate(record.lastSignIn)],
    ['Workspace updated', formatDate(record.updatedAt)], ['Role', profile.role], ['Career stage', profile.stage],
    ['Current goal', profile.goal], ['Weekly availability', profile.hours]
  ]) {
    const field = element('div');
    field.append(element('dt', label), element('dd', value || '—'));
    info.append(field);
  }
  const bio = element('div', undefined, 'artist-bio');
  bio.append(element('p', profile.bio || 'No biography added.', 'record-bio'));
  const links = element('ul', undefined, 'record-links');
  for (const { label, url } of record.links) {
    let target;
    try { target = new URL(url); } catch { continue; }
    if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password) continue;
    const link = element('a', label || target.hostname);
    link.href = target.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const item = element('li');
    item.append(link);
    links.append(item);
  }
  bio.append(links.children.length ? links : element('p', 'No streaming or social links added.', 'meta'));
  grid.append(recordCard('Account and career', info), recordCard('Biography and links', bio),
    recordCard('Release plans', recordTable(['Release', 'Type', 'Status', 'Target', 'Released'],
      record.releases.map(r => [r.title, r.type, r.status, formatDate(r.target), formatDate(r.delivered)]),
      'No release plans saved.', 'Release plans'), totals.releases > 30 ? 'Latest 30 by target date.' : ''),
    recordCard('Roadmap', recordTable(['Task', 'Status', 'Due'],
      record.tasks.map(t => [t.title, t.status, formatDate(t.due)]), 'No active roadmap tasks.', 'Roadmap tasks'),
      totals.tasks > 30 ? 'Showing up to 30 tasks, earliest due first.' : ''),
    recordCard('Assessment history', recordTable(['Date', 'Score'],
      record.assessments.map(a => [formatDate(a.date), a.score ?? '—']), 'No completed assessments.', 'Latest assessments'),
      'Up to 12 recent assessments.'),
    recordCard('Weekly check-ins', recordTable(['Submitted'],
      record.checkins.map(c => [formatDate(c)]), 'No weekly check-ins recorded.', 'Weekly check-ins'),
      'Up to 12 recent check-ins.'));
  $('artist-content').replaceChildren(stats, grid);
  renderStats(stats.id, [['Release plans', totals.releases], ['Roadmap tasks', totals.tasks],
    ['Completed tasks', totals.completed], ['Weekly check-ins', totals.checkins]]);
}

let activeDraft = null;
let archiveFilter = false;
let promotionPage = 1;
const campaignForm = $('campaign-form');

function openCampaign(draft) {
  activeDraft = draft;
  campaignForm.reset();
  for (const key of ['title', 'audience', 'subject', 'message']) {
    if (draft) campaignForm.elements.namedItem(key).value = draft[key];
  }
  $('campaign-empty').hidden = true;
  $('campaign-status').textContent = '';
  $('campaign-heading').textContent = draft ? 'Edit email draft' : 'New email draft';
  $('archive-campaign').hidden = !draft;
  $('archive-campaign').textContent = draft?.archived ? 'Restore draft' : 'Archive';
  campaignForm.hidden = false;
  campaignForm.elements.namedItem('title').focus();
}

function renderPromotions({ drafts, total }) {
  const rows = drafts.map(draft => {
    const button = element('button', undefined, 'campaign-row');
    button.type = 'button';
    const primary = element('span', undefined, 'campaign-primary');
    primary.append(element('strong', draft.title), element('small', draft.subject));
    button.append(primary, element('span', formatDate(draft.updated_at), 'meta'));
    button.addEventListener('click', () => openCampaign(draft));
    return button;
  });
  $('promotion-list').replaceChildren(...(rows.length ? rows : [element('p', archiveFilter
    ? 'No archived campaigns.' : 'No draft campaigns yet.', 'meta record-empty')]));
  $('promotion-count').textContent = number.format(total) + (total === 1 ? ' campaign' : ' campaigns');
  $('promotion-previous').disabled = promotionPage === 1;
  $('promotion-next').disabled = promotionPage * 12 >= total;
}

async function saveCampaign(archived) {
  if (!campaignForm.reportValidity()) return;
  const draft = activeDraft;
  const fields = Object.fromEntries(new FormData(campaignForm));
  const controls = [...campaignForm.elements];
  controls.forEach(control => { control.disabled = true; });
  $('new-promotion').disabled = true;
  $('promotion-list').inert = true;
  $('campaign-status').textContent = 'Saving…';
  try {
    const saved = await api('staff-save-promotion', { data: {
      ...fields, archived, id: draft?.id ?? null, revision: draft?.revision ?? 0
    } });
    if (!staffReady) return;
    if (archiveFilter !== saved.archived) {
      campaignForm.hidden = true;
      campaignForm.reset();
      activeDraft = null;
      $('campaign-empty').hidden = false;
      $('campaign-heading').textContent = 'Email draft';
    } else {
      activeDraft = saved;
      $('campaign-heading').textContent = 'Edit email draft';
      $('archive-campaign').hidden = false;
      $('archive-campaign').textContent = saved.archived ? 'Restore draft' : 'Archive';
    }
    $('campaign-status').textContent = draft && draft.archived !== saved.archived
      ? saved.archived ? 'Campaign archived.' : 'Campaign restored.' : 'Draft saved.';
    if (location.hash === '#promotions') await load();
  } catch (error) {
    if (!staffReady) return;
    if (error.status === 401 || error.status === 403) {
      showGate(error.message);
      signInLink();
      return;
    }
    $('campaign-status').textContent = error.message;
  } finally {
    controls.forEach(control => { control.disabled = false; });
    $('new-promotion').disabled = false;
    $('promotion-list').inert = false;
  }
}

$('new-promotion').addEventListener('click', () => openCampaign(null));
$('preview-campaign').addEventListener('click', () => {
  const fields = new FormData(campaignForm);
  $('preview-subject').textContent = fields.get('subject').trim() || '(No subject)';
  $('preview-message').textContent = fields.get('message').trim() || 'No message yet.';
  $('campaign-preview').showModal();
});
campaignForm.addEventListener('submit', event => { event.preventDefault(); saveCampaign(activeDraft?.archived ?? false); });
$('archive-campaign').addEventListener('click', () => { if (activeDraft) saveCampaign(!activeDraft.archived); });
for (const button of document.querySelectorAll('[data-archive-filter]')) {
  button.addEventListener('click', () => {
    archiveFilter = button.dataset.archiveFilter === 'true';
    promotionPage = 1;
    for (const filter of document.querySelectorAll('[data-archive-filter]')) filter.setAttribute('aria-pressed', String(filter === button));
    load();
  });
}
$('promotion-previous').addEventListener('click', () => { promotionPage--; load(); });
$('promotion-next').addEventListener('click', () => { promotionPage++; load(); });

const compactViewport = window.matchMedia('(max-width: 760px)');
function syncSidebar() {
  const expanded = compactViewport.matches ? document.body.classList.contains('menu-open')
    : !document.body.classList.contains('sidebar-collapsed');
  $('sidebar-toggle').setAttribute('aria-expanded', String(expanded));
}
compactViewport.addEventListener('change', () => { document.body.classList.remove('menu-open'); syncSidebar(); });
$('sidebar-toggle').addEventListener('click', () => {
  document.body.classList.toggle(compactViewport.matches ? 'menu-open' : 'sidebar-collapsed');
  syncSidebar();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && document.body.classList.contains('menu-open')) {
    document.body.classList.remove('menu-open');
    syncSidebar();
    $('sidebar-toggle').focus();
  }
});
$('dashboard').addEventListener('click', () => { document.body.classList.remove('menu-open'); syncSidebar(); });
$('quick-search').addEventListener('submit', event => {
  event.preventDefault();
  search = $('quick-search').querySelector('input').value.trim();
  $('search').value = search;
  page = 1;
  if (location.hash === '#artists') load();
  else location.hash = 'artists';
});

function setAdminTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const dark = theme === 'dark';
  const label = 'Switch to ' + (dark ? 'light' : 'dark') + ' theme';
  $('admin-theme').setAttribute('aria-label', label);
  $('admin-theme').title = label;
  $('admin-theme').querySelector('use').setAttribute('href', '/images/admin-icons.svg#' + (dark ? 'sun' : 'moon'));
}
try { setAdminTheme(localStorage.getItem('uniify-admin-theme') === 'dark' ? 'dark' : 'light'); } catch { setAdminTheme('light'); }
$('admin-theme').addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  setAdminTheme(theme);
  try { localStorage.setItem('uniify-admin-theme', theme); } catch { /* Theme still applies for this visit. */ }
});
let reviewPage = 1;
let reviewSaving = false;

function renderReviews({ reviews, total, pending, published, average, matching }) {
  renderStats('reviews-kpis', [
    ['Total reviews', total], ['New reviews', pending], ['Published', published], ['Average rating', average === null ? '—' : average + ' / 5']
  ]);
  const cards = reviews.map(review => {
    const card = element('article', undefined, 'review-entry');
    const head = element('div', undefined, 'review-entry-head');
    const identity = element('div');
    identity.append(artistLink({ id: review.id, artist: review.artist }),
      element('p', formatDate(review.submittedAt) + ' · ' + review.rating + ' / 5 stars', 'meta'));
    identity.append(element('p', review.published ? 'Published' : review.allowPublication ? 'Publication allowed' : 'Private feedback', 'meta'));
    if (review.allowPublication) {
      identity.append(element('p', 'Homepage credit · ' + (review.publicName || 'Uniify artist'), 'meta'));
    }
    const actions = element('div', undefined, 'review-entry-actions');
    if (review.allowPublication || review.published) {
      const publish = element('button', review.published ? 'Unpublish' : 'Accept and publish', 'button');
      publish.type = 'button';
      publish.addEventListener('click', () => updateReview(review, true));
      actions.append(publish);
    }
    if (!review.published) {
      const button = element('button', review.reviewed ? 'Reopen' : 'Mark reviewed', 'button secondary');
      button.type = 'button';
      button.addEventListener('click', () => updateReview(review, false));
      actions.append(button);
    }
    head.append(identity, actions);
    card.append(head, element('p', review.message, 'review-message'));
    return card;
  });
  $('reviews-list').replaceChildren(...(cards.length ? cards : [element('p', 'No reviews in this view.', 'meta')]));
  $('review-count').textContent = number.format(matching) + (matching === 1 ? ' review' : ' reviews');
  $('reviews-previous').disabled = reviewPage === 1;
  $('reviews-next').disabled = reviewPage * 15 >= matching;
}

async function updateReview(review, publication) {
  if (reviewSaving) return;
  reviewSaving = true;
  $('reviews-list').inert = true;
  $('review-admin-status').textContent = 'Updating review…';
  try {
    await api(publication ? 'staff-publish-review' : 'staff-update-review', { data: {
      id: review.id, submittedAt: review.submittedAt,
      ...(publication ? { published: !review.published } : { reviewed: !review.reviewed })
    } });
    if (!staffReady || location.hash !== '#reviews') return;
    $('review-admin-status').textContent = publication
      ? review.published ? 'Review removed from the homepage.' : 'Review published on the homepage.'
      : review.reviewed ? 'Review reopened.' : 'Marked as reviewed.';
    await load();
  } catch (error) {
    if (!staffReady) return;
    if (error.status === 401 || error.status === 403) {
      showGate(error.message);
      signInLink();
    } else if (location.hash === '#reviews') {
      $('review-admin-status').textContent = error.message;
    }
  } finally {
    reviewSaving = false;
    $('reviews-list').inert = false;
  }
}

$('review-filter').addEventListener('change', () => { reviewPage = 1; $('review-admin-status').textContent = ''; load(); });
$('reviews-previous').addEventListener('click', () => { reviewPage--; load(); });
$('reviews-next').addEventListener('click', () => { reviewPage++; load(); });
boot();
