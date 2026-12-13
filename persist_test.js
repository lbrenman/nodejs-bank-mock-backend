#!/usr/bin/env node
/**
 * Tests for persistence (CORE_DATA_FILE) and fresh dates (CORE_SEED_ASOF). Zero dependencies.   node persist_test.js
 * Starts its own server instances on ports 8144-8149 and fails fast if one is taken.
 */
'use strict';

const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const auth = (u, p) => 'Basic ' + Buffer.from(u + ':' + p).toString('base64');
const TELLER = auth('fusion_svc', 'Fusion-Demo-2026');
const ADMIN = auth('demo_admin', 'Admin-Demo-2026');

let passes = 0;
let failures = 0;
function check(name, cond, extra) {
  if (cond) { passes++; console.log('PASS ' + name); } else { failures++; console.log('FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function request(port, method, p, authz, obj) {
  return new Promise((resolve, reject) => {
    const body = obj === undefined ? undefined : JSON.stringify(obj);
    const headers = { Authorization: authz };
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(body); }
    const req = http.request({ method, hostname: '127.0.0.1', port, path: p, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json, text }); });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function rawPost(port, p, authz, text) {
  return new Promise((resolve, reject) => {
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) };
    if (authz) headers.Authorization = authz;
    const req = http.request({ method: 'POST', hostname: '127.0.0.1', port, path: p, headers }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const t = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(t); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json, text: t }); });
    });
    req.on('error', reject); req.end(text);
  });
}
const READER = auth('readonly_svc', 'Readonly-Demo-2026');
const addDays = (s, n) => { const d = new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)) + n * 86400000); return d.toISOString().slice(0, 10).replace(/-/g, ''); };

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '127.0.0.1');
  });
}

