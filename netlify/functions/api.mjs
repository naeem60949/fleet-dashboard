// Netlify Function: a small API that stores the shared equipment list in Netlify Blobs.
//
//   GET  /api/meta   -> {v, list, count}      small, polled by every open dashboard
//   GET  /api/data   -> {v, list, rows}       the current shared list
//   POST /api/login  -> {ok:true}             checks the editor password
//   POST /api/data   -> {ok, v, count}        saves a new list (editor password required)
//
// Needs one environment variable: EDITOR_PASSWORD (the password that unlocks Import Excel).

import { getStore } from '@netlify/blobs';

export const config = { path: '/api/*' };

const HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: HEADERS });

const MAX_BODY_BYTES = 15 * 1024 * 1024;
const MAX_ROWS = 100000;
const ROW_LENGTH = 25;

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

// Compares two strings without leaking where they differ.
async function sameSecret(a, b) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function isEditor(request) {
  const header = request.headers.get('authorization') || '';
  const given = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const secret = Netlify.env.get('EDITOR_PASSWORD');
  if (!secret || !given) return false;
  const ok = await sameSecret(given, String(secret).trim());
  if (!ok) await new Promise((resolve) => setTimeout(resolve, 700)); // slows down guessing
  return ok;
}

function validList(body) {
  if (!body || typeof body !== 'object') return 'Body must be a JSON object.';
  if (typeof body.list !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.list)) return 'list must be a date like 2026-12-06.';
  if (!Array.isArray(body.rows) || body.rows.length < 1 || body.rows.length > MAX_ROWS) return 'rows must be a non-empty array.';
  for (const row of body.rows) {
    if (!Array.isArray(row) || row.length < ROW_LENGTH) return 'Each row must be an array of ' + ROW_LENGTH + ' values.';
    if (typeof row[0] !== 'number' || typeof row[6] !== 'string') return 'Row code must be a number and status a string.';
  }
  if (body.bd !== undefined) {
    if (!Array.isArray(body.bd) || body.bd.length > 50000) return 'bd must be an array.';
    for (const row of body.bd) {
      if (!Array.isArray(row) || row.length < 16 || typeof row[1] !== 'number') return 'Each breakdown row must be an array of 16 values.';
    }
  }
  if (body.rent !== undefined) {
    if (!Array.isArray(body.rent) || body.rent.length > 100000) return 'rent must be an array.';
    for (const row of body.rent) {
      if (!Array.isArray(row) || row.length < 16 || typeof row[4] !== 'number') return 'Each rent row must be an array of 16 values.';
    }
  }
  return '';
}


export default async (request) => {
  const store = getStore({ name: 'dashboard', consistency: 'strong' });
  const path = new URL(request.url).pathname;
  const method = request.method;

  if (path === '/api/meta' && method === 'GET') {
    return json((await store.get('meta', { type: 'json' })) || {});
  }
  if (path === '/api/data' && method === 'GET') {
    const text = await store.get('data', { type: 'text' });
    return text ? new Response(text, { headers: HEADERS }) : json({});
  }
  if ((path === '/api/login' || path === '/api/data') && method === 'POST' && !Netlify.env.get('EDITOR_PASSWORD')) {
    return json({ error: 'EDITOR_PASSWORD is not set.' }, 503);
  }
  if (path === '/api/login' && method === 'POST') {
    return (await isEditor(request)) ? json({ ok: true }) : json({ error: 'Wrong password.' }, 401);
  }
  if (path === '/api/data' && method === 'POST') {
    if (!(await isEditor(request))) return json({ error: 'Wrong password.' }, 401);
    const length = Number(request.headers.get('content-length') || 0);
    if (length > MAX_BODY_BYTES) return json({ error: 'The file is too large.' }, 413);
    let body;
    try { body = await request.json(); } catch (e) { return json({ error: 'The body is not valid JSON.' }, 400); }
    const problem = validList(body);
    if (problem) return json({ error: problem }, 400);
    const v = String(Date.now());
    await store.set('data', JSON.stringify({ v, list: body.list, rows: body.rows, bd: body.bd || [], rent: body.rent || [] }));
    await store.set('meta', JSON.stringify({ v, list: body.list, count: body.rows.length, bdCount: (body.bd || []).length, rentCount: (body.rent || []).length, updated: new Date().toISOString() }));
    return json({ ok: true, v, count: body.rows.length });
  }
  return json({ error: 'Not found.' }, 404);
};
