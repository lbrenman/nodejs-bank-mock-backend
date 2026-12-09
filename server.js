#!/usr/bin/env node
/**
 * Legacy Core Banking MOCK - one backend, served over SOAP 1.1 and REST/JSON, with security.
 *
 *   node server.js [port] [options]        (node server.js --help)
 *
 * Configuration lives in config.js / a .env file / environment variables (see .env.example), in this order of
 * precedence: command-line flag > environment variable > .env file > built-in default.
 * node server.js --show-config prints the effective values (secrets masked) and where each one came from.
 *
 * Zero dependencies (Node 16+). Uses only built-in modules.
 *
 * SOAP   POST /soap/CoreBankingService          SOAP 1.1 (WSDL: GET ...?wsdl)
 *        POST /soap12/CoreBankingService        SOAP 1.2 (WSDL: GET ...?wsdl)
 *        Both paths accept either version; the Envelope namespace decides and the reply matches it.
 *        GET ...?wsdl&version=1.1|1.2|both selects a contract explicitly.
 *        GET ...?wsdl&plain returns an elements-only WSDL (no comments/documentation/whitespace) for picky parsers.
 * REST   GET  /api/v1/customers/{custId}
 *        GET  /api/v1/customers/{custId}/accounts
 *        GET  /api/v1/accounts/{acctNum}/balance
 *        GET  /api/v1/accounts/{acctNum}/transactions?FromDate=&ToDate=&MaxRows=
 *        POST /api/v1/transfers
 * Other  GET  /openapi.yaml    GET /health    POST /admin/reset (admin role)
 *
 * Security (all on by default; CORE_AUTH=false or --no-auth disables):
 *   - WS-Security UsernameToken (PasswordText or PasswordDigest with nonce + created, replay-protected)
 *   - HTTP Basic
 *   - API key via X-API-Key
 *   - Roles: reader (read only, SSN masked) | teller (read + transfer) | admin (everything + reset)
 *   - Optional TLS (CORE_TLS / --tls), security headers, request size limit, XXE-safe XML parsing
 */
'use strict';

const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { loadConfig, defaultConfig, describeConfig, usage } = require('./config');
const { makeCrud, matchRoute } = require('./crud');

const NS = 'http://legacybank.example.com/core/v1';
const SOAPENV = 'http://schemas.xmlsoap.org/soap/envelope/';
const SOAPENV12 = 'http://www.w3.org/2003/05/soap-envelope';
const WSSE_NS = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd';
const PW_DIGEST = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest';
const MAX_XML_DEPTH = 64;

// Live settings, filled from config.js (flag > environment > .env > default) by applyConfig().
const CONFIG = {};
let USERS = new Map();
let DEFAULT_CRED_USERS = [];
function applyConfig(cfg) {
  Object.assign(CONFIG, cfg);
  USERS = new Map(cfg.accounts.map((a) => [a.user, { name: a.user, password: a.password, apikey: a.apikey, role: a.role }]));
  DEFAULT_CRED_USERS = cfg.defaultCredentialUsers;
}
applyConfig(defaultConfig(__dirname)); // sane defaults when this file is only require()d (tests); main() applies the real ones
const ENDPOINT_HINT = 'Unknown resource. SOAP 1.1: POST /soap/CoreBankingService. SOAP 1.2: POST /soap12/CoreBankingService. REST: /api/v1/...';
let rootSoapHintShown = false;
const WSDL_FILES = { '1.1': 'legacy-core.wsdl', '1.2': 'legacy-core-soap12.wsdl', both: 'legacy-core-both.wsdl' };

// "Plain" WSDL for picky parsers: only elements remain. No comments, no wsdl:documentation (its text would be a
// text node), no whitespace between tags, and the inline schema redeclares the namespaces it uses so it is
// self-contained. Same operations, types and bindings as the annotated file.
function plainWsdl(xml) {
  return xml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<wsdl:documentation>[\s\S]*?<\/wsdl:documentation>/g, '')
    .replace(/>\s+</g, '><')
    .trim()
    .replace('<xsd:schema ', '<xsd:schema xmlns:tns="' + NS + '" xmlns:xsd="http://www.w3.org/2001/XMLSchema" ');
}

// ===========================================================================
// Minimal, hardened XML parser (namespace-aware). No DTDs, no custom entities.
// ===========================================================================
class XmlError extends Error {}

