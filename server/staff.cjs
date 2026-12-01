'use strict';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function handleStaff({ action, api, base, body, fetchImpl, key, query, reject, send, session, setSession }) {
  const { token, user } = await session();
  async function rpc(name, params = {}) {
    let response;
    try {
      response = await fetchImpl(base + '/rest/v1/rpc/' + name, {
        method: 'POST',
        headers: { apikey: key, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(12000)
      });
    } catch {
      reject(503, 'The staff service is temporarily unavailable.');
    }
    if (response.status === 403) reject(403, 'Staff access is required.');
    if (response.status === 404 && name === 'admin_artist_record') reject(404, 'Artist record not found.');
    if (response.status === 409 && name === 'admin_save_promotion') reject(409, 'This draft was updated elsewhere. Reload campaigns and reopen the draft.');
    if (response.status === 409 && ['admin_set_review_state', 'admin_publish_review'].includes(name)) reject(409, 'This review changed. Refresh and try again.');
    if (!response.ok) reject(503, 'The staff service is temporarily unavailable.');
    return response.json();
  }

  const access = await rpc('admin_access');
  if (access?.staff !== true) reject(403, 'This account does not have Uniify staff access.');
  const factors = (Array.isArray(user.factors) ? user.factors : [])
    .filter(factor => factor.factor_type === 'totp' && factor.status === 'verified');
  if (action === 'staff-access') {
    return send(200, {
      mfa: access.mfa === true,
      factors: factors.map(factor => ({ id: factor.id, name: factor.friendly_name || 'Authenticator' }))
    });
  }

  if (action === 'staff-enroll') {
    if (factors.length) reject(400, 'Use your existing authenticator.');
    // Clear abandoned pending enrollments before issuing a replacement key.
    for (const factor of Array.isArray(user.factors) ? user.factors : []) {
      if (factor.factor_type === 'totp' && factor.status === 'unverified' && factor.friendly_name === 'Uniify Staff' && uuid.test(factor.id)) {
        await api('factors/' + factor.id, {}, token, 'DELETE');
      }
    }
    const factor = await api('factors', { factor_type: 'totp', friendly_name: 'Uniify Staff' }, token);
    if (!factor.id || !factor.totp?.secret) reject(503, 'Could not set up an authenticator.');
    return send(200, { id: factor.id, secret: factor.totp.secret });
  }

  if (action === 'staff-verify') {
    if (typeof body.factor !== 'string' || !uuid.test(body.factor) ||
        typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) reject(400, 'Enter a six-digit authenticator code.');
    const available = Array.isArray(user.factors) ? user.factors : [];
    if (!available.some(factor => factor.id === body.factor && factor.factor_type === 'totp' &&
      (factor.status === 'verified' || !factors.length))) reject(400, 'Select an authenticator for this account.');
    const path = 'factors/' + body.factor;
    const challenge = await api(path + '/challenge', {}, token);
    if (!challenge.id) reject(503, 'Could not start authenticator verification.');
    const verified = await api(path + '/verify', { challenge_id: challenge.id, code: body.code }, token);
    if (!verified.access_token || !verified.refresh_token) reject(503, 'Could not verify this session.');
    setSession(verified);
    return send(200, { ok: true });
  }

  if (access.mfa !== true) reject(403, 'Verify your authenticator to continue.');
  if (action === 'staff-reviews') {
    const filter = query.get('filter') ?? 'new';
    const page = Number(query.get('page') ?? 1);
    if (!['all', 'new', 'reviewed', 'published'].includes(filter) || !Number.isInteger(page) || page < 1 || page > 66667) {
      reject(400, 'Invalid reviews filter.');
    }
    return send(200, await rpc('admin_reviews', { review_filter: filter, page_offset: (page - 1) * 15 }));
  }
  if (action === 'staff-update-review' || action === 'staff-publish-review') {
    const publication = action === 'staff-publish-review';
    const { id, submittedAt, reviewed, published } = body;
    if (typeof id !== 'string' || !uuid.test(id) || typeof (publication ? published : reviewed) !== 'boolean' ||
        typeof submittedAt !== 'string' || submittedAt.length > 40 || Number.isNaN(Date.parse(submittedAt))) {
      reject(400, 'Invalid review update.');
    }
    return send(200, await rpc(publication ? 'admin_publish_review' : 'admin_set_review_state', {
      artist_id: id, expected_submission: submittedAt,
      ...(publication ? { make_public: published } : { mark_reviewed: reviewed })
    }));
  }
  if (action === 'staff-artist') {
    const id = query.get('id');
    if (!uuid.test(id || '')) reject(400, 'Invalid artist record.');
    return send(200, await rpc('admin_artist_record', { artist_id: id }));
  }
  if (action === 'staff-promotions') {
    const page = Number(query.get('page') ?? 1);
    const archived = query.get('archived') ?? 'false';
    if (!Number.isInteger(page) || page < 1 || page > 83334 || !['true', 'false'].includes(archived)) {
      reject(400, 'Invalid campaign filters.');
    }
    return send(200, await rpc('admin_promotions', { show_archived: archived === 'true', page_offset: (page - 1) * 12 }));
  }
  if (action === 'staff-save-promotion') {
    const { id, revision, title, subject, audience, message, archived } = body;
    const validText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;
    if ((id !== null && (typeof id !== 'string' || !uuid.test(id))) || !Number.isInteger(revision) ||
        revision > 2147483646 || (id === null ? revision !== 0 : revision < 1) ||
        !validText(title, 120) || !validText(subject, 150) || /[\r\n]/.test(subject) || !validText(message, 8000) ||
        !['All opted-in artists', 'New artists', 'Active artists', 'Release planners'].includes(audience) ||
        typeof archived !== 'boolean' || (id === null && archived)) reject(400, 'Invalid campaign draft.');
    return send(200, await rpc('admin_save_promotion', {
      draft_id: id, expected_revision: revision, campaign: { title, subject, audience, message, archived }
    }));
  }
  const days = Number(query.get('days') ?? 30);
  const page = Number(query.get('page') ?? 1);
  const search = (query.get('q') || '').trim();
  const view = query.get('view') || 'overview';
  if (![0, 7, 30, 90].includes(days) || !Number.isInteger(page) || page < 1 || page > 40001 ||
      search.length > 120 || !['overview', 'artists', 'activation', 'releases'].includes(view)) reject(400, 'Invalid dashboard filters.');
  if (view === 'activation' || view === 'releases') {
    return send(200, await rpc('admin_workspace_report', { report: view, days }));
  }
  return send(200, await rpc('admin_snapshot', {
    days, page_offset: (page - 1) * 25, search, include_overview: view === 'overview'
  }));
}

module.exports = { handleStaff };
