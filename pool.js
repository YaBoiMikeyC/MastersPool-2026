// netlify/functions/pool.js
// Single serverless function that handles all pool API operations.
// Supabase credentials live only here (server-side) — never exposed to the browser.

const https = require('https');

const SUPABASE_URL    = process.env.SUPABASE_URL;
const SUPABASE_ANON   = process.env.SUPABASE_ANON_KEY;
const ADMIN_PASSWORD  = process.env.ADMIN_PASSWORD || 'masters2026';

// ── tiny Supabase REST helper ─────────────────────────────────────────────────
function supa(method, path, body) {
  return new Promise((resolve, reject) => {
    const url  = new URL(`${SUPABASE_URL}/rest/v1/${path}`);
    const data = body ? JSON.stringify(body) : null;
    const opts = {
      hostname: url.hostname,
      path:     url.pathname + url.search,
      method,
      headers: {
        'apikey':        SUPABASE_ANON,
        'Authorization': `Bearer ${SUPABASE_ANON}`,
        'Content-Type':  'application/json',
        'Prefer':        method === 'POST' ? 'return=representation' : 'return=minimal',
      },
    };
    if (data) opts.headers['Content-Length'] = Buffer.byteLength(data);
    const req = https.request(opts, res => {
      let raw = '';
      res.on('data', c => raw += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : null }); }
        catch { resolve({ status: res.statusCode, body: raw }); }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// ── CORS headers ──────────────────────────────────────────────────────────────
const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-admin-token',
};

function ok(body, status = 200) {
  return { statusCode: status, headers: { ...CORS, 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}
function err(msg, status = 400) {
  return { statusCode: status, headers: { ...CORS, 'Content-Type': 'application/json' }, body: JSON.stringify({ error: msg }) };
}

// ── main handler ─────────────────────────────────────────────────────────────
exports.handler = async (event) => {
  // Preflight
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: CORS, body: '' };

  const action = event.queryStringParameters?.action || '';
  const body   = event.body ? JSON.parse(event.body) : {};
  const isAdmin = (event.headers['x-admin-token'] || body.adminToken) === ADMIN_PASSWORD;

  // ── GET /api/pool?action=load ────────────────────────────────────────────
  if (event.httpMethod === 'GET' && action === 'load') {
    const [entRes, scRes] = await Promise.all([
      supa('GET', 'entries?select=*&order=created_at.asc'),
      supa('GET', 'scores?select=*'),
    ]);
    if (entRes.status > 299) return err('Failed to load entries', 500);
    return ok({ entries: entRes.body || [], scores: scRes.body || [] });
  }

  // ── POST /api/pool?action=enter ──────────────────────────────────────────
  if (event.httpMethod === 'POST' && action === 'enter') {
    const { name, picks } = body;
    if (!name || !picks || picks.length !== 8) return err('Invalid entry data');

    // Check duplicate name
    const chk = await supa('GET', `entries?name=eq.${encodeURIComponent(name)}&select=id`);
    if (chk.body && chk.body.length > 0) return err('That name is already taken');

    // Check pool not full
    const cnt = await supa('GET', 'entries?select=id');
    if (cnt.body && cnt.body.length >= 30) return err('Pool is full (30/30)');

    const ins = await supa('POST', 'entries', { name, picks });
    if (ins.status > 299) return err('Failed to save entry', 500);
    return ok({ success: true, entry: ins.body?.[0] });
  }

  // ── POST /api/pool?action=score  (admin only) ────────────────────────────
  if (event.httpMethod === 'POST' && action === 'score') {
    if (!isAdmin) return err('Unauthorized', 401);
    const { golfer, r1, r2, r3, r4, mc } = body;
    if (!golfer) return err('Missing golfer name');

    // Upsert into scores table (insert or update by golfer name)
    const upsert = await supa('POST', 'scores', { golfer, r1, r2, r3, r4, mc });
    if (upsert.status > 299) {
      // Try PATCH if insert fails (row exists)
      const patch = await supa('PATCH', `scores?golfer=eq.${encodeURIComponent(golfer)}`,
        { r1, r2, r3, r4, mc });
      if (patch.status > 299) return err('Failed to save score', 500);
    }
    return ok({ success: true });
  }

  // ── POST /api/pool?action=upsert_score (admin, bulk-friendly) ────────────
  if (event.httpMethod === 'POST' && action === 'upsert_score') {
    if (!isAdmin) return err('Unauthorized', 401);
    const { golfer, field, value } = body;
    if (!golfer || !field) return err('Missing fields');

    // Check if row exists
    const chk = await supa('GET', `scores?golfer=eq.${encodeURIComponent(golfer)}&select=golfer`);
    const update = { [field]: value };
    if (chk.body && chk.body.length > 0) {
      await supa('PATCH', `scores?golfer=eq.${encodeURIComponent(golfer)}`, update);
    } else {
      await supa('POST', 'scores', { golfer, r1: null, r2: null, r3: null, r4: null, mc: false, ...update });
    }
    return ok({ success: true });
  }

  // ── DELETE /api/pool?action=delete_entry  (admin only) ───────────────────
  if (event.httpMethod === 'POST' && action === 'delete_entry') {
    if (!isAdmin) return err('Unauthorized', 401);
    const { id } = body;
    if (!id) return err('Missing entry id');
    const del = await supa('DELETE', `entries?id=eq.${id}`);  // RLS handles this
    if (del.status > 299) return err('Failed to delete entry', 500);
    return ok({ success: true });
  }

  // ── POST /api/pool?action=verify_admin ───────────────────────────────────
  if (event.httpMethod === 'POST' && action === 'verify_admin') {
    return ok({ valid: isAdmin });
  }

  return err('Unknown action', 404);
};
