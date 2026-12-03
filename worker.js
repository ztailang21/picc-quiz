const DOMAIN = 'picc.268910.xyz';
const STATIC_ORIGIN = 'https://ztailang21.github.io/picc-quiz';
const KEY_PATTERN = /^[a-zA-Z0-9_-]{3,48}$/;
const MAX_PAYLOAD = 512 * 1024;
const apiHeaders = {
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};
const staticTypes = {
  '/index.html': 'text/html', '/styles.css': 'text/css', '/app.js': 'text/javascript',
  '/data/questions.js': 'text/javascript', '/data/questions.json': 'application/json'
};

// Keep this merge identical in app.js and worker.js so file:// can stay buildless.
function mergeStates(left, right) {
  const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
  const latest = (a, b, timeA, timeB, attemptsA = 0, attemptsB = 0) => {
    const order = count(timeA) - count(timeB) || count(attemptsA) - count(attemptsB);
    if (order) return order > 0 ? a : b;
    return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
  };
  const items = Object.create(null);
  for (const [id, value] of [...Object.entries(object(left.items)), ...Object.entries(object(right.items))]) {
    const item = object(value);
    if (!Object.hasOwn(items, id)) {
      items[id] = item;
      continue;
    }
    const fields = ({ favorite, note, favoriteUpdatedAt, noteUpdatedAt, ...progress }) => progress;
    const a = items[id];
    const progress = latest(fields(a), fields(item), a.updatedAt ?? a.lastSeen,
      item.updatedAt ?? item.lastSeen, a.attempts, item.attempts);
    const favoriteTime = record => count(record.favoriteUpdatedAt ?? (record.favorite ? record.lastSeen || 1 : 0));
    const noteTime = record => count(record.noteUpdatedAt ?? (record.note ? record.lastSeen || 1 : 0));
    items[id] = {
      ...progress,
      favorite: latest(a.favorite ?? false, item.favorite ?? false, favoriteTime(a), favoriteTime(item)),
      favoriteUpdatedAt: Math.max(favoriteTime(a), favoriteTime(item)),
      note: latest(a.note ?? '', item.note ?? '', noteTime(a), noteTime(item)),
      noteUpdatedAt: Math.max(noteTime(a), noteTime(item))
    };
  }
  const daily = Object.create(null);
  for (const source of [left.days, left.daily, right.days, right.daily]) {
    for (const [day, total] of Object.entries(object(source))) {
      daily[day] = Math.max(daily[day] ?? 0, count(total));
    }
  }
  const mockTime = entry => count(entry.updatedAt ?? entry.timestamp ?? entry.finishedAt ?? entry.createdAt);
  const mocks = new Map();
  for (const list of [left.mockHistory, left.mocks, right.mockHistory, right.mocks]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const time = mockTime(entry);
      const id = entry.id != null ? `id:${entry.id}` : `time:${time}`;
      const prior = mocks.get(id);
      if (!prior || latest(prior, entry, mockTime(prior), time) === entry) mocks.set(id, entry);
    }
  }
  const mockHistory = [...mocks.keys()].sort((a, b) => mockTime(mocks.get(b)) - mockTime(mocks.get(a))
    || (a < b ? -1 : a > b ? 1 : 0)).slice(0, 20).map(id => mocks.get(id));
  const prefsUpdatedAt = Math.max(count(left.prefsUpdatedAt), count(right.prefsUpdatedAt));
  const prefs = left.prefs == null || right.prefs == null ? left.prefs ?? right.prefs
    : latest(left.prefs, right.prefs, left.prefsUpdatedAt, right.prefsUpdatedAt);
  return {
    ...left, ...right, items, daily, step: Math.max(count(left.step), count(right.step)), prefsUpdatedAt,
    ...(prefs != null && { prefs }),
    ...((left.days || right.days) && { days: daily }),
    ...((left.mockHistory || right.mockHistory || left.mocks || right.mocks) && { mockHistory }),
    ...((left.mocks || right.mocks) && { mocks: mockHistory })
  };
}

const json = (body, status = 200) => Response.json(body, { status, headers: apiHeaders });
const fail = (error, status) => json({ ok: false, error }, status);
const tableSQL = `CREATE TABLE IF NOT EXISTS sync_rooms (
  sync_key TEXT PRIMARY KEY, payload TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL
)`;

async function readRoom(db, key) {
  const select = () => db.prepare('SELECT payload, revision, updated_at FROM sync_rooms WHERE sync_key = ?')
    .bind(key).first();
  let row;
  try {
    row = await select();
  } catch (error) {
    if (!/no such table: (?:main\.)?sync_rooms\b/i.test(error.message)) throw error;
    await db.prepare(tableSQL).run();
    row = await select();
  }
  if (!row) return { revision: 0, updatedAt: 0, state: null, replaceRevision: 0 };
  const payload = JSON.parse(row.payload);
  const data = payload.format === 'picc-sync-room' ? payload : { state: payload, replaceRevision: 0 };
  return { ...data, revision: row.revision, updatedAt: row.updated_at };
}

