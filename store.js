'use strict';
/**
 * Where the demo data is kept between restarts. Zero dependencies (Node's own fs, http, https, zlib).
 *
 *   fileStore(file)                    one JSON file, written atomically (CORE_DATA_FILE)
 *   tursoStore({ url, token })         one row in a Turso / libSQL database, over HTTP (CORE_TURSO_URL)
 *
 * Both have the same shape, used by server.js:
 *   store.kind      'file' | 'turso'
 *   store.setting   the setting that selected it (for error messages)
 *   store.label     what to call it in the log
 *   await store.check()          prove it is usable (creates what it needs); throws with a readable message
 *   await store.load()           the saved snapshot text, or null if nothing has been saved yet
 *   await store.save(text, meta) replace the saved snapshot; meta = { format, asOf, customers }
 *
 * Turso is spoken to with the Hrana-over-HTTP protocol (POST <url>/v2/pipeline, Bearer token). The whole state is one
 * gzip-compressed, base64-encoded text value in a single row, so each save is one statement and therefore atomic.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const zlib = require('zlib');

// ---------------------------------------------------------------------------------------------------------------
// File
// ---------------------------------------------------------------------------------------------------------------
function fileStore(file) {
  return {
    kind: 'file',
    setting: 'CORE_DATA_FILE',
    label: file,
    async check() {
      const dir = path.dirname(file);
      try { fs.mkdirSync(dir, { recursive: true }); fs.accessSync(dir, fs.constants.W_OK); } catch (e) {
        throw new Error('CORE_DATA_FILE: the folder ' + dir + ' is not writable (' + e.code + '). On Render, is the persistent disk attached and mounted there?');
      }
    },
    async load() {
      try { return fs.readFileSync(file, 'utf8'); } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw new Error('CORE_DATA_FILE: cannot read ' + file + ' (' + e.code + ')');
      }
    },
    async save(text) {
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, file);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Turso (libSQL) over HTTP
// ---------------------------------------------------------------------------------------------------------------
const TABLE = 'core_state';
const CREATE_SQL = 'CREATE TABLE IF NOT EXISTS ' + TABLE + ' (id INTEGER PRIMARY KEY CHECK (id = 1), format INTEGER NOT NULL, as_of TEXT NOT NULL, customers INTEGER NOT NULL, saved_at TEXT NOT NULL, doc TEXT NOT NULL)';
const SAVE_SQL = 'INSERT INTO ' + TABLE + ' (id, format, as_of, customers, saved_at, doc) VALUES (1, ?, ?, ?, ?, ?) ' +
  'ON CONFLICT(id) DO UPDATE SET format = excluded.format, as_of = excluded.as_of, customers = excluded.customers, saved_at = excluded.saved_at, doc = excluded.doc';
const LOAD_SQL = 'SELECT doc FROM ' + TABLE + ' WHERE id = 1';
const PREFIX = 'gz1:';                       // marks gzip + base64; a value without it is read as plain JSON text

const encodeDoc = (text) => PREFIX + zlib.gzipSync(Buffer.from(text, 'utf8')).toString('base64');
function decodeDoc(value) {
  if (!value.startsWith(PREFIX)) return value;
  return zlib.gunzipSync(Buffer.from(value.slice(PREFIX.length), 'base64')).toString('utf8');
}

const arg = (v) => (v === null || v === undefined ? { type: 'null' }
  : typeof v === 'number' ? { type: 'integer', value: String(v) } : { type: 'text', value: String(v) });

// One HTTP POST. Resolves { status, text }; rejects on connection problems and timeouts.
function post(endpoint, token, bodyText, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(endpoint);
    const lib = u.protocol === 'https:' ? https : http;
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyText) };
    if (token) headers.Authorization = 'Bearer ' + token;
    const req = lib.request({ method: 'POST', hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('no answer within ' + Math.round(timeoutMs / 1000) + ' seconds')));
    req.on('error', reject);
    req.end(bodyText);
  });
}

function tursoStore(opts) {
  const base = String(opts.url).replace(/\/+$/, '');
  const endpoint = base + '/v2/pipeline';
  const token = opts.token || '';
  const timeoutMs = opts.timeoutMs || 15000;
  const attempts = opts.attempts || 3;
  const host = new URL(base).host;
  const fail = (msg) => new Error('CORE_TURSO_URL: ' + msg);

  // Run statements in order on one connection. Retries connection problems, timeouts and HTTP 429/5xx; never 4xx or SQL errors.
  async function execute(stmts) {
    const body = JSON.stringify({ requests: stmts.map((s) => ({ type: 'execute', stmt: { sql: s.sql, args: (s.args || []).map(arg) } })).concat([{ type: 'close' }]) });
    let lastErr;
    for (let i = 1; i <= attempts; i++) {
      let res;
      try { res = await post(endpoint, token, body, timeoutMs); } catch (e) {
        lastErr = fail('cannot reach ' + host + ' (' + e.message + ')');
        if (i < attempts) { await new Promise((r) => setTimeout(r, 400 * i)); continue; }
        throw lastErr;
      }
      if (res.status === 401 || res.status === 403) throw fail('the database rejected the auth token (HTTP ' + res.status + '). Create a new one with: turso db tokens create <database-name>');
      if (res.status === 429 || res.status >= 500) {
        lastErr = fail(host + ' answered HTTP ' + res.status + ' ' + res.text.slice(0, 120));
        if (i < attempts) { await new Promise((r) => setTimeout(r, 400 * i)); continue; }
        throw lastErr;
      }
      if (res.status !== 200) throw fail(host + ' answered HTTP ' + res.status + ' ' + res.text.slice(0, 200) + ' (is the URL the database URL, e.g. libsql://name-org.turso.io?)');
      let json;
      try { json = JSON.parse(res.text); } catch (e) { throw fail('the answer from ' + host + ' is not JSON; is this a Turso / libSQL database URL?'); }
      const results = Array.isArray(json.results) ? json.results : null;
      if (!results || results.length < stmts.length) throw fail('unexpected answer from ' + host + ' (no results array)');
      const out = [];
      for (let k = 0; k < stmts.length; k++) {
        const r = results[k];
        if (r.type === 'error') throw fail('SQL error: ' + ((r.error && r.error.message) || 'unknown'));
        if (r.type !== 'ok' || !r.response || !r.response.result) throw fail('unexpected result shape from ' + host);
        out.push(r.response.result);
      }
      return out;
    }
    throw lastErr;
  }

  return {
    kind: 'turso',
    setting: 'CORE_TURSO_URL',
    label: 'Turso database ' + host,
    async check() { await execute([{ sql: CREATE_SQL }]); },
    async load() {
      const [res] = await execute([{ sql: LOAD_SQL }]);
      if (!res.rows || res.rows.length === 0) return null;
      const cell = res.rows[0][0];
      if (!cell || cell.type !== 'text') throw fail('the saved row has no text value; it was not changed');
      try { return decodeDoc(cell.value); } catch (e) { throw fail('the saved data cannot be decoded (' + e.message + '); it was not changed. Delete the row (DELETE FROM ' + TABLE + ') to start again.'); }
    },
    async save(text, meta) {
      await execute([{ sql: SAVE_SQL, args: [meta.format, meta.asOf, meta.customers, new Date().toISOString(), encodeDoc(text)] }]);
    },
  };
}

module.exports = { fileStore, tursoStore, encodeDoc, decodeDoc, TABLE, CREATE_SQL, SAVE_SQL, LOAD_SQL };