function decodeEntities(s) {
  if (s.indexOf('&') === -1) return s;
  return s.replace(/&([^&;\s]*)(;?)/g, (m, name, semi) => {
    if (!semi) throw new XmlError('Bare ampersand');
    switch (name) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      default: {
        let code = NaN;
        if (/^#x[0-9a-fA-F]+$/.test(name)) code = parseInt(name.slice(2), 16);
        else if (/^#[0-9]+$/.test(name)) code = parseInt(name.slice(1), 10);
        if (Number.isNaN(code) || code > 0x10ffff || code === 0) throw new XmlError('Unsupported entity &' + name + ';');
        return String.fromCodePoint(code);
      }
    }
  });
}

function parseXml(src) {
  const n = src.length;
  let i = 0;
  let root = null;
  let rootClosed = false;
  const stack = [];
  const scopes = [Object.assign(Object.create(null), { xml: 'http://www.w3.org/XML/1998/namespace' })];
  const attrRe = /([^\s=\/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;

  const addText = (t) => {
    if (stack.length === 0) {
      if (t.trim() !== '') throw new XmlError('Text outside root element');
      return;
    }
    stack[stack.length - 1].text += t;
  };

  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt === -1) { addText(decodeEntities(src.slice(i))); i = n; break; }
    if (lt > i) addText(decodeEntities(src.slice(i, lt)));
    i = lt;

    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      if (end < 0) throw new XmlError('Unterminated comment');
      i = end + 3; continue;
    }
    if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i + 9);
      if (end < 0) throw new XmlError('Unterminated CDATA');
      if (stack.length === 0) throw new XmlError('CDATA outside root element');
      stack[stack.length - 1].text += src.slice(i + 9, end);
      i = end + 3; continue;
    }
    if (src.startsWith('<?', i)) {
      const end = src.indexOf('?>', i + 2);
      if (end < 0) throw new XmlError('Unterminated processing instruction');
      i = end + 2; continue;
    }
    if (src.startsWith('<!', i)) throw new XmlError('DTD and entity declarations are not allowed');

    if (src.startsWith('</', i)) {
      const end = src.indexOf('>', i);
      if (end < 0) throw new XmlError('Unterminated end tag');
      const name = src.slice(i + 2, end).trim();
      const top = stack.pop();
      if (!top || top.qname !== name) throw new XmlError('Mismatched end tag </' + name.slice(0, 40) + '>');
      scopes.pop();
      if (stack.length === 0) rootClosed = true;
      i = end + 1; continue;
    }

    // Start tag
    if (rootClosed) throw new XmlError('Multiple root elements');
    const nameMatch = /^<([^\s\/>]+)/.exec(src.slice(i, i + 300));
    if (!nameMatch) throw new XmlError('Malformed start tag');
    const qname = nameMatch[1];
    i += nameMatch[0].length;
    const attrs = {};
    let selfClose = false;
    for (;;) {
      while (i < n && /\s/.test(src[i])) i++;
      if (i >= n) throw new XmlError('Unterminated start tag');
      if (src[i] === '>') { i++; break; }
      if (src[i] === '/' && src[i + 1] === '>') { selfClose = true; i += 2; break; }
      attrRe.lastIndex = i;
      const m = attrRe.exec(src);
      if (!m) throw new XmlError('Malformed attribute in <' + qname.slice(0, 40) + '>');
      if (Object.prototype.hasOwnProperty.call(attrs, m[1])) throw new XmlError('Duplicate attribute ' + m[1].slice(0, 40));
      attrs[m[1]] = decodeEntities(m[2] !== undefined ? m[2] : m[3]);
      i = attrRe.lastIndex;
    }

    if (stack.length >= MAX_XML_DEPTH) throw new XmlError('XML nesting too deep');
    const scope = Object.create(scopes[scopes.length - 1]);
    for (const a of Object.keys(attrs)) {
      if (a === 'xmlns') scope[''] = attrs[a];
      else if (a.startsWith('xmlns:')) scope[a.slice(6)] = attrs[a];
    }
    const colon = qname.indexOf(':');
    const prefix = colon > -1 ? qname.slice(0, colon) : '';
    const local = colon > -1 ? qname.slice(colon + 1) : qname;
    if (prefix !== '' && !(prefix in scope)) throw new XmlError('Undeclared namespace prefix ' + prefix.slice(0, 40));
    const el = { qname, local, uri: prefix in scope ? scope[prefix] : '', attrs, children: [], text: '' };
    if (stack.length) stack[stack.length - 1].children.push(el); else root = el;

    if (selfClose) {
      if (stack.length === 0) rootClosed = true;
    } else {
      stack.push(el);
      scopes.push(scope);
    }
  }
  if (stack.length) throw new XmlError('Unterminated element <' + stack[stack.length - 1].qname.slice(0, 40) + '>');
  if (!root) throw new XmlError('No root element');
  return root;
}

const child = (el, local, uri) => (el ? el.children.find((c) => c.local === local && (uri === undefined || c.uri === uri)) : undefined);

// ===========================================================================
// Seed data (all fictitious; SSNs are in the never-issued 9xx range)
// ===========================================================================
function seed() {
  const customers = {
    C1001: { CustId: 'C1001', FirstName: 'Maria', LastName: 'Gonzalez', SSN: '900-12-3456', DOB: '19820614',
      Email: 'maria.gonzalez@example.com', Phone: '555-0101', AddrLine1: '120 Harbor View Dr', City: 'Milwaukee', State: 'WI', Zip: '53202' },
    C1002: { CustId: 'C1002', FirstName: 'James', LastName: 'Whitfield', SSN: '901-45-6789', DOB: '19750302',
      Email: 'james.whitfield@example.com', Phone: '555-0102', AddrLine1: '48 Lakeshore Ave', City: 'Madison', State: 'WI', Zip: '53703' },
    C1003: { CustId: 'C1003', FirstName: 'Priya', LastName: 'Raman', SSN: '902-78-1234', DOB: '19910927',
      Email: 'priya.raman@example.com', Phone: '555-0103', AddrLine1: '900 Market St, Apt 5B', City: 'Chicago', State: 'IL', Zip: '60607' },
  };
  // [AcctNum, CustId, type, status, current, available, open date]
  const acctRows = [
    ['1000123456', 'C1001', 'CHK', 'A', 254312, 249312, '20120305'],
    ['1000123457', 'C1001', 'SAV', 'A', 1250000, 1250000, '20120305'],
    ['1000234567', 'C1002', 'CHK', 'A', 87654, 87654, '20180719'],
    ['1000234568', 'C1002', 'SAV', 'A', 540025, 540025, '20180719'],
    ['1000345678', 'C1003', 'CHK', 'A', 1523399, 1500000, '20200114'],
    ['1000345679', 'C1003', 'SAV', 'F', 25000, 0, '20200114'], // frozen: demos RespCode 62
  ];
  const accounts = {};
  for (const r of acctRows) {
    accounts[r[0]] = { AcctNum: r[0], CustId: r[1], AcctType: r[2], Status: r[3], CurrBalCents: r[4], AvailBalCents: r[5], OpenDate: r[6] };
  }
  // Transaction templates, oldest -> newest: [date, type, D/C, cents, description]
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
  const txns = {};
  for (const a of Object.keys(accounts)) txns[a] = [];
  let counter = 0;
  for (const acct of Object.keys(templates)) {
    const rows = templates[acct];
    const net = rows.reduce((s, r) => s + (r[2] === 'C' ? r[3] : -r[3]), 0);
    let run = accounts[acct].CurrBalCents - net; // opening balance so history ends at the current balance
    for (const [date, type, dc, amt, descr] of rows) {
      counter++;
      run += dc === 'C' ? amt : -amt;
      txns[acct].push({ TxnId: 'T' + String(counter).padStart(7, '0'), PostDate: date, TxnType: type, DrCrInd: dc, AmtCents: amt, Descr: descr, RunBalCents: run });
    }
  }
  return { customers, accounts, txns, txnCounter: counter, confirmCounter: 0 };
}

