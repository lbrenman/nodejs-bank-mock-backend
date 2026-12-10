#!/usr/bin/env node
/**
 * Tests for seed.js (the demo data generator). Pure unit tests, no server needed:  node seed_test.js
 */
'use strict';
const { buildSeed, MIN_CUSTOMERS, MAX_CUSTOMERS, DEFAULT_CUSTOMERS } = require('./seed');

let passes = 0;
let failures = 0;
function check(name, cond, extra) {
  if (cond) { passes++; console.log('PASS ' + name); }
  else { failures++; console.log('FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra).slice(0, 300) : '')); }
}
const signed = (t) => (t.DrCrInd === 'C' ? t.AmtCents : -t.AmtCents);
const validYmd = (s) => {
  if (!/^\d{8}$/.test(s)) return false;
  const y = +s.slice(0, 4), m = +s.slice(4, 6), d = +s.slice(6, 8);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return y >= 1900 && dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};
const TXN_TYPES = ['DEP', 'WDL', 'XFR', 'FEE', 'POS', 'ACH', 'ADJ'];
const CUSTOMER_ORDER = ['CustId', 'FirstName', 'LastName', 'SSN', 'DOB', 'Email', 'Phone', 'AddrLine1', 'City', 'State', 'Zip'];

// ------------------------------------------------------------------ the knobs
check('size limits are 3 to 500, default 30', MIN_CUSTOMERS === 3 && MAX_CUSTOMERS === 500 && DEFAULT_CUSTOMERS === 30);
check('no argument gives the default size', Object.keys(buildSeed().customers).length === 30);
check('sizes below the minimum or garbage fall back sensibly', Object.keys(buildSeed({ customers: 1 }).customers).length === 3 && Object.keys(buildSeed({ customers: 'abc' }).customers).length === 30 && Object.keys(buildSeed({ customers: 99999 }).customers).length === 500);
check('the same size always gives byte-identical data (deterministic)', JSON.stringify(buildSeed({ customers: 40 })) === JSON.stringify(buildSeed({ customers: 40 })));
check('a bigger set contains the smaller one unchanged for the first customers', (() => {
  const a = buildSeed({ customers: 10 }); const b = buildSeed({ customers: 25 });
  return Object.keys(a.customers).every((k) => JSON.stringify(a.customers[k]) === JSON.stringify(b.customers[k]));
})());

// ------------------------------------------------------------------ the hand-made originals are preserved
const small = buildSeed({ customers: 3 });
const bal = (n) => small.accounts[n].CurrBalCents;
check('C1001 to C1003 with the same names and SSNs as before', ['C1001', 'C1002', 'C1003'].every((k) => small.customers[k]) && small.customers.C1001.LastName === 'Gonzalez' && small.customers.C1002.SSN === '901-45-6789' && small.customers.C1003.City === 'Chicago');
check('the six original accounts keep their account numbers and balances', bal('1000123456') === 254312 && bal('1000123457') === 1250000 && bal('1000234567') === 87654 && bal('1000234568') === 540025 && bal('1000345678') === 1523399 && bal('1000345679') === 25000 && Object.keys(small.accounts).length === 6);
check('available balances and the frozen account are unchanged', small.accounts['1000123456'].AvailBalCents === 249312 && small.accounts['1000345679'].Status === 'F' && small.accounts['1000345679'].AvailBalCents === 0);
const orig = { T0000001: ['1000123456', '20261102', 'PAYROLL ACME CORP', 312500], T0000010: ['1000123456', '20261205', 'ELECTRONICS PLAZA', 15075], T0000014: ['1000234567', '20261103', 'PAYROLL NORTHSTAR LLC', 180000], T0000029: ['1000345679', '20261001', 'BRANCH DEPOSIT', 25000] };
check('the original transactions keep their IDs, dates, descriptions and amounts', Object.keys(orig).every((id) => {
  const [acct, date, descr, amt] = orig[id]; const t = small.txns[acct].find((x) => x.TxnId === id);
  return t && t.PostDate === date && t.Descr === descr && t.AmtCents === amt;
}));
check('the newest transaction of C1001 checking is still the $150.75 purchase with the current balance', (() => { const l = small.txns['1000123456']; const t = l[l.length - 1]; return t.TxnId === 'T0000010' && t.RunBalCents === 254312; })());

// ------------------------------------------------------------------ invariants over several sizes
for (const n of [3, 30, 120]) {
  const s = buildSeed({ customers: n });
  const accts = Object.values(s.accounts);
  const issues = [];
  const ids = new Set();
  for (const a of accts) {
    const list = s.txns[a.AcctNum];
    if (!s.customers[a.CustId]) issues.push(a.AcctNum + ': owner missing');
    if (!/^\d{10}$/.test(a.AcctNum)) issues.push(a.AcctNum + ': bad number');
    if (!['CHK', 'SAV'].includes(a.AcctType) || !['A', 'C', 'F'].includes(a.Status)) issues.push(a.AcctNum + ': bad type/status');
    if (!validYmd(a.OpenDate)) issues.push(a.AcctNum + ': bad OpenDate');
    if (list.length && list[list.length - 1].RunBalCents !== a.CurrBalCents) issues.push(a.AcctNum + ': newest running balance differs from current');
    if (a.Status === 'C' && (a.CurrBalCents !== 0 || a.AvailBalCents !== 0)) issues.push(a.AcctNum + ': closed account holds money');
    if (a.AvailBalCents > a.CurrBalCents) issues.push(a.AcctNum + ': available exceeds current');
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (ids.has(t.TxnId)) issues.push('duplicate ' + t.TxnId); ids.add(t.TxnId);
      if (!/^T\d{7}$/.test(t.TxnId)) issues.push(t.TxnId + ': bad id');
      if (!validYmd(t.PostDate) || t.PostDate < a.OpenDate) issues.push(t.TxnId + ': bad date ' + t.PostDate);
      if (!TXN_TYPES.includes(t.TxnType) || !['D', 'C'].includes(t.DrCrInd)) issues.push(t.TxnId + ': bad type or direction');
      if (!Number.isSafeInteger(t.AmtCents) || t.AmtCents <= 0) issues.push(t.TxnId + ': bad amount');
      if (!t.Descr || t.Descr.length > 40) issues.push(t.TxnId + ': bad description');
      if (t.RunBalCents < 0) issues.push(t.TxnId + ': negative running balance');
      if (i > 0) {
        const p = list[i - 1];
        if (t.PostDate < p.PostDate || (t.PostDate === p.PostDate && t.TxnId < p.TxnId)) issues.push(t.TxnId + ': out of (date, id) order');
        if (t.RunBalCents - signed(t) !== p.RunBalCents) issues.push(t.TxnId + ': running balance chain broken');
      }
      if (Object.keys(t).join() !== 'TxnId,PostDate,TxnType,DrCrInd,AmtCents,Descr,RunBalCents') issues.push(t.TxnId + ': field order');
    }
    if (Object.keys(a).join() !== 'AcctNum,CustId,AcctType,Status,CurrBalCents,AvailBalCents,OpenDate') issues.push(a.AcctNum + ': account field order');
  }
  check('N=' + n + ': every history reconciles, never goes negative, is in order, with valid dates, types and amounts', issues.length === 0, issues.slice(0, 4));
  check('N=' + n + ': counter equals the number of transactions', s.txnCounter === ids.size && s.confirmCounter === 0, [s.txnCounter, ids.size]);
}

// ------------------------------------------------------------------ the customers are valid and varied
const big = buildSeed({ customers: 200 });
const custs = Object.values(big.customers);
const problems = [];
for (const c of custs) {
  const keys = Object.keys(c);
  if (keys.join() !== CUSTOMER_ORDER.filter((k) => keys.includes(k)).join()) problems.push(c.CustId + ': field order ' + keys.join());
  if (!/^C\d+$/.test(c.CustId) || !c.FirstName || c.FirstName.length > 40 || !c.LastName || c.LastName.length > 40) problems.push(c.CustId + ': names or id');
  if (!/^\d{3}-\d{2}-\d{4}$/.test(c.SSN) || !c.SSN.startsWith('9')) problems.push(c.CustId + ': SSN ' + c.SSN);
  if (!validYmd(c.DOB) || c.DOB > '20080101') problems.push(c.CustId + ': DOB ' + c.DOB);
  if (c.Email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.Email)) problems.push(c.CustId + ': email');
  if (c.Phone && !/^[0-9+()\-. ]{1,20}$/.test(c.Phone)) problems.push(c.CustId + ': phone');
  if (c.State && !/^[A-Z]{2}$/.test(c.State)) problems.push(c.CustId + ': state');
  if (c.Zip && !/^\d{5}(-\d{4})?$/.test(c.Zip)) problems.push(c.CustId + ': zip');
}
check('200 customers all pass the CRUD validation rules and keep the schema field order', problems.length === 0, problems.slice(0, 4));
check('customer IDs run C1001, C1002, ... in order', custs.every((c, i) => c.CustId === 'C' + (1001 + i)));
check('SSNs are unique and in the never-issued 9xx range', new Set(custs.map((c) => c.SSN)).size === custs.length && custs.every((c) => c.SSN.startsWith('9')));
check('full names are unique among the first 100 customers', new Set(custs.slice(0, 100).map((c) => c.FirstName + ' ' + c.LastName)).size === 100);
const gen = custs.slice(3);
check('optional fields vary, so some customers lack email, phone, address or city (exercises optional SOAP elements)',
  gen.some((c) => !c.Email) && gen.some((c) => !c.Phone) && gen.some((c) => !c.AddrLine1) && gen.some((c) => !c.City) && gen.some((c) => c.Email && c.Phone && c.AddrLine1 && c.City));