// Start a server; resolves { port, stop(signal), logs(), exited } once /health answers, or rejects if it exits first.
async function start(port, env) {
  if (!(await portFree(port))) { console.log('FAIL port ' + port + ' is already in use (stale test server?). Stop it and rerun.'); process.exit(1); }
  const proc = spawn(process.execPath, [path.join(__dirname, 'server.js'), String(port)], {
    env: Object.assign({}, process.env, { CORE_ENV_FILE: 'none', CORE_SEED_CUSTOMERS: '5' }, env), stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout.on('data', (d) => { out += d; });
  proc.stderr.on('data', (d) => { out += d; });
  const exited = new Promise((r) => proc.on('exit', (code) => r(code)));
  const handle = { port, logs: () => out, exited, stop: async (sig) => { proc.kill(sig || 'SIGTERM'); await exited; } };
  for (let i = 0; i < 60; i++) {
    const code = await Promise.race([exited, sleep(100).then(() => undefined)]);
    if (code !== undefined) { handle.startupExit = code; return handle; }
    try { const r = await request(port, 'GET', '/health', ADMIN); if (r.status === 200) return handle; } catch (e) { /* not up yet */ }
  }
  proc.kill();
  throw new Error('server on port ' + port + ' did not start: ' + out);
}

const today = () => { const d = new Date(); const p = (v) => String(v).padStart(2, '0'); return String(d.getFullYear()) + p(d.getMonth() + 1) + p(d.getDate()); };
const daysBetween = (a, b) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(4, 6) - 1, +b.slice(6, 8)) - Date.UTC(+a.slice(0, 4), +a.slice(4, 6) - 1, +a.slice(6, 8))) / 86400000);
const CHK = '1000123456';
const SAV = '1000123457';
const bal = async (port, acct) => (await request(port, 'GET', '/api/v1/accounts/' + acct + '/balance', TELLER)).json;
const txns = async (port, acct, n) => (await request(port, 'GET', '/api/v1/accounts/' + acct + '/transactions?MaxRows=' + (n || 100), TELLER)).json;
const newestDate = (j) => { const rows = [].concat(j.Transactions || []); return rows.map((t) => t.PostDate).sort().pop(); };
const transfer = (port, cents, memo) => request(port, 'POST', '/api/v1/transfers', TELLER, { FromAcct: CHK, ToAcct: SAV, AmtCents: cents, Memo: memo || 'persist test' });

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'corepersist-'));
  const file = path.join(tmp, 'data', 'state.json');          // the folder does not exist yet: it must be created
  const running = [];
  try {
    // ---------------------------------------------------------------- 1. off by default: nothing written, restart reseeds
    {
      const a = await start(8144, {}); running.push(a);
      const before = (await bal(8144, CHK));
      await transfer(8144, 1000);
      const after = (await bal(8144, CHK));
      check('without CORE_DATA_FILE a transfer changes the balance', JSON.stringify(before) !== JSON.stringify(after), { before, after });
      check('without CORE_DATA_FILE the banner says the data is in memory', /Data\s+: in memory/.test(a.logs()), a.logs().slice(-300));
      await a.stop();
      const b = await start(8144, {}); running.push(b);
      check('without CORE_DATA_FILE a restart reseeds (the transfer is gone)', JSON.stringify(await bal(8144, CHK)) === JSON.stringify(before));
      await b.stop();
    }

    // ---------------------------------------------------------------- 2. create, write, restart, read back
    const envP = { CORE_DATA_FILE: file };
    let balAfter; let txnCountAfter; let confirm;
    {
      const a = await start(8145, envP); running.push(a);
      check('first start creates the data file (and its folder) from the seed', fs.existsSync(file) && /created .* from the seed/.test(a.logs()), a.logs().slice(-300));
      const doc0 = JSON.parse(fs.readFileSync(file, 'utf8'));
      check('the file records format, as-of date and the state', doc0.format === 1 && doc0.asOf === '20261208' && Object.keys(doc0.state.customers).length === 5 && doc0.state.txnCounter > 0, Object.keys(doc0));
      const mtime0 = fs.statSync(file).mtimeMs;
      await request(8145, 'GET', '/api/v1/customers/C1001', TELLER);
      await transfer(8145, 99999999);                           // insufficient funds: a POST that changes nothing
      await sleep(600);
      check('requests that change nothing do not rewrite the file', fs.statSync(file).mtimeMs === mtime0);
      const t = await transfer(8145, 15000, 'persist test');
      confirm = t.json && t.json.ConfirmNum;
      check('a transfer succeeds', t.status === 200 && /^CNF/.test(confirm || ''), t.text.slice(0, 200));
      balAfter = await bal(8145, CHK);
      txnCountAfter = (await txns(8145, CHK, 100)).Transactions.length;
      await sleep(600);
      const doc1 = JSON.parse(fs.readFileSync(file, 'utf8'));
      check('the change reaches the file within a moment', doc1.state.confirmCounter === 1 && doc1.state.accounts[CHK].CurrBalCents === 254312 - 15000, { cc: doc1.state.confirmCounter, bal: doc1.state.accounts[CHK].CurrBalCents });
      check('no temporary file is left behind', !fs.existsSync(file + '.tmp'));
      await a.stop();
    }
    {
      const b = await start(8146, envP); running.push(b);
      check('restart loads the file', /loaded .* \(5 customers/.test(b.logs()), b.logs().slice(-300));
      check('balance survives the restart', JSON.stringify(await bal(8146, CHK)) === JSON.stringify(balAfter), { now: await bal(8146, CHK), balAfter });
      check('transaction history survives the restart', (await txns(8146, CHK, 100)).Transactions.length === txnCountAfter);
      const t2 = await transfer(8146, 100);
      check('confirmation numbers continue after the restart (no duplicates)', t2.json && t2.json.ConfirmNum && t2.json.ConfirmNum !== confirm && t2.json.ConfirmNum === 'CNF00000002', t2.text.slice(0, 200));
      await b.stop();
    }

    // ---------------------------------------------------------------- 3. a quick SIGTERM still saves (flush on shutdown)
    {
      const a = await start(8147, envP); running.push(a);
      const before = (await bal(8147, CHK));
      await transfer(8147, 700);                                // stop straight away, well inside the 250 ms debounce
      await a.stop('SIGTERM');
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      check('SIGTERM right after a change still flushes it to the file', doc.state.accounts[CHK].CurrBalCents === before.CurrBalCents - 700, { file: doc.state.accounts[CHK].CurrBalCents, before: before.CurrBalCents });
    }

    // ---------------------------------------------------------------- 4. reset reseeds and overwrites the file
    {
      const a = await start(8148, envP); running.push(a);
      const r = await request(8148, 'POST', '/admin/reset', ADMIN);
      check('POST /admin/reset works with persistence on', r.status === 200, r.text);
      await sleep(600);
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      check('reset overwrites the file with the seed', doc.state.accounts[CHK].CurrBalCents === 254312 && doc.state.confirmCounter === 0, doc.state.accounts[CHK]);
      await a.stop();
    }

    // ---------------------------------------------------------------- 5. the file wins over CORE_SEED_CUSTOMERS until a reset
    {
      const a = await start(8149, Object.assign({}, envP, { CORE_SEED_CUSTOMERS: '8' })); running.push(a);
      const c = (await request(8149, 'GET', '/api/v1/customers?MaxRows=500', TELLER)).json;
      const n = (c.TotalCount !== undefined) ? Number(c.TotalCount) : null;
      check('a different CORE_SEED_CUSTOMERS does not override the saved data', n === 5 && /applied at the next reset/.test(a.logs()), { n, logs: a.logs().slice(-250) });
      await request(8149, 'POST', '/admin/reset', ADMIN);
      const c2 = (await request(8149, 'GET', '/api/v1/customers?MaxRows=500', TELLER)).json;
      check('a reset applies the new size', Number(c2.TotalCount) === 8, c2.TotalCount);
      await a.stop();
    }

    // ---------------------------------------------------------------- 6. fresh dates: roll a saved file forward to today
    {
      fs.rmSync(path.dirname(file), { recursive: true, force: true });
      const a = await start(8144, { CORE_DATA_FILE: file, CORE_SEED_ASOF: 'fixed' }); running.push(a);
      const fixedBal = await bal(8144, CHK);
      const fixedNewest = newestDate(await txns(8144, CHK, 100));
      await a.stop();
      check('fixed mode: newest checking transaction is the built-in 20261205', fixedNewest === '20261205', fixedNewest);
      const b = await start(8145, { CORE_DATA_FILE: file, CORE_SEED_ASOF: 'today', CORE_ROLL_ON_START: 'true' }); running.push(b);
      const t = today();
      const shift = daysBetween('20261208', t);
      const nb = newestDate(await txns(8145, CHK, 100));
      const addDays = (s, n) => { const d = new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)) + n * 86400000); return d.toISOString().slice(0, 10).replace(/-/g, ''); };
      if (shift > 0) {
        check('CORE_ROLL_ON_START=true rolls a saved file forward by the days that passed', nb === addDays(fixedNewest, shift) && /rolled forward/.test(b.logs()), { nb, fixedNewest, shift, logs: b.logs().slice(-250) });
      } else {
        check('CORE_ROLL_ON_START with a clock not after 2026-12-08 changes nothing', nb === fixedNewest, { nb, fixedNewest });
      }
      check('roll-forward leaves balances untouched', JSON.stringify(await bal(8145, CHK)) === JSON.stringify(fixedBal));
      check('roll-forward never creates a future date', nb <= t, { nb, t });
      await b.stop();
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      check('the rolled-forward file records the new as-of date', doc.asOf === (t > '20261208' ? t : '20261208'), doc.asOf);
      const c = await start(8146, { CORE_DATA_FILE: file, CORE_SEED_ASOF: 'today', CORE_ROLL_ON_START: 'true' }); running.push(c);
      check('a second start on the same day rolls nothing', !/rolled forward/.test(c.logs()));
      await c.stop();
    }

    // ---------------------------------------------------------------- 6b. nothing rolls by itself; the API does it on demand
    {
      const t = today();
      const shift = daysBetween('20261208', t);
      fs.rmSync(path.dirname(file), { recursive: true, force: true });
      const a = await start(8144, { CORE_DATA_FILE: file, CORE_SEED_ASOF: 'fixed' }); running.push(a);
      await transfer(8144, 2500);                                   // an edit that a refresh must keep
      const balBefore = await bal(8144, CHK);
      const txBefore = (await txns(8144, CHK, 100)).Transactions.length;
      await a.stop();
      const b = await start(8145, { CORE_DATA_FILE: file, CORE_SEED_ASOF: 'today' }); running.push(b);   // CORE_ROLL_ON_START not set
      const probe = async (port) => ((await txns(port, CHK, 100)).Transactions.find((x) => x.Descr === 'ELECTRONICS PLAZA') || {}).PostDate;   // a seeded transaction (not the live transfer)
      const newest0 = await probe(8145);
      const live0 = newestDate(await txns(8145, CHK, 100));
      check('default: a restart on a later day does NOT move the dates (even with CORE_SEED_ASOF=today)', !/rolled forward/.test(b.logs()) && (shift <= 0 || /left as they are/.test(b.logs())) && JSON.parse(fs.readFileSync(file, 'utf8')).asOf === '20261208', b.logs().slice(-300));
      const st = await request(8145, 'GET', '/admin/status', ADMIN);
      check('GET /admin/status reports the as-of date, today, days behind, persistence and roll-on-start', st.status === 200 && st.json.asOf === '20261208' && st.json.today === t && st.json.daysBehind === Math.max(0, shift) && st.json.persistence === 'file' && st.json.rollOnStart === false && st.json.customers === 5, st.json);
      check('GET /admin/status needs the admin role (teller 403, reader 403, no login 401)', (await request(8145, 'GET', '/admin/status', TELLER)).status === 403 && (await request(8145, 'GET', '/admin/status', READER)).status === 403 && (await request(8145, 'GET', '/admin/status', '')).status === 401);
      check('POST /admin/status is 405 and GET /admin/refresh-dates is 405', (await request(8145, 'POST', '/admin/status', ADMIN)).status === 405 && (await request(8145, 'GET', '/admin/refresh-dates', ADMIN)).status === 405);
      check('POST /admin/refresh-dates needs the admin role (teller 403, reader 403, no login 401) and changes nothing for them', (await request(8145, 'POST', '/admin/refresh-dates', TELLER)).status === 403 && (await request(8145, 'POST', '/admin/refresh-dates', READER)).status === 403 && (await request(8145, 'POST', '/admin/refresh-dates', '')).status === 401 && (await probe(8145)) === newest0);
      check('refresh-dates rejects bad input with 400 and changes nothing', (await rawPost(8145, '/admin/refresh-dates', ADMIN, '{ nope')).status === 400 && (await request(8145, 'POST', '/admin/refresh-dates', ADMIN, { asOf: '2026-12-10' })).status === 400 && (await request(8145, 'POST', '/admin/refresh-dates', ADMIN, { asOf: '20261340' })).status === 400 && (await request(8145, 'POST', '/admin/refresh-dates', ADMIN, { asOf: '20991231' })).status === 400 && (await rawPost(8145, '/admin/refresh-dates', ADMIN, '[1]')).status === 400 && (await probe(8145)) === newest0);
      if (shift > 0) {
        const r1 = await request(8145, 'POST', '/admin/refresh-dates', ADMIN, { asOf: addDays('20261208', 1) });
        check('refresh-dates with an explicit asOf moves exactly that far', r1.status === 200 && r1.json.status === 'refreshed' && r1.json.previousAsOf === '20261208' && r1.json.asOf === '20261209' && r1.json.daysMoved === 1 && (await probe(8145)) === addDays(newest0, 1), r1.json);
        const r2 = await request(8145, 'POST', '/admin/refresh-dates', ADMIN);
        check('refresh-dates without a body goes to today', r2.status === 200 && r2.json.status === 'refreshed' && r2.json.asOf === t && r2.json.daysMoved === shift - 1 && (await probe(8145)) === addDays(newest0, shift), r2.json);
        check('a refresh keeps balances, history length and the edit made earlier', JSON.stringify(await bal(8145, CHK)) === JSON.stringify(balBefore) && (await txns(8145, CHK, 100)).Transactions.length === txBefore);
        check('a refresh never creates a future date', newestDate(await txns(8145, CHK, 100)) <= t);
        check('the live transfer (posted today) is not pushed past today by the refresh', live0 <= t);
      const r3 = await request(8145, 'POST', '/admin/refresh-dates', ADMIN);
        check('refreshing again is a no-op (status unchanged, 0 days)', r3.status === 200 && r3.json.status === 'unchanged' && r3.json.daysMoved === 0 && r3.json.asOf === t, r3.json);
        const r4 = await request(8145, 'POST', '/admin/refresh-dates', ADMIN, { asOf: '20261209' });
        check('an asOf earlier than the data is not applied (dates never move backward)', r4.status === 200 && r4.json.status === 'unchanged' && (await probe(8145)) === addDays(newest0, shift), r4.json);
        const st2 = (await request(8145, 'GET', '/admin/status', ADMIN)).json;
        check('status after a refresh says current', st2.asOf === t && st2.daysBehind === 0, st2);
        await sleep(600);
        check('the refreshed dates reach the data file', JSON.parse(fs.readFileSync(file, 'utf8')).asOf === t);
      } else {
        check('refresh-dates with a clock not after 2026-12-08 reports unchanged', (await request(8145, 'POST', '/admin/refresh-dates', ADMIN)).json.status === 'unchanged');
      }
      await b.stop();
      const c = await start(8146, { CORE_DATA_FILE: file, CORE_SEED_ASOF: 'today' }); running.push(c);
      check('after a refresh a later restart keeps the refreshed dates and logs no age warning', (await probe(8146)) === (shift > 0 ? addDays(newest0, shift) : newest0) && !/day.* old and left/.test(c.logs()), c.logs().slice(-250));
      await c.stop();
    }

    // ---------------------------------------------------------------- 7. today mode without a file: every start is fresh
    {
      const a = await start(8147, { CORE_SEED_ASOF: 'today' }); running.push(a);
      const t = today();
      const nb = newestDate(await txns(8147, CHK, 100));
      check('today mode without a file: newest transaction is within the last 5 days of today (not future)', nb <= t && (daysBetween(nb, t) <= 5 || t <= '20261208'), { nb, t });
      await a.stop();
    }

    // ---------------------------------------------------------------- 8. fail fast, never overwrite
    {
      const bad = path.join(tmp, 'bad.json');
      fs.writeFileSync(bad, '{ this is not json');
      const a = await start(8148, { CORE_DATA_FILE: bad }); running.push(a);
      check('a corrupt file stops the start-up with exit code 2 and a clear message', a.startupExit === 2 && /not valid JSON/.test(a.logs()) && /not overwritten/.test(a.logs()), { exit: a.startupExit, logs: a.logs().slice(-200) });
      check('a corrupt file is left exactly as it was', fs.readFileSync(bad, 'utf8') === '{ this is not json');

      const wrong = path.join(tmp, 'wrong.json');
      fs.writeFileSync(wrong, JSON.stringify({ format: 99, state: {} }));
      const b = await start(8149, { CORE_DATA_FILE: wrong }); running.push(b);
      check('a file of another version stops the start-up (exit code 2)', b.startupExit === 2 && /not a data file of this version/.test(b.logs()), { exit: b.startupExit, logs: b.logs().slice(-200) });

      const blocker = path.join(tmp, 'a-file');
      fs.writeFileSync(blocker, 'x');
      const c = await start(8144, { CORE_DATA_FILE: path.join(blocker, 'state.json') }); running.push(c);
      check('an unusable folder stops the start-up (exit code 2) and mentions the persistent disk', c.startupExit === 2 && /not writable/.test(c.logs()) && /persistent disk/.test(c.logs()), { exit: c.startupExit, logs: c.logs().slice(-200) });
    }
  } finally {
    for (const r of running) { try { await r.stop('SIGKILL'); } catch (e) { /* already gone */ } }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
