#!/usr/bin/env node
/**
 * Tests for the Turso (libSQL over HTTP) store and CORE_TURSO_URL. Zero dependencies.   node turso_test.js
 * A small fake of Turso's POST /v2/pipeline endpoint runs inside this process (bearer token check, typed arguments,
 * result shapes as in the Hrana-over-HTTP documentation, failure injection). It proves our side of the protocol; it is
 * not Turso itself. Real server instances use ports 8151-8157; the fake uses 8160. Fails fast if one is taken.
 */
'use strict';

const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { tursoStore, encodeDoc, decodeDoc, CREATE_SQL, SAVE_SQL, LOAD_SQL } = require('./store');

let passes = 0; let failures = 0;
function check(name, cond, extra) {
  if (cond) { passes++; console.log('PASS ' + name); } else { failures++; console.log('FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKEN = 'eyJhbGciOiJFZERTQSJ9.test-token-value.sig';

// ------------------------------------------------------------------------------------------------ the fake
function makeFake() {
  const f = { delayMs: 0, inflight: 0, maxInflight: 0, saves: 0, table: false, row: null, requests: [], failNext: 0, failStatus: 500, authToken: TOKEN, sqlErrorOn: null, server: null };
  const ok = (result) => ({ type: 'ok', response: { type: 'execute', result: Object.assign({ cols: [], rows: [], affected_row_count: 0, last_insert_rowid: null, replication_index: null, rows_read: 0, rows_written: 0, query_duration_ms: 0.1 }, result) } });
  f.server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(typeof obj === 'string' ? obj : JSON.stringify(obj)); };
      const body = Buffer.concat(chunks).toString('utf8');
      f.requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      if (req.method !== 'POST' || req.url !== '/v2/pipeline') return send(404, { error: 'not found' });
      if (f.authToken && req.headers.authorization !== 'Bearer ' + f.authToken) return send(401, { error: 'Unauthorized: `The JWT is invalid`' });
      if (f.failNext > 0) { f.failNext--; return send(f.failStatus, 'temporarily unavailable'); }
      let j; try { j = JSON.parse(body); } catch (e) { return send(400, { error: 'bad json' }); }
      f.inflight++; f.maxInflight = Math.max(f.maxInflight, f.inflight);
      const results = [];
      for (const r of j.requests) {
        if (r.type === 'close') { results.push({ type: 'ok', response: { type: 'close' } }); continue; }
        if (r.type !== 'execute') { results.push({ type: 'error', error: { message: 'unsupported request type ' + r.type } }); continue; }
        const { sql, args = [] } = r.stmt;
        for (const a of args) if (!['text', 'integer', 'null', 'float', 'blob'].includes(a.type) || (a.type === 'integer' && typeof a.value !== 'string')) results.push({ type: 'error', error: { message: 'bad arg' } });
        if (f.sqlErrorOn && sql.startsWith(f.sqlErrorOn)) { results.push({ type: 'error', error: { message: 'SQLite error: disk I/O error', code: 'SQLITE_IOERR' } }); continue; }
        if (sql === CREATE_SQL) { f.table = true; results.push(ok({})); }
        else if (sql === LOAD_SQL) {
          if (!f.table) results.push({ type: 'error', error: { message: 'SQLite error: no such table: core_state' } });
          else results.push(ok(f.row ? { cols: [{ name: 'doc', decltype: 'TEXT' }], rows: [[{ type: 'text', value: f.row.doc }]] } : { cols: [{ name: 'doc', decltype: 'TEXT' }], rows: [] }));
        } else if (sql === SAVE_SQL) {
          if (!f.table) results.push({ type: 'error', error: { message: 'SQLite error: no such table: core_state' } });
          else { f.saves++; f.row = { format: Number(args[0].value), as_of: args[1].value, customers: Number(args[2].value), saved_at: args[3].value, doc: args[4].value }; results.push(ok({ affected_row_count: 1, rows_written: 1 })); }
        } else results.push({ type: 'error', error: { message: 'unexpected statement: ' + sql.slice(0, 60) } });
      }
      setTimeout(() => { f.inflight--; send(200, { baton: null, base_url: null, results }); }, f.delayMs);
    });
  });
  return f;
}
const listen = (f, port) => new Promise((resolve) => f.server.listen(port, '127.0.0.1', resolve));
const portFree = (port) => new Promise((resolve) => { const s = net.createServer(); s.once('error', () => resolve(false)); s.once('listening', () => s.close(() => resolve(true))); s.listen(port, '127.0.0.1'); });