let STATE = seed();

function today() {
  const d = new Date();
  const p = (v) => String(v).padStart(2, '0');
  return String(d.getFullYear()) + p(d.getMonth() + 1) + p(d.getDate());
}

// ===========================================================================
// Security: users, roles, authentication, authorization
// ===========================================================================
const ROLE_PERMS = { reader: ['read'], teller: ['read', 'write'], admin: ['read', 'write', 'admin'] };
const OP_PERM = { GetCustomer: 'read', ListCustomerAccounts: 'read', GetAccountBalance: 'read', GetTransactionHistory: 'read', TransferFunds: 'write' };

class AuthError extends Error {
  constructor(kind, message, opts) {
    super(message);
    this.kind = kind; // 'authn' | 'authz'
    const o = opts || {};
    this.viaWsse = !!o.viaWsse;
    this.challenge = !!o.challenge;
    this.attemptedUser = o.user;
    this.detail = o.detail;
  }
}

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha256(a), sha256(b));

function checkPassword(username, password) {
  const u = USERS.get(username);
  const ok = safeEqual(password, u ? u.password : crypto.randomBytes(8).toString('hex'));
  return u && ok ? u : null;
}

function parseTimestamp(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(String(s).trim());
  if (!m) throw new Error('bad timestamp');
  let ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], m[7] ? Math.round(parseFloat('0' + m[7]) * 1000) : 0);
  if (m[8] !== 'Z') {
    const sign = m[8][0] === '-' ? -1 : 1;
    ms -= sign * (parseInt(m[8].slice(1, 3), 10) * 60 + parseInt(m[8].slice(4, 6), 10)) * 60000;
  }
  return ms;
}

const NONCES = new Map(); // replay cache for PasswordDigest

function validateWsse(w) {
  const fail = (detail) => { throw new AuthError('authn', 'Authentication failed', { viaWsse: true, user: w.username, detail }); };
  if (!w.username || w.password == null) fail('incomplete UsernameToken');
  const u = USERS.get(w.username);

  if (w.ptype === PW_DIGEST) {
    if (!w.nonce || !w.created) fail('digest requires Nonce and Created');
    if (!/^[A-Za-z0-9+/]+=*$/.test(w.nonce)) fail('nonce not base64');
    let ts;
    try { ts = parseTimestamp(w.created); } catch (e) { fail('bad Created timestamp'); }
    if (Math.abs(Date.now() - ts) > CONFIG.wsseSkewMs) fail('Created outside allowed clock skew');
    const now = Date.now();
    for (const [k, exp] of NONCES) if (exp < now) NONCES.delete(k);
    const cacheKey = w.username + ':' + w.nonce;
    if (NONCES.has(cacheKey)) fail('nonce replay');
    const expected = crypto.createHash('sha1')
      .update(Buffer.concat([Buffer.from(w.nonce, 'base64'), Buffer.from(w.created, 'utf8'), Buffer.from(u ? u.password : '', 'utf8')]))
      .digest('base64');
    if (!(u && safeEqual(w.password, expected))) fail('bad digest');
    if (NONCES.size < 10000) NONCES.set(cacheKey, now + 2 * CONFIG.wsseSkewMs);
    return { user: u.name, role: u.role, method: 'wsse-digest' };
  }
  if (!(u && safeEqual(w.password, u.password))) fail('bad password');
  return { user: u.name, role: u.role, method: 'wsse-text' };
}

function authenticate(req, wsse) {
  if (!CONFIG.auth) return { user: 'anonymous', role: 'admin', method: 'none' };
  if (wsse) return validateWsse(wsse);

  const authz = req.headers['authorization'];
  if (authz) {
    const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(authz.trim());
    if (!m) throw new AuthError('authn', 'Authentication failed', { challenge: true, detail: 'unsupported Authorization scheme' });
    const decoded = Buffer.from(m[1], 'base64').toString('utf8');
    const idx = decoded.indexOf(':');
    const user = idx < 0 ? decoded : decoded.slice(0, idx);
    const pass = idx < 0 ? '' : decoded.slice(idx + 1);
    const u = checkPassword(user, pass);
    if (!u) throw new AuthError('authn', 'Authentication failed', { challenge: true, user, detail: 'bad basic credentials' });
    return { user: u.name, role: u.role, method: 'basic' };
  }

  const key = req.headers['x-api-key'];
  if (key) {
    let found = null;
    for (const u of USERS.values()) if (u.apikey && safeEqual(key, u.apikey)) found = u;
    if (!found) throw new AuthError('authn', 'Authentication failed', { detail: 'bad API key' });
    return { user: found.name, role: found.role, method: 'apikey' };
  }
  throw new AuthError('authn', 'Authentication required (send a WS-Security UsernameToken, HTTP Basic credentials or an X-API-Key header)', { challenge: true, detail: 'no credentials' });
}

function authorize(who, perm) {
  if (!ROLE_PERMS[who.role].includes(perm)) {
    throw new AuthError('authz', 'Not authorized for this operation', { user: who.user, detail: 'role ' + who.role + ' lacks ' + perm });
  }
}

const cleanForLog = (s, limit) => String(s == null ? '-' : s).replace(/[^\x20-\x7e]/g, '?').slice(0, limit || 40);

// ===========================================================================
// Business logic (shared by SOAP and REST). Key order == WSDL element order.
// ===========================================================================
const resp = (code, msg, extra) => Object.assign({ RespCode: code, RespMsg: msg }, extra);

