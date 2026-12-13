'use strict';
/**
 * Deterministic demo data for the legacy core mock. Zero dependencies.
 *
 *   buildSeed({ customers: 30, asOf: '20261215' }) -> { customers, accounts, txns, txnCounter, confirmCounter }
 *   asOf (optional, YYYYMMDD) moves every transaction date forward by the same number of days so the newest history ends on
 *   that day instead of on ANCHOR. Amounts, balances, running balances and IDs do not change. Omitted, earlier than ANCHOR
 *   or invalid = the fixed data set. rollForward(state, days) does the same to a state that already exists.
 *
 * The first three customers (C1001 to C1003) are hand-made and keep exactly the balances and the newest transactions
 * that earlier versions had. Every account also gets a longer, realistic history, and further customers are generated
 * (C1004 and up) from a fixed random seed, so the same size always gives the same data.
 *
 * Guarantees, checked by seed_test.js: every account's history reconciles (newest running balance equals the current
 * balance), no running balance is ever negative, dates are real and not before the account opened, every record passes
 * the same validation the admin CRUD API applies, and field order matches the WSDL's schema.
 */

const MIN_CUSTOMERS = 3;
const MAX_CUSTOMERS = 500;
const DEFAULT_CUSTOMERS = 30;
const HISTORY_END = '20261208';          // the newest generated transaction is on or before this day
const ANCHOR = HISTORY_END;              // the date the built-in data is "as of"; buildSeed({ asOf }) moves everything forward from here

const pad2 = (n) => String(n).padStart(2, '0');
const pad7 = (n) => String(n).padStart(7, '0');
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ymd = (d) => String(d.getUTCFullYear()) + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate());
const parseYmd = (s) => new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)));
function* dayRange(from, to) { for (let d = parseYmd(from); ymd(d) <= to; d = new Date(d.getTime() + 86400000)) yield d; }
const isYmd = (s) => typeof s === 'string' && /^\d{8}$/.test(s) && ymd(parseYmd(s)) === s;
const daysBetween = (a, b) => Math.round((parseYmd(b) - parseYmd(a)) / 86400000);
const addDays = (s, n) => ymd(new Date(parseYmd(s).getTime() + n * 86400000));
const signed = (t) => (t.DrCrInd === 'C' ? t.AmtCents : -t.AmtCents);

const FIRST = ['Aaliyah', 'Aiden', 'Amara', 'Andre', 'Beatriz', 'Caleb', 'Camila', 'Dario', 'Elena', 'Emeka', 'Fatima', 'Gabriel', 'Hana', 'Isaac', 'Ingrid', 'Jamal', 'Kenji', 'Leila', 'Marcus', 'Nadia',
  'Omar', 'Priscilla', 'Quinn', 'Rafael', 'Sofia', 'Tomas', 'Uma', 'Victor', 'Wendy', 'Xavier', 'Yusuf', 'Zara', 'Daniel', 'Grace', 'Henry', 'Imani', 'Jonas', 'Kira', 'Liam', 'Mei'];
const LAST = ['Abara', 'Bergstrom', 'Castillo', 'Dubois', 'Eriksen', 'Fitzgerald', 'Gupta', 'Hoffmann', 'Ibrahim', 'Jankowski', 'Kowalski', 'Lindqvist', 'Moreau', 'Nakamura', 'Okonkwo', 'Petrov', 'Quintero',
  'Rossi', 'Sandoval', 'Tanaka', 'Underwood', 'Vasquez', 'Whitaker', 'Xu', 'Yamamoto', 'Zielinski', 'Adeyemi', 'Brennan', 'Choi', 'Delgado', 'Evans', 'Fontaine', 'Garcia', 'Hughes', 'Iyer', 'Jensen', 'Khan', 'Lopez', 'Murphy', 'Nguyen'];
const PLACES = [['Milwaukee', 'WI', '53202'], ['Madison', 'WI', '53703'], ['Chicago', 'IL', '60607'], ['Minneapolis', 'MN', '55401'], ['Des Moines', 'IA', '50309'], ['Detroit', 'MI', '48226'],
  ['Green Bay', 'WI', '54301'], ['Racine', 'WI', '53403'], ['Rockford', 'IL', '61101'], ['St. Paul', 'MN', '55102'], ['Ann Arbor', 'MI', '48104'], ['Cedar Rapids', 'IA', '52401'],
  ['Indianapolis', 'IN', '46204'], ['Columbus', 'OH', '43215'], ['Kenosha', 'WI', '53140'], ['Evanston', 'IL', '60201']];