check('account numbers are unique', new Set(Object.keys(big.accounts)).size === Object.keys(big.accounts).length);

// ------------------------------------------------------------------ richer than before
const def = buildSeed();
const accts = Object.values(def.accounts);
const chk = accts.filter((a) => a.AcctType === 'CHK' && a.Status === 'A').map((a) => def.txns[a.AcctNum].length);
const sav = accts.filter((a) => a.AcctType === 'SAV' && a.Status === 'A').map((a) => def.txns[a.AcctNum].length);
const avg = (l) => l.reduce((x, y) => x + y, 0) / l.length;
check('default set: 30 customers and about 50 accounts', Object.keys(def.customers).length === 30 && accts.length >= 45 && accts.length <= 70, accts.length);
check('every customer has at least one account', Object.keys(def.customers).every((id) => accts.some((a) => a.CustId === id)));
check('active checking accounts average well over 60 transactions, none under 20', avg(chk) > 60 && Math.min(...chk) >= 20, [avg(chk), Math.min(...chk)]);
check('active savings accounts have a real history too (average over 8)', avg(sav) > 8, avg(sav));
check('the originals now have long histories as well (C1001 checking over 60 rows, up from 10)', def.txns['1000123456'].length > 60);
check('the default set has frozen and closed accounts, and every closed one ended at zero', accts.some((a) => a.Status === 'F') && accts.some((a) => a.Status === 'C') && accts.filter((a) => a.Status === 'C').every((a) => a.CurrBalCents === 0));
check('the default set has more than 3000 transactions in total', def.txnCounter > 3000, def.txnCounter);
check('every account type, direction and transaction type the system supports appears', (() => {
  const seen = new Set(); Object.values(def.txns).forEach((l) => l.forEach((t) => seen.add(t.TxnType + t.DrCrInd)));
  return ['ACHC', 'ACHD', 'POSD', 'WDLD', 'FEED', 'XFRC', 'XFRD', 'DEPC'].every((k) => seen.has(k));
})());
const t0 = Date.now(); buildSeed({ customers: 500 });
check('the largest set (500 customers) builds in well under a second', Date.now() - t0 < 1000, Date.now() - t0);

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