function opGetCustomer(p, who) {
  const c = STATE.customers[(p.CustId || '').trim()];
  if (!c) return resp('15', 'Customer not found');
  const out = Object.assign({}, c);
  if (who.role === 'reader') out.SSN = '***-**-' + out.SSN.slice(-4); // field-level protection
  return resp('00', 'Success', { Customer: out });
}

function opListCustomerAccounts(p) {
  const cust = (p.CustId || '').trim();
  if (!STATE.customers[cust]) return resp('15', 'Customer not found');
  const rows = Object.values(STATE.accounts).filter((a) => a.CustId === cust).map((a) => ({
    AcctNum: a.AcctNum, AcctType: a.AcctType, Status: a.Status, CurrBalCents: a.CurrBalCents, AvailBalCents: a.AvailBalCents, OpenDate: a.OpenDate,
  }));
  return resp('00', 'Success', { CustId: cust, Accounts: rows });
}

function opGetAccountBalance(p) {
  const a = STATE.accounts[(p.AcctNum || '').trim()];
  if (!a) return resp('14', 'Account not found');
  return resp('00', 'Success', { AcctNum: a.AcctNum, AcctType: a.AcctType, Status: a.Status, CurrBalCents: a.CurrBalCents, AvailBalCents: a.AvailBalCents, AsOfDate: today() });
}

function opGetTransactionHistory(p) {
  const acct = (p.AcctNum || '').trim();
  if (!STATE.accounts[acct]) return resp('14', 'Account not found');
  const v = parseInt(p.MaxRows, 10);
  const maxRows = Math.max(1, Math.min(Number.isNaN(v) ? 10 : v, 100));
  const frm = (p.FromDate || '').trim();
  const to = (p.ToDate || '').trim();
  const rows = STATE.txns[acct].filter((t) => (!frm || t.PostDate >= frm) && (!to || t.PostDate <= to)).reverse().slice(0, maxRows);
  return resp('00', 'Success', { AcctNum: acct, RowCount: rows.length, Transactions: rows.map((r) => Object.assign({}, r)) });
}

function opTransferFunds(p, who) {
  const src = (p.FromAcct || '').trim();
  const dst = (p.ToAcct || '').trim();
  const amtStr = String(p.AmtCents == null ? '' : p.AmtCents).trim();
  if (!/^[+-]?\d+$/.test(amtStr)) return resp('13', 'Invalid amount');
  const amt = Number(amtStr);
  if (!Number.isSafeInteger(amt) || amt <= 0) return resp('13', 'Invalid amount');
  const A = STATE.accounts;
  if (!A[src] || !A[dst]) return resp('14', 'Account not found');
  if (src === dst) return resp('12', 'Invalid transaction: source and destination are the same');
  if (A[src].Status !== 'A' || A[dst].Status !== 'A') return resp('62', 'Account restricted');
  if (A[src].AvailBalCents < amt) return resp('51', 'Insufficient funds');

  STATE.confirmCounter++;
  const confirm = 'CNF' + String(STATE.confirmCounter).padStart(8, '0');
  const memo = (p.Memo || '').trim().slice(0, 30);
  const date = today();
  for (const [acct, dc] of [[src, 'D'], [dst, 'C']]) {
    const delta = dc === 'C' ? amt : -amt;
    A[acct].CurrBalCents += delta;
    A[acct].AvailBalCents += delta;
    STATE.txnCounter++;
    const label = dc === 'D' ? 'TRANSFER TO ' + dst : 'TRANSFER FROM ' + src;
    STATE.txns[acct].push({
      TxnId: 'T' + String(STATE.txnCounter).padStart(7, '0'), PostDate: date, TxnType: 'XFR', DrCrInd: dc, AmtCents: amt,
      Descr: (label + (memo ? ' ' + memo : '')).slice(0, 40), RunBalCents: A[acct].CurrBalCents,
    });
  }
  console.log('AUDIT transfer ' + confirm + ' ' + src + '->' + dst + ' ' + amt + ' cents by ' + cleanForLog(who.user) + ' via ' + who.method);
  return resp('00', 'Success', { ConfirmNum: confirm, PostDate: date, FromAcctNewBalCents: A[src].CurrBalCents, ToAcctNewBalCents: A[dst].CurrBalCents });
}

const OPERATIONS = {
  GetCustomer: opGetCustomer,
  ListCustomerAccounts: opListCustomerAccounts,
  GetAccountBalance: opGetAccountBalance,
  GetTransactionHistory: opGetTransactionHistory,
  TransferFunds: opTransferFunds,
};
// Admin CRUD (REST only). The rules live in crud.js; routing and authorization stay here.
const CRUD = makeCrud({
  getState: () => STATE,
  resp: (code, msg, extra) => resp(code, msg, extra),
  today: () => today(),
  permissionsFor: (role) => ROLE_PERMS[role] || [],
});
const LIST_ITEM_NAME = { Accounts: 'Account', Transactions: 'Transaction' };
const httpStatusFor = (body) => ({ '00': 200, '14': 404, '15': 404, '16': 409, '17': 409 }[body.RespCode] || 422);

// ===========================================================================
// SOAP helpers
// ===========================================================================
const escXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function renderValue(key, value) {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) {
    const item = LIST_ITEM_NAME[key];
    return '<tns:' + key + '>' + value.map((v) => renderValue(item, v)).join('') + '</tns:' + key + '>';
  }
  if (typeof value === 'object') {
    return '<tns:' + key + '>' + Object.keys(value).map((k) => renderValue(k, value[k])).join('') + '</tns:' + key + '>';
  }
  return '<tns:' + key + '>' + escXml(value) + '</tns:' + key + '>';
}

const ENV_NS = { '1.1': SOAPENV, '1.2': SOAPENV12 };
const ENV_PFX = { '1.1': 'soapenv', '1.2': 'env' };
const SOAP_CT = { '1.1': 'text/xml; charset=utf-8', '1.2': 'application/soap+xml; charset=utf-8' };