function snapshot(syncKey, room, unchanged) {
  const { revision, updatedAt, state, replaceRevision } = room;
  const meta = { syncKey, revision, updatedAt, ...(replaceRevision && { replaceRevision }) };
  return unchanged ? { ok: true, unchanged: true, ...meta }
    : { ok: true, exists: revision > 0, ...meta, state };
}

async function readBody(request) {
  if (Number(request.headers.get('Content-Length')) > MAX_PAYLOAD) return { tooLarge: true };
  if (!request.body) return {};
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_PAYLOAD) {
      await reader.cancel();
      return { tooLarge: true };
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    return { body: JSON.parse(text + decoder.decode()) };
  } catch {
    return {};
  }
}

async function writeRoom(db, key, incoming, force, baseRevision, replaceId) {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const old = await readRoom(db, key);
    const { exists, ...current } = snapshot(key, old, false);
    if (force && replaceId && replaceId === old.replaceId) return json(current);
    if (!force && Number.isSafeInteger(baseRevision) && baseRevision < old.replaceRevision) {
      return json({ ...current, ok: false, error: 'Progress was replaced' }, 409);
    }
    const state = force ? incoming : mergeStates(old.state ?? {}, incoming);
    const revision = old.revision + 1;
    const updatedAt = Date.now();
    const replaceRevision = force ? revision : old.replaceRevision;
    const payload = JSON.stringify({
      format: 'picc-sync-room', state, replaceRevision, replaceId: force ? replaceId : old.replaceId
    });
    if (new TextEncoder().encode(JSON.stringify(state)).byteLength > MAX_PAYLOAD) {
      return fail('Merged progress exceeds 512 KB', 413);
    }
    // Change the row only if no other request has written since our read.
    const write = old.revision
      ? db.prepare('UPDATE sync_rooms SET payload = ?, revision = ?, updated_at = ? WHERE sync_key = ? AND revision = ?')
        .bind(payload, revision, updatedAt, key, old.revision)
      : db.prepare('INSERT INTO sync_rooms (payload, revision, updated_at, sync_key) VALUES (?, ?, ?, ?) ON CONFLICT(sync_key) DO NOTHING')
        .bind(payload, revision, updatedAt, key);
    if ((await write.run()).meta.changes === 1) {
      return json({ ok: true, syncKey: key, revision, updatedAt, state, ...(replaceRevision && { replaceRevision }) });
    }
  }
  return fail('Sync room is busy. Retry shortly.', 503);
}

async function proxyStatic(request, env, url) {
  const path = url.pathname === '/' ? '/index.html' : url.pathname;
  const isFigPng = /^\/assets\/fig\/[a-zA-Z0-9_-]+\.png$/.test(path);
  if (!Object.hasOwn(staticTypes, path) && !isFigPng) return new Response('Not found', { status: 404 });
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const origin = (env.STATIC_ORIGIN || STATIC_ORIGIN).replace(/\/+$/, '');
  const response = await fetch(origin + path, { method: request.method });
  const headers = new Headers(response.headers);
  if (response.ok) {
    headers.set('Content-Type', isFigPng ? 'image/png' : `${staticTypes[path]}; charset=utf-8`);
  }
  headers.set('Cache-Control', isFigPng ? 'public, max-age=86400' : 'no-cache, must-revalidate');
  return new Response(response.body, { status: response.status, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      try {
        return await proxyStatic(request, env, url);
      } catch {
        return new Response('Static origin unavailable', { status: 502 });
      }
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: apiHeaders });
    if (url.pathname === '/api/health' && request.method === 'GET') {
      return json({ ok: true, service: 'picc-quiz-worker', domain: DOMAIN, now: Date.now() });
    }
    if (url.pathname !== '/api/sync') return fail('Unknown endpoint', 404);
    const key = url.searchParams.get('key') ?? '';
    if (!KEY_PATTERN.test(key)) return fail('Invalid sync key', 400);
    try {
      if (request.method === 'GET') {
        const since = url.searchParams.get('since');
        if (since !== null && (!/^\d+$/.test(since) || !Number.isSafeInteger(Number(since)))) {
          return fail('Invalid revision', 400);
        }
        const room = await readRoom(env.DB, key);
        return json(snapshot(key, room, since !== null && room.revision <= Number(since)));
      }
      if (!['PUT', 'POST'].includes(request.method)) return fail('Method not allowed', 405);
      const { body, tooLarge } = await readBody(request);
      if (tooLarge) return fail('Payload exceeds 512 KB', 413);
      if (!body?.state || typeof body.state !== 'object' || Array.isArray(body.state)) {
        return fail('A progress object is required', 400);
      }
      const replaceId = typeof body.replaceId === 'string' && KEY_PATTERN.test(body.replaceId) ? body.replaceId : undefined;
      return await writeRoom(env.DB, key, body.state, body.forceReplace === true, body.baseRevision, replaceId);
    } catch (error) {
      console.error('PICC sync request failed', error);
      return fail('Sync temporarily unavailable', 500);
    }
  }
};