// ------------------------------------------------------------------------------------------------ server processes
const auth = (u, p) => 'Basic ' + Buffer.from(u + ':' + p).toString('base64');
const TELLER = auth('fusion_svc', 'Fusion-Demo-2026');
const ADMIN = auth('demo_admin', 'Admin-Demo-2026');
function request(port, method, p, authz, obj) {
  return new Promise((resolve, reject) => {
    const body = obj === undefined ? undefined : JSON.stringify(obj);
    const headers = { Authorization: authz };
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(body); }
    const req = http.request({ method, hostname: '127.0.0.1', port, path: p, headers }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json, text }); });
    });
    req.on('error', reject); if (body !== undefined) req.write(body); req.end();
  });
}
async function start(port, env) {
  if (!(await portFree(port))) { console.log('FAIL port ' + port + ' is already in use (stale test server?). Stop it and rerun.'); process.exit(1); }
  const proc = spawn(process.execPath, [path.join(__dirname, 'server.js'), String(port)], {
    env: Object.assign({}, process.env, { CORE_ENV_FILE: 'none', CORE_SEED_CUSTOMERS: '5' }, env), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  proc.stdout.on('data', (d) => { out += d; }); proc.stderr.on('data', (d) => { out += d; });
  const exited = new Promise((r) => proc.on('exit', (code) => r(code)));
  const h = { port, logs: () => out, exited, stop: async (sig) => { proc.kill(sig || 'SIGTERM'); await exited; } };
  for (let i = 0; i < 80; i++) {
    const code = await Promise.race([exited, sleep(100).then(() => undefined)]);
    if (code !== undefined) { h.startupExit = code; return h; }
    try { if ((await request(port, 'GET', '/health', ADMIN)).status === 200) return h; } catch (e) { /* not up yet */ }
  }
  proc.kill(); throw new Error('server on port ' + port + ' did not start: ' + out);
}
const CHK = '1000123456'; const SAV = '1000123457';
const bal = async (port) => (await request(port, 'GET', '/api/v1/accounts/' + CHK + '/balance', TELLER)).json;
const transfer = (port, cents) => request(port, 'POST', '/api/v1/transfers', TELLER, { FromAcct: CHK, ToAcct: SAV, AmtCents: cents, Memo: 'turso test' });
const savedState = (f) => JSON.parse(decodeDoc(f.row.doc));
const today = () => { const d = new Date(); const p = (v) => String(v).padStart(2, '0'); return String(d.getFullYear()) + p(d.getMonth() + 1) + p(d.getDate()); };

async function main() {
  if (!(await portFree(8160))) { console.log('FAIL port 8160 is already in use. Stop it and rerun.'); process.exit(1); }
  const fake = makeFake();
  await listen(fake, 8160);
  const URL_ = 'http://127.0.0.1:8160';
  const running = [];
  const env = { CORE_TURSO_URL: URL_, CORE_TURSO_AUTH_TOKEN: TOKEN };
  try {
    // ============================================================ store.js against the fake
    {
      const s = tursoStore({ url: URL_, token: TOKEN, attempts: 3, timeoutMs: 2000 });
      check('store: label names the host, not the token', /Turso database 127\.0\.0\.1:8160/.test(s.label) && !s.label.includes(TOKEN));
      await s.check();
      check('store: check() creates the table with one request to /v2/pipeline using the bearer token', fake.table && fake.requests.length === 1 && fake.requests[0].url === '/v2/pipeline' && fake.requests[0].auth === 'Bearer ' + TOKEN, fake.requests[0]);
      const req0 = JSON.parse(fake.requests[0].body);
      check('store: the request is an execute followed by a close (protocol shape)', req0.requests.length === 2 && req0.requests[0].type === 'execute' && req0.requests[1].type === 'close');
      check('store: load() on an empty table gives null', (await s.load()) === null);
      const text = JSON.stringify({ hello: 'wörld', n: [1, 2, 3] });
      await s.save(text, { format: 1, asOf: '20261208', customers: 5 });
      const sent = JSON.parse(fake.requests[fake.requests.length - 1].body).requests[0].stmt.args;
      check('store: save() sends typed arguments (integers as strings, text as text)', sent[0].type === 'integer' && sent[0].value === '1' && sent[1].type === 'text' && sent[2].type === 'integer' && sent[2].value === '5' && sent[4].type === 'text', sent.map((a) => a.type));
      check('store: the saved value carries the gz1: marker and the as-of date and customer count as columns', fake.row.doc.startsWith('gz1:') && fake.row.as_of === '20261208' && fake.row.customers === 5);
      check('store: repetitive data is compressed (2 MB of text becomes under 20 KB)', encodeDoc('x'.repeat(2e6)).length < 20000);
      check('store: load() returns exactly what was saved (unicode included)', (await s.load()) === text);
      check('store: a plain JSON text value (edited by hand) is read as is', decodeDoc('{"a":1}') === '{"a":1}');
      check('store: encode/decode round trip for a large value', decodeDoc(encodeDoc('x'.repeat(2e6))) === 'x'.repeat(2e6));
      fake.row.doc = 'gz1:not-valid-base64-gzip!!';
      let msg = ''; try { await s.load(); } catch (e) { msg = e.message; }
      check('store: undecodable saved data is reported and not touched', /cannot be decoded/.test(msg) && /not changed/.test(msg) && fake.row.doc === 'gz1:not-valid-base64-gzip!!', msg);
      fake.row = null;

      const bad = tursoStore({ url: URL_, token: 'wrong-token-value', attempts: 3, timeoutMs: 2000 });
      const n0 = fake.requests.length; msg = '';
      try { await bad.check(); } catch (e) { msg = e.message; }
      check('store: a rejected token gives a clear message, is tried once (no retry on 401) and the token is not echoed', /rejected the auth token/.test(msg) && /turso db tokens create/.test(msg) && fake.requests.length === n0 + 1 && !msg.includes('wrong-token-value'), msg);

      fake.failNext = 2; fake.failStatus = 503; const n1 = fake.requests.length;
      await s.check();
      check('store: HTTP 503 twice then success is retried and succeeds', fake.requests.length === n1 + 3);
      fake.failNext = 5; msg = '';
      try { await s.check(); } catch (e) { msg = e.message; }
      check('store: persistent HTTP 503 gives up after 3 attempts with a clear message', /HTTP 503/.test(msg), msg);
      fake.failNext = 0;
      fake.sqlErrorOn = 'INSERT'; msg = '';
      try { await s.save('{}', { format: 1, asOf: '20261208', customers: 1 }); } catch (e) { msg = e.message; }
      check('store: an SQL error is reported with the database message', /SQL error: SQLite error: disk I\/O error/.test(msg), msg);
      fake.sqlErrorOn = null;

      const dead = tursoStore({ url: 'http://127.0.0.1:8159', token: TOKEN, attempts: 2, timeoutMs: 500 }); msg = '';
      try { await dead.check(); } catch (e) { msg = e.message; }
      check('store: an unreachable host gives a clear message', /cannot reach 127\.0\.0\.1:8159/.test(msg), msg);
      fake.table = false; fake.row = null; fake.requests.length = 0;
    }

    // ============================================================ the server with CORE_TURSO_URL
    let balAfter; let confirm;
    {
      const a = await start(8151, env); running.push(a);
      check('first start creates the table and the row from the seed', fake.table && fake.row && /created Turso database .* from the seed \(5 customers/.test(a.logs()), a.logs().slice(-250));
      const st0 = savedState(fake);
      check('the stored value holds format, as-of date and the whole state', st0.format === 1 && st0.asOf === '20261208' && Object.keys(st0.state.customers).length === 5 && fake.row.as_of === '20261208' && fake.row.customers === 5);
      check('the auth token never appears in the log', !a.logs().includes(TOKEN));
      const n = fake.requests.length;
      await request(8151, 'GET', '/api/v1/customers/C1001', TELLER);
      await transfer(8151, 99999999);
      await sleep(700);
      check('requests that change nothing do not write to the database', fake.requests.length === n);
      const t = await transfer(8151, 15000);
      confirm = t.json && t.json.ConfirmNum;
      balAfter = await bal(8151);
      await sleep(700);
      const st1 = savedState(fake);
      check('a transfer is written to the database within a moment', t.status === 200 && st1.state.confirmCounter === 1 && st1.state.accounts[CHK].CurrBalCents === 254312 - 15000, { status: t.status, cc: st1.state.confirmCounter });
      await a.stop();
    }
    {
      const b = await start(8152, env); running.push(b);
      check('restart loads the row instead of reseeding', /loaded Turso database .* \(5 customers/.test(b.logs()), b.logs().slice(-250));
      check('balance survives the restart', JSON.stringify(await bal(8152)) === JSON.stringify(balAfter));
      const t2 = await transfer(8152, 100);
      check('confirmation numbers continue after the restart', t2.json && t2.json.ConfirmNum === 'CNF00000002' && t2.json.ConfirmNum !== confirm, t2.text.slice(0, 160));
      await b.stop();
    }
    {
      const a = await start(8153, env); running.push(a);
      const before = await bal(8153);
      await transfer(8153, 700);
      await a.stop('SIGTERM');
      check('SIGTERM right after a change flushes it to the database', savedState(fake).state.accounts[CHK].CurrBalCents === before.CurrBalCents - 700, { db: savedState(fake).state.accounts[CHK].CurrBalCents, before: before.CurrBalCents });
    }

    // ============================================================ reset, size, roll-forward
    {
      const a = await start(8154, Object.assign({}, env, { CORE_SEED_CUSTOMERS: '8' })); running.push(a);
      const c = (await request(8154, 'GET', '/api/v1/customers?MaxRows=500', TELLER)).json;
      check('the database wins over CORE_SEED_CUSTOMERS until a reset', Number(c.TotalCount) === 5 && /applied at the next reset/.test(a.logs()), c.TotalCount);
      await request(8154, 'POST', '/admin/reset', ADMIN);
      await sleep(700);
      const st = savedState(fake);
      check('reset reseeds with the new size and overwrites the row', Object.keys(st.state.customers).length === 8 && st.state.confirmCounter === 0 && st.state.accounts[CHK].CurrBalCents === 254312 && fake.row.customers === 8);
      await a.stop();
    }
    {
      fake.row = null;
      const a = await start(8155, Object.assign({}, env, { CORE_SEED_ASOF: 'fixed' })); running.push(a);
      await a.stop();
      const t = today();
      const shift = Math.round((Date.UTC(+t.slice(0, 4), +t.slice(4, 6) - 1, +t.slice(6, 8)) - Date.UTC(2026, 11, 8)) / 86400000);
      const b = await start(8156, Object.assign({}, env, { CORE_SEED_ASOF: 'today', CORE_ROLL_ON_START: 'true' })); running.push(b);
      const asOf = savedState(fake).asOf;
      if (shift > 0) check('CORE_ROLL_ON_START=true rolls the stored data forward and saves the new as-of date', /rolled forward/.test(b.logs()) && asOf === t, { asOf, t, logs: b.logs().slice(-200) });
      else check('CORE_ROLL_ON_START with a clock not after 2026-12-08 changes nothing', asOf === '20261208');
      check('rolled-forward balances are unchanged', (await bal(8156)).CurrBalCents === 254312);
      await b.stop();
      // ---- default: a restart leaves the dates alone; the API refreshes them on demand and the database follows
      {
        fake.row = null;
        const f1 = await start(8151, Object.assign({}, env, { CORE_SEED_ASOF: 'fixed' })); running.push(f1); await f1.stop();
        const asOfBefore = savedState(fake).asOf;
        const g = await start(8152, Object.assign({}, env, { CORE_SEED_ASOF: 'today' })); running.push(g);   // CORE_ROLL_ON_START not set
        const st = (await request(8152, 'GET', '/admin/status', ADMIN)).json;
        check('default: restarting on a later day leaves the stored dates alone (as-of date unchanged in the database)', savedState(fake).asOf === asOfBefore && fake.row.as_of === '20261208' && !/rolled forward/.test(g.logs()), { asOf: savedState(fake).asOf });
        check('status reports persistence=turso and how many days behind', st.persistence === 'turso' && st.asOf === '20261208' && st.daysBehind === Math.max(0, shift) && st.rollOnStart === false, st);
        if (shift > 0) {
          const r = await request(8152, 'POST', '/admin/refresh-dates', ADMIN);
          check('POST /admin/refresh-dates moves the dates to today', r.status === 200 && r.json.status === 'refreshed' && r.json.daysMoved === shift && r.json.asOf === t, r.json);
          for (let i = 0; i < 40 && fake.row.as_of !== t; i++) await sleep(150);
          check('the refreshed as-of date is written to the Turso row', fake.row.as_of === t && savedState(fake).asOf === t, fake.row.as_of);
          check('balances are unchanged by the refresh', (await bal(8152)).CurrBalCents === 254312);
        }
        await g.stop();
      }
    }

    // ============================================================ slow database, burst of changes
    {
      const a = await start(8157, env); running.push(a);
      fake.delayMs = 400; fake.maxInflight = 0; fake.saves = 0;
      for (let i = 0; i < 25; i++) { await transfer(8157, 100); await sleep(30); }
      const balNow = await bal(8157);
      for (let i = 0; i < 60 && savedState(fake).state.accounts[CHK].CurrBalCents !== balNow.CurrBalCents; i++) await sleep(250);
      fake.delayMs = 0;
      check('burst of 25 changes against a slow database: the final state is what ends up stored', savedState(fake).state.accounts[CHK].CurrBalCents === balNow.CurrBalCents && savedState(fake).state.confirmCounter >= 25, { db: savedState(fake).state.accounts[CHK].CurrBalCents, now: balNow.CurrBalCents });
      check('burst: never more than one save in flight at a time', fake.maxInflight === 1, fake.maxInflight);
      check('burst: changes are coalesced (far fewer saves than changes)', fake.saves > 0 && fake.saves <= 8, fake.saves);
      await a.stop();
    }

    // ============================================================ outage while running
    {
      const a = await start(8157, env); running.push(a);
      fake.failNext = 999; fake.failStatus = 503;
      await transfer(8157, 1234);
      const balNow = await bal(8157);
      check('the server keeps answering while the database is down', balNow && balNow.RespCode === '00');
      await sleep(2500);
      check('the failure is logged once, with the reason and the retry notice', (a.logs().match(/could not save the data to Turso database/g) || []).length === 1 && /will retry every 5 seconds/.test(a.logs()), a.logs().slice(-300));
      fake.failNext = 0;
      for (let i = 0; i < 80 && savedState(fake).state.accounts[CHK].CurrBalCents !== balNow.CurrBalCents; i++) await sleep(250);
      check('when the database is back the pending change is saved by the retry', savedState(fake).state.accounts[CHK].CurrBalCents === balNow.CurrBalCents && /saving works again/.test(a.logs()), a.logs().slice(-200));
      await a.stop();
    }

    // ============================================================ fail fast at start-up
    {
      const x = await start(8151, Object.assign({}, env, { CORE_TURSO_AUTH_TOKEN: 'a-different-token-123' })); running.push(x);
      check('a wrong token stops the start-up (exit code 2), says why, and does not print the token', x.startupExit === 2 && /rejected the auth token/.test(x.logs()) && !x.logs().includes('a-different-token-123') && !x.logs().includes(TOKEN), { exit: x.startupExit, logs: x.logs().slice(-200) });
      const y = await start(8152, Object.assign({}, env, { CORE_TURSO_URL: 'http://127.0.0.1:8159' })); running.push(y);
      check('an unreachable database stops the start-up (exit code 2)', y.startupExit === 2 && /cannot reach/.test(y.logs()), { exit: y.startupExit, logs: y.logs().slice(-200) });
      fake.row = null; fake.sqlErrorOn = 'INSERT';
      const q = await start(8157, env); running.push(q);
      check('a database that accepts reads but refuses writes stops the start-up (exit code 2) instead of running unsaved', q.startupExit === 2 && /cannot write to Turso database/.test(q.logs()) && /disk I\/O error/.test(q.logs()), { exit: q.startupExit, logs: q.logs().slice(-200) });
      fake.sqlErrorOn = null;
      const seedRow = await start(8151, env); running.push(seedRow); await seedRow.stop();
      const keep = fake.row.doc;
      fake.row.doc = 'gz1:' + zlib.gzipSync(Buffer.from('{ not json')).toString('base64');
      const bad = fake.row.doc;
      const z = await start(8153, env); running.push(z);
      check('corrupt saved data stops the start-up (exit code 2) and the row is left as it was', z.startupExit === 2 && /not valid JSON/.test(z.logs()) && /not overwritten/.test(z.logs()) && fake.row.doc === bad, { exit: z.startupExit, logs: z.logs().slice(-200) });
      fake.row.doc = 'gz1:' + zlib.gzipSync(Buffer.from(JSON.stringify({ format: 42, state: {} }))).toString('base64');
      const w = await start(8154, env); running.push(w);
      check('a row of another format stops the start-up (exit code 2)', w.startupExit === 2 && /not a data file of this version/.test(w.logs()), { exit: w.startupExit });
      fake.row.doc = keep;
      const v = await start(8155, Object.assign({}, env, { CORE_DATA_FILE: '/tmp/x.json' })); running.push(v);
      check('setting both CORE_DATA_FILE and CORE_TURSO_URL is a configuration error (exit code 2)', v.startupExit === 2 && /choose one place/.test(v.logs()), v.logs().slice(-200));
      const u = await start(8156, { CORE_TURSO_URL: 'libsql://mydb-org.turso.io' }); running.push(u);
      check('CORE_TURSO_URL without a token is a configuration error (exit code 2)', u.startupExit === 2 && /CORE_TURSO_AUTH_TOKEN is not/.test(u.logs()), u.logs().slice(-200));
    }
  } finally {
    for (const r of running) { try { await r.stop('SIGKILL'); } catch (e) { /* gone */ } }
    fake.server.close();
  }
  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