function soapResponse(op, data, ver) {
  const x = ENV_PFX[ver];
  const inner = Object.keys(data).map((k) => renderValue(k, data[k])).join('');
  return '<?xml version="1.0" encoding="UTF-8"?>\n<' + x + ':Envelope xmlns:' + x + '="' + ENV_NS[ver] + '" xmlns:tns="' + NS + '">' +
    '<' + x + ':Header/><' + x + ':Body><tns:' + op + 'Response>' + inner + '</tns:' + op + 'Response></' + x + ':Body></' + x + ':Envelope>';
}

// f = { kind: 'client' | 'server' | 'versionMismatch', sub?: 'wsse:FailedAuthentication', text }
function soapFault(ver, f) {
  const x = ENV_PFX[ver];
  const head = '<?xml version="1.0" encoding="UTF-8"?>\n<' + x + ':Envelope xmlns:' + x + '="' + ENV_NS[ver] + '" xmlns:wsse="' + WSSE_NS + '"><' + x + ':Body><' + x + ':Fault>';
  const tail = '</' + x + ':Fault></' + x + ':Body></' + x + ':Envelope>';
  if (ver === '1.1') {
    const code = f.sub || { client: 'soapenv:Client', server: 'soapenv:Server', versionMismatch: 'soapenv:VersionMismatch' }[f.kind];
    return head + '<faultcode>' + escXml(code) + '</faultcode><faultstring>' + escXml(f.text) + '</faultstring>' + tail;
  }
  const value = { client: 'env:Sender', server: 'env:Receiver', versionMismatch: 'env:VersionMismatch' }[f.kind];
  return head + '<env:Code><env:Value>' + value + '</env:Value>' +
    (f.sub ? '<env:Subcode><env:Value>' + escXml(f.sub) + '</env:Value></env:Subcode>' : '') + '</env:Code>' +
    '<env:Reason><env:Text xml:lang="en">' + escXml(f.text) + '</env:Text></env:Reason>' + tail;
}

// SOAP 1.1 faults always travel with HTTP 500. SOAP 1.2 maps Sender faults to 400 and Receiver faults to 500.
const faultStatus = (ver, kind) => (ver === '1.2' && kind !== 'server' ? 400 : 500);
const guessVersion = (req) => (/application\/soap\+xml/i.test(req.headers['content-type'] || '') ? '1.2' : '1.1');

class RequestError extends Error {
  constructor(message, kind) { super(message); this.kind = kind || 'client'; }
}

function parseEnvelope(raw) {
  let root;
  try { root = parseXml(raw); } catch (e) {
    if (e instanceof XmlError) throw new RequestError('Malformed XML: ' + e.message);
    throw e;
  }
  const version = root.local === 'Envelope' ? (root.uri === SOAPENV ? '1.1' : root.uri === SOAPENV12 ? '1.2' : null) : null;
  if (!version) throw new RequestError('Root element must be a SOAP Envelope (SOAP 1.1 or 1.2 namespace)', 'versionMismatch');
  const body = child(root, 'Body', ENV_NS[version]);
  if (!body || body.children.length === 0) { const e = new RequestError('SOAP Body is missing or empty'); e.version = version; throw e; }
  return { version, header: child(root, 'Header', ENV_NS[version]), body };
}

function parseOperation(body) {
  const opEl = body.children[0];
  const name = opEl.local;
  if (opEl.uri !== NS || !name.endsWith('Request') || !Object.prototype.hasOwnProperty.call(OPERATIONS, name.slice(0, -7))) {
    throw new RequestError('Unknown operation element: ' + name.slice(0, 60));
  }
  const params = {};
  for (const c of opEl.children) params[c.local] = c.text.trim();
  return { op: name.slice(0, -7), params };
}

// What did the caller actually send? Used in the AUTH FAIL log line so a misconfigured connector is easy to diagnose.
// Never includes secrets: only header names, namespaces and the scheme of the Authorization header.
function describeSoapRequest(req, env) {
  const parts = ['SOAP ' + (env ? env.version : 'unreadable envelope'),
    'Content-Type=' + String(req.headers['content-type'] || 'none').split(';')[0].trim(),
    'Authorization=' + (req.headers.authorization ? String(req.headers.authorization).split(' ')[0] : 'none'),
    'X-API-Key=' + (req.headers['x-api-key'] ? 'present' : 'none')];
  if (env) {
    if (!env.header) parts.push('SOAP Header=absent');
    else {
      const blocks = env.header.children;
      if (blocks.length === 0) parts.push('SOAP Header=empty');
      else parts.push('Header blocks=[' + blocks.map((c) => c.local + '@' + (c.uri || 'no-namespace')).join(', ') + ']');
      const sec = blocks.find((c) => c.local === 'Security');
      if (sec && sec.uri !== WSSE_NS) parts.push('Security block is in an unexpected namespace (expected ' + WSSE_NS + ')');
      else if (sec && !child(sec, 'UsernameToken', WSSE_NS)) parts.push('Security block has no UsernameToken (children: ' + (sec.children.map((c) => c.local).join(', ') || 'none') + ')');
      else if (!sec) parts.push('no Security block');
    }
  }
  return parts.join('; ');
}

// Request body for --debug: passwords are masked, nothing else is changed.
const redactSoap = (raw) => raw.replace(/(<(?:[\w.-]+:)?Password\b[^>]*>)[^<]*/g, '$1***REDACTED***');

function extractWsse(header) {
  const sec = child(header, 'Security', WSSE_NS);
  const tok = child(sec, 'UsernameToken', WSSE_NS);
  if (!tok) return null;
  const txt = (name) => { const e = child(tok, name); return e ? e.text.trim() : undefined; };
  const pw = child(tok, 'Password');
  return {
    username: txt('Username'),
    password: pw ? pw.text.trim() : undefined,
    ptype: pw && pw.attrs.Type ? pw.attrs.Type.trim() : '',
    nonce: txt('Nonce'),
    created: txt('Created'),
  };
}