const STREETS = ['Harbor View Dr', 'Lakeshore Ave', 'Market St', 'Maple Ln', 'Cedar Ct', 'Oak Ridge Rd', 'Mill Rd', 'Union St', 'Prairie Way', 'Sunset Blvd', 'River Rd', 'Elm St'];
const EMPLOYERS = ['ACME CORP', 'NORTHSTAR LLC', 'GLOBEX INC', 'INITECH', 'UMBRELLA HEALTH', 'CONTOSO LTD', 'WAYNE LOGISTICS', 'STARK ENERGY', 'HOOLI SOFTWARE', 'PIED PIPER', 'DUNDER SUPPLY', 'VANDELAY IMPORTS'];
const LANDLORDS = ['RENT LAKESHORE PROPERTIES', 'RENT SOUTH LOOP APTS', 'RENT MAPLE GROVE APTS', 'RENT CEDAR HOLLOW MGMT', 'MORTGAGE HARBOR LENDING', 'MORTGAGE PRAIRIE BANK', 'RENT RIVERSIDE LOFTS'];
const TELCOS = ['MOBILEONE WIRELESS', 'FIBERNET INTERNET', 'CLEARLINE TELECOM'];
const SUBS = [['STREAMFLIX SUBSCRIPTION', 899, 1599], ['MUSICBOX PREMIUM', 999, 1299], ['CLOUDSTORE 200GB', 299, 299], ['NEWS DAILY DIGITAL', 1000, 1500], ['FITNESS CLUB DUES', 2500, 6500]];
const GROCERS = ['GROCERY MART', 'FRESH FOODS MARKET', 'PANTRY PLUS', 'CORNER GROCER'];
const FUEL = ['FUEL STOP', 'QUICK GAS', 'ROUTE 12 FUEL'];
const DINING = ['COFFEE & CO', 'RESTAURANT CASA LUNA', 'NOODLE HOUSE', 'BURGER BARN', 'PIZZA PALACE', 'BAKERY ON MAIN', 'TACO CORNER'];
const SHOPS = ['ELECTRONICS PLAZA', 'ONLINE MARKETPLACE', 'HARDWARE DEPOT', 'PHARMACY EXPRESS', 'HOME GOODS OUTLET', 'BOOKSTORE', 'PET SUPPLY CO'];

