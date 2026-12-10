'use strict';
/**
 * Admin CRUD for the mock core's data (REST only; these operations are not part of the SOAP contract).
 * Zero dependencies. server.js owns routing, authentication and authorization; this file owns the rules.
 *
 * Rules that keep SOAP and REST consistent however the data is edited:
 *   - Stored objects keep the field order the WSDL's XSD requires, and only known fields are ever stored
 *     (unknown fields in a request are rejected), so SOAP responses stay schema-valid.
 *   - Every account's history reconciles: the newest running balance equals the current balance.
 *     Changing a balance directly records an ADJ transaction for the difference.
 *   - Deleting something that other records depend on needs an explicit opt-in (cascade / force).
 *
 * RespCodes used here, in addition to the legacy ones: 16 already exists, 17 still in use (dependent records).
 */

const ACCOUNT_TYPES = ['CHK', 'SAV'];
const ACCOUNT_STATUSES = ['A', 'C', 'F'];
const TXN_TYPES = ['DEP', 'WDL', 'XFR', 'FEE', 'POS', 'ACH', 'ADJ'];
const DRCR = ['D', 'C'];

const CUSTOMER_ORDER = ['CustId', 'FirstName', 'LastName', 'SSN', 'DOB', 'Email', 'Phone', 'AddrLine1', 'City', 'State', 'Zip'];
const CUSTOMER_EDITABLE = CUSTOMER_ORDER.slice(1);
const CUSTOMER_REQUIRED = ['FirstName', 'LastName', 'SSN', 'DOB'];
const ACCOUNT_EDITABLE = ['CustId', 'AcctType', 'Status', 'CurrBalCents', 'AvailBalCents', 'OpenDate'];
const TXN_EDITABLE = ['PostDate', 'TxnType', 'DrCrInd', 'AmtCents', 'Descr'];
const MAX_AMOUNT_CENTS = 1e12;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function makeCrud(deps) {
  const S = () => deps.getState();
  const resp = deps.resp;
  const today = deps.today;

  // ------------------------------------------------------------------ helpers
  const fail = (status, code, msg, extra) => ({ status, body: resp(code, msg, extra) });
  const ok = (status, msg, extra, audit) => ({ status, body: resp('00', msg, extra), audit });
  const invalid = (errors) => fail(422, '12', 'Validation failed: ' + errors.map((e) => e.Field + ' ' + e.Message).join('; '), { Errors: errors });
  const err = (Field, Message) => ({ Field, Message });

  function validYmd(s) {
    if (typeof s !== 'string' || !/^\d{8}$/.test(s)) return false;
    const y = +s.slice(0, 4);
    const m = +s.slice(4, 6);
    const d = +s.slice(6, 8);
    if (y < 1900 || m < 1 || m > 12 || d < 1) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }
  const isIntLike = (v) => (typeof v === 'number' ? Number.isSafeInteger(v) : typeof v === 'string' && /^-?\d+$/.test(v.trim()) && Number.isSafeInteger(Number(v.trim())));
  const toInt = (v) => (typeof v === 'number' ? v : Number(String(v).trim()));

  // Pick the allowed keys from a request body. Unknown keys are errors (this catches typos and stops stray
  // fields from ever reaching a SOAP response). Strings are trimmed; null and '' mean "clear".
  function pick(data, allowed, errors, immutable) {
    const out = {};
    if (data === null || typeof data !== 'object' || Array.isArray(data)) { errors.push(err('body', 'must be a JSON object')); return out; }
    for (const k of Object.keys(data)) {
      if (immutable && immutable.includes(k)) continue; // checked separately by the caller
      if (!allowed.includes(k)) { errors.push(err(k, 'is not a field of this record (allowed: ' + allowed.join(', ') + ')')); continue; }
      const v = data[k];
      if (v === null || v === undefined) out[k] = '';
      else if (typeof v === 'string') out[k] = v.trim();
      else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
      else errors.push(err(k, 'must be a text or number value'));
    }
    return out;
  }

  const nextNumber = (current, start) => String(current + 1 < start ? start : current + 1);
  const newTxnId = () => { const s = S(); s.txnCounter++; return 'T' + String(s.txnCounter).padStart(7, '0'); };
  const signed = (t) => (t.DrCrInd === 'C' ? t.AmtCents : -t.AmtCents);
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  // Keep the history in chronological order and make the newest running balance equal the current balance.
  function rebuildHistory(acct) {
    const s = S();
    const list = s.txns[acct];
    list.sort((a, b) => cmp(a.PostDate, b.PostDate) || cmp(a.TxnId, b.TxnId));
    let run = s.accounts[acct].CurrBalCents - list.reduce((sum, t) => sum + signed(t), 0);
    for (const t of list) { run += signed(t); t.RunBalCents = run; }
  }

  const accountView = (a) => ({ AcctNum: a.AcctNum, CustId: a.CustId, AcctType: a.AcctType, Status: a.Status, CurrBalCents: a.CurrBalCents, AvailBalCents: a.AvailBalCents, OpenDate: a.OpenDate });
  const txnView = (acct, t) => ({ AcctNum: acct, TxnId: t.TxnId, PostDate: t.PostDate, TxnType: t.TxnType, DrCrInd: t.DrCrInd, AmtCents: t.AmtCents, Descr: t.Descr, RunBalCents: t.RunBalCents });
  const buildTxn = (id, f) => ({ TxnId: id, PostDate: f.PostDate, TxnType: f.TxnType, DrCrInd: f.DrCrInd, AmtCents: f.AmtCents, Descr: f.Descr, RunBalCents: 0 });

  function findTxn(id) {
    const s = S();
    for (const acct of Object.keys(s.txns)) {
      const i = s.txns[acct].findIndex((t) => t.TxnId === id);
      if (i >= 0) return { acct, i, txn: s.txns[acct][i] };
    }
    return null;
  }

  // ------------------------------------------------------------------ customers
  function validateCustomer(c) {
    const e = [];
    const text = (k, max, required) => {
      const v = c[k];
      if (v === undefined || v === '') { if (required) e.push(err(k, 'is required')); return; }
      if (typeof v !== 'string') { e.push(err(k, 'must be text')); return; }
      if (v.length > max) e.push(err(k, 'must be at most ' + max + ' characters'));
      else if (CONTROL_CHARS.test(v)) e.push(err(k, 'must not contain control characters'));
    };
    text('FirstName', 40, true);
    text('LastName', 40, true);
    if (c.SSN === undefined || c.SSN === '') e.push(err('SSN', 'is required'));
    else if (/^\*{3}-\*{2}-\d{4}$/.test(c.SSN)) e.push(err('SSN', 'is masked (this role sees ***-**-NNNN); send the full number, or leave SSN out of a PATCH to keep it'));
    else if (!/^\d{3}-\d{2}-\d{4}$/.test(c.SSN)) e.push(err('SSN', 'must look like 123-45-6789'));
    if (c.DOB === undefined || c.DOB === '') e.push(err('DOB', 'is required'));
    else if (!validYmd(String(c.DOB))) e.push(err('DOB', 'must be a real date written YYYYMMDD'));
    else if (String(c.DOB) > today()) e.push(err('DOB', 'cannot be in the future'));
    text('Email', 80, false);
    if (c.Email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.Email)) e.push(err('Email', 'must look like name@example.com'));
    text('Phone', 20, false);
    if (c.Phone && !/^[0-9+()\-. ]{1,20}$/.test(c.Phone)) e.push(err('Phone', 'may only contain digits, spaces and + ( ) - .'));
    text('AddrLine1', 80, false);
    text('City', 40, false);
    if (c.State && !/^[A-Z]{2}$/.test(c.State)) e.push(err('State', 'must be a two-letter code such as WI'));
    if (c.Zip && !/^\d{5}(-\d{4})?$/.test(c.Zip)) e.push(err('Zip', 'must be 12345 or 12345-6789'));
    return e;
  }
  function buildCustomer(id, f) { // canonical key order; empty optional fields are left out
    const out = { CustId: id };
    for (const k of CUSTOMER_EDITABLE) if (f[k] !== undefined && f[k] !== '') out[k] = String(f[k]);
    return out;
  }
  const customerAccounts = (id) => Object.values(S().accounts).filter((a) => a.CustId === id);

  function listCustomers(_p, _d, q, who) {
    const errors = [];
    const num = (key, lo, hi, def) => {
      const v = q && q[key];
      if (v === undefined || v === null || String(v).trim() === '') return def;
      const t = String(v).trim();
      if (!/^\d+$/.test(t) || Number(t) < lo || Number(t) > hi) { errors.push(err(key, 'must be a whole number from ' + lo + ' to ' + hi)); return def; }
      return Number(t);
    };
    const max = num('MaxRows', 1, 500, null);
    const off = num('Offset', 0, 1000000, 0);
    if (errors.length) return invalid(errors);
    const all = Object.values(S().customers).map((c) => {
      const o = Object.assign({}, c);
      if (who.role === 'reader') o.SSN = '***-**-' + o.SSN.slice(-4);
      return o;
    });
    const page = max === null ? all.slice(off) : all.slice(off, off + max);
    return ok(200, 'Success', { Count: page.length, TotalCount: all.length, Customers: page });
  }

  function createCustomer(_p, data) {
    const s = S();
    const errors = [];
    const f = pick(data, ['CustId'].concat(CUSTOMER_EDITABLE), errors);
    let id = f.CustId === undefined ? '' : String(f.CustId);
    if (id && !/^[A-Za-z0-9_-]{1,20}$/.test(id)) errors.push(err('CustId', 'may only contain letters, digits, hyphen and underscore (max 20)'));
    errors.push(...validateCustomer(f));
    if (errors.length) return invalid(errors);
    if (!id) {
      const max = Object.keys(s.customers).reduce((m, k) => { const n = /^C(\d+)$/.exec(k); return n ? Math.max(m, Number(n[1])) : m; }, 1000);
      id = 'C' + (max + 1);
    }
    if (s.customers[id]) return fail(409, '16', 'Customer ' + id + ' already exists');
    s.customers[id] = buildCustomer(id, f);
    return ok(201, 'Created', { Customer: Object.assign({}, s.customers[id]) }, 'created customer ' + id);
  }

  function updateCustomer(p, data, _q, _who, partial) {
    const s = S();
    const id = p.id;
    const existing = s.customers[id];
    if (!existing) return fail(404, '15', 'Customer not found');
    const errors = [];
    if (data && typeof data === 'object' && data.CustId !== undefined && data.CustId !== null && String(data.CustId) !== id) errors.push(err('CustId', 'cannot be changed'));
    const picked = pick(data, ['CustId'].concat(CUSTOMER_EDITABLE), errors, ['CustId']);
    const merged = partial ? Object.assign({}, existing, picked) : picked;
    errors.push(...validateCustomer(merged));
    if (errors.length) return invalid(errors);
    s.customers[id] = buildCustomer(id, merged);
    return ok(200, 'Updated', { Customer: Object.assign({}, s.customers[id]) }, 'updated customer ' + id);
  }

  function deleteCustomer(p, _d, q) {
    const s = S();
    const id = p.id;
    if (!s.customers[id]) return fail(404, '15', 'Customer not found');
    const accts = customerAccounts(id);
    if (accts.length && q.cascade !== 'true') {
      return fail(409, '17', 'Customer ' + id + ' still has ' + accts.length + ' account(s). Delete them first, or repeat with cascade=true to delete the customer together with its accounts and their transactions.', { AccountCount: accts.length });
    }
    let txnCount = 0;
    for (const a of accts) { txnCount += s.txns[a.AcctNum].length; delete s.txns[a.AcctNum]; delete s.accounts[a.AcctNum]; }
    delete s.customers[id];
    return ok(200, 'Deleted', { CustId: id, DeletedAccounts: accts.length, DeletedTransactions: txnCount }, 'deleted customer ' + id + ' (' + accts.length + ' accounts, ' + txnCount + ' transactions)');
  }

  // ------------------------------------------------------------------ accounts
  function validateAccount(a, fullCheckCustomer) {
    const e = [];
    if (!a.CustId) e.push(err('CustId', 'is required'));
    else if (fullCheckCustomer && !S().customers[a.CustId]) e.push(err('CustId', 'customer ' + a.CustId + ' does not exist'));
    if (!ACCOUNT_TYPES.includes(a.AcctType)) e.push(err('AcctType', 'must be one of ' + ACCOUNT_TYPES.join(', ')));
    if (!ACCOUNT_STATUSES.includes(a.Status)) e.push(err('Status', 'must be one of ' + ACCOUNT_STATUSES.join(', ') + ' (A active, C closed, F frozen)'));
    for (const k of ['CurrBalCents', 'AvailBalCents']) {
      if (a[k] === undefined || a[k] === '') e.push(err(k, 'is required'));
      else if (!isIntLike(a[k])) e.push(err(k, 'must be a whole number of cents'));
      else if (Math.abs(toInt(a[k])) > MAX_AMOUNT_CENTS) e.push(err(k, 'is out of range'));
    }
    if (a.OpenDate === undefined || a.OpenDate === '') e.push(err('OpenDate', 'is required'));
    else if (!validYmd(String(a.OpenDate))) e.push(err('OpenDate', 'must be a real date written YYYYMMDD'));
    else if (String(a.OpenDate) > today()) e.push(err('OpenDate', 'cannot be in the future'));
    return e;
  }

  function listAccounts(_p, _d, q) {
    let rows = Object.values(S().accounts).map(accountView).sort((a, b) => cmp(a.AcctNum, b.AcctNum));
    if (q.CustId) rows = rows.filter((a) => a.CustId === q.CustId);
    return ok(200, 'Success', { Count: rows.length, Accounts: rows });
  }

  function getAccount(p) {
    const a = S().accounts[p.id];
    if (!a) return fail(404, '14', 'Account not found');
    return ok(200, 'Success', { Account: accountView(a) });
  }

  function createAccount(_p, data) {
    const s = S();
    const errors = [];
    const f = pick(data, ['AcctNum'].concat(ACCOUNT_EDITABLE), errors);
    let num = f.AcctNum === undefined ? '' : String(f.AcctNum);
    if (num && !/^\d{10}$/.test(num)) errors.push(err('AcctNum', 'must be exactly 10 digits'));
    if (f.Status === undefined || f.Status === '') f.Status = 'A';
    if (f.OpenDate === undefined || f.OpenDate === '') f.OpenDate = today();
    if (f.CurrBalCents === undefined || f.CurrBalCents === '') f.CurrBalCents = 0;
    if (f.AvailBalCents === undefined || f.AvailBalCents === '') f.AvailBalCents = f.CurrBalCents;
    errors.push(...validateAccount(f, true));
    if (isIntLike(f.CurrBalCents) && toInt(f.CurrBalCents) < 0) errors.push(err('CurrBalCents', 'cannot be negative when opening an account'));
    if (errors.length) return invalid(errors);
    if (!num) {
      const max = Object.keys(s.accounts).reduce((m, k) => Math.max(m, Number(k)), 0);
      num = nextNumber(max, 1000000000);
    }
    if (s.accounts[num]) return fail(409, '16', 'Account ' + num + ' already exists');
    const curr = toInt(f.CurrBalCents);
    s.accounts[num] = { AcctNum: num, CustId: f.CustId, AcctType: f.AcctType, Status: f.Status, CurrBalCents: curr, AvailBalCents: toInt(f.AvailBalCents), OpenDate: String(f.OpenDate) };
    s.txns[num] = [];
    if (curr > 0) s.txns[num].push(buildTxn(newTxnId(), { PostDate: String(f.OpenDate), TxnType: 'DEP', DrCrInd: 'C', AmtCents: curr, Descr: 'OPENING BALANCE' }));
    rebuildHistory(num);
    return ok(201, 'Created', { Account: accountView(s.accounts[num]) }, 'created account ' + num + ' for ' + f.CustId);
  }

  function updateAccount(p, data, _q, _who, partial) {
    const s = S();
    const num = p.id;
    const existing = s.accounts[num];
    if (!existing) return fail(404, '14', 'Account not found');
    const errors = [];
    if (data && typeof data === 'object' && data.AcctNum !== undefined && data.AcctNum !== null && String(data.AcctNum) !== num) errors.push(err('AcctNum', 'cannot be changed'));
    const picked = pick(data, ['AcctNum'].concat(ACCOUNT_EDITABLE), errors, ['AcctNum']);
    const merged = partial ? Object.assign({}, accountView(existing), picked) : picked;
    // when only the current balance is given on a PATCH, the available balance moves with it
    const balanceGiven = picked.CurrBalCents !== undefined && picked.CurrBalCents !== '';
    if (partial && balanceGiven && (picked.AvailBalCents === undefined || picked.AvailBalCents === '') && isIntLike(picked.CurrBalCents)) {
      merged.AvailBalCents = existing.AvailBalCents + (toInt(picked.CurrBalCents) - existing.CurrBalCents);
    }
    errors.push(...validateAccount(merged, merged.CustId !== existing.CustId));
    if (errors.length) return invalid(errors);
    const newCurr = toInt(merged.CurrBalCents);
    const delta = newCurr - existing.CurrBalCents;
    s.accounts[num] = { AcctNum: num, CustId: merged.CustId, AcctType: merged.AcctType, Status: merged.Status, CurrBalCents: newCurr, AvailBalCents: toInt(merged.AvailBalCents), OpenDate: String(merged.OpenDate) };
    if (delta !== 0) {
      s.txns[num].push(buildTxn(newTxnId(), { PostDate: today(), TxnType: 'ADJ', DrCrInd: delta > 0 ? 'C' : 'D', AmtCents: Math.abs(delta), Descr: 'ADMIN BALANCE ADJUSTMENT' }));
    }
    rebuildHistory(num);
    return ok(200, 'Updated', { Account: accountView(s.accounts[num]), AdjustmentCents: delta },
      'updated account ' + num + (delta !== 0 ? ' (balance ' + (delta > 0 ? '+' : '') + delta + ' cents, ADJ transaction recorded)' : ''));
  }

  function deleteAccount(p, _d, q) {
    const s = S();
    const num = p.id;
    const a = s.accounts[num];
    if (!a) return fail(404, '14', 'Account not found');
    if (a.CurrBalCents !== 0 && q.force !== 'true') {
      return fail(409, '17', 'Account ' + num + ' has a balance of ' + a.CurrBalCents + ' cents. Repeat with force=true to delete it anyway.', { CurrBalCents: a.CurrBalCents });
    }
    const n = s.txns[num].length;
    delete s.txns[num];
    delete s.accounts[num];
    return ok(200, 'Deleted', { AcctNum: num, DeletedTransactions: n }, 'deleted account ' + num + ' (' + n + ' transactions)');
  }

  // ------------------------------------------------------------------ transactions
  function validateTxn(t, acct) {
    const e = [];
    const pd = String(t.PostDate === undefined ? '' : t.PostDate);
    if (!validYmd(pd)) e.push(err('PostDate', 'must be a real date written YYYYMMDD'));
    else if (pd > today()) e.push(err('PostDate', 'cannot be in the future'));
    else if (S().accounts[acct] && pd < S().accounts[acct].OpenDate) e.push(err('PostDate', 'cannot be before the account was opened (' + S().accounts[acct].OpenDate + ')'));
    if (!TXN_TYPES.includes(t.TxnType)) e.push(err('TxnType', 'must be one of ' + TXN_TYPES.join(', ')));
    if (!DRCR.includes(t.DrCrInd)) e.push(err('DrCrInd', 'must be D (debit, money out) or C (credit, money in)'));
    if (t.AmtCents === undefined || t.AmtCents === '' || !isIntLike(t.AmtCents)) e.push(err('AmtCents', 'must be a whole number of cents'));
    else if (toInt(t.AmtCents) <= 0 || toInt(t.AmtCents) > MAX_AMOUNT_CENTS) e.push(err('AmtCents', 'must be greater than zero (the direction is DrCrInd) and at most ' + MAX_AMOUNT_CENTS));
    if (!t.Descr) e.push(err('Descr', 'is required'));
    else if (typeof t.Descr !== 'string' || t.Descr.length > 40) e.push(err('Descr', 'must be at most 40 characters'));
    else if (CONTROL_CHARS.test(t.Descr)) e.push(err('Descr', 'must not contain control characters'));
    return e;
  }
  const normaliseTxn = (f) => ({ PostDate: String(f.PostDate), TxnType: f.TxnType, DrCrInd: f.DrCrInd, AmtCents: toInt(f.AmtCents), Descr: f.Descr });
  const snapshot = (acct) => accountView(S().accounts[acct]);

  function createTxn(p, data) {
    const s = S();
    const acct = p.id;
    if (!s.accounts[acct]) return fail(404, '14', 'Account not found');
    const errors = [];
    const f = pick(data, TXN_EDITABLE, errors);
    if (f.PostDate === undefined || f.PostDate === '') f.PostDate = today();
    errors.push(...validateTxn(f, acct));
    if (errors.length) return invalid(errors);
    const t = buildTxn(newTxnId(), normaliseTxn(f));
    s.txns[acct].push(t);
    s.accounts[acct].CurrBalCents += signed(t);
    s.accounts[acct].AvailBalCents += signed(t);
    rebuildHistory(acct);
    return ok(201, 'Created', { Transaction: txnView(acct, t), Account: snapshot(acct) }, 'created transaction ' + t.TxnId + ' on ' + acct);
  }

  function getTxn(p) {
    const hit = findTxn(p.id);
    if (!hit) return fail(404, '14', 'Transaction not found');
    return ok(200, 'Success', { Transaction: txnView(hit.acct, hit.txn) });
  }

  function updateTxn(p, data, _q, _who, partial) {
    const s = S();
    const hit = findTxn(p.id);
    if (!hit) return fail(404, '14', 'Transaction not found');
    const errors = [];
    if (data && typeof data === 'object' && data.AcctNum !== undefined && data.AcctNum !== null && String(data.AcctNum) !== hit.acct) errors.push(err('AcctNum', 'cannot be changed (delete and re-post to move a transaction)'));
    const picked = pick(data, ['AcctNum', 'TxnId', 'RunBalCents'].concat(TXN_EDITABLE), errors, ['AcctNum', 'TxnId', 'RunBalCents']);
    if (data && typeof data === 'object' && data.TxnId !== undefined && String(data.TxnId) !== p.id) errors.push(err('TxnId', 'cannot be changed'));
    const merged = partial ? Object.assign({}, hit.txn, picked) : picked;
    errors.push(...validateTxn(merged, hit.acct));
    if (errors.length) return invalid(errors);
    const next = buildTxn(p.id, normaliseTxn(merged));
    const delta = signed(next) - signed(hit.txn);
    s.txns[hit.acct][hit.i] = next;
    s.accounts[hit.acct].CurrBalCents += delta;
    s.accounts[hit.acct].AvailBalCents += delta;
    rebuildHistory(hit.acct);
    return ok(200, 'Updated', { Transaction: txnView(hit.acct, next), Account: snapshot(hit.acct) }, 'updated transaction ' + p.id + (delta !== 0 ? ' (balance ' + (delta > 0 ? '+' : '') + delta + ' cents)' : ''));
  }

  function deleteTxn(p) {
    const s = S();
    const hit = findTxn(p.id);
    if (!hit) return fail(404, '14', 'Transaction not found');
    s.txns[hit.acct].splice(hit.i, 1);
    s.accounts[hit.acct].CurrBalCents -= signed(hit.txn);
    s.accounts[hit.acct].AvailBalCents -= signed(hit.txn);
    rebuildHistory(hit.acct);
    return ok(200, 'Deleted', { TxnId: p.id, AcctNum: hit.acct, Account: snapshot(hit.acct) }, 'deleted transaction ' + p.id + ' from ' + hit.acct);
  }

  // ------------------------------------------------------------------ who am I (lets the web app adapt to the role)
  function me(_p, _d, _q, who) {
    const perms = deps.permissionsFor(who.role);
    return ok(200, 'Success', { User: who.user, Role: who.role, Method: who.method, CanRead: perms.includes('read'), CanTransfer: perms.includes('write'), CanAdminister: perms.includes('admin') });
  }

  return {
    me, listCustomers, createCustomer,
    updateCustomer: (p, d, q, w) => updateCustomer(p, d, q, w, false), patchCustomer: (p, d, q, w) => updateCustomer(p, d, q, w, true), deleteCustomer,
    listAccounts, getAccount, createAccount,
    updateAccount: (p, d, q, w) => updateAccount(p, d, q, w, false), patchAccount: (p, d, q, w) => updateAccount(p, d, q, w, true), deleteAccount,
    createTxn, getTxn,
    updateTxn: (p, d, q, w) => updateTxn(p, d, q, w, false), patchTxn: (p, d, q, w) => updateTxn(p, d, q, w, true), deleteTxn,
  };
}