// ===========================================================================
// HTTP plumbing
// ===========================================================================
function send(res, status, type, payload, extra) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  res.writeHead(status, Object.assign({
    'Content-Type': type,
    'Content-Length': buf.length,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  }, extra || {}));
  res.end(buf);
}
const sendJson = (res, status, obj, extra) => send(res, status, 'application/json', JSON.stringify(obj, null, 2), extra);
const sendXml = (res, status, xml, extra) => send(res, status, 'text/xml; charset=utf-8', xml, extra);
const sendSoap = (res, status, xml, ver, extra) => send(res, status, SOAP_CT[ver], xml, extra);

function sendAuthError(res, req, err, ver) { // ver: '1.1' | '1.2' for SOAP, null for REST
  const status = err.kind === 'authz' ? 403 : (ver && err.viaWsse ? faultStatus(ver, 'client') : 401);
  const extra = err.challenge && status === 401 ? { 'WWW-Authenticate': 'Basic realm="' + CONFIG.realm + '", charset="UTF-8"' } : {};
  console.log('AUTH ' + (err.kind === 'authz' ? 'DENY' : 'FAIL') + ' ip=' + cleanForLog(req.socket.remoteAddress) +
    ' user=' + cleanForLog(err.attemptedUser) + ' reason=' + cleanForLog(err.detail, 400));
  if (ver) {
    const fault = err.kind === 'authz' ? { kind: 'client', text: err.message } : { kind: 'client', sub: 'wsse:FailedAuthentication', text: err.message };
    return sendSoap(res, status, soapFault(ver, fault), ver, extra);
  }
  return sendJson(res, status, resp('63', err.message), extra);
}

function readBody(req, res) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > CONFIG.maxBody) { tooLarge(); return; }
    function tooLarge() {
      if (done) return;
      done = true;
      sendJson(res, 413, resp('12', 'Request body too large'), { Connection: 'close' });
      req.destroy();
      resolve(null);
    }
    req.on('data', (c) => { size += c.length; if (size > CONFIG.maxBody) return tooLarge(); chunks.push(c); });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks).toString('utf8')); } });
    req.on('error', () => { if (!done) { done = true; resolve(null); } });
  });
}

function baseUrl(req) {
  if (CONFIG.publicUrl) return CONFIG.publicUrl; // CORE_PUBLIC_URL wins over anything derived from the request
  const fwd = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const scheme = fwd === 'http' || fwd === 'https' ? fwd : (CONFIG.tls ? 'https' : 'http');
  const host = req.headers.host;
  return scheme + '://' + (host && /^[A-Za-z0-9.\-:[\]]+$/.test(host) ? host : 'localhost:' + CONFIG.port);
}

const HERE = __dirname;