const pick = (rnd, list) => list[Math.floor(rnd() * list.length)];
const int = (rnd, lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

// ---------------------------------------------------------------------------------------------------------------
// The hand-made original data (unchanged from earlier versions)
// ---------------------------------------------------------------------------------------------------------------
function originalData() {
  const customers = {
    C1001: { CustId: 'C1001', FirstName: 'Maria', LastName: 'Gonzalez', SSN: '900-12-3456', DOB: '19820614',
      Email: 'maria.gonzalez@example.com', Phone: '555-0101', AddrLine1: '120 Harbor View Dr', City: 'Milwaukee', State: 'WI', Zip: '53202' },
    C1002: { CustId: 'C1002', FirstName: 'James', LastName: 'Whitfield', SSN: '901-45-6789', DOB: '19750302',
      Email: 'james.whitfield@example.com', Phone: '555-0102', AddrLine1: '48 Lakeshore Ave', City: 'Madison', State: 'WI', Zip: '53703' },
    C1003: { CustId: 'C1003', FirstName: 'Priya', LastName: 'Raman', SSN: '902-78-1234', DOB: '19910927',
      Email: 'priya.raman@example.com', Phone: '555-0103', AddrLine1: '900 Market St, Apt 5B', City: 'Chicago', State: 'IL', Zip: '60607' },
  };
  const acctRows = [
    ['1000123456', 'C1001', 'CHK', 'A', 254312, 249312, '20120305'],
    ['1000123457', 'C1001', 'SAV', 'A', 1250000, 1250000, '20120305'],
    ['1000234567', 'C1002', 'CHK', 'A', 87654, 87654, '20180719'],
    ['1000234568', 'C1002', 'SAV', 'A', 540025, 540025, '20180719'],
    ['1000345678', 'C1003', 'CHK', 'A', 1523399, 1500000, '20200114'],
    ['1000345679', 'C1003', 'SAV', 'F', 25000, 0, '20200114'], // frozen: demos RespCode 62
  ];
  const templates = {
    1000123456: [
      ['20261102', 'ACH', 'C', 312500, 'PAYROLL ACME CORP'],
      ['20261103', 'POS', 'D', 8421, 'GROCERY MART #214'],
      ['20261105', 'ACH', 'D', 125000, 'MORTGAGE HARBOR LENDING'],
      ['20261107', 'POS', 'D', 4599, 'COFFEE & CO'],
      ['20261112', 'FEE', 'D', 1200, 'MONTHLY SERVICE FEE'],
      ['20261116', 'POS', 'D', 6350, 'FUEL STOP 88'],
      ['20261119', 'XFR', 'D', 20000, 'TRANSFER TO SAVINGS'],
      ['20261126', 'ACH', 'D', 8999, 'STREAMFLIX SUBSCRIPTION'],
      ['20261202', 'ACH', 'C', 312500, 'PAYROLL ACME CORP'],
      ['20261205', 'POS', 'D', 15075, 'ELECTRONICS PLAZA'],
    ],
    1000123457: [
      ['20261101', 'DEP', 'C', 50000, 'BRANCH DEPOSIT'],
      ['20261119', 'XFR', 'C', 20000, 'TRANSFER FROM CHECKING'],
      ['20261130', 'DEP', 'C', 1523, 'INTEREST PAYMENT'],
    ],
    1000234567: [
      ['20261103', 'ACH', 'C', 180000, 'PAYROLL NORTHSTAR LLC'],
      ['20261104', 'ACH', 'D', 95000, 'RENT LAKESHORE PROPERTIES'],
      ['20261109', 'POS', 'D', 3299, 'PHARMACY EXPRESS'],
      ['20261114', 'POS', 'D', 7810, 'HARDWARE DEPOT'],
      ['20261120', 'WDL', 'D', 20000, 'ATM WITHDRAWAL'],
      ['20261203', 'ACH', 'C', 180000, 'PAYROLL NORTHSTAR LLC'],
    ],
    1000234568: [
      ['20261015', 'DEP', 'C', 100000, 'BRANCH DEPOSIT'],
      ['20261130', 'DEP', 'C', 1025, 'INTEREST PAYMENT'],
    ],
    1000345678: [
      ['20261101', 'ACH', 'C', 450000, 'PAYROLL GLOBEX INC'],
      ['20261106', 'POS', 'D', 21999, 'AIRLINE TICKETS'],
      ['20261110', 'POS', 'D', 5875, 'RESTAURANT CASA LUNA'],
      ['20261118', 'ACH', 'D', 140000, 'RENT SOUTH LOOP APTS'],
      ['20261121', 'POS', 'D', 9640, 'ONLINE MARKETPLACE'],
      ['20261201', 'ACH', 'C', 450000, 'PAYROLL GLOBEX INC'],
      ['20261207', 'POS', 'D', 12500, 'CONCERT TICKETS'],
    ],
    1000345679: [['20261001', 'DEP', 'C', 25000, 'BRANCH DEPOSIT']],
  };
  return { customers, acctRows, templates };
}

// Two seeded checking accounts used to imply a negative balance before their first listed transaction. One extra,
// later transfer each lifts every earlier balance by that amount (balances after it are unchanged).
const FIX_ROWS = {
  '1000123456': ['20261203', 'XFR', 'D', 250000, 'TRANSFER TO BROKERAGE'],
  '1000234567': ['20261204', 'XFR', 'D', 170000, 'TRANSFER TO BROKERAGE'],
};
// How the originals' older history behaves (matches the habits visible in their existing rows)
const ORIGINAL_PROFILES = {
  '1000123456': { payDays: [2], pay: 312500, employer: 'ACME CORP', rentDay: 5, rent: 125000, rentName: 'MORTGAGE HARBOR LENDING', electric: 9000, phone: 7500, phoneName: 'MOBILEONE WIRELESS', subDay: 26, subs: [['STREAMFLIX SUBSCRIPTION', 8999, 8999]], fee: true, cap: 450000, keep: 200000 },
  '1000234567': { payDays: [3], pay: 180000, employer: 'NORTHSTAR LLC', rentDay: 4, rent: 95000, rentName: 'RENT LAKESHORE PROPERTIES', electric: 7500, phone: 5500, phoneName: 'FIBERNET INTERNET', subDay: 22, subs: [['MUSICBOX PREMIUM', 999, 999]], fee: false, cap: 270000, keep: 100000 },
  '1000345678': { payDays: [1], pay: 450000, employer: 'GLOBEX INC', rentDay: 18, rent: 140000, rentName: 'RENT SOUTH LOOP APTS', electric: 8800, phone: 6900, phoneName: 'MOBILEONE WIRELESS', subDay: 24, subs: [['CLOUDSTORE 200GB', 299, 299]], fee: false, cap: 700000, keep: 300000 },
};

// ---------------------------------------------------------------------------------------------------------------
// Forward simulation of an account's history. Debits that would overdraw are skipped, so balances stay non-negative.
// ---------------------------------------------------------------------------------------------------------------
function simChecking(rnd, p, opening, from, to) {
  const rows = [];
  let bal = opening;
  const add = (d, type, dc, amt, descr) => {
    amt = Math.round(amt);
    if (amt <= 0 || (dc === 'D' && amt > bal)) return;
    bal += dc === 'C' ? amt : -amt;
    rows.push({ PostDate: ymd(d), TxnType: type, DrCrInd: dc, AmtCents: amt, Descr: descr.slice(0, 40) });
  };
  for (const d of dayRange(from, to)) {
    const dom = d.getUTCDate();
    if (p.payDays.includes(dom)) add(d, 'ACH', 'C', p.pay * (rnd() < 0.08 ? 1 + rnd() * 0.12 : 1), 'PAYROLL ' + p.employer);
    if (dom === p.rentDay) add(d, 'ACH', 'D', p.rent, p.rentName);
    if (dom === 10) add(d, 'ACH', 'D', p.electric * (0.7 + rnd() * 0.8), 'ELECTRIC UTILITY');
    if (dom === 18) add(d, 'ACH', 'D', p.phone, p.phoneName);
    if (dom === p.subDay) for (const s of p.subs) add(d, 'ACH', 'D', s[1] + rnd() * (s[2] - s[1]), s[0]);
    if (dom === 12 && p.fee) add(d, 'FEE', 'D', 1200, 'MONTHLY SERVICE FEE');
    if (rnd() < 0.16) add(d, 'POS', 'D', 2500 + rnd() * 11500, pick(rnd, GROCERS) + ' #' + int(rnd, 100, 499));
    if (rnd() < 0.08) add(d, 'POS', 'D', 3000 + rnd() * 4500, pick(rnd, FUEL) + ' #' + int(rnd, 10, 99));
    if (rnd() < 0.12) add(d, 'POS', 'D', 800 + rnd() * 5700, pick(rnd, DINING));
    if (rnd() < 0.05) add(d, 'POS', 'D', 1500 + rnd() * 23500, pick(rnd, SHOPS));
    if (rnd() < 0.04) add(d, 'WDL', 'D', 2000 * int(rnd, 1, 5), 'ATM WITHDRAWAL');
    if (dom === 27 && bal > p.cap) add(d, 'XFR', 'D', bal - p.keep, 'TRANSFER TO SAVINGS');
  }
  return { rows, bal };
}
function simSavings(rnd, opening, from, to) {
  const rows = [];
  let bal = opening;
  const rate = 0.0005 + rnd() * 0.004;
  const add = (d, type, dc, amt, descr) => {
    amt = Math.round(amt);
    if (amt <= 0 || (dc === 'D' && amt > bal)) return;
    bal += dc === 'C' ? amt : -amt;
    rows.push({ PostDate: ymd(d), TxnType: type, DrCrInd: dc, AmtCents: amt, Descr: descr });
  };
  for (const d of dayRange(from, to)) {
    const dom = d.getUTCDate();
    if (dom === 20 && rnd() < 0.75) add(d, 'XFR', 'C', 5000 * int(rnd, 1, 20), 'TRANSFER FROM CHECKING');
    if (dom === 28) add(d, 'DEP', 'C', Math.max(1, bal * rate / 12), 'INTEREST PAYMENT');
    if (rnd() < 0.006) add(d, 'DEP', 'C', 10000 + rnd() * 190000, 'BRANCH DEPOSIT');
    if (rnd() < 0.012) add(d, 'XFR', 'D', 10000 + rnd() * 140000, 'TRANSFER TO CHECKING');
  }
  return { rows, bal };
}

function makeCustomer(i, rnd) {
  const first = FIRST[(i * 7) % FIRST.length];
  const last = LAST[(i * 11 + Math.floor(i / FIRST.length)) % LAST.length];
  const place = PLACES[(i * 5) % PLACES.length];
  const c = {
    CustId: 'C' + (1000 + i), FirstName: first, LastName: last,
    SSN: '9' + pad2(10 + (i % 80)) + '-' + pad2(10 + (Math.floor(i / 80) % 80)) + '-' + String(1000 + i).padStart(4, '0'),
    DOB: String(1950 + int(rnd, 0, 53)) + pad2(int(rnd, 1, 12)) + pad2(int(rnd, 1, 28)),
  };
  if (rnd() < 0.88) c.Email = (first + '.' + last).toLowerCase() + (i % 3 === 0 ? String(i) : '') + '@' + ['example.com', 'example.org', 'example.net'][i % 3];
  if (rnd() < 0.85) c.Phone = '555-01' + pad2(i % 100);
  if (rnd() < 0.90) c.AddrLine1 = String(100 + ((i * 37) % 900)) + ' ' + STREETS[i % STREETS.length];
  if (rnd() < 0.92) { c.City = place[0]; c.State = place[1]; c.Zip = place[2]; }
  return c;
}

function buildSeed(opts) {
  const requested = Number(opts && opts.customers);
  const N = Math.max(MIN_CUSTOMERS, Math.min(MAX_CUSTOMERS, Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : DEFAULT_CUSTOMERS));
  const rnd = mulberry32(20261209);
  const orig = originalData();
  const customers = {};
  const accounts = {};
  const rowsByAcct = {};
  let counter = 0;
  const nextId = () => 'T' + pad7(++counter);
  const addRow = (acct, r) => { rowsByAcct[acct].push(Object.assign({ TxnId: nextId() }, r)); };

  // ---- the originals: customers, accounts, and exactly the rows earlier versions had (IDs T0000001 to T0000029)
  Object.keys(orig.customers).forEach((k) => { customers[k] = orig.customers[k]; });
  for (const r of orig.acctRows) {
    accounts[r[0]] = { AcctNum: r[0], CustId: r[1], AcctType: r[2], Status: r[3], CurrBalCents: r[4], AvailBalCents: r[5], OpenDate: r[6] };
    rowsByAcct[r[0]] = [];
  }
  for (const acct of Object.keys(orig.templates)) {
    for (const [date, type, dc, amt, descr] of orig.templates[acct]) addRow(acct, { PostDate: date, TxnType: type, DrCrInd: dc, AmtCents: amt, Descr: descr });
  }
  for (const acct of Object.keys(FIX_ROWS)) {
    const [date, type, dc, amt, descr] = FIX_ROWS[acct];
    addRow(acct, { PostDate: date, TxnType: type, DrCrInd: dc, AmtCents: amt, Descr: descr });
  }
  // ---- older history for the originals, anchored so it joins their first listed row exactly
  for (const acct of Object.keys(orig.templates)) {
    const a = accounts[acct];
    const tail = rowsByAcct[acct];
    const startBal = a.CurrBalCents - tail.reduce((s, t) => s + signed(t), 0);   // balance before the first listed row
    if (startBal <= 0) continue;
    const isChecking = a.AcctType === 'CHK';
    const sim = isChecking
      ? simChecking(rnd, ORIGINAL_PROFILES[acct], Math.round(startBal * 0.6 + 150000), '20260601', '20261031')
      : simSavings(rnd, Math.round(startBal * (0.86 + rnd() * 0.1)), '20260601', '20261031');
    sim.rows.forEach((r) => addRow(acct, r));
    const diff = startBal - sim.bal;
    if (diff !== 0) {
      addRow(acct, { PostDate: '20261031', TxnType: isChecking ? 'XFR' : (diff > 0 ? 'DEP' : 'XFR'), DrCrInd: diff > 0 ? 'C' : 'D', AmtCents: Math.abs(diff),
        Descr: isChecking ? (diff > 0 ? 'TRANSFER FROM SAVINGS' : 'TRANSFER TO SAVINGS') : (diff > 0 ? 'BRANCH DEPOSIT' : 'TRANSFER TO CHECKING') });
    }
  }

  // ---- generated customers
  let nextAcct = 1000400001;
  for (let i = 4; i <= N; i++) {
    const c = makeCustomer(i, rnd);
    customers[c.CustId] = c;
    const specs = [];
    const hasChk = rnd() < 0.9;
    const hasSav = rnd() < 0.65;
    if (hasChk || !hasSav) specs.push({ type: 'CHK', status: 'A' });
    if (hasSav) specs.push({ type: 'SAV', status: rnd() < 0.07 ? 'F' : 'A' });
    if (rnd() < 0.08) specs.push({ type: rnd() < 0.5 ? 'CHK' : 'SAV', status: 'C' });
    for (const sp of specs) {
      const num = String(nextAcct++);
      const open = String(int(rnd, 2009, 2024)) + pad2(int(rnd, 1, 12)) + pad2(int(rnd, 1, 28));
      const from = '202605' + pad2(int(rnd, 15, 28));
      const start = rnd() < 0.5 ? from : '2026' + pad2(int(rnd, 6, 8)) + pad2(int(rnd, 1, 28));
      const end = sp.status === 'C' ? '2026' + pad2(int(rnd, 9, 11)) + pad2(int(rnd, 1, 28)) : HISTORY_END;
      rowsByAcct[num] = [];
      let sim;
      if (sp.type === 'CHK') {
        const monthly = (2400 + int(rnd, 0, 4400)) * 100;
        const semi = rnd() < 0.6;
        const p = {
          payDays: semi ? [1, 15] : [1 + int(rnd, 0, 5)], pay: semi ? monthly / 2 : monthly, employer: pick(rnd, EMPLOYERS),
          rentDay: int(rnd, 2, 8), rent: Math.round(monthly * (0.2 + rnd() * 0.18) / 100) * 100, rentName: pick(rnd, LANDLORDS),
          electric: 6000 + int(rnd, 0, 9000), phone: 5500 + int(rnd, 0, 4500), phoneName: pick(rnd, TELCOS), subDay: int(rnd, 20, 26),
          subs: [pick(rnd, SUBS)].concat(rnd() < 0.4 ? [pick(rnd, SUBS)] : []), fee: rnd() < 0.5, cap: Math.round(monthly * 1.4), keep: Math.round(monthly * 0.5),
        };
        sim = simChecking(rnd, p, Math.round(monthly * (0.3 + rnd() * 0.8)), start, end);
      } else {
        sim = simSavings(rnd, int(rnd, 50000, 2500000), start, end);
      }
      sim.rows.forEach((r) => addRow(num, r));
      let bal = sim.bal;
      if (sp.status === 'C' && bal > 0) { addRow(num, { PostDate: end, TxnType: 'WDL', DrCrInd: 'D', AmtCents: bal, Descr: 'ACCOUNT CLOSURE PAYOUT' }); bal = 0; }
      const hold = sp.status === 'A' && sp.type === 'CHK' && bal > 20000 && rnd() < 0.45 ? int(rnd, 1500, 25000) : 0;
      accounts[num] = { AcctNum: num, CustId: c.CustId, AcctType: sp.type, Status: sp.status, CurrBalCents: bal, AvailBalCents: sp.status === 'F' || sp.status === 'C' ? 0 : bal - hold, OpenDate: open };
    }
  }

  // ---- finish: chronological order and running balances for every account
  const txns = {};
  for (const acct of Object.keys(accounts)) {
    const list = rowsByAcct[acct];
    list.sort((x, y) => (x.PostDate < y.PostDate ? -1 : x.PostDate > y.PostDate ? 1 : x.TxnId < y.TxnId ? -1 : x.TxnId > y.TxnId ? 1 : 0));
    let run = accounts[acct].CurrBalCents - list.reduce((s, t) => s + signed(t), 0);
    txns[acct] = list.map((t) => { run += signed(t); return { TxnId: t.TxnId, PostDate: t.PostDate, TxnType: t.TxnType, DrCrInd: t.DrCrInd, AmtCents: t.AmtCents, Descr: t.Descr, RunBalCents: run }; });
  }
  const state = { customers, accounts, txns, txnCounter: counter, confirmCounter: 0 };
  const asOf = opts && opts.asOf;
  if (isYmd(asOf) && asOf > ANCHOR) rollForward(state, daysBetween(ANCHOR, asOf));
  return state;
}

// Move every transaction date in a state forward (or back) by whole days. Order, amounts and balances are untouched,
// so reconciliation still holds. Account open dates and customer birth dates are not moved.
// maxDate (optional, YYYYMMDD) caps the result: a transaction posted after the data's as-of date (a live transfer made
// today, say) would otherwise be pushed into the future. The cap keeps dates in the same order and never later than maxDate.
function rollForward(state, days, maxDate) {
  if (!Number.isInteger(days) || days === 0) return state;
  const cap = isYmd(maxDate) ? maxDate : null;
  for (const acct of Object.keys(state.txns)) {
    for (const t of state.txns[acct]) {
      const moved = addDays(t.PostDate, days);
      t.PostDate = cap && moved > cap ? cap : moved;
    }
  }
  return state;
}

module.exports = { buildSeed, rollForward, isYmd, daysBetween, addDays, ANCHOR, MIN_CUSTOMERS, MAX_CUSTOMERS, DEFAULT_CUSTOMERS };
