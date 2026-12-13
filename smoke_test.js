#!/usr/bin/env node
/**
 * Smoke tests for the legacy core mock. Zero dependencies.
 *   node smoke_test.js
 * Starts its own server instances on ports 8091-8094 (auth on, auth off, protected contracts, TLS).
 * Covers SOAP 1.1, SOAP 1.2, REST, WS-Security, roles and contract variants (including WSDL import compatibility).
 */
'use strict';

const http = require('http');
const https = require('https');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { parseXml } = require('./server');

const NSURI = 'http://legacybank.example.com/core/v1';
const WSSE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd';
const WSU = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd';
const PT = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText';
const PD = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest';

const basic = (u, p) => 'Basic ' + Buffer.from(u + ':' + p).toString('base64');
const FUSION = basic('fusion_svc', 'Fusion-Demo-2026');
const READONLY = basic('readonly_svc', 'Readonly-Demo-2026');
const ADMIN = basic('demo_admin', 'Admin-Demo-2026');

let failures = 0;
let passes = 0;
function check(name, cond, extra) {
  if (cond) { passes++; console.log('PASS ' + name); }
  else { failures++; console.log('FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}

function request(base, method, p, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const u = new URL(base + p);
    const lib = u.protocol === 'https:' ? https : http;
    const headers = Object.assign({}, o.headers || {});
    if (o.body !== undefined) headers['Content-Length'] = Buffer.byteLength(o.body);
    const req = lib.request({ method, hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers, rejectUnauthorized: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (o.body !== undefined) req.write(o.body);
    req.end();
  });
}

const find = (el, local) => { if (el.local === local) return el; for (const c of el.children) { const r = find(c, local); if (r) return r; } return null; };
const txt = (xml, local) => { const f = find(parseXml(xml), local); return f ? f.text : null; };

function envelope(op, inner, header) {
  return '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cor="' + NSURI + '"><soapenv:Header>' + (header || '') +
    '</soapenv:Header><soapenv:Body><cor:' + op + 'Request>' + inner + '</cor:' + op + 'Request></soapenv:Body></soapenv:Envelope>';
}
function soap(base, op, inner, o) {
  const opts = o || {};
  const headers = { 'Content-Type': opts.ct || 'text/xml', SOAPAction: '"' + NSURI + '/' + op + '"' };
  const auth = opts.auth === undefined ? FUSION : opts.auth;
  if (auth) headers.Authorization = auth;
  return request(base, 'POST', opts.path || '/soap/CoreBankingService', { headers, body: opts.raw || envelope(op, inner, opts.header) });
}
const ENV12 = 'http://www.w3.org/2003/05/soap-envelope';
function envelope12(op, inner, header) {
  return '<env:Envelope xmlns:env="' + ENV12 + '" xmlns:cor="' + NSURI + '"><env:Header>' + (header || '') +
    '</env:Header><env:Body><cor:' + op + 'Request>' + inner + '</cor:' + op + 'Request></env:Body></env:Envelope>';
}
function soap12(base, op, inner, o) {
  const opts = o || {};
  const headers = { 'Content-Type': opts.ct || 'application/soap+xml; charset=utf-8; action="' + NSURI + '/' + op + '"' };
  const auth = opts.auth === undefined ? FUSION : opts.auth;
  if (auth) headers.Authorization = auth;
  return request(base, 'POST', opts.path || '/soap12/CoreBankingService', { headers, body: opts.raw || envelope12(op, inner, opts.header) });
}
const wsseText = (u, p) => '<wsse:Security xmlns:wsse="' + WSSE + '"><wsse:UsernameToken><wsse:Username>' + u + '</wsse:Username><wsse:Password Type="' + PT + '">' + p + '</wsse:Password></wsse:UsernameToken></wsse:Security>';
function wsseDigest(u, p, o) {
  const opts = o || {};
  const nonce = opts.nonce || crypto.randomBytes(16);
  const created = opts.created || new Date().toISOString();
  const digest = crypto.createHash('sha1').update(Buffer.concat([nonce, Buffer.from(created), Buffer.from(p)])).digest('base64');
  return '<wsse:Security xmlns:wsse="' + WSSE + '" xmlns:wsu="' + WSU + '"><wsse:UsernameToken><wsse:Username>' + u + '</wsse:Username><wsse:Password Type="' + PD + '">' + digest +
    '</wsse:Password><wsse:Nonce>' + nonce.toString('base64') + '</wsse:Nonce><wsu:Created>' + created + '</wsu:Created></wsse:UsernameToken></wsse:Security>';
}

async function startServer(port, args, env) {
  const proc = spawn(process.execPath, [path.join(__dirname, 'server.js'), String(port)].concat(args || []), {
    env: Object.assign({}, process.env, { CORE_ENV_FILE: 'none' }, env || {}), stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout.on('data', (d) => { out += d; });
  proc.stderr.on('data', (d) => { out += d; });
  const base = ((args || []).includes('--tls') ? 'https' : 'http') + '://localhost:' + port;
  for (let i = 0; i < 60; i++) {
    try { const r = await request(base, 'GET', '/health'); if (r.status === 200) return { base, stop: () => proc.kill(), logs: () => out }; } catch (e) { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill();
  throw new Error('server on port ' + port + ' did not start');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const J = (r) => JSON.parse(r.text);
const jget = (base, p, auth) => request(base, 'GET', p, { headers: auth ? { Authorization: auth } : {} });
const jpost = (base, p, obj, auth) => request(base, 'POST', p, { headers: Object.assign({ 'Content-Type': 'application/json' }, auth ? { Authorization: auth } : {}), body: JSON.stringify(obj) });

async function main() {
  const servers = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coremock-'));
  try {
    const A = await startServer(8091); servers.push(A);
    const a = A.base;

    // ------------------------------------------------------------------ contracts & public endpoints
    let r = await request(a, 'GET', '/soap/CoreBankingService?wsdl');
    check('WSDL public + well-formed', r.status === 200 && find(parseXml(r.text), 'definitions') !== null);
    check('WSDL address rewritten to request host', r.text.includes('location="http://localhost:8091/soap/CoreBankingService"'));
    r = await request(a, 'GET', '/soap/CoreBankingService?wsdl', { headers: { Host: 'demo.example.com', 'X-Forwarded-Proto': 'https' } });
    check('WSDL honours X-Forwarded-Proto/Host (tunnel friendly)', r.text.includes('location="https://demo.example.com/soap/CoreBankingService"'));
    r = await request(a, 'GET', '/openapi.yaml'); check('OpenAPI public', r.status === 200 && r.text.startsWith('openapi: 3.0.3'));
    r = await request(a, 'GET', '/health'); check('health public', r.status === 200);

    // ------------------------------------------------------------------ authentication: REST
    r = await jget(a, '/api/v1/accounts/1000123456/balance');
    check('REST no credentials -> 401 + Basic challenge + RespCode 63', r.status === 401 && /^Basic /.test(r.headers['www-authenticate'] || '') && J(r).RespCode === '63', r.status);
    r = await jget(a, '/api/v1/accounts/1000123456/balance', basic('fusion_svc', 'wrong'));
    check('REST wrong password -> 401', r.status === 401 && J(r).RespMsg === 'Authentication failed');
    r = await jget(a, '/api/v1/accounts/1000123456/balance', basic('nobody', 'x'));
    check('REST unknown user -> same generic 401 (no user enumeration)', r.status === 401 && J(r).RespMsg === 'Authentication failed');
    r = await jget(a, '/api/v1/accounts/1000123456/balance', 'Bearer abc');
    check('REST unsupported scheme -> 401', r.status === 401);
    r = await jget(a, '/api/v1/accounts/1000123456/balance', FUSION);
    check('REST Basic OK', r.status === 200 && J(r).CurrBalCents === 254312);
    r = await request(a, 'GET', '/api/v1/accounts/1000123456/balance', { headers: { 'X-API-Key': 'fusion-demo-key-7f3a9c1e' } });
    check('REST API key OK', r.status === 200);
    r = await request(a, 'GET', '/api/v1/accounts/1000123456/balance', { headers: { 'X-API-Key': 'nope' } });
    check('REST bad API key -> 401', r.status === 401);
    r = await request(a, 'GET', '/api/v1/nothing', { headers: {} });
    check('unknown REST route requires auth first (401 not 404)', r.status === 401);

    // ------------------------------------------------------------------ authentication: SOAP
    r = await soap(a, 'GetAccountBalance', '<cor:AcctNum>1000123456</cor:AcctNum>', { auth: null });
    check('SOAP no credentials -> 401 + challenge + Fault', r.status === 401 && !!r.headers['www-authenticate'] && r.text.includes('faultstring'));
    r = await soap(a, 'GetAccountBalance', '<cor:AcctNum>1000123456</cor:AcctNum>', { auth: basic('fusion_svc', 'bad') });
    check('SOAP bad Basic -> 401', r.status === 401);
    r = await soap(a, 'GetAccountBalance', '<cor:AcctNum>1000123456</cor:AcctNum>');
    check('SOAP Basic OK', r.status === 200 && txt(r.text, 'CurrBalCents') === '254312');
    r = await soap(a, 'GetAccountBalance', '<cor:AcctNum>1000123456</cor:AcctNum>', { auth: null, header: wsseText('fusion_svc', 'Fusion-Demo-2026') });
    check('SOAP WS-Security PasswordText OK', r.status === 200 && txt(r.text, 'RespCode') === '00', r.text.slice(0, 200));
    r = await soap(a, 'GetAccountBalance', '<cor:AcctNum>1000123456</cor:AcctNum>', { auth: null, header: wsseText('fusion_svc', 'wrong') });
    check('SOAP WS-Security bad password -> 500 FailedAuthentication fault', r.status === 500 && r.text.includes('wsse:FailedAuthentication'));
    r = await soap(a, 'GetAccountBalance', '<cor:AcctNum>1000123456</cor:AcctNum>', { auth: null, header: wsseDigest('fusion_svc', 'Fusion-Demo-2026') });
    check('SOAP WS-Security PasswordDigest OK', r.status === 200 && txt(r.text, 'RespCode') === '00', r.text.slice(0, 200));
    const replayHdr = wsseDigest('fusion_svc', 'Fusion-Demo-2026');
    r = await soap(a, 'GetAccountBalance', '<cor:AcctNum>1000123456</cor:AcctNum>', { auth: null, header: replayHdr });
    const r2 = await soap(a, 'GetAccountBalance', '<cor:AcctNum>1000123456</cor:AcctNum>', { auth: null, header: replayHdr });
    check('Digest replay (same nonce) rejected', r.status === 200 && r2.status === 500 && r2.text.includes('FailedAuthentication'));
    r = await soap(a, 'GetAccountBalance', '<cor:AcctNum>1000123456</cor:AcctNum>', { auth: null, header: wsseDigest('fusion_svc', 'Fusion-Demo-2026', { created: new Date(Date.now() - 3600e3).toISOString() }) });
    check('Digest with stale Created (1h old) rejected', r.status === 500);
    r = await soap(a, 'GetAccountBalance', '<cor:AcctNum>1000123456</cor:AcctNum>', { auth: null, header: wsseDigest('fusion_svc', 'not-the-password') });
    check('Digest with wrong password rejected', r.status === 500);
    r = await soap(a, 'GetAccountBalance', '<cor:AcctNum>1000123456</cor:AcctNum>', { auth: null, header: wsseDigest('ghost', 'x') });
    check('Digest for unknown user rejected', r.status === 500);

    // ------------------------------------------------------------------ authorization & field-level protection
    await jpost(a, '/admin/reset', {}, ADMIN);
    r = await jget(a, '/api/v1/customers/C1001', READONLY);
    check('reader sees masked SSN (REST)', r.status === 200 && J(r).Customer.SSN === '***-**-3456', J(r).Customer && J(r).Customer.SSN);
    r = await jget(a, '/api/v1/customers/C1001', FUSION);
    check('teller sees full SSN (REST)', J(r).Customer.SSN === '900-12-3456');
    r = await soap(a, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>', { auth: READONLY });
    check('reader sees masked SSN (SOAP)', txt(r.text, 'SSN') === '***-**-3456');
    r = await soap(a, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>');
    check('teller sees full SSN (SOAP)', txt(r.text, 'SSN') === '900-12-3456');
    r = await jpost(a, '/api/v1/transfers', { FromAcct: '1000123456', ToAcct: '1000123457', AmtCents: 100 }, READONLY);
    check('reader cannot transfer (REST 403)', r.status === 403 && J(r).RespCode === '63');
    r = await soap(a, 'TransferFunds', '<cor:FromAcct>1000123456</cor:FromAcct><cor:ToAcct>1000123457</cor:ToAcct><cor:AmtCents>100</cor:AmtCents>', { auth: READONLY });
    check('reader cannot transfer (SOAP 403 + Fault)', r.status === 403 && r.text.includes('Not authorized'));
    r = await request(a, 'POST', '/api/v1/transfers', { headers: { 'X-API-Key': 'readonly-demo-key-2b8d4e6f', 'Content-Type': 'application/json' }, body: '{"FromAcct":"1000123456","ToAcct":"1000123457","AmtCents":100}' });
    check('read-only API key cannot transfer (403)', r.status === 403);
    r = await jpost(a, '/admin/reset', {}, FUSION);
    check('teller cannot reset (403)', r.status === 403);
    r = await jpost(a, '/admin/reset', {}, ADMIN);
    check('admin can reset (200)', r.status === 200);
    r = await jget(a, '/api/v1/accounts/1000123456/balance', READONLY);
    check('reader can read balance', r.status === 200);

    // ------------------------------------------------------------------ business behaviour (as teller)
    r = await jget(a, '/api/v1/customers/NOPE', FUSION); check('REST GetCustomer unknown -> 404/15', r.status === 404 && J(r).RespCode === '15');
    r = await jget(a, '/api/v1/customers/C1003/accounts', FUSION); check('REST ListAccounts C1003 -> 2 accounts', J(r).Accounts.length === 2);
    r = await jget(a, '/api/v1/accounts/9999999999/balance', FUSION); check('REST balance unknown -> 404/14', r.status === 404 && J(r).RespCode === '14');
    r = await jget(a, '/api/v1/accounts/1000123456/transactions?MaxRows=3', FUSION);
    check('REST txns: 3 rows, newest first', J(r).RowCount === 3 && J(r).Transactions[0].PostDate >= J(r).Transactions[1].PostDate);
    check('newest running balance equals current balance', J(r).Transactions[0].RunBalCents === 254312);
    r = await jget(a, '/api/v1/accounts/1000123456/transactions?FromDate=20261201&ToDate=20261231', FUSION);
    check('REST txns date filter (Dec 2 payroll, Dec 3 transfer, Dec 5 purchase)', J(r).RowCount === 3, J(r).RowCount);
    r = await soap(a, 'GetTransactionHistory', '<cor:AcctNum>1000123456</cor:AcctNum><cor:MaxRows>2</cor:MaxRows>');
    check('SOAP txns returns 2 rows', txt(r.text, 'RowCount') === '2');

    r = await jpost(a, '/api/v1/transfers', { FromAcct: '1000123456', ToAcct: '1000123457', AmtCents: 15000, Memo: 'Move to savings' }, FUSION);
    check('REST transfer 200 + new balances', r.status === 200 && J(r).FromAcctNewBalCents === 239312 && J(r).ToAcctNewBalCents === 1265000, r.text);
    r = await soap(a, 'GetAccountBalance', '<cor:AcctNum>1000123456</cor:AcctNum>');
    check('SOAP sees REST transfer (shared state)', txt(r.text, 'CurrBalCents') === '239312');
    r = await soap(a, 'TransferFunds', '<cor:FromAcct>1000123456</cor:FromAcct><cor:ToAcct>1000123457</cor:ToAcct><cor:AmtCents>1000</cor:AmtCents>');
    check('SOAP transfer OK (HTTP 200, RespCode 00)', r.status === 200 && txt(r.text, 'RespCode') === '00' && txt(r.text, 'FromAcctNewBalCents') === '238312');
    r = await soap(a, 'TransferFunds', '<cor:FromAcct>1000123456</cor:FromAcct><cor:ToAcct>1000123457</cor:ToAcct><cor:AmtCents>99999999</cor:AmtCents>');
    check('SOAP insufficient funds: HTTP 200 + RespCode 51', r.status === 200 && txt(r.text, 'RespCode') === '51');
    r = await jpost(a, '/api/v1/transfers', { FromAcct: '1000123456', ToAcct: '1000123457', AmtCents: 99999999 }, FUSION); check('REST insufficient funds 422/51', r.status === 422 && J(r).RespCode === '51');
    r = await jpost(a, '/api/v1/transfers', { FromAcct: '1000123456', ToAcct: '1000345679', AmtCents: 100 }, FUSION); check('REST frozen account 422/62', r.status === 422 && J(r).RespCode === '62');
    r = await jpost(a, '/api/v1/transfers', { FromAcct: '1000123456', ToAcct: '1000123456', AmtCents: 100 }, FUSION); check('REST same account 422/12', r.status === 422 && J(r).RespCode === '12');
    r = await jpost(a, '/api/v1/transfers', { FromAcct: '1000123456', ToAcct: '1000123457', AmtCents: 'abc' }, FUSION); check('REST bad amount 422/13', r.status === 422 && J(r).RespCode === '13');
    r = await jpost(a, '/api/v1/transfers', { FromAcct: '1000123456', ToAcct: '1000123457', AmtCents: -5 }, FUSION); check('REST negative amount 422/13', r.status === 422 && J(r).RespCode === '13');
    r = await request(a, 'POST', '/api/v1/transfers', { headers: { Authorization: FUSION }, body: '{nope' }); check('REST malformed JSON -> 400', r.status === 400);

    // ------------------------------------------------------------------ SOAP robustness & hardening
    r = await request(a, 'POST', '/soap/CoreBankingService', { headers: { Authorization: FUSION, 'Content-Type': 'text/xml' }, body: '<not xml' });
    check('SOAP malformed XML -> 500 Fault', r.status === 500 && r.text.includes('Fault'));
    r = await soap(a, 'Bogus', '');
    check('SOAP unknown operation -> 500 Fault', r.status === 500 && r.text.includes('Unknown operation'));
    r = await soap(a, 'GetCustomer', '', { raw: '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body><cor:GetCustomerRequest xmlns:cor="' + NSURI + '"><cor:CustId>&xxe;</cor:CustId></cor:GetCustomerRequest></soapenv:Body></soapenv:Envelope>' });
    check('XXE / DOCTYPE rejected, nothing leaked', r.status === 500 && !r.text.includes('root:') && /DTD/.test(r.text));
    r = await request(a, 'POST', '/soap/CoreBankingService', { headers: { Authorization: FUSION }, body: 'x'.repeat(1100000) }).catch(() => ({ status: 'reset' }));
    check('oversized body rejected (413 or connection closed)', r.status === 413 || r.status === 'reset', r.status);
    r = await request(a, 'GET', '/api/v1/accounts/1000123456/balance', { headers: { Authorization: FUSION } });
    check('security headers present', r.headers['x-content-type-options'] === 'nosniff' && r.headers['cache-control'] === 'no-store');

    // ------------------------------------------------------------------ SOAP 1.2
    const BAL = '<cor:AcctNum>1000123456</cor:AcctNum>';
    const isV12 = (resp) => /application\/soap\+xml/.test(resp.headers['content-type'] || '') && parseXml(resp.text).uri === ENV12;
    const isV11 = (resp) => /^text\/xml/.test(resp.headers['content-type'] || '') && parseXml(resp.text).uri === 'http://schemas.xmlsoap.org/soap/envelope/';
    r = await soap12(a, 'GetAccountBalance', BAL);
    const r11 = await soap(a, 'GetAccountBalance', BAL);
    check('SOAP 1.2 + Basic OK: 1.2 envelope, application/soap+xml, RespCode 00', r.status === 200 && isV12(r) && txt(r.text, 'RespCode') === '00', r.text.slice(0, 160));
    check('SOAP 1.2 and 1.1 return identical data', txt(r.text, 'CurrBalCents') === txt(r11.text, 'CurrBalCents') && txt(r.text, 'AvailBalCents') === txt(r11.text, 'AvailBalCents'));
    r = await soap12(a, 'GetAccountBalance', BAL, { path: '/soap/CoreBankingService' });
    check('SOAP 1.2 also accepted on the /soap path (version from Envelope)', r.status === 200 && isV12(r));
    r = await soap(a, 'GetAccountBalance', BAL, { path: '/soap12/CoreBankingService' });
    check('SOAP 1.1 also accepted on /soap12, reply stays 1.1', r.status === 200 && isV11(r));
    r = await soap12(a, 'GetAccountBalance', BAL, { ct: 'text/xml' });
    check('1.2 Envelope sent as text/xml still answered in 1.2 (namespace decides)', r.status === 200 && isV12(r));

    r = await soap12(a, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>');
    check('SOAP 1.2 teller sees full SSN', txt(r.text, 'SSN') === '900-12-3456');
    r = await soap12(a, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>', { auth: READONLY });
    check('SOAP 1.2 reader sees masked SSN', txt(r.text, 'SSN') === '***-**-3456');
    r = await soap12(a, 'ListCustomerAccounts', '<cor:CustId>C1002</cor:CustId>');
    check('SOAP 1.2 list accounts returns nested elements', (r.text.match(/<tns:Account>/g) || []).length === 2);
    r = await soap12(a, 'GetTransactionHistory', BAL + '<cor:MaxRows>3</cor:MaxRows>');
    check('SOAP 1.2 transaction history returns 3 rows', txt(r.text, 'RowCount') === '3' && (r.text.match(/<tns:Transaction>/g) || []).length === 3);
    r = await soap12(a, 'GetCustomer', '<cor:CustId>NOPE</cor:CustId>');
    check('SOAP 1.2 business error: HTTP 200 + RespCode 15', r.status === 200 && txt(r.text, 'RespCode') === '15');
    r = await soap12(a, 'TransferFunds', '<cor:FromAcct>1000123456</cor:FromAcct><cor:ToAcct>1000123457</cor:ToAcct><cor:AmtCents>99999999</cor:AmtCents>');
    check('SOAP 1.2 insufficient funds: HTTP 200 + RespCode 51', r.status === 200 && txt(r.text, 'RespCode') === '51');
    const restBefore = J(await jget(a, '/api/v1/accounts/1000123456/balance', FUSION)).CurrBalCents;
    r = await soap12(a, 'TransferFunds', '<cor:FromAcct>1000123456</cor:FromAcct><cor:ToAcct>1000123457</cor:ToAcct><cor:AmtCents>500</cor:AmtCents>');
    const restAfter = J(await jget(a, '/api/v1/accounts/1000123456/balance', FUSION)).CurrBalCents;
    check('SOAP 1.2 transfer posts and REST sees it (shared state)', r.status === 200 && txt(r.text, 'RespCode') === '00' && restAfter === restBefore - 500, [restBefore, restAfter]);

    // authentication / authorization over 1.2
    r = await soap12(a, 'GetAccountBalance', BAL, { auth: null });
    check('SOAP 1.2 no credentials: 401 + challenge + 1.2 Sender fault', r.status === 401 && !!r.headers['www-authenticate'] && isV12(r) && find(parseXml(r.text), 'Reason') !== null && r.text.includes('env:Sender'));
    r = await soap12(a, 'GetAccountBalance', BAL, { auth: basic('fusion_svc', 'bad') });
    check('SOAP 1.2 bad Basic: 401', r.status === 401);
    r = await soap12(a, 'TransferFunds', '<cor:FromAcct>1000123456</cor:FromAcct><cor:ToAcct>1000123457</cor:ToAcct><cor:AmtCents>100</cor:AmtCents>', { auth: READONLY });
    check('SOAP 1.2 reader cannot transfer: 403 + Sender fault', r.status === 403 && isV12(r) && r.text.includes('env:Sender') && r.text.includes('Not authorized'));
    r = await soap12(a, 'GetAccountBalance', BAL, { auth: null, header: wsseText('fusion_svc', 'Fusion-Demo-2026') });
    check('SOAP 1.2 WS-Security PasswordText OK', r.status === 200 && isV12(r) && txt(r.text, 'RespCode') === '00', r.text.slice(0, 200));
    r = await soap12(a, 'GetAccountBalance', BAL, { auth: null, header: wsseDigest('fusion_svc', 'Fusion-Demo-2026') });
    check('SOAP 1.2 WS-Security PasswordDigest OK', r.status === 200 && txt(r.text, 'RespCode') === '00');
    r = await soap12(a, 'GetAccountBalance', BAL, { auth: null, header: wsseText('fusion_svc', 'wrong') });
    check('SOAP 1.2 bad WS-Security: HTTP 400, env:Sender with Subcode wsse:FailedAuthentication', r.status === 400 && isV12(r) && r.text.includes('env:Sender') && txt(r.text, 'Subcode') !== null && r.text.includes('wsse:FailedAuthentication'), r.status);
    const replay12 = wsseDigest('fusion_svc', 'Fusion-Demo-2026');
    r = await soap12(a, 'GetAccountBalance', BAL, { auth: null, header: replay12 });
    const rr = await soap12(a, 'GetAccountBalance', BAL, { auth: null, header: replay12 });
    check('SOAP 1.2 digest replay rejected (400)', r.status === 200 && rr.status === 400 && rr.text.includes('FailedAuthentication'));

    // faults over 1.2
    r = await soap12(a, 'Bogus', '');
    check('SOAP 1.2 unknown operation: HTTP 400 Sender fault, 1.2 format', r.status === 400 && isV12(r) && r.text.includes('env:Sender') && r.text.includes('Unknown operation'));
    r = await soap12(a, 'GetCustomer', '', { raw: '<not xml', ct: 'application/soap+xml; charset=utf-8' });
    check('SOAP 1.2 malformed XML (content-type hint): HTTP 400, 1.2 fault', r.status === 400 && isV12(r) && r.text.includes('Malformed XML'));
    r = await soap12(a, 'GetCustomer', '', { raw: '<env:Envelope xmlns:env="' + ENV12 + '"><env:Body/></env:Envelope>' });
    check('SOAP 1.2 empty Body: HTTP 400 Sender fault', r.status === 400 && isV12(r) && r.text.includes('empty'));
    r = await soap12(a, 'GetCustomer', '', { raw: '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><env:Envelope xmlns:env="' + ENV12 + '"><env:Body><cor:GetCustomerRequest xmlns:cor="' + NSURI + '"><cor:CustId>&xxe;</cor:CustId></cor:GetCustomerRequest></env:Body></env:Envelope>' });
    check('SOAP 1.2 XXE / DOCTYPE rejected, nothing leaked', r.status === 400 && !r.text.includes('root:') && /DTD/.test(r.text));
    r = await soap(a, 'GetCustomer', '', { raw: '<x:Envelope xmlns:x="urn:not-soap"><x:Body><y/></x:Body></x:Envelope>' });
    check('Unknown Envelope namespace: VersionMismatch fault (1.1 style, HTTP 500)', r.status === 500 && r.text.includes('VersionMismatch') && isV11(r), r.text.slice(0, 200));
    r = await soap(a, 'GetAccountBalance', BAL, { raw: '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body/></soapenv:Envelope>' });
    check('SOAP 1.1 faults still HTTP 500 (unchanged)', r.status === 500 && isV11(r) && r.text.includes('<faultcode>'));

    // connectors configured with only the host URL post to "/" (seen with a Fusion SOAP connection)
    r = await soap12(a, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>', { path: '/' });
    check('SOAP 1.2 POST / (bare host) is served instead of 404, reply in 1.2', r.status === 200 && isV12(r) && txt(r.text, 'RespCode') === '00', r.status);
    r = await soap(a, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>', { path: '/' });
    check('SOAP 1.1 POST / (bare host) served, reply in 1.1', r.status === 200 && isV11(r) && txt(r.text, 'RespCode') === '00');
    r = await soap12(a, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>', { path: '/', auth: null });
    check('POST / still requires credentials (401)', r.status === 401);
    r = await request(a, 'GET', '/');
    check('GET / returns an index of the endpoints', r.status === 200 && J(r).soap12 === 'http://localhost:8091/soap12/CoreBankingService' && J(r).soap11Wsdl.endsWith('?wsdl'), r.text.slice(0, 100));
    r = await request(a, 'POST', '/nope', { headers: {}, body: '{}' });
    check('unknown path: 404 whose message names the real SOAP endpoints', r.status === 404 && J(r).RespMsg.includes('/soap12/CoreBankingService') && J(r).RespMsg.includes('/soap/CoreBankingService'));

    // WS-Security the way a Fusion SOAP connector can send it: mustUnderstand + Timestamp, PasswordText or PasswordDigest
    const nowIso = new Date().toISOString();
    const inFive = new Date(Date.now() + 300000).toISOString();
    const tsBlock = '<wsu:Timestamp wsu:Id="TS-1"><wsu:Created>' + nowIso + '</wsu:Created><wsu:Expires>' + inFive + '</wsu:Expires></wsu:Timestamp>';
    const fusionText = (mu) => '<wsse:Security ' + mu + ' xmlns:wsse="' + WSSE + '" xmlns:wsu="' + WSU + '">' + tsBlock +
      '<wsse:UsernameToken wsu:Id="UT-1"><wsse:Username>fusion_svc</wsse:Username><wsse:Password Type="' + PT + '">Fusion-Demo-2026</wsse:Password></wsse:UsernameToken></wsse:Security>';
    const fusionDigest = (mu) => wsseDigest('fusion_svc', 'Fusion-Demo-2026').replace('<wsse:Security ', '<wsse:Security ' + mu + ' ').replace('<wsse:UsernameToken>', tsBlock + '<wsse:UsernameToken>');
    r = await soap12(a, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>', { path: '/', auth: null, header: fusionText('env:mustUnderstand="true"') });
    check('SOAP 1.2 + WS-Security PasswordText with mustUnderstand and Timestamp (as sent by Fusion)', r.status === 200 && txt(r.text, 'RespCode') === '00' && txt(r.text, 'SSN') === '900-12-3456', r.text.slice(0, 200));
    r = await soap12(a, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>', { path: '/', auth: null, header: fusionDigest('env:mustUnderstand="true"') });
    check('SOAP 1.2 + WS-Security PasswordDigest with mustUnderstand and Timestamp', r.status === 200 && txt(r.text, 'RespCode') === '00', r.text.slice(0, 200));
    r = await soap(a, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>', { path: '/', auth: null, header: fusionText('soapenv:mustUnderstand="1"') });
    check('SOAP 1.1 + WS-Security PasswordText with mustUnderstand and Timestamp', r.status === 200 && txt(r.text, 'RespCode') === '00', r.text.slice(0, 200));

    // diagnosing a connector that sends no usable credentials: the log must say what arrived (and never leak secrets)
    const lastAuthLine = async () => { await sleep(120); return A.logs().split('\n').filter((l) => l.startsWith('AUTH FAIL')).pop() || ''; };
    r = await soap12(a, 'GetCustomer', '', { auth: null, raw: '<env:Envelope xmlns:env="' + ENV12 + '" xmlns:cor="' + NSURI + '"><env:Body><cor:GetCustomerRequest><cor:CustId>C1001</cor:CustId></cor:GetCustomerRequest></env:Body></env:Envelope>' });
    let line = await lastAuthLine();
    check('no Header element at all: 401, helpful fault text, log says "SOAP Header=absent"', r.status === 401 && r.text.includes('WS-Security UsernameToken') && /reason=no credentials \| SOAP 1\.2/.test(line) && line.includes('SOAP Header=absent') && line.includes('Authorization=none'), line);
    r = await soap12(a, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>', { auth: null });
    line = await lastAuthLine();
    check('empty Header element: 401 and the log says "SOAP Header=empty"', r.status === 401 && line.includes('SOAP Header=empty'), line);
    r = await soap12(a, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>', { auth: null,
      header: '<sec:Security xmlns:sec="http://schemas.xmlsoap.org/ws/2003/06/secext"><sec:UsernameToken><sec:Username>fusion_svc</sec:Username><sec:Password>Fusion-Demo-2026</sec:Password></sec:UsernameToken></sec:Security>' });
    line = await lastAuthLine();
    check('Security block in a different namespace: 401 and the log names the unexpected namespace', r.status === 401 && line.includes('unexpected namespace') && line.includes('http://schemas.xmlsoap.org/ws/2003/06/secext'), line);
    r = await soap12(a, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>', { auth: null,
      header: '<wsse:Security xmlns:wsse="' + WSSE + '" xmlns:wsu="' + WSU + '"><wsu:Timestamp><wsu:Created>' + new Date().toISOString() + '</wsu:Created></wsu:Timestamp></wsse:Security>' });
    line = await lastAuthLine();
    check('Security block with only a Timestamp: 401 and the log says there is no UsernameToken', r.status === 401 && line.includes('no UsernameToken (children: Timestamp)'), line);
    r = await soap12(a, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>', { auth: null,
      header: '<usernameToken><username>fusion_svc</username><password>Fusion-Demo-2026</password><passwordType>PasswordText</passwordType></usernameToken>' });
    line = await lastAuthLine();
    check('plain (non WS-Security) usernameToken element in the header: 401 and the log lists it', r.status === 401 && line.includes('usernameToken@no-namespace') && line.includes('no Security block'), line);
    r = await soap12(a, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>', { auth: null, header: wsseText('fusion_svc', 'wrong-password') });
    check('a present-but-wrong WS-Security token is 400 on SOAP 1.2 (so a 401 means nothing usable was sent)', r.status === 400);
    await sleep(150);
    const logsA = A.logs();
    check('server log never contains passwords or API keys', !/Fusion-Demo-2026|Readonly-Demo-2026|Admin-Demo-2026|fusion-demo-key-7f3a9c1e|readonly-demo-key-2b8d4e6f/.test(logsA));

    // contracts
    r = await request(a, 'GET', '/soap/CoreBankingService?wsdl');
    check('WSDL on /soap stays SOAP 1.1 only', r.status === 200 && r.text.includes('CoreBankingSoapPort') && !r.text.includes('CoreBankingSoap12Port'));
    r = await request(a, 'GET', '/soap12/CoreBankingService?wsdl');
    check('WSDL on /soap12 is SOAP 1.2 only, address points at /soap12', r.status === 200 && r.text.includes('CoreBankingSoap12Port') && !r.text.includes('CoreBankingSoapPort') && r.text.includes('location="http://localhost:8091/soap12/CoreBankingService"'));
    r = await request(a, 'GET', '/soap/CoreBankingService?wsdl&version=both');
    check('?wsdl&version=both has both ports with distinct addresses', r.text.includes('location="http://localhost:8091/soap/CoreBankingService"') && r.text.includes('location="http://localhost:8091/soap12/CoreBankingService"'));
    r = await request(a, 'GET', '/soap12/CoreBankingService?wsdl&version=1.1');
    check('?version=1.1 overrides the path default', r.text.includes('CoreBankingSoapPort') && !r.text.includes('CoreBankingSoap12Port'));
    r = await request(a, 'GET', '/soap12/CoreBankingService?wsdl', { headers: { Host: 'demo.example.com', 'X-Forwarded-Proto': 'https' } });
    check('SOAP 1.2 WSDL honours X-Forwarded-Proto/Host', r.text.includes('location="https://demo.example.com/soap12/CoreBankingService"'));

    // WSDL import compatibility: some parsers read xmlns declarations from document.getFirstChild(), which must then be the root
    for (const u of ['/soap/CoreBankingService?wsdl', '/soap12/CoreBankingService?wsdl', '/soap/CoreBankingService?wsdl&version=both']) {
      r = await request(a, 'GET', u);
      check('WSDL ' + u + ': root element is the first node (no comment before it)', /^<\?xml[^>]*\?>\s*<wsdl:definitions/.test(r.text));
    }
    const plainCases = [
      ['/soap/CoreBankingService?wsdl&plain', 'legacy-core-plain.wsdl', ['CoreBankingSoapPort']],
      ['/soap12/CoreBankingService?wsdl&plain', 'legacy-core-soap12-plain.wsdl', ['CoreBankingSoap12Port']],
      ['/soap/CoreBankingService?wsdl&version=both&plain', 'legacy-core-both-plain.wsdl', ['CoreBankingSoapPort', 'CoreBankingSoap12Port']],
    ];
    for (const [u, file, ports] of plainCases) {
      r = await request(a, 'GET', u);
      const root = r.status === 200 ? parseXml(r.text) : null;
      check('plain WSDL ' + u + ': elements only (no comments, documentation or inter-tag whitespace)',
        r.status === 200 && root && root.local === 'definitions' && !r.text.includes('<!--') && !r.text.includes('documentation') && !/>\s+</.test(r.text), r.text.slice(0, 120));
      check('plain WSDL ' + u + ': same ports as the annotated file', ports.every((pt) => r.text.includes('wsdl:port name="' + pt + '"')));
      check('plain WSDL ' + u + ': inline schema is self-contained (redeclares tns and xsd)', r.text.includes('<xsd:schema xmlns:tns="http://legacybank.example.com/core/v1" xmlns:xsd="http://www.w3.org/2001/XMLSchema"'));
      const staticPath = path.join(__dirname, 'plain', file);
      if (fs.existsSync(staticPath)) check('plain WSDL ' + u + ': identical to plain/' + file + ' (no drift)', r.text.replace(/localhost:8091/g, 'localhost:8080').trim() === fs.readFileSync(staticPath, 'utf8').trim());
      else console.log('SKIP plain WSDL ' + u + ': no static copy plain/' + file + ' in this checkout (the plain WSDL is generated on the fly)');
    }

    // ------------------------------------------------------------------ --no-auth mode
    const B = await startServer(8092, ['--no-auth']); servers.push(B);
    r = await jget(B.base, '/api/v1/accounts/1000123456/balance'); check('--no-auth: REST open', r.status === 200);
    r = await soap(B.base, 'GetAccountBalance', '<cor:AcctNum>1000123456</cor:AcctNum>', { auth: null }); check('--no-auth: SOAP open', r.status === 200);
    r = await jpost(B.base, '/admin/reset', {}); check('--no-auth: admin open', r.status === 200);

    // ------------------------------------------------------------------ --protect-contracts + env credential override
    const C = await startServer(8093, ['--protect-contracts'], { CORE_FUSION_PASSWORD: 'Custom-Pass-1', CORE_FUSION_APIKEY: 'custom-key-9' }); servers.push(C);
    r = await request(C.base, 'GET', '/soap/CoreBankingService?wsdl'); check('--protect-contracts: WSDL needs auth', r.status === 401);
    r = await request(C.base, 'GET', '/openapi.yaml'); check('--protect-contracts: OpenAPI needs auth', r.status === 401);
    r = await request(C.base, 'GET', '/soap/CoreBankingService?wsdl', { headers: { Authorization: basic('fusion_svc', 'Custom-Pass-1') } });
    check('--protect-contracts: WSDL served with credentials', r.status === 200 && r.text.includes('definitions'));
    r = await jget(C.base, '/api/v1/accounts/1000123456/balance', FUSION); check('env override: default password no longer works', r.status === 401);
    r = await jget(C.base, '/api/v1/accounts/1000123456/balance', basic('fusion_svc', 'Custom-Pass-1')); check('env override: custom password works', r.status === 200);
    r = await request(C.base, 'GET', '/api/v1/accounts/1000123456/balance', { headers: { 'X-API-Key': 'fusion-demo-key-7f3a9c1e' } }); check('env override: default API key no longer works', r.status === 401);
    r = await request(C.base, 'GET', '/api/v1/accounts/1000123456/balance', { headers: { 'X-API-Key': 'custom-key-9' } }); check('env override: custom API key works', r.status === 200);

    // ------------------------------------------------------------------ --debug (request dump with redaction)
    const E = await startServer(8095, ['--debug']); servers.push(E);
    r = await soap12(E.base, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>', { auth: null, header: wsseText('fusion_svc', 'Fusion-Demo-2026') });
    await sleep(200);
    const dbgLog = E.logs();
    check('--debug: request still served', r.status === 200);
    check('--debug: logs the request body with the password masked', dbgLog.includes('DEBUG POST /soap12/CoreBankingService') && dbgLog.includes('***REDACTED***') && dbgLog.includes('GetCustomerRequest') && dbgLog.includes('<wsse:Username>fusion_svc</wsse:Username>'));
    check('--debug: the password itself is never logged', !dbgLog.includes('Fusion-Demo-2026'));
    check('--debug: banner announces debug mode', dbgLog.includes('DEBUG: on'));
    r = await soap(E.base, 'GetCustomer', '<cor:CustId>C1001</cor:CustId>');
    await sleep(150);
    check('--debug: Basic credentials are not logged (scheme only)', E.logs().includes('authorization=Basic') && !E.logs().includes(Buffer.from('fusion_svc:Fusion-Demo-2026').toString('base64')));

    // ------------------------------------------------------------------ TLS
    const D = await startServer(8094, ['--tls', '--cert', path.join(tmp, 'c.pem'), '--key', path.join(tmp, 'k.pem')]); servers.push(D);
    r = await request(D.base, 'GET', '/soap/CoreBankingService?wsdl');
    check('TLS: WSDL over https advertises https address', r.status === 200 && r.text.includes('location="https://localhost:8094/soap/CoreBankingService"'));
    r = await jget(D.base, '/api/v1/accounts/1000123456/balance', FUSION); check('TLS: authenticated REST call works', r.status === 200);
  } catch (e) {
    failures++;
    console.log('FAIL unexpected error: ' + (e && e.stack ? e.stack : e));
  } finally {
    servers.forEach((s) => s.stop());
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
}

main();
