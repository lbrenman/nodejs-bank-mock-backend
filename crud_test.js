#!/usr/bin/env node
/**
 * Tests for the admin CRUD endpoints, the data rules behind them, SOAP/REST consistency after edits,
 * and serving of the backend_webapp page. Zero dependencies:  node crud_test.js
 */
'use strict';
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { parseXml } = require('./server');

const PORT = 8141;
const NSURI = 'http://legacybank.example.com/core/v1';
let passes = 0;
let failures = 0;
function check(name, cond, extra) {
  if (cond) { passes++; console.log('PASS ' + name); }
  else { failures++; console.log('FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra).slice(0, 400) : '')); }
}
const basic = (u, p) => 'Basic ' + Buffer.from(u + ':' + p).toString('base64');
const ADMIN = basic('demo_admin', 'Admin-Demo-2026');
const TELLER = basic('fusion_svc', 'Fusion-Demo-2026');
const READER = basic('readonly_svc', 'Readonly-Demo-2026');

function request(port, method, p, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const headers = Object.assign({}, o.headers || {});
    if (o.auth) headers.Authorization = o.auth;
    if (o.body !== undefined) { headers['Content-Type'] = headers['Content-Type'] || 'application/json'; headers['Content-Length'] = Buffer.byteLength(o.body); }
    const req = http.request({ method, hostname: '127.0.0.1', port, path: p, headers }, (res) => {
      const ch = []; res.on('data', (c) => ch.push(c));
      res.on('end', () => {
        const text = Buffer.concat(ch).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch (e) { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (o.body !== undefined) req.write(o.body);
    req.end();
  });
}
const apiOn = (port, method, p, body, auth) => request(port, method, p, { auth: auth === undefined ? ADMIN : auth, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
const api = (method, p, body, auth) => apiOn(PORT, method, p, body, auth);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function start(port, env) {
  const proc = spawn(process.execPath, [path.join(__dirname, 'server.js'), String(port)], { env: Object.assign({}, process.env, { CORE_ENV_FILE: 'none' }, env || {}), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; proc.stdout.on('data', (d) => { out += d; }); proc.stderr.on('data', (d) => { out += d; });
  for (let i = 0; i < 60; i++) { try { const r = await request(port, 'GET', '/health'); if (r.status === 200) return { stop: () => proc.kill(), logs: () => out }; } catch (e) { await sleep(100); } }
  proc.kill(); throw new Error('server did not start: ' + out);
}

// Every account's history must reconcile: newest running balance == current balance, and the chain is unbroken.
async function reconciles(port, strict) {   // strict: seeded data must also never show a negative running balance
  const on = (m, p) => apiOn(port || PORT, m, p);
  const accts = (await on('GET', '/api/v1/accounts')).json.Accounts;
  const bad = [];
  for (const a of accts) {
    const rows = (await on('GET', '/api/v1/accounts/' + a.AcctNum + '/transactions?MaxRows=100')).json.Transactions;
    if (!rows.length) continue;
    if (rows[0].RunBalCents !== a.CurrBalCents) bad.push(a.AcctNum + ': newest running balance ' + rows[0].RunBalCents + ' != current ' + a.CurrBalCents);
    for (let i = 0; i + 1 < rows.length; i++) {
      const signedAmt = rows[i].DrCrInd === 'C' ? rows[i].AmtCents : -rows[i].AmtCents;
      if (rows[i].RunBalCents - signedAmt !== rows[i + 1].RunBalCents) bad.push(a.AcctNum + ': chain broken at ' + rows[i].TxnId);
      if (rows[i].PostDate < rows[i + 1].PostDate) bad.push(a.AcctNum + ': not newest-first at ' + rows[i].TxnId);
      if (strict && rows[i].RunBalCents < 0) bad.push(a.AcctNum + ': negative running balance at ' + rows[i].TxnId);
    }
  }
  return bad;
}
const hasField = (r, f) => r.json && Array.isArray(r.json.Errors) && r.json.Errors.some((e) => e.Field === f);
const soap = (op, inner, auth) => request(PORT, 'POST', '/soap/CoreBankingService', { auth: auth || TELLER, headers: { 'Content-Type': 'text/xml' },
  body: '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:c="' + NSURI + '"><s:Body><c:' + op + 'Request>' + inner + '</c:' + op + 'Request></s:Body></s:Envelope>' });
const tag = (xml, name) => { const m = new RegExp('<tns:' + name + '>([^<]*)</tns:' + name + '>').exec(xml); return m ? m[1] : null; };

async function main() {
  const A = await start(PORT, { CORE_SEED_CUSTOMERS: '3' });   // C1004 is the next free ID, counts are small and predictable
  const B = await start(PORT + 1, { CORE_WEBAPP: 'false' });
  const D = await start(PORT + 2);                                // the default 30-customer set
  try {
    // ======================================================================= who am I
    let r = await api('GET', '/api/v1/me');
    check('/me as admin: role and capabilities', r.status === 200 && r.json.Role === 'admin' && r.json.User === 'demo_admin' && r.json.CanAdminister === true && r.json.CanTransfer === true, r.json);
    r = await api('GET', '/api/v1/me', undefined, TELLER);
    check('/me as teller: can transfer, cannot administer', r.json.Role === 'teller' && r.json.CanTransfer === true && r.json.CanAdminister === false);
    r = await api('GET', '/api/v1/me', undefined, READER);
    check('/me as reader: read only', r.json.Role === 'reader' && r.json.CanTransfer === false && r.json.CanAdminister === false);
    r = await api('GET', '/api/v1/me', undefined, null);
    check('/me without credentials: 401', r.status === 401);

    // ======================================================================= roles
    for (const [label, auth] of [['teller', TELLER], ['reader', READER]]) {
      const cases = [['POST', '/api/v1/customers', { FirstName: 'A', LastName: 'B', SSN: '900-00-0001', DOB: '19900101' }], ['PUT', '/api/v1/customers/C1001', {}], ['PATCH', '/api/v1/customers/C1001', { City: 'X' }],
        ['DELETE', '/api/v1/customers/C1003'], ['POST', '/api/v1/accounts', {}], ['PATCH', '/api/v1/accounts/1000123456', { Status: 'F' }], ['DELETE', '/api/v1/accounts/1000123457'],
        ['POST', '/api/v1/accounts/1000123456/transactions', {}], ['DELETE', '/api/v1/transactions/T0000001']];
      let all403 = true; let detail = '';
      for (const [m, p, b] of cases) { const x = await api(m, p, b, auth); if (x.status !== 403 || !x.json || x.json.RespCode !== '63') { all403 = false; detail += m + ' ' + p + ' -> ' + x.status + '; '; } }
      check(label + ': every create/update/delete is refused with 403 / RespCode 63', all403, detail);
    }
    r = await api('GET', '/api/v1/customers', undefined, READER);
    check('reader can list customers, SSN masked', r.status === 200 && r.json.Count === 3 && r.json.Customers.every((c) => /^\*\*\*-\*\*-\d{4}$/.test(c.SSN)));
    r = await api('GET', '/api/v1/customers', undefined, TELLER);
    check('teller sees full SSNs in the list', r.json.Customers.every((c) => /^\d{3}-\d{2}-\d{4}$/.test(c.SSN)));
    r = await api('GET', '/api/v1/customers', undefined, null);
    check('lists require credentials (401)', r.status === 401);
    r = await api('DELETE', '/api/v1/customers');
    check('405 names the allowed methods on a collection', r.status === 405 && /GET/.test(r.headers.allow) && /POST/.test(r.headers.allow), r.headers.allow);
    r = await api('POST', '/api/v1/customers/C1001', {});
    check('405 names the allowed methods on a record (GET, PUT, PATCH, DELETE)', r.status === 405 && ['GET', 'PUT', 'PATCH', 'DELETE'].every((m) => r.headers.allow.includes(m)), r.headers.allow);
    r = await api('POST', '/api/v1/accounts/1000123456/balance', {});
    check('405 on a legacy read-only path still says GET', r.status === 405 && r.headers.allow === 'GET', r.headers.allow);

    // ======================================================================= customers
    r = await api('GET', '/api/v1/customers');
    check('list customers: the three seeded customers', r.status === 200 && r.json.Count === 3 && r.json.Customers[0].CustId === 'C1001' && r.json.Customers[0].SSN === '900-12-3456');
    r = await api('POST', '/api/v1/customers', { FirstName: 'Lena', LastName: 'Okafor', SSN: '903-11-2222', DOB: '19880230' });
    check('create: an impossible date (Feb 30) is rejected', r.status === 422 && hasField(r, 'DOB'), r.json);
    r = await api('POST', '/api/v1/customers', { FirstName: 'Lena', LastName: 'Okafor', SSN: '903-11-2222', DOB: '19880214', Email: 'lena@example.com', Phone: '555-0104', AddrLine1: '7 Mill Rd', City: 'Racine', State: 'WI', Zip: '53403' });
    check('create customer: 201, id assigned automatically (C1004)', r.status === 201 && r.json.RespCode === '00' && r.json.Customer.CustId === 'C1004', r.json);
    r = await api('POST', '/api/v1/customers', { CustId: 'C1004', FirstName: 'Dup', LastName: 'Licate', SSN: '903-11-3333', DOB: '19900101' });
    check('create with an existing id: 409 / RespCode 16', r.status === 409 && r.json.RespCode === '16');
    r = await api('POST', '/api/v1/customers', { CustId: 'VIP-7', FirstName: 'Vee', LastName: 'Ip', SSN: '903-11-4444', DOB: '19700101' });
    check('create with a chosen id', r.status === 201 && r.json.Customer.CustId === 'VIP-7');
    r = await api('POST', '/api/v1/customers', { FirstName: '', LastName: 'X', SSN: '123', DOB: '2099-01-01', Email: 'nope', Phone: 'abc', State: 'wisconsin', Zip: '1', Foo: 'bar' });
    check('create: every problem is reported, per field', r.status === 422 && r.json.RespCode === '12' && ['FirstName', 'SSN', 'DOB', 'Email', 'Phone', 'State', 'Zip', 'Foo'].every((f) => hasField(r, f)), r.json && r.json.Errors);
    r = await api('POST', '/api/v1/customers', { FirstName: 'F', LastName: 'L', SSN: '***-**-1234', DOB: '19900101' });
    check('a masked SSN is rejected with an explanation', r.status === 422 && hasField(r, 'SSN') && /masked/.test(JSON.stringify(r.json.Errors)));
    r = await api('POST', '/api/v1/customers', { FirstName: 'F', LastName: 'L', SSN: '900-00-0000', DOB: '20991231' });
    check('a future date of birth is rejected', r.status === 422 && hasField(r, 'DOB'));
    r = await api('POST', '/api/v1/customers', '{not json');
    check('malformed JSON: 400', r.status === 400);
    r = await api('POST', '/api/v1/customers', '[1,2]');
    check('a JSON array instead of an object: 422', r.status === 422 && hasField(r, 'body'));

    r = await api('GET', '/api/v1/customers/C1004');
    check('legacy GET /customers/{id} returns the created customer', r.status === 200 && r.json.Customer.LastName === 'Okafor' && r.json.Customer.State === 'WI');
    r = await soap('GetCustomer', '<c:CustId>C1004</c:CustId>');
    const order = ['CustId', 'FirstName', 'LastName', 'SSN', 'DOB', 'Email', 'Phone', 'AddrLine1', 'City', 'State', 'Zip'].map((n) => r.text.indexOf('<tns:' + n + '>'));
    check('SOAP sees the new customer with fields in the schema order', tag(r.text, 'LastName') === 'Okafor' && order.every((v, i) => v > -1 && (i === 0 || v > order[i - 1])), order);

    r = await api('PATCH', '/api/v1/customers/C1004', { City: 'Kenosha', Phone: '' });
    check('PATCH changes only the given fields and "" clears an optional one', r.status === 200 && r.json.Customer.City === 'Kenosha' && r.json.Customer.FirstName === 'Lena' && !('Phone' in r.json.Customer) && r.json.Customer.Email === 'lena@example.com', r.json);
    r = await api('PATCH', '/api/v1/customers/C1004', { Email: null });
    check('PATCH with null clears the field', r.status === 200 && !('Email' in r.json.Customer));
    r = await api('PUT', '/api/v1/customers/C1004', { FirstName: 'Lena', LastName: 'Okafor-Reid', SSN: '903-11-2222', DOB: '19880214' });
    check('PUT replaces the record: omitted optional fields are cleared', r.status === 200 && r.json.Customer.LastName === 'Okafor-Reid' && !('City' in r.json.Customer) && !('State' in r.json.Customer), r.json);
    r = await api('PUT', '/api/v1/customers/C1004', { FirstName: 'Lena' });
    check('PUT without the required fields: 422', r.status === 422 && hasField(r, 'LastName') && hasField(r, 'SSN') && hasField(r, 'DOB'));
    r = await api('PATCH', '/api/v1/customers/C1004', { CustId: 'C9999' });
    check('the customer id cannot be changed', r.status === 422 && hasField(r, 'CustId'));
    r = await api('PATCH', '/api/v1/customers/NOPE', { City: 'X' });
    check('update of a missing customer: 404 / RespCode 15', r.status === 404 && r.json.RespCode === '15');
    r = await api('PATCH', '/api/v1/customers/C1004', { Nickname: 'L' });
    check('unknown fields are rejected (they could never be stored)', r.status === 422 && hasField(r, 'Nickname'));
    r = await soap('GetCustomer', '<c:CustId>C1004</c:CustId>');
    check('SOAP reflects the update; cleared optional fields no longer appear', tag(r.text, 'LastName') === 'Okafor-Reid' && !r.text.includes('<tns:City>') && !r.text.includes('<tns:Phone>'));

    // ======================================================================= accounts
    r = await api('GET', '/api/v1/accounts');
    check('list accounts: the six seeded accounts, sorted', r.json.Count === 6 && r.json.Accounts[0].AcctNum === '1000123456' && r.json.Accounts[5].AcctNum === '1000345679');
    r = await api('GET', '/api/v1/accounts?CustId=C1001');
    check('list accounts filtered by customer', r.json.Count === 2 && r.json.Accounts.every((a) => a.CustId === 'C1001'));
    r = await api('GET', '/api/v1/accounts/1000123456');
    check('get one account record', r.status === 200 && r.json.Account.CurrBalCents === 254312 && r.json.Account.AcctType === 'CHK');
    r = await api('GET', '/api/v1/accounts/0000000000');
    check('get a missing account: 404 / RespCode 14', r.status === 404 && r.json.RespCode === '14');

    r = await api('POST', '/api/v1/accounts', { CustId: 'C1004', AcctType: 'CHK', CurrBalCents: 50000 });
    const newAcct = r.json && r.json.Account && r.json.Account.AcctNum;
    check('create account: 201, number assigned, defaults (active, opened today, available = current)', r.status === 201 && newAcct === '1000345680' && r.json.Account.Status === 'A' && r.json.Account.AvailBalCents === 50000 && /^\d{8}$/.test(r.json.Account.OpenDate), r.json);
    r = await api('GET', '/api/v1/accounts/' + newAcct + '/transactions');
    check('an opening balance is recorded as an OPENING BALANCE deposit', r.json.RowCount === 1 && r.json.Transactions[0].TxnType === 'DEP' && r.json.Transactions[0].AmtCents === 50000 && r.json.Transactions[0].Descr === 'OPENING BALANCE' && r.json.Transactions[0].RunBalCents === 50000, r.json);
    r = await api('POST', '/api/v1/accounts', { CustId: 'NOBODY', AcctType: 'XXX', Status: 'Z', CurrBalCents: 'abc', OpenDate: '2026-01-01' });
    check('create account: bad customer, type, status, balance and date are all reported', r.status === 422 && ['CustId', 'AcctType', 'Status', 'CurrBalCents', 'OpenDate'].every((f) => hasField(r, f)), r.json && r.json.Errors);
    r = await api('POST', '/api/v1/accounts', { CustId: 'C1004', AcctType: 'SAV', CurrBalCents: -5 });
    check('create account: negative opening balance rejected', r.status === 422 && hasField(r, 'CurrBalCents'));
    r = await api('POST', '/api/v1/accounts', { AcctNum: '1000123456', CustId: 'C1004', AcctType: 'SAV' });
    check('create account with an existing number: 409 / RespCode 16', r.status === 409 && r.json.RespCode === '16');
    r = await api('POST', '/api/v1/accounts', { AcctNum: '12345', CustId: 'C1004', AcctType: 'SAV' });
    check('create account: account number must be 10 digits', r.status === 422 && hasField(r, 'AcctNum'));
    r = await api('POST', '/api/v1/accounts', { AcctNum: '2000000001', CustId: 'C1004', AcctType: 'SAV', Status: 'F' });
    check('create account with a chosen number, zero balance (no history rows)', r.status === 201 && r.json.Account.AcctNum === '2000000001' && r.json.Account.Status === 'F' && (await api('GET', '/api/v1/accounts/2000000001/transactions')).json.RowCount === 0);
    r = await soap('ListCustomerAccounts', '<c:CustId>C1004</c:CustId>');
    check('SOAP lists the new customer\'s accounts', (r.text.match(/<tns:Account>/g) || []).length === 2 && r.text.includes('<tns:AcctNum>' + newAcct + '</tns:AcctNum>'));

    r = await api('PATCH', '/api/v1/accounts/' + newAcct, { CurrBalCents: 62500 });
    check('PATCH the balance: available moves with it, an ADJ credit is recorded', r.status === 200 && r.json.Account.CurrBalCents === 62500 && r.json.Account.AvailBalCents === 62500 && r.json.AdjustmentCents === 12500, r.json);
    let h = await api('GET', '/api/v1/accounts/' + newAcct + '/transactions');
    check('the adjustment appears in the history and reconciles', h.json.Transactions[0].TxnType === 'ADJ' && h.json.Transactions[0].DrCrInd === 'C' && h.json.Transactions[0].AmtCents === 12500 && h.json.Transactions[0].RunBalCents === 62500, h.json);
    r = await api('PUT', '/api/v1/accounts/' + newAcct, { CustId: 'C1004', AcctType: 'CHK', Status: 'A', CurrBalCents: 60000, AvailBalCents: 55000, OpenDate: '20260101' });
    check('PUT with a lower balance: ADJ debit, explicit available balance kept', r.status === 200 && r.json.Account.CurrBalCents === 60000 && r.json.Account.AvailBalCents === 55000 && r.json.AdjustmentCents === -2500);
    r = await api('PATCH', '/api/v1/accounts/' + newAcct, { Status: 'F' });
    check('PATCH status only: no balance change, no ADJ', r.json.Account.Status === 'F' && r.json.AdjustmentCents === 0);
    r = await api('PATCH', '/api/v1/accounts/' + newAcct, { Status: 'A', CustId: 'C1003' });
    check('PATCH can reassign the account to another customer', r.status === 200 && r.json.Account.CustId === 'C1003');
    r = await api('PATCH', '/api/v1/accounts/' + newAcct, { CustId: 'NOBODY' });
    check('reassigning to a missing customer is rejected', r.status === 422 && hasField(r, 'CustId'));
    r = await api('PATCH', '/api/v1/accounts/' + newAcct, { AcctNum: '1111111111' });
    check('the account number cannot be changed', r.status === 422 && hasField(r, 'AcctNum'));
    r = await api('PUT', '/api/v1/accounts/' + newAcct, { Status: 'A' });
    check('PUT without the required fields: 422', r.status === 422 && hasField(r, 'AcctType') && hasField(r, 'CurrBalCents'));
    r = await api('PATCH', '/api/v1/accounts/0000000000', { Status: 'A' });
    check('update of a missing account: 404 / RespCode 14', r.status === 404 && r.json.RespCode === '14');
    r = await soap('GetAccountBalance', '<c:AcctNum>' + newAcct + '</c:AcctNum>');
    check('SOAP balance reflects the edits', tag(r.text, 'CurrBalCents') === '60000' && tag(r.text, 'AvailBalCents') === '55000' && tag(r.text, 'AcctType') === 'CHK');

    // ======================================================================= transactions
    const T = (b) => api('POST', '/api/v1/accounts/' + newAcct + '/transactions', b);
    r = await T({ TxnType: 'DEP', DrCrInd: 'C', AmtCents: 25000, Descr: 'CASH DEPOSIT' });
    const t1 = r.json && r.json.Transaction;
    check('create transaction: 201, dated today, balances move, snapshot returned', r.status === 201 && t1.PostDate.length === 8 && r.json.Account.CurrBalCents === 85000 && r.json.Account.AvailBalCents === 80000 && t1.RunBalCents === 85000 && t1.AcctNum === newAcct, r.json);
    r = await T({ TxnType: 'POS', DrCrInd: 'D', AmtCents: '1999', Descr: 'COFFEE', PostDate: '20260301' });
    const t2 = r.json && r.json.Transaction;
    check('a back-dated transaction is slotted into date order and running balances are recomputed', r.status === 201 && (await reconciles()).length === 0, await reconciles());
    h = await api('GET', '/api/v1/accounts/' + newAcct + '/transactions?MaxRows=100');
    check('history is newest first and the back-dated row is last', h.json.Transactions[h.json.RowCount - 1].TxnId === t2.TxnId && h.json.Transactions[0].TxnId !== t2.TxnId, h.json.Transactions.map((t) => t.TxnId + ':' + t.PostDate));
    for (const [label, body, field] of [['zero amount', { TxnType: 'DEP', DrCrInd: 'C', AmtCents: 0, Descr: 'X' }, 'AmtCents'], ['negative amount', { TxnType: 'DEP', DrCrInd: 'C', AmtCents: -5, Descr: 'X' }, 'AmtCents'],
      ['text amount', { TxnType: 'DEP', DrCrInd: 'C', AmtCents: 'abc', Descr: 'X' }, 'AmtCents'], ['unknown type', { TxnType: 'ZZZ', DrCrInd: 'C', AmtCents: 1, Descr: 'X' }, 'TxnType'],
      ['bad direction', { TxnType: 'DEP', DrCrInd: 'X', AmtCents: 1, Descr: 'X' }, 'DrCrInd'], ['missing description', { TxnType: 'DEP', DrCrInd: 'C', AmtCents: 1 }, 'Descr'],
      ['41 character description', { TxnType: 'DEP', DrCrInd: 'C', AmtCents: 1, Descr: 'x'.repeat(41) }, 'Descr'], ['bad date', { TxnType: 'DEP', DrCrInd: 'C', AmtCents: 1, Descr: 'X', PostDate: '2026-13-01' }, 'PostDate']]) {
      const x = await T(body);
      check('create transaction: ' + label + ' is rejected on ' + field, x.status === 422 && hasField(x, field), x.json);
    }
    r = await T({ TxnType: 'DEP', DrCrInd: 'C', AmtCents: 1, Descr: 'TOO EARLY', PostDate: '20251231' });
    check('a transaction cannot be dated before the account opened', r.status === 422 && hasField(r, 'PostDate') && /before the account was opened/.test(JSON.stringify(r.json.Errors)), r.json);
    r = await T({ TxnType: 'DEP', DrCrInd: 'C', AmtCents: 1, Descr: 'FUTURE', PostDate: '20991231' });
    check('a transaction cannot be dated in the future', r.status === 422 && hasField(r, 'PostDate') && /future/.test(JSON.stringify(r.json.Errors)));
    r = await api('POST', '/api/v1/accounts', { CustId: 'C1004', AcctType: 'SAV', OpenDate: '20991231' });
    check('an account cannot be opened in the future', r.status === 422 && hasField(r, 'OpenDate'));
    r = await api('POST', '/api/v1/accounts/0000000000/transactions', { TxnType: 'DEP', DrCrInd: 'C', AmtCents: 1, Descr: 'X' });
    check('create transaction on a missing account: 404 / RespCode 14', r.status === 404 && r.json.RespCode === '14');
    r = await api('GET', '/api/v1/transactions/' + t1.TxnId);
    check('get one transaction (with its account number)', r.status === 200 && r.json.Transaction.AcctNum === newAcct && r.json.Transaction.Descr === 'CASH DEPOSIT');
    r = await api('GET', '/api/v1/transactions/T9999999');
    check('get a missing transaction: 404', r.status === 404);
    r = await api('PATCH', '/api/v1/transactions/' + t1.TxnId, { AmtCents: 30000 });
    check('PATCH a credit up by 5000: the balance follows and history still reconciles', r.status === 200 && r.json.Account.CurrBalCents === 88001 && r.json.Account.AvailBalCents === 83001 && (await reconciles()).length === 0, r.json);
    r = await api('PATCH', '/api/v1/transactions/' + t1.TxnId, { DrCrInd: 'D' });
    check('flipping credit to debit moves the balance by twice the amount', r.status === 200 && r.json.Account.CurrBalCents === 28001, r.json.Account);
    r = await api('PUT', '/api/v1/transactions/' + t1.TxnId, { PostDate: '20261201', TxnType: 'FEE', DrCrInd: 'D', AmtCents: 500, Descr: 'MONTHLY FEE' });
    check('PUT replaces the transaction and reconciles', r.status === 200 && r.json.Account.CurrBalCents === 57501 && r.json.Transaction.TxnType === 'FEE' && (await reconciles()).length === 0, r.json);
    r = await api('PATCH', '/api/v1/transactions/' + t1.TxnId, { AcctNum: '1000123456' });
    check('a transaction cannot be moved to another account', r.status === 422 && hasField(r, 'AcctNum'));
    r = await api('PATCH', '/api/v1/transactions/' + t1.TxnId, { Descr: 'x'.repeat(50) });
    check('update validates too', r.status === 422 && hasField(r, 'Descr'));
    r = await api('PUT', '/api/v1/transactions/' + t1.TxnId, { Descr: 'ONLY' });
    check('PUT without the required fields: 422', r.status === 422 && hasField(r, 'PostDate') && hasField(r, 'TxnType'));
    r = await api('PATCH', '/api/v1/transactions/T9999999', { Descr: 'X' });
    check('update of a missing transaction: 404', r.status === 404);
    r = await api('PATCH', '/api/v1/transactions/' + t1.TxnId, { TxnId: 'T0000001', RunBalCents: 5, Descr: 'ROUND TRIP' });
    check('a full record from GET can be sent back: RunBalCents is ignored, a different TxnId is refused', r.status === 422 && hasField(r, 'TxnId'));
    r = await api('PATCH', '/api/v1/transactions/' + t1.TxnId, { RunBalCents: 5, AcctNum: newAcct, Descr: 'ROUND TRIP' });
    check('computed RunBalCents in the body is ignored, not stored', r.status === 200 && r.json.Transaction.Descr === 'ROUND TRIP' && r.json.Transaction.RunBalCents !== 5 && (await reconciles()).length === 0);
    r = await soap('GetTransactionHistory', '<c:AcctNum>' + newAcct + '</c:AcctNum><c:MaxRows>20</c:MaxRows>');
    check('SOAP history shows the edited and created transactions', r.text.includes('ROUND TRIP') && r.text.includes('ADMIN BALANCE ADJUSTMENT') && r.text.includes('OPENING BALANCE'));
    const txOrder = ['TxnId', 'PostDate', 'TxnType', 'DrCrInd', 'AmtCents', 'Descr', 'RunBalCents'];
    const firstTxn = r.text.slice(r.text.indexOf('<tns:Transaction>'), r.text.indexOf('</tns:Transaction>'));
    const idx = txOrder.map((n) => firstTxn.indexOf('<tns:' + n + '>'));
    check('SOAP transaction elements are in the schema order', idx.every((v, i) => v > -1 && (i === 0 || v > idx[i - 1])), idx);
    const before = (await api('GET', '/api/v1/accounts/' + newAcct)).json.Account.CurrBalCents;
    r = await api('DELETE', '/api/v1/transactions/' + t2.TxnId);
    check('DELETE a transaction: its effect on the balance is reversed (a 1999 debit comes back)', r.status === 200 && r.json.Account.CurrBalCents === before + 1999 && (await reconciles()).length === 0, r.json);
    r = await api('DELETE', '/api/v1/transactions/' + t2.TxnId);
    check('deleting it again: 404', r.status === 404);

    // ======================================================================= deleting with dependents
    r = await api('DELETE', '/api/v1/customers/C1003');
    check('delete a customer who still has accounts: 409 / RespCode 17, nothing deleted', r.status === 409 && r.json.RespCode === '17' && r.json.AccountCount === 3 && (await api('GET', '/api/v1/customers/C1003')).status === 200, r.json);
    r = await api('DELETE', '/api/v1/accounts/' + newAcct);
    check('delete an account with a balance: 409 / RespCode 17 until force=true', r.status === 409 && r.json.RespCode === '17' && (await api('GET', '/api/v1/accounts/' + newAcct)).status === 200, r.json);
    r = await api('DELETE', '/api/v1/accounts/' + newAcct + '?force=true');
    check('delete with force=true removes the account and its transactions', r.status === 200 && r.json.DeletedTransactions >= 3 && (await api('GET', '/api/v1/accounts/' + newAcct)).status === 404 && (await api('GET', '/api/v1/accounts/' + newAcct + '/transactions')).status === 404, r.json);
    r = await api('DELETE', '/api/v1/accounts/2000000001');
    check('a zero-balance account deletes without force', r.status === 200);
    r = await api('DELETE', '/api/v1/customers/C1004');
    check('a customer without accounts deletes directly', r.status === 200 && r.json.DeletedAccounts === 0 && (await api('GET', '/api/v1/customers/C1004')).status === 404);
    r = await soap('GetCustomer', '<c:CustId>C1004</c:CustId>');
    check('SOAP agrees the customer is gone (RespCode 15)', tag(r.text, 'RespCode') === '15');
    r = await api('DELETE', '/api/v1/customers/NOPE');
    check('delete a missing customer: 404 / RespCode 15', r.status === 404 && r.json.RespCode === '15');
    r = await api('DELETE', '/api/v1/customers/C1003?cascade=true');
    check('cascade delete removes the customer, accounts and transactions (counts reported)', r.status === 200 && r.json.DeletedAccounts === 2 && r.json.DeletedTransactions > 100 && (await api('GET', '/api/v1/accounts?CustId=C1003')).json.Count === 0, r.json);
    check('after all of that, every remaining account still reconciles', (await reconciles()).length === 0, await reconciles());

    // ======================================================================= legacy behaviour is untouched
    await api('POST', '/admin/reset');
    r = await api('GET', '/api/v1/customers');
    check('reset restores the seeded data', r.json.Count === 3 && (await api('GET', '/api/v1/accounts')).json.Count === 6 && (await reconciles()).length === 0);
    r = await api('POST', '/api/v1/transfers', { FromAcct: '1000123456', ToAcct: '1000123457', AmtCents: 1000 }, TELLER);
    check('transfers still work for tellers and reconcile', r.status === 200 && r.json.RespCode === '00' && (await reconciles()).length === 0, r.json);
    r = await api('GET', '/api/v1/accounts/1000123456/balance', undefined, READER);
    check('legacy balance read still works for readers', r.status === 200 && r.json.RespCode === '00');
    r = await api('POST', '/api/v1/customers', { FirstName: 'N', LastName: 'N', SSN: '900-00-0002', DOB: '19900101' });
    check('after a reset new ids start again at C1004 and the counters are consistent', r.json.Customer.CustId === 'C1004');
    r = await api('POST', '/api/v1/accounts/1000123456/transactions', { TxnType: 'ACH', DrCrInd: 'C', AmtCents: 100, Descr: 'T' });
    check('transaction ids continue after the seed data without clashing', /^T\d{7}$/.test(r.json.Transaction.TxnId) && Number(r.json.Transaction.TxnId.slice(1)) > 29 && (await reconciles()).length === 0, r.json);
    await api('POST', '/admin/reset');

    // ======================================================================= the default 30-customer data set, over REST
    const aD = (m, p, b, auth) => apiOn(PORT + 2, m, p, b, auth);
    r = await aD('GET', '/api/v1/customers');
    check('default data: 30 customers, TotalCount 30', r.status === 200 && r.json.Count === 30 && r.json.TotalCount === 30 && r.json.Customers.length === 30, [r.json.Count, r.json.TotalCount]);
    r = await aD('GET', '/api/v1/customers?MaxRows=7&Offset=5');
    check('customer list paging: MaxRows and Offset', r.json.Count === 7 && r.json.TotalCount === 30 && r.json.Customers[0].CustId === 'C1006' && r.json.Customers[6].CustId === 'C1012', r.json.Customers && r.json.Customers.map((c) => c.CustId));
    r = await aD('GET', '/api/v1/customers?Offset=28');
    check('an offset near the end returns the remainder', r.json.Count === 2 && r.json.TotalCount === 30);
    for (const q of ['MaxRows=0', 'MaxRows=501', 'MaxRows=abc', 'Offset=-1']) {
      r = await aD('GET', '/api/v1/customers?' + q);
      check('invalid paging (' + q + ') is rejected with 422 and names the field', r.status === 422 && r.json.RespCode === '12' && r.json.Errors.length === 1, r.json);
    }
    r = await aD('GET', '/api/v1/customers', undefined, READER);
    check('reader sees all 30 with masked SSNs', r.json.Count === 30 && r.json.Customers.every((c) => /^\*\*\*-\*\*-\d{4}$/.test(c.SSN)));
    const allCusts = (await aD('GET', '/api/v1/customers')).json.Customers;
    const badCust = [];
    for (const c of allCusts) { const x = await aD('PUT', '/api/v1/customers/' + c.CustId, c); if (x.status !== 200) badCust.push(c.CustId + ' ' + JSON.stringify(x.json.Errors)); }
    check('every seeded customer passes the CRUD validation (PUT of the record back, unchanged, succeeds)', badCust.length === 0, badCust.slice(0, 3));
    const allAccts = (await aD('GET', '/api/v1/accounts')).json.Accounts;
    const badAcct = [];
    for (const a of allAccts) { const x = await aD('PUT', '/api/v1/accounts/' + a.AcctNum, a); if (x.status !== 200 || x.json.AdjustmentCents !== 0) badAcct.push(a.AcctNum + ' ' + JSON.stringify(x.json)); }
    check('every seeded account passes the CRUD validation, with no adjustment', allAccts.length >= 45 && badAcct.length === 0, [allAccts.length, badAcct.slice(0, 2)]);
    const recD = await reconciles(PORT + 2, true);
    check('every seeded account reconciles with no negative running balance (newest 100 rows of each)', recD.length === 0, recD.slice(0, 3));
    r = await aD('GET', '/api/v1/accounts/1000123456/transactions?MaxRows=100');
    check('a busy account returns the 100-row page; a date filter narrows it', r.json.RowCount === 100 && (await aD('GET', '/api/v1/accounts/1000123456/transactions?FromDate=20261201&MaxRows=100')).json.RowCount === 3);
    r = await aD('DELETE', '/api/v1/customers/C1015?cascade=true');
    check('cascade-deleting a generated customer removes its accounts and many transactions', r.status === 200 && r.json.DeletedAccounts >= 1 && r.json.DeletedTransactions > 20, r.json);
    r = await aD('POST', '/api/v1/customers', { FirstName: 'New', LastName: 'One', SSN: '905-00-0001', DOB: '19900101' });
    check('the next free ID continues after the seeded customers (C1031)', r.status === 201 && r.json.Customer.CustId === 'C1031', r.json);
    r = await aD('POST', '/api/v1/accounts', { CustId: 'C1031', AcctType: 'CHK' });
    check('the next account number continues after the seeded accounts', r.status === 201 && Number(r.json.Account.AcctNum) > Math.max(...allAccts.map((a) => Number(a.AcctNum))), r.json);
    await aD('POST', '/admin/reset');
    check('reset restores all 30 customers', (await aD('GET', '/api/v1/customers')).json.Count === 30);

    // ======================================================================= SOAP CRUD (3-customer set; C1004 is next)
    await api('POST', '/admin/reset');
    const findEl = (e, local) => { if (!e) return null; if (e.local === local) return e; for (const c of e.children) { const f = findEl(c, local); if (f) return f; } return null; };
    const fld = (e, p) => { let cur = e; for (const part of p.split('/')) { cur = cur && cur.children.find((c) => c.local === part); } return cur ? cur.text : null; };
    const sx = async (op, inner, o) => {
      const opt = o || {}; const ver = opt.ver || '1.1';
      const env = ver === '1.1'
        ? '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:c="' + NSURI + '"><s:Body><c:' + op + 'Request>' + (inner || '') + '</c:' + op + 'Request></s:Body></s:Envelope>'
        : '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:c="' + NSURI + '"><s:Body><c:' + op + 'Request>' + (inner || '') + '</c:' + op + 'Request></s:Body></s:Envelope>';
      const x = await request(PORT, 'POST', ver === '1.1' ? '/soap/CoreBankingService' : '/soap12/CoreBankingService', { auth: opt.auth === undefined ? ADMIN : opt.auth, headers: { 'Content-Type': ver === '1.1' ? 'text/xml' : 'application/soap+xml' }, body: env });
      let root = null; try { root = parseXml(x.text); } catch (e) { /* a Fault body parses too; anything else leaves root null */ }
      const el = findEl(root, op + 'Response');
      return { status: x.status, text: x.text, el, code: el ? fld(el, 'RespCode') : null };
    };
    let x = await sx('GetCustomers', '');
    check('SOAP GetCustomers: all customers, Count and TotalCount', x.code === '00' && fld(x.el, 'Count') === '3' && fld(x.el, 'TotalCount') === '3' && x.el.children.find((c) => c.local === 'Customers').children.length === 3, x.text.slice(0, 200));
    x = await sx('GetCustomers', '<c:MaxRows>2</c:MaxRows><c:Offset>1</c:Offset>', { ver: '1.2' });
    check('SOAP 1.2 GetCustomers: paging', x.code === '00' && fld(x.el, 'Count') === '2' && fld(x.el, 'TotalCount') === '3' && fld(x.el, 'Customers/Customer/CustId') === 'C1002');
    x = await sx('GetCustomers', '<c:MaxRows>0</c:MaxRows>');
    check('SOAP GetCustomers with MaxRows 0: HTTP 200, RespCode 12 and an Errors list naming the field', x.status === 200 && x.code === '12' && fld(x.el, 'Errors/Error/Field') === 'MaxRows');
    x = await sx('GetCustomers', '', { auth: READER });
    check('SOAP GetCustomers as reader: masked SSNs', x.code === '00' && /^\*\*\*-\*\*-\d{4}$/.test(fld(x.el, 'Customers/Customer/SSN')));
    x = await sx('GetCustomers', '', { auth: TELLER });
    check('SOAP GetCustomers as teller: full SSNs', /^\d{3}-\d{2}-\d{4}$/.test(fld(x.el, 'Customers/Customer/SSN')));

    x = await sx('CreateCustomer', '<c:FirstName>Lena</c:FirstName><c:LastName>Okafor</c:LastName><c:SSN>903-11-2222</c:SSN><c:DOB>19880214</c:DOB><c:City>Racine</c:City><c:State>WI</c:State>');
    check('SOAP CreateCustomer: ID assigned (C1004), optional elements left out', x.status === 200 && x.code === '00' && fld(x.el, 'Customer/CustId') === 'C1004' && fld(x.el, 'Customer/Email') === null && fld(x.el, 'Customer/City') === 'Racine', x.text.slice(0, 300));
    check('...and REST sees it at once', (await api('GET', '/api/v1/customers/C1004')).json.Customer.LastName === 'Okafor');
    x = await sx('CreateCustomer', '<c:CustId>C1004</c:CustId><c:FirstName>D</c:FirstName><c:LastName>U</c:LastName><c:SSN>903-11-3333</c:SSN><c:DOB>19900101</c:DOB>');
    check('SOAP CreateCustomer with a taken ID: RespCode 16', x.code === '16');
    x = await sx('CreateCustomer', '<c:FirstName></c:FirstName><c:LastName>X</c:LastName><c:SSN>123</c:SSN><c:DOB>2099-01-01</c:DOB><c:State>wisconsin</c:State>', { ver: '1.2' });
    const errFields = x.el ? findEl(x.el, 'Errors').children.map((e) => fld(e, 'Field')) : [];
    check('SOAP 1.2 CreateCustomer with bad data: RespCode 12 and every problem listed', x.code === '12' && ['FirstName', 'SSN', 'DOB', 'State'].every((f) => errFields.includes(f)), errFields);
    x = await sx('UpdateCustomer', '<c:CustId>C1004</c:CustId><c:City>Kenosha</c:City><c:Phone>555-0104</c:Phone>');
    check('SOAP UpdateCustomer changes only the elements sent', x.code === '00' && fld(x.el, 'Customer/City') === 'Kenosha' && fld(x.el, 'Customer/Phone') === '555-0104' && fld(x.el, 'Customer/FirstName') === 'Lena');
    x = await sx('UpdateCustomer', '<c:CustId>C1004</c:CustId><c:Phone/>');
    check('an empty element clears an optional field', x.code === '00' && fld(x.el, 'Customer/Phone') === null && fld(x.el, 'Customer/City') === 'Kenosha');
    x = await sx('UpdateCustomer', '<c:CustId>C1004</c:CustId><c:FirstName/>');
    check('...but a required field cannot be emptied (RespCode 12)', x.code === '12' && fld(x.el, 'Errors/Error/Field') === 'FirstName');
    x = await sx('UpdateCustomer', '<c:CustId>C1004</c:CustId><c:Nickname>L</c:Nickname>');
    check('an element that is not a field is rejected, not ignored', x.code === '12' && fld(x.el, 'Errors/Error/Field') === 'Nickname');
    x = await sx('UpdateCustomer', '<c:CustId>NOPE</c:CustId><c:City>X</c:City>');
    check('SOAP UpdateCustomer on a missing customer: RespCode 15', x.code === '15');
    x = await soap('GetCustomer', '<c:CustId>C1004</c:CustId>');
    check('the classic SOAP GetCustomer returns the edited record', tag(x.text, 'City') === 'Kenosha' && tag(x.text, 'LastName') === 'Okafor');

    x = await sx('CreateAccount', '<c:CustId>C1004</c:CustId><c:AcctType>CHK</c:AcctType><c:CurrBalCents>50000</c:CurrBalCents>');
    const sAcct = x.el && fld(x.el, 'Account/AcctNum');
    check('SOAP CreateAccount: number assigned, opening balance, available follows current', x.code === '00' && Number(sAcct) > 1000345679 && fld(x.el, 'Account/CurrBalCents') === '50000' && fld(x.el, 'Account/AvailBalCents') === '50000' && fld(x.el, 'Account/Status') === 'A', x.text.slice(0, 300));
    x = await sx('CreateAccount', '<c:CustId>NOBODY</c:CustId><c:AcctType>XXX</c:AcctType>', { ver: '1.2' });
    check('SOAP CreateAccount with a bad owner and type: RespCode 12', x.code === '12' && findEl(x.el, 'Errors').children.length === 2);
    x = await sx('CreateAccount', '<c:AcctNum>' + sAcct + '</c:AcctNum><c:CustId>C1004</c:CustId><c:AcctType>SAV</c:AcctType>');
    check('SOAP CreateAccount with a taken number: RespCode 16', x.code === '16');
    x = await sx('UpdateAccount', '<c:AcctNum>' + sAcct + '</c:AcctNum><c:CurrBalCents>62500</c:CurrBalCents>');
    check('SOAP UpdateAccount: balance change reports the ADJ amount, available moves too', x.code === '00' && fld(x.el, 'AdjustmentCents') === '12500' && fld(x.el, 'Account/AvailBalCents') === '62500');
    x = await sx('UpdateAccount', '<c:AcctNum>' + sAcct + '</c:AcctNum><c:Status>F</c:Status>');
    check('SOAP UpdateAccount: status only, no adjustment', x.code === '00' && fld(x.el, 'Account/Status') === 'F' && fld(x.el, 'AdjustmentCents') === '0');
    x = await sx('GetAccount', '<c:AcctNum>' + sAcct + '</c:AcctNum>', { ver: '1.2' });
    check('SOAP 1.2 GetAccount returns the full record including owner and open date', x.code === '00' && fld(x.el, 'Account/CustId') === 'C1004' && /^\d{8}$/.test(fld(x.el, 'Account/OpenDate')));
    x = await sx('GetAccount', '<c:AcctNum>0000000000</c:AcctNum>');
    check('SOAP GetAccount on a missing account: RespCode 14', x.code === '14');

    x = await sx('CreateTransaction', '<c:AcctNum>' + sAcct + '</c:AcctNum><c:TxnType>POS</c:TxnType><c:DrCrInd>D</c:DrCrInd><c:AmtCents>2550</c:AmtCents><c:Descr>A &amp; B &lt;shop&gt;</c:Descr>');
    const sTxn = x.el && fld(x.el, 'Transaction/TxnId');
    check('SOAP CreateTransaction: balance falls, running balance matches, special characters survive', x.code === '00' && fld(x.el, 'Account/CurrBalCents') === '59950' && fld(x.el, 'Transaction/RunBalCents') === '59950' && fld(x.el, 'Transaction/Descr') === 'A & B <shop>' && fld(x.el, 'Transaction/AcctNum') === sAcct, x.text.slice(0, 300));
    x = await sx('CreateTransaction', '<c:AcctNum>' + sAcct + '</c:AcctNum><c:TxnType>ZZZ</c:TxnType><c:DrCrInd>X</c:DrCrInd><c:AmtCents>0</c:AmtCents><c:Descr>x</c:Descr><c:PostDate>20991231</c:PostDate>');
    check('SOAP CreateTransaction with bad data: RespCode 12 and each field named', x.code === '12' && ['TxnType', 'DrCrInd', 'AmtCents', 'PostDate'].every((f) => findEl(x.el, 'Errors').children.some((e) => fld(e, 'Field') === f)));
    x = await sx('CreateTransaction', '<c:AcctNum>0000000000</c:AcctNum><c:TxnType>DEP</c:TxnType><c:DrCrInd>C</c:DrCrInd><c:AmtCents>1</c:AmtCents><c:Descr>x</c:Descr>');
    check('SOAP CreateTransaction on a missing account: RespCode 14', x.code === '14');
    x = await sx('UpdateTransaction', '<c:TxnId>' + sTxn + '</c:TxnId><c:AmtCents>3000</c:AmtCents>', { ver: '1.2' });
    check('SOAP 1.2 UpdateTransaction: only the amount changes and the balance follows', x.code === '00' && fld(x.el, 'Account/CurrBalCents') === '59500' && fld(x.el, 'Transaction/Descr') === 'A & B <shop>');
    x = await sx('GetTransaction', '<c:TxnId>' + sTxn + '</c:TxnId>');
    check('SOAP GetTransaction: the edited transaction with its account number', x.code === '00' && fld(x.el, 'Transaction/AmtCents') === '3000' && fld(x.el, 'Transaction/AcctNum') === sAcct);
    x = await sx('GetTransaction', '<c:TxnId>T9999999</c:TxnId>');
    check('SOAP GetTransaction on a missing transaction: RespCode 14', x.code === '14');
    x = await soap('GetTransactionHistory', '<c:AcctNum>' + sAcct + '</c:AcctNum><c:MaxRows>10</c:MaxRows>');
    check('the classic SOAP history shows what SOAP CRUD wrote and the running balance matches', tag(x.text, 'RowCount') === '3' && x.text.includes('OPENING BALANCE') && x.text.includes('ADMIN BALANCE ADJUSTMENT') && (await reconciles()).length === 0);

    x = await sx('DeleteCustomer', '<c:CustId>C1004</c:CustId>');
    check('SOAP DeleteCustomer is refused while accounts exist: RespCode 17 with AccountCount', x.code === '17' && fld(x.el, 'AccountCount') === '1');
    x = await sx('DeleteAccount', '<c:AcctNum>' + sAcct + '</c:AcctNum>');
    check('SOAP DeleteAccount is refused while money remains: RespCode 17 with the balance', x.code === '17' && fld(x.el, 'CurrBalCents') === '59500');
    x = await sx('DeleteTransaction', '<c:TxnId>' + sTxn + '</c:TxnId>', { ver: '1.2' });
    check('SOAP 1.2 DeleteTransaction restores the balance', x.code === '00' && fld(x.el, 'Account/CurrBalCents') === '62500' && fld(x.el, 'TxnId') === sTxn);
    x = await sx('DeleteTransaction', '<c:TxnId>' + sTxn + '</c:TxnId>');
    check('deleting it twice: RespCode 14', x.code === '14');
    x = await sx('DeleteAccount', '<c:AcctNum>' + sAcct + '</c:AcctNum><c:Force>true</c:Force>');
    check('SOAP DeleteAccount with Force: deleted with its 2 transactions', x.code === '00' && fld(x.el, 'DeletedTransactions') === '2');
    x = await sx('DeleteCustomer', '<c:CustId>C1004</c:CustId>');
    check('SOAP DeleteCustomer with no accounts left', x.code === '00' && fld(x.el, 'DeletedAccounts') === '0');
    x = await sx('DeleteCustomer', '<c:CustId>C1003</c:CustId><c:Cascade>true</c:Cascade>');
    check('SOAP DeleteCustomer with Cascade removes accounts and transactions', x.code === '00' && fld(x.el, 'DeletedAccounts') === '2' && Number(fld(x.el, 'DeletedTransactions')) > 100 && (await api('GET', '/api/v1/accounts?CustId=C1003')).json.Count === 0);
    check('REST agrees with everything SOAP did', (await api('GET', '/api/v1/customers/C1004')).status === 404 && (await api('GET', '/api/v1/customers')).json.Count === 2 && (await reconciles()).length === 0);

    for (const [who, label] of [[TELLER, 'teller'], [READER, 'reader']]) {
      for (const [op, inner] of [['CreateCustomer', '<c:FirstName>No</c:FirstName><c:LastName>Way</c:LastName><c:SSN>904-00-0009</c:SSN><c:DOB>19900101</c:DOB>'], ['UpdateAccount', '<c:AcctNum>1000123456</c:AcctNum><c:Status>F</c:Status>'], ['DeleteTransaction', '<c:TxnId>T0000001</c:TxnId>'], ['CreateTransaction', '<c:AcctNum>1000123456</c:AcctNum><c:TxnType>DEP</c:TxnType><c:DrCrInd>C</c:DrCrInd><c:AmtCents>1</c:AmtCents><c:Descr>x</c:Descr>']]) {
        const y = await sx(op, inner, { auth: who });
        check(label + ' cannot call SOAP ' + op + ': HTTP 403 with a Fault, nothing changed', y.status === 403 && y.text.includes('Not authorized'), y.status);
      }
    }
    x = await sx('DeleteCustomer', '<c:CustId>C1001</c:CustId><c:Cascade>true</c:Cascade>', { ver: '1.2', auth: TELLER });
    check('teller over SOAP 1.2: refused with a Sender fault, C1001 still exists', x.status === 403 && x.text.includes('Sender') && (await api('GET', '/api/v1/customers/C1001')).status === 200);
    x = await sx('GetAccount', '<c:AcctNum>1000123456</c:AcctNum>', { auth: READER });
    check('reader can still use the read operations (GetAccount)', x.code === '00');
    x = await sx('GetCustomers', '', { auth: null });
    check('SOAP CRUD operations need credentials like every other operation (401)', x.status === 401);
    await api('POST', '/admin/reset');

    // ======================================================================= the web app page
    r = await request(PORT, 'GET', '/backend_webapp');
    const csp = r.headers['content-security-policy'] || '';
    const nonce = (/'nonce-([^']+)'/.exec(csp) || [])[1];
    check('GET /backend_webapp serves an HTML page without credentials', r.status === 200 && /^text\/html/.test(r.headers['content-type']) && r.text.includes('<title>'), r.status);
    check('the CSP carries a nonce that matches the inline script and style tags', !!nonce && r.text.includes('<script nonce="' + nonce + '">') && r.text.includes('<style nonce="' + nonce + '">') && !r.text.includes('__CSP_NONCE__'), csp);
    check('the CSP forbids external loads and framing (connect-src self, default-src none, frame-ancestors none)', /default-src 'none'/.test(csp) && /connect-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp) && !/unsafe-inline|unsafe-eval/.test(csp), csp);
    check('page is not frameable and sends no referrer', r.headers['x-frame-options'] === 'DENY' && r.headers['referrer-policy'] === 'no-referrer');
    const r2 = await request(PORT, 'GET', '/backend_webapp/');
    check('a fresh nonce on every response (trailing slash works too)', r2.status === 200 && (/'nonce-([^']+)'/.exec(r2.headers['content-security-policy']) || [])[1] !== nonce);
    r = await request(PORT, 'GET', '/');
    check('GET / lists the web app', JSON.parse(r.text).webapp === 'http://localhost:' + PORT + '/backend_webapp' || /\/backend_webapp$/.test(JSON.parse(r.text).webapp), r.text);
    r = await request(PORT + 1, 'GET', '/backend_webapp');
    check('CORE_WEBAPP=false: the page is not served (404)', r.status === 404);
    r = await request(PORT + 1, 'GET', '/');
    check('CORE_WEBAPP=false: GET / does not advertise it', !JSON.parse(r.text).webapp);
    check('banner announces the web app when enabled', A.logs().includes('Web app') && A.logs().includes('/backend_webapp') && !B.logs().includes('Web app'));
    await sleep(100);
    check('CRUD changes are audit-logged with the user', /AUDIT created customer C1004 by demo_admin via basic/.test(A.logs()) && /AUDIT deleted account/.test(A.logs()), A.logs().split('\n').filter((l) => l.startsWith('AUDIT')).slice(0, 4));
  } finally {
    A.stop(); B.stop(); D.stop();
  }
  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.log('FAIL unexpected error: ' + (e && e.stack ? e.stack : e)); process.exit(1); });