async function handle(req, res) {
  req._who = null;
  const t0 = Date.now();
  res.on('finish', () => {
    const d = new Date();
    const hhmmss = [d.getHours(), d.getMinutes(), d.getSeconds()].map((v) => String(v).padStart(2, '0')).join(':');
    console.log(hhmmss + '  ' + req.method + ' ' + cleanForLog(req.url.split('?')[0]) + ' -> ' + res.statusCode +
      '  [' + (req._who ? req._who.user + '/' + req._who.method : '-') + '] ' + (Date.now() - t0) + 'ms');
  });

  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch (e) { return sendJson(res, 400, resp('12', 'Bad request URL')); }
  const p = url.pathname.replace(/\/+$/, '') || '/';

  // ---- public / contract endpoints
  if (req.method === 'GET' && p === '/health') return sendJson(res, 200, { status: 'UP' });
  if (req.method === 'GET' && p === '/backend_webapp') return serveWebapp(res);

  const SOAP_PATHS = ['/soap/CoreBankingService', '/soap12/CoreBankingService'];
  if (req.method === 'GET' && p === '/') {
    const b = baseUrl(req);
    return sendJson(res, 200, Object.assign({
      service: 'Legacy Core Banking mock',
      soap11: b + '/soap/CoreBankingService', soap11Wsdl: b + '/soap/CoreBankingService?wsdl',
      soap12: b + '/soap12/CoreBankingService', soap12Wsdl: b + '/soap12/CoreBankingService?wsdl',
      rest: b + '/api/v1', openapi: b + '/openapi.yaml', health: b + '/health',
    }, CONFIG.webapp ? { webapp: b + '/backend_webapp' } : {}));
  }
  const isContract = (req.method === 'GET') && (p === '/openapi.yaml' || SOAP_PATHS.includes(p));
  if (isContract) {
    if (CONFIG.protectContracts) {
      try { const who = authenticate(req, null); req._who = who; authorize(who, 'read'); } catch (e) {
        if (e instanceof AuthError) return sendAuthError(res, req, e, null);
        throw e;
      }
    }
    if (p === '/openapi.yaml') return send(res, 200, 'application/yaml', fs.readFileSync(path.join(HERE, 'openapi.yaml')));
    if (/wsdl/i.test(url.search)) {
      // /soap -> SOAP 1.1 contract, /soap12 -> SOAP 1.2 contract; ?version=1.1|1.2|both overrides
      const asked = url.searchParams.get('version');
      const which = Object.prototype.hasOwnProperty.call(WSDL_FILES, asked) ? asked : (p.startsWith('/soap12') ? '1.2' : '1.1');
      let wsdl = fs.readFileSync(path.join(HERE, WSDL_FILES[which]), 'utf8');
      if (url.searchParams.has('plain')) wsdl = plainWsdl(wsdl); // elements only, see plainWsdl()
      return sendXml(res, 200, wsdl.split('http://localhost:8080').join(baseUrl(req)));
    }
    return send(res, 200, 'text/plain', 'CoreBankingService SOAP endpoint. POST SOAP 1.1 or 1.2 here (version is detected from the Envelope namespace); GET ?wsdl for the contract.\n');
  }

  // ---- SOAP (1.1 and 1.2 on both paths; the Envelope namespace decides, and the reply uses the same version)
  if (SOAP_PATHS.includes(p) || (p === '/' && req.method === 'POST')) {
    if (p === '/' && !rootSoapHintShown) {
      rootSoapHintShown = true;
      console.log('NOTE a SOAP request arrived on the bare host (POST /). It is being served, but the connector endpoint should be ' +
        '/soap/CoreBankingService (SOAP 1.1) or /soap12/CoreBankingService (SOAP 1.2).');
    }
    if (req.method !== 'POST') return sendJson(res, 405, resp('12', 'Method not allowed'), { Allow: 'GET, POST' });
    const raw = await readBody(req, res);
    if (raw === null) return undefined;

    if (CONFIG.debug) console.log('DEBUG ' + req.method + ' ' + cleanForLog(p, 80) + ' ' + String(raw.length) + ' bytes, headers: content-type=' + cleanForLog(req.headers['content-type'], 120) +
      ', soapaction=' + cleanForLog(req.headers['soapaction'], 120) + ', authorization=' + (req.headers.authorization ? String(req.headers.authorization).split(' ')[0] : 'none') +
      '\n' + redactSoap(raw).slice(0, 4000));
    let env = null;
    let envErr = null;
    try { env = parseEnvelope(raw); } catch (e) { if (e instanceof RequestError) envErr = e; else throw e; }
    // Reply in the caller's SOAP version; if the Envelope is unusable, fall back to the Content-Type hint
    const ver = env ? env.version : (envErr && envErr.version) || (envErr && envErr.kind === 'versionMismatch' ? '1.1' : guessVersion(req));
    const wsse = env && env.header ? extractWsse(env.header) : null;

    let who;
    try { who = authenticate(req, wsse); } catch (e) {
      if (e instanceof AuthError) {
        if (e.detail === 'no credentials') e.detail = 'no credentials | ' + describeSoapRequest(req, env);
        return sendAuthError(res, req, e, ver);
      }
      throw e;
    }
    req._who = who;
    if (envErr) return sendSoap(res, faultStatus(ver, envErr.kind), soapFault(ver, { kind: envErr.kind, text: envErr.message }), ver);
    let parsed;
    try { parsed = parseOperation(env.body); } catch (e) {
      if (e instanceof RequestError) return sendSoap(res, faultStatus(ver, e.kind), soapFault(ver, { kind: e.kind, text: e.message }), ver);
      throw e;
    }
    try { authorize(who, OP_PERM[parsed.op]); } catch (e) {
      if (e instanceof AuthError) return sendAuthError(res, req, e, ver);
      throw e;
    }
    const body = OPERATIONS[parsed.op](parsed.params, who);
    return sendSoap(res, 200, soapResponse(parsed.op, body, ver), ver); // legacy behaviour: business errors ride in RespCode with HTTP 200
  }

  // ---- REST (all authenticated)
  const isRest = p.startsWith('/api/v1/') || p === '/admin/reset';
  if (!isRest) return sendJson(res, 404, resp('12', ENDPOINT_HINT));

  let who;
  try { who = authenticate(req, null); } catch (e) {
    if (e instanceof AuthError) return sendAuthError(res, req, e, false);
    throw e;
  }
  req._who = who;

  try {
    if (p === '/admin/reset') {
      if (req.method !== 'POST') return sendJson(res, 405, resp('12', 'Method not allowed'), { Allow: 'POST' });
      authorize(who, 'admin');
      STATE = seed();
      NONCES.clear();
      return sendJson(res, 200, { status: 'reset' });
    }

    const parts = p.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch (e) { return s; } });
    const q = Object.fromEntries(url.searchParams.entries());

    if (p === '/api/v1/transfers') {
      if (req.method !== 'POST') return sendJson(res, 405, resp('12', 'Method not allowed'), { Allow: 'POST' });
      authorize(who, 'write');
      const raw = await readBody(req, res);
      if (raw === null) return undefined;
      let params;
      try {
        params = JSON.parse(raw || '{}');
        if (params === null || typeof params !== 'object' || Array.isArray(params)) throw new Error('not an object');
      } catch (e) { return sendJson(res, 400, resp('12', 'Malformed JSON request body')); }
      const flat = {};
      for (const k of Object.keys(params)) flat[k] = params[k] === null || params[k] === undefined ? '' : String(params[k]);
      const body = opTransferFunds(flat, who);
      return sendJson(res, httpStatusFor(body), body);
    }

    // admin CRUD, /api/v1/me and the list endpoints (see crud.js); legacy GET reads fall through to the code below
    const crudMatch = parts[0] === 'api' && parts[1] === 'v1' ? matchRoute(req.method, parts.slice(2)) : null;
    if (crudMatch && crudMatch.route) {
      const r = crudMatch.route;
      authorize(who, r.perm);
      let data;
      if (r.body) {
        const raw = await readBody(req, res);
        if (raw === null) return undefined;
        try { data = JSON.parse(raw || '{}'); } catch (e) { return sendJson(res, 400, resp('12', 'Malformed JSON request body')); }
      }
      const out = CRUD[r.fn](crudMatch.params, data, q, who);
      if (out.audit) console.log('AUDIT ' + out.audit + ' by ' + cleanForLog(who.user) + ' via ' + who.method);
      return sendJson(res, out.status, out.body);
    }
    if (crudMatch && crudMatch.allow && !crudMatch.allow.includes(req.method)) {
      return sendJson(res, 405, resp('12', 'Method not allowed'), { Allow: crudMatch.allow.join(', ') });
    }

    if (req.method !== 'GET') return sendJson(res, 405, resp('12', 'Method not allowed'), { Allow: 'GET' });
    authorize(who, 'read');
    let body;
    if (parts.length === 4 && parts[2] === 'customers') body = opGetCustomer({ CustId: parts[3] }, who);
    else if (parts.length === 5 && parts[2] === 'customers' && parts[4] === 'accounts') body = opListCustomerAccounts({ CustId: parts[3] }, who);
    else if (parts.length === 5 && parts[2] === 'accounts' && parts[4] === 'balance') body = opGetAccountBalance({ AcctNum: parts[3] }, who);
    else if (parts.length === 5 && parts[2] === 'accounts' && parts[4] === 'transactions') body = opGetTransactionHistory(Object.assign({}, q, { AcctNum: parts[3] }), who);
    else return sendJson(res, 404, resp('12', ENDPOINT_HINT));
    return sendJson(res, httpStatusFor(body), body);
  } catch (e) {
    if (e instanceof AuthError) return sendAuthError(res, req, e, false);
    throw e;
  }
}