// Route table (paths are relative to /api/v1). perm: the role permission needed. body: whether a JSON body is read.
const ROUTES = [
  { method: 'GET', path: 'me', fn: 'me', perm: 'read' },
  { method: 'GET', path: 'customers', fn: 'listCustomers', perm: 'read' },
  { method: 'POST', path: 'customers', fn: 'createCustomer', perm: 'admin', body: true },
  { method: 'PUT', path: 'customers/:id', fn: 'updateCustomer', perm: 'admin', body: true },
  { method: 'PATCH', path: 'customers/:id', fn: 'patchCustomer', perm: 'admin', body: true },
  { method: 'DELETE', path: 'customers/:id', fn: 'deleteCustomer', perm: 'admin' },
  { method: 'GET', path: 'accounts', fn: 'listAccounts', perm: 'read' },
  { method: 'POST', path: 'accounts', fn: 'createAccount', perm: 'admin', body: true },
  { method: 'GET', path: 'accounts/:id', fn: 'getAccount', perm: 'read' },
  { method: 'PUT', path: 'accounts/:id', fn: 'updateAccount', perm: 'admin', body: true },
  { method: 'PATCH', path: 'accounts/:id', fn: 'patchAccount', perm: 'admin', body: true },
  { method: 'DELETE', path: 'accounts/:id', fn: 'deleteAccount', perm: 'admin' },
  { method: 'POST', path: 'accounts/:id/transactions', fn: 'createTxn', perm: 'admin', body: true },
  { method: 'GET', path: 'transactions/:id', fn: 'getTxn', perm: 'read' },
  { method: 'PUT', path: 'transactions/:id', fn: 'updateTxn', perm: 'admin', body: true },
  { method: 'PATCH', path: 'transactions/:id', fn: 'patchTxn', perm: 'admin', body: true },
  { method: 'DELETE', path: 'transactions/:id', fn: 'deleteTxn', perm: 'admin' },
];
// Paths that exist only as GET in server.js (legacy reads), so a wrong method can report a correct Allow header
const LEGACY_GET_PATHS = ['customers/:id', 'customers/:id/accounts', 'accounts/:id/balance', 'accounts/:id/transactions'];

function matchPath(pattern, segs) {
  const pat = pattern.split('/');
  if (pat.length !== segs.length) return null;
  const params = {};
  for (let i = 0; i < pat.length; i++) {
    if (pat[i].startsWith(':')) { if (!segs[i]) return null; params[pat[i].slice(1)] = segs[i]; } else if (pat[i] !== segs[i]) return null;
  }
  return params;
}

// segs: the path segments after /api/v1. Returns { route, params } | { allow: [...] } | null
function matchRoute(method, segs) {
  const allow = new Set();
  for (const r of ROUTES) {
    const params = matchPath(r.path, segs);
    if (!params) continue;
    if (r.method === method) return { route: r, params };
    allow.add(r.method);
  }
  for (const lp of LEGACY_GET_PATHS) if (matchPath(lp, segs)) allow.add('GET');
  return allow.size ? { allow: Array.from(allow) } : null;
}

module.exports = { makeCrud, matchRoute, ROUTES, TXN_TYPES, ACCOUNT_TYPES, ACCOUNT_STATUSES };