function serveWebapp(res) {
  if (!CONFIG.webapp) return sendJson(res, 404, resp('12', ENDPOINT_HINT));
  let html;
  try { html = fs.readFileSync(path.join(HERE, 'backend_webapp.html'), 'utf8'); } catch (e) {
    return sendJson(res, 404, resp('12', 'backend_webapp.html is not installed next to server.js'));
  }
  const nonce = crypto.randomBytes(16).toString('base64');
  html = html.split('__CSP_NONCE__').join(nonce);
  return send(res, 200, 'text/html; charset=utf-8', html, {
    'Content-Security-Policy': "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
}

function requestListener(req, res) {
  handle(req, res).catch((err) => {
    console.error('ERROR', err && err.stack ? err.stack : err);
    if (!res.headersSent) sendJson(res, 500, resp('12', 'Internal server error'));
    else res.end();
  });
}

// ===========================================================================
// Startup
// ===========================================================================
function ensureCert(certFile, keyFile) {
  if (fs.existsSync(certFile) && fs.existsSync(keyFile)) return;
  console.log('Generating self-signed certificate (' + certFile + ')...');
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '365', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' });
    fs.chmodSync(keyFile, 0o600);
  } catch (e) {
    console.error('Could not run openssl to create a certificate. Provide CORE_TLS_CERT and CORE_TLS_KEY (or --cert and --key), or install openssl.');
    process.exit(1);
  }
}

function createServer(cfg) {
  if (cfg.tls) {
    ensureCert(cfg.tlsCert, cfg.tlsKey);
    return https.createServer({ cert: fs.readFileSync(cfg.tlsCert), key: fs.readFileSync(cfg.tlsKey), minVersion: 'TLSv1.2' }, requestListener);
  }
  return http.createServer(requestListener);
}

function banner(loaded) {
  const cfg = loaded.config;
  const scheme = cfg.tls ? 'https' : 'http';
  const root = cfg.publicUrl || (scheme + '://localhost:' + cfg.port);
  const lines = [
    'Legacy Core Banking mock listening on ' + cfg.host + ':' + cfg.port + (cfg.tls ? ' (TLS)' : ''),
    '  Config   : ' + (loaded.envFile.skipped ? '.env skipped (CORE_ENV_FILE=none); environment and defaults only'
      : loaded.envFile.path ? '.env loaded from ' + loaded.envFile.path + ' (environment variables override it)'
      : 'no .env file found; environment and defaults only'),
    '  SOAP 1.1 : ' + root + '/soap/CoreBankingService     (WSDL: ?wsdl)',
    '  SOAP 1.2 : ' + root + '/soap12/CoreBankingService   (WSDL: ?wsdl)',
    '  REST     : ' + root + '/api/v1/...                (spec: /openapi.yaml)',
  ];
  if (cfg.webapp) lines.push('  Web app  : ' + root + '/backend_webapp        (view and edit the data; sign in as an admin for full CRUD)');
  if (cfg.publicUrl) lines.push('  Public URL (CORE_PUBLIC_URL) is used for the addresses in the WSDL and GET /');
  if (!cfg.auth) {
    lines.push('  AUTH : DISABLED (CORE_AUTH=false / --no-auth). Anyone who can reach this port has admin access.');
  } else {
    lines.push('  AUTH : enabled' + (cfg.protectContracts ? ' (WSDL/OpenAPI also protected)' : ' (WSDL/OpenAPI public)'));
    for (const u of USERS.values()) {
      lines.push('         ' + u.name.padEnd(13) + ' role=' + u.role.padEnd(7) + (u.apikey ? ' apikey=set' : ' apikey=none'));
    }
    if (DEFAULT_CRED_USERS.length) {
      lines.push('  WARNING: default demo credentials are in use for: ' + DEFAULT_CRED_USERS.join(', ') + ' (they are published in the README).');
      lines.push('           Set the CORE_*_PASSWORD / CORE_*_APIKEY values (in .env or the environment) before exposing this beyond your machine.');
    }
  }
  if (cfg.debug) lines.push('  DEBUG: on (SOAP request bodies are logged with passwords redacted)');
  for (const w of loaded.warnings) lines.push('  WARNING: ' + w);
  console.log(lines.join('\n'));
}

if (require.main === module) {
  const loaded = loadConfig({ argv: process.argv.slice(2), baseDir: HERE });
  if (loaded.help) { console.log(usage()); process.exit(0); }
  if (loaded.errors.length) {
    console.error('Configuration problems (nothing was started):\n' + loaded.errors.map((e) => '  - ' + e).join('\n') +
      '\n\nSee .env.example for every setting, or run: node server.js --help');
    process.exit(2);
  }
  if (loaded.showConfig) { console.log(describeConfig(loaded)); process.exit(0); }
  applyConfig(loaded.config);
  const server = createServer(loaded.config);
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? 'Port ' + loaded.config.port + ' is already in use. Set PORT (or pass a different port number).'
      : e.code === 'EACCES' ? 'No permission to listen on port ' + loaded.config.port + '. Use a port above 1023 or run with the needed privileges.'
      : 'Server error: ' + e.message);
    process.exit(1);
  });
  server.listen(loaded.config.port, loaded.config.host, () => banner(loaded));
  const shutdown = (sig) => () => { console.log('\nReceived ' + sig + ', shutting down.'); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); };
  process.on('SIGINT', shutdown('SIGINT'));
  process.on('SIGTERM', shutdown('SIGTERM'));
}

module.exports = { parseXml, XmlError, seed, plainWsdl };
