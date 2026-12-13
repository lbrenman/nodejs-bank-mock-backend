#!/usr/bin/env node
/**
 * Tests for config.js (the .env loader, precedence rules and validation) and for the way server.js
 * uses it (spawns real server processes). Zero dependencies:  node config_test.js
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { loadConfig, parseEnvFile, describeConfig, SPEC, ENV_ONLY } = require('./config');

let passes = 0;
let failures = 0;
function check(name, cond, extra) {
  if (cond) { passes++; console.log('PASS ' + name); }
  else { failures++; console.log('FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coreconf-'));
const writeEnv = (name, text) => { const p = path.join(tmp, name); fs.writeFileSync(p, text); return p; };
const load = (o) => loadConfig(Object.assign({ env: {}, argv: [], cwd: tmp, baseDir: tmp }, o));
const noFile = (o) => load(Object.assign({ skipFile: true }, o));

// ===================================================================== .env parser
let r = parseEnvFile('# comment\n\nA=1\n  B = two words  \nexport C=3\nD=with # inline comment\nE=has#hash\nF=\n');
check('parser: comments, blanks, export, trimming, inline comment, hash without space, empty value',
  r.errors.length === 0 && r.vars.A === '1' && r.vars.B === 'two words' && r.vars.C === '3' && r.vars.D === 'with' && r.vars.E === 'has#hash' && r.vars.F === '', JSON.stringify(r));
r = parseEnvFile('A="quoted # not a comment"\nB="tab\\tnew\\nline \\"q\\" back\\\\slash"\nC=\'single $x \\n literal\'\nD="x" # trailing comment\nE=\'y\' # trailing\n');
check('parser: double quotes (escapes), single quotes (literal), comment after closing quote',
  r.errors.length === 0 && r.vars.A === 'quoted # not a comment' && r.vars.B === 'tab\tnew\nline "q" back\\slash' && r.vars.C === 'single $x \\n literal' && r.vars.D === 'x' && r.vars.E === 'y', JSON.stringify(r));
r = parseEnvFile('\uFEFFA=1\r\nB=2\r\n');
check('parser: BOM and CRLF line endings', r.errors.length === 0 && r.vars.A === '1' && r.vars.B === '2', JSON.stringify(r));
r = parseEnvFile('A=1\nA=2\n');
check('parser: a repeated key keeps the last value', r.vars.A === '2');
r = parseEnvFile('A=1\nthis is not valid\nB="unterminated\nC=\'unterminated\nD="x" junk\n9BAD=1\nOK=fine\n');
check('parser: reports bad lines with line numbers and keeps going',
  r.errors.length === 5 && r.errors[0].line === 2 && r.errors[1].line === 3 && r.errors[2].line === 4 && r.errors[3].line === 5 && r.errors[4].line === 6 && r.vars.OK === 'fine' && r.vars.A === '1', JSON.stringify(r.errors));
check('parser: $ is not expanded', parseEnvFile('A=pa$$word\nB=$HOME\n').vars.A === 'pa$$word' && parseEnvFile('B=$HOME').vars.B === '$HOME');

// ===================================================================== defaults, precedence
let L = noFile();
check('defaults: no .env, no environment -> documented defaults',
  L.errors.length === 0 && L.config.port === 8080 && L.config.host === '0.0.0.0' && L.config.auth === true && L.config.protectContracts === false &&
  L.config.tls === false && L.config.debug === false && L.config.realm === 'CoreBanking' && L.config.wsseSkewMs === 300000 && L.config.maxBody === 1000000 && L.config.publicUrl === '', L.errors);
check('defaults: the three demo accounts', L.config.accounts.map((a) => a.user + ':' + a.role).join() === 'fusion_svc:teller,readonly_svc:reader,demo_admin:admin' &&
  L.config.accounts[0].password === 'Fusion-Demo-2026' && L.config.accounts[0].apikey === 'fusion-demo-key-7f3a9c1e' && L.config.accounts[2].apikey === null);
check('defaults: every setting reports source "default"', SPEC.every((v) => L.sources[v.name] === 'default'));
check('defaults: demo credentials are flagged', L.config.defaultCredentialUsers.length === 3);

const envPath = writeEnv('a.env', 'PORT=9001\nCORE_AUTH=false\nCORE_AUTH_REALM=From File\nCORE_DEBUG=yes\n');
L = load({ env: { CORE_ENV_FILE: envPath } });
check('.env file: values are used and labelled ".env"',
  L.errors.length === 0 && L.config.port === 9001 && L.config.auth === false && L.config.realm === 'From File' && L.config.debug === true && L.sources.PORT === '.env' && L.sources.CORE_AUTH_REALM === '.env' && L.sources.CORE_HOST === 'default', L.errors);
L = load({ env: { CORE_ENV_FILE: envPath, PORT: '9002', CORE_AUTH: 'true' } });
check('environment variables beat the .env file', L.config.port === 9002 && L.config.auth === true && L.sources.PORT === 'environment' && L.sources.CORE_AUTH === 'environment' && L.config.realm === 'From File');
L = load({ env: { CORE_ENV_FILE: envPath, PORT: '9002', CORE_AUTH: 'true' }, argv: ['9003', '--no-auth', '--debug'] });
check('flags beat environment and .env', L.config.port === 9003 && L.config.auth === false && L.config.debug === true && L.sources.PORT === 'flag' && L.sources.CORE_AUTH === 'flag');
L = load({ env: { CORE_ENV_FILE: envPath, PORT: '', CORE_AUTH_REALM: '   ' } });
check('an empty environment variable counts as "not set" and falls through to the .env file', L.config.port === 9001 && L.config.realm === 'From File' && L.sources.PORT === '.env');
L = load({ env: { CORE_ENV_FILE: 'none' } });
check('CORE_ENV_FILE=none skips file loading', L.envFile.skipped === true && L.envFile.path === null && L.config.port === 8080);
L = load({ argv: ['--env-file', envPath] });
check('--env-file selects the file', L.envFile.path === envPath && L.config.port === 9001);
L = load({ env: { CORE_ENV_FILE: path.join(tmp, 'missing.env') } });
check('a missing explicit env file is an error (not silently ignored)', L.errors.some((e) => e.includes('env file not found')), L.errors);
fs.writeFileSync(path.join(tmp, '.env'), 'PORT=9100\n');
L = load();
check('automatic discovery: ./.env is found', L.envFile.path === path.join(tmp, '.env') && L.config.port === 9100);
const other = fs.mkdtempSync(path.join(os.tmpdir(), 'coreother-'));
L = load({ cwd: other, baseDir: tmp });
check('automatic discovery: falls back to the .env next to server.js', L.envFile.path === path.join(tmp, '.env') && L.config.port === 9100);
L = load({ cwd: other, baseDir: other });
check('automatic discovery: no file anywhere is fine', L.envFile.path === null && L.errors.length === 0 && L.envFile.searched.length >= 1);
fs.rmSync(path.join(tmp, '.env'));

// ===================================================================== validation
const bad = (env, needle, label) => {
  const x = noFile({ env });
  check('validation: ' + label, x.errors.some((e) => e.includes(needle)), x.errors);
};
bad({ CORE_AUTH: 'maybe' }, 'CORE_AUTH', 'bad boolean names the variable');
bad({ PORT: '0' }, 'PORT', 'port 0 rejected');
bad({ PORT: '70000' }, 'PORT', 'port above 65535 rejected');
bad({ PORT: 'abc' }, 'PORT', 'non-numeric port rejected');
bad({ CORE_PUBLIC_URL: 'core.example.com' }, 'CORE_PUBLIC_URL', 'URL without scheme rejected');
bad({ CORE_PUBLIC_URL: 'ftp://x.example.com' }, 'http:// or https://', 'URL with a non-http scheme rejected');
bad({ CORE_PUBLIC_URL: 'https://x.example.com/?a=1' }, 'query string', 'URL with a query rejected');
bad({ CORE_HOST: 'bad host!' }, 'CORE_HOST', 'bad host rejected');
bad({ CORE_FUSION_USER: 'a:b' }, 'CORE_FUSION_USER', 'user name with a colon rejected');
bad({ CORE_FUSION_PASSWORD: ' leading' }, 'CORE_FUSION_PASSWORD', 'password with leading whitespace rejected');
bad({ CORE_FUSION_PASSWORD: 'trailing\n' }, 'CORE_FUSION_PASSWORD', 'password with a stray newline rejected');
bad({ CORE_FUSION_APIKEY: 'short' }, 'CORE_FUSION_APIKEY', 'short API key rejected');
bad({ CORE_AUTH_REALM: 'bad"realm' }, 'CORE_AUTH_REALM', 'realm with a quote rejected (it goes into a header)');
bad({ CORE_WSSE_CLOCK_SKEW_SECONDS: '0' }, 'CORE_WSSE_CLOCK_SKEW_SECONDS', 'skew 0 rejected');
bad({ CORE_WSSE_CLOCK_SKEW_SECONDS: '99999' }, 'CORE_WSSE_CLOCK_SKEW_SECONDS', 'skew above a day rejected');
bad({ CORE_MAX_BODY_BYTES: '10' }, 'CORE_MAX_BODY_BYTES', 'tiny body limit rejected');
bad({ CORE_READONLY_USER: 'fusion_svc' }, 'must be unique', 'duplicate user names rejected');
bad({ CORE_SEED_CUSTOMERS: '2' }, 'CORE_SEED_CUSTOMERS', 'seed size below 3 rejected');
bad({ CORE_SEED_CUSTOMERS: '501' }, 'CORE_SEED_CUSTOMERS', 'seed size above 500 rejected');
bad({ CORE_SEED_CUSTOMERS: 'many' }, 'CORE_SEED_CUSTOMERS', 'non-numeric seed size rejected');
check('seed size: default 30, configurable', noFile().config.seedCustomers === 30 && noFile({ env: { CORE_SEED_CUSTOMERS: '120' } }).config.seedCustomers === 120);
check('seed as-of: default is fixed', noFile().config.seedAsOf === 'fixed');
check('seed as-of: today and an explicit date are accepted (case and spaces ignored)', noFile({ env: { CORE_SEED_ASOF: ' TODAY ' } }).config.seedAsOf === 'today' && noFile({ env: { CORE_SEED_ASOF: '20270115' } }).config.seedAsOf === '20270115' && noFile({ env: { CORE_SEED_ASOF: 'Fixed' } }).config.seedAsOf === 'fixed');
bad({ CORE_SEED_ASOF: 'tomorrow' }, 'CORE_SEED_ASOF', 'seed as-of: a word other than fixed/today rejected');
bad({ CORE_SEED_ASOF: '2027-01-15' }, 'CORE_SEED_ASOF', 'seed as-of: a dashed date rejected (write YYYYMMDD)');
bad({ CORE_SEED_ASOF: '20270230' }, 'CORE_SEED_ASOF', 'seed as-of: 30 February rejected');
bad({ CORE_SEED_ASOF: '20261207' }, 'CORE_SEED_ASOF', 'seed as-of: a date before the built-in data ends rejected');
check('data file: default is off (empty)', noFile().config.dataFile === '');
const tok = 'eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJpYXQiOjE3MDAwMDAwMDB9.c2lnbmF0dXJl';
check('roll on start: default is off, true/false and yes/no accepted', noFile().config.rollOnStart === false && noFile({ env: { CORE_ROLL_ON_START: 'true' } }).config.rollOnStart === true && noFile({ env: { CORE_ROLL_ON_START: 'no' } }).config.rollOnStart === false);
bad({ CORE_ROLL_ON_START: 'sometimes' }, 'CORE_ROLL_ON_START', 'roll on start: a non-boolean rejected');
check('turso: default is off', noFile().config.tursoUrl === '' && noFile().config.tursoToken === '');
check('turso: libsql:// and wss:// become https, a trailing slash and /v2/pipeline are dropped', noFile({ env: { CORE_TURSO_URL: 'libsql://mydb-org.turso.io', CORE_TURSO_AUTH_TOKEN: tok } }).config.tursoUrl === 'https://mydb-org.turso.io' &&
  noFile({ env: { CORE_TURSO_URL: 'wss://mydb-org.turso.io/', CORE_TURSO_AUTH_TOKEN: tok } }).config.tursoUrl === 'https://mydb-org.turso.io' &&
  noFile({ env: { CORE_TURSO_URL: 'https://mydb-org.turso.io/v2/pipeline', CORE_TURSO_AUTH_TOKEN: tok } }).config.tursoUrl === 'https://mydb-org.turso.io');
check('turso: a local sqld on http:// works without a token', noFile({ env: { CORE_TURSO_URL: 'http://127.0.0.1:8080' } }).errors.length === 0 && noFile({ env: { CORE_TURSO_URL: 'ws://localhost:8080' } }).config.tursoUrl === 'http://localhost:8080');
check('turso: the token is kept (a long JWT of 100+ characters is accepted)', noFile({ env: { CORE_TURSO_URL: 'libsql://a-b.turso.io', CORE_TURSO_AUTH_TOKEN: tok } }).config.tursoToken === tok && tok.length > 64);
bad({ CORE_TURSO_URL: 'mydb-org.turso.io', CORE_TURSO_AUTH_TOKEN: tok }, 'CORE_TURSO_URL', 'turso: a URL without a scheme rejected');
bad({ CORE_TURSO_URL: 'ftp://mydb.turso.io', CORE_TURSO_AUTH_TOKEN: tok }, 'CORE_TURSO_URL', 'turso: an unsupported scheme rejected');
bad({ CORE_TURSO_URL: 'libsql://user:pw@mydb.turso.io', CORE_TURSO_AUTH_TOKEN: tok }, 'CORE_TURSO_URL', 'turso: credentials inside the URL rejected');
bad({ CORE_TURSO_URL: 'libsql://mydb.turso.io?authToken=abc', CORE_TURSO_AUTH_TOKEN: tok }, 'CORE_TURSO_URL', 'turso: a query string (token in the URL) rejected');
bad({ CORE_TURSO_URL: 'libsql://mydb.turso.io', CORE_TURSO_AUTH_TOKEN: 'short' }, 'CORE_TURSO_AUTH_TOKEN', 'turso: a too-short token rejected');
bad({ CORE_TURSO_URL: 'libsql://mydb.turso.io', CORE_TURSO_AUTH_TOKEN: 'has space in it, not a token' }, 'CORE_TURSO_AUTH_TOKEN', 'turso: a token with spaces rejected');
bad({ CORE_TURSO_URL: 'libsql://mydb.turso.io' }, 'CORE_TURSO_AUTH_TOKEN', 'turso: an https database without a token rejected');
bad({ CORE_TURSO_URL: 'libsql://mydb.turso.io', CORE_TURSO_AUTH_TOKEN: tok, CORE_DATA_FILE: 'x.json' }, 'CORE_DATA_FILE', 'turso: CORE_DATA_FILE together with CORE_TURSO_URL rejected');
check('turso: a token without a URL is only a warning', noFile({ env: { CORE_TURSO_AUTH_TOKEN: tok } }).errors.length === 0 && noFile({ env: { CORE_TURSO_AUTH_TOKEN: tok } }).warnings.some((w) => /ignored/.test(w)));
{
  const shown = describeConfig(noFile({ env: { CORE_TURSO_URL: 'libsql://mydb-org.turso.io', CORE_TURSO_AUTH_TOKEN: tok } }));
  check('--show-config: the Turso token is masked (only its length shows), the URL is shown', !shown.includes(tok) && !shown.includes(tok.slice(0, 20)) && /CORE_TURSO_AUTH_TOKEN\s+\*{8} \(\d+ characters\)/.test(shown) && shown.includes('https://mydb-org.turso.io'), shown);
  const errs = noFile({ env: { CORE_TURSO_URL: 'libsql://mydb.turso.io', CORE_TURSO_AUTH_TOKEN: 'bad token with spaces!' } }).errors.join('\n');
  check('validation: an invalid token is never echoed in the error', errs.includes('CORE_TURSO_AUTH_TOKEN') && !errs.includes('bad token with spaces'), errs);
}
check('data file: a relative path resolves against the working directory, an absolute one is kept', noFile({ env: { CORE_DATA_FILE: 'state/core.json' } }).config.dataFile === path.resolve(tmp, 'state/core.json') && noFile({ env: { CORE_DATA_FILE: '/var/data/core.json' } }).config.dataFile === '/var/data/core.json');
bad({ CORE_READONLY_APIKEY: 'fusion-demo-key-7f3a9c1e' }, 'must be unique', 'duplicate API keys rejected');
L = noFile({ env: { CORE_AUTH: 'nope', PORT: '0', CORE_FUSION_USER: 'a b' } });
check('validation: all problems are reported together, not one at a time', L.errors.length === 3, L.errors);
L = noFile({ env: { CORE_FUSION_PASSWORD: ' secret-with-space' } });
check('validation: error messages never echo secrets', !L.errors.join('\n').includes('secret-with-space'));
L = noFile({ argv: ['--bogus'] });
check('flags: unknown flag is an error', L.errors.some((e) => e.includes('--bogus')));
L = noFile({ argv: ['--cert'] });
check('flags: --cert without a value is an error', L.errors.some((e) => e.includes('--cert needs a value')));
L = noFile({ argv: ['99999'] });
check('flags: a bad port argument is an error', L.errors.some((e) => e.includes('port argument')));
L = noFile({ argv: ['--help'] });
check('flags: --help is recognised', L.help === true);
L = noFile({ argv: ['--show-config'] });
check('flags: --show-config is recognised', L.showConfig === true);

// ===================================================================== accounts
L = noFile({ env: { CORE_FUSION_USER: 'alice', CORE_FUSION_PASSWORD: 'Alice-Pass-9', CORE_FUSION_APIKEY: 'alice-api-key-1', CORE_ADMIN_APIKEY: 'admin-api-key-1' } });
check('accounts: user, password, API key and optional admin key are configurable',
  L.errors.length === 0 && L.config.accounts[0].user === 'alice' && L.config.accounts[0].password === 'Alice-Pass-9' && L.config.accounts[0].apikey === 'alice-api-key-1' && L.config.accounts[2].apikey === 'admin-api-key-1' && L.config.accounts[0].role === 'teller', L.errors);
L = noFile({ env: { CORE_FUSION_APIKEY: 'none', CORE_READONLY_APIKEY: 'NONE' } });
check('accounts: API key "none" disables it', L.errors.length === 0 && L.config.accounts[0].apikey === null && L.config.accounts[1].apikey === null);
L = noFile({ env: { CORE_FUSION_PASSWORD: 'Fusion-Demo-2026' } });
check('default-credential warning also fires when the demo value is set explicitly', L.config.defaultCredentialUsers.includes('fusion_svc') && L.sources.CORE_FUSION_PASSWORD === 'environment');
L = noFile({ env: { CORE_FUSION_PASSWORD: 'N3w-Teller-Pass', CORE_FUSION_APIKEY: 'new-teller-key-1', CORE_READONLY_PASSWORD: 'N3w-Reader-Pass', CORE_READONLY_APIKEY: 'new-reader-key-1', CORE_ADMIN_PASSWORD: 'N3w-Admin-Pass' } });
check('default-credential warning disappears once every secret is changed', L.errors.length === 0 && L.config.defaultCredentialUsers.length === 0, L.config.defaultCredentialUsers);
L = noFile({ env: { CORE_FUSION_PASSWORD: 'short' } });
check('short passwords produce a warning', L.warnings.some((w) => w.includes('CORE_FUSION_PASSWORD') && w.includes('shorter than 8')));
L = noFile({ env: { CORE_PUBLIC_URL: 'https://core.example.com/' } });
check('public URL is normalised (no trailing slash)', L.config.publicUrl === 'https://core.example.com');
L = noFile({ env: { CORE_TLS_CERT: 'certs/a.pem' }, cwd: '/srv/app', baseDir: '/opt/mock' });
check('TLS paths: relative values resolve against the working directory, defaults sit next to server.js',
  L.config.tlsCert === path.resolve('/srv/app', 'certs/a.pem') && L.config.tlsKey === path.join('/opt/mock', 'server-key.pem'));
const typoFile = writeEnv('typo.env', 'CORE_FUSON_PASSWORD=oops-typo-1\n');
L = load({ env: { CORE_ENV_FILE: typoFile, CORE_DEBUGG: '1' } });
check('typos in setting names produce warnings (file and environment)', L.warnings.some((w) => w.includes('CORE_FUSON_PASSWORD')) && L.warnings.some((w) => w.includes('CORE_DEBUGG')), L.warnings);
check('unrelated environment variables are ignored silently', noFile({ env: { PATH: '/bin', HOME: '/x', CORE_ENV_FILE: 'none' } }).warnings.length === 0);

// ===================================================================== describeConfig
const secretEnv = { CORE_FUSION_PASSWORD: 'Sup3r-Secret-Value', CORE_FUSION_APIKEY: 'super-secret-api-key', PORT: '9090' };
const text = describeConfig(noFile({ env: secretEnv }));
check('--show-config: never prints passwords or API keys, shows sources and lengths',
  !text.includes('Sup3r-Secret-Value') && !text.includes('super-secret-api-key') && !text.includes('Fusion-Demo-2026') && /CORE_FUSION_PASSWORD\s+\*{8} \(18 characters\)\s+\(environment\)/.test(text) && /PORT\s+9090\s+\(environment\)/.test(text), text);
check('--show-config: warns about demo credentials', text.includes('WARNING: default demo credentials'));
check('--show-config: lists every setting', SPEC.every((v) => text.includes(v.name)));

// ===================================================================== shipped .env files
const here = __dirname;
for (const f of ['.env', '.env.example']) {
  const p = path.join(here, f);
  check(f + ' exists', fs.existsSync(p));
  if (!fs.existsSync(p)) continue;
  const parsed = parseEnvFile(fs.readFileSync(p, 'utf8'));
  const names = SPEC.map((v) => v.name);
  const keys = Object.keys(parsed.vars);
  check(f + ' parses without errors', parsed.errors.length === 0, parsed.errors);
  check(f + ' documents every setting exactly (none missing, none unknown)', names.every((n) => keys.includes(n)) && keys.every((k) => names.includes(k)), { missing: names.filter((n) => !keys.includes(n)), unknown: keys.filter((k) => !names.includes(k)) });
  check(f + ' does not try to set ' + ENV_ONLY.join(','), ENV_ONLY.every((k) => !keys.includes(k)));
  const loaded = loadConfig({ env: {}, argv: [], cwd: here, baseDir: here, skipFile: true });
  const viaFile = loadConfig({ env: { CORE_ENV_FILE: p }, argv: [], cwd: here, baseDir: here });
  check(f + ' loads cleanly through loadConfig', viaFile.errors.length === 0, viaFile.errors);
  if (f === '.env') check('.env (shipped) equals the built-in defaults', JSON.stringify(viaFile.config) === JSON.stringify(loaded.config));
}
const exampleCfg = loadConfig({ env: { CORE_ENV_FILE: path.join(here, '.env.example') }, argv: [], cwd: here, baseDir: here });
check('.env.example carries placeholders, not the published demo secrets', exampleCfg.config.defaultCredentialUsers.length === 0 && exampleCfg.config.accounts.every((a) => !/Demo-2026/.test(a.password)));
check('.gitignore keeps .env and generated certificates out of version control', fs.existsSync(path.join(here, '.gitignore')) && /^\.env$/m.test(fs.readFileSync(path.join(here, '.gitignore'), 'utf8')) && /server-key\.pem/.test(fs.readFileSync(path.join(here, '.gitignore'), 'utf8')));

// ===================================================================== server.js integration (real processes)
function request(port, method, p, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const headers = Object.assign({}, o.headers || {});
    if (o.body !== undefined) headers['Content-Length'] = Buffer.byteLength(o.body);
    const req = http.request({ method, hostname: '127.0.0.1', port, path: p, headers }, (res) => {
      const ch = []; res.on('data', (c) => ch.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(ch).toString('utf8') }));
    });
    req.on('error', reject);
    if (o.body !== undefined) req.write(o.body);
    req.end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function start(port, args, env, expectedPort) {
  const proc = spawn(process.execPath, [path.join(here, 'server.js')].concat(port ? [String(port)] : []).concat(args || []), {
    cwd: tmp, env: Object.assign({}, process.env, { CORE_ENV_FILE: 'none' }, env || {}), stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout.on('data', (d) => { out += d; });
  proc.stderr.on('data', (d) => { out += d; });
  const p = expectedPort || port || Number((env && env.PORT) || 8080);
  for (let i = 0; i < 60; i++) {
    try { const x = await request(p, 'GET', '/health'); if (x.status === 200) return { port: p, stop: () => proc.kill(), logs: () => out }; } catch (e) { /* not up yet */ }
    await sleep(100);
  }
  proc.kill();
  throw new Error('server did not start on ' + p + ': ' + out);
}
const basic = (u, p) => 'Basic ' + Buffer.from(u + ':' + p).toString('base64');
const NSURI = 'http://legacybank.example.com/core/v1';
const WSSE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd';
const WSU = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd';
const PD = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest';
const balanceEnvelope = (header) => '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cor="' + NSURI + '"><soapenv:Header>' + (header || '') +
  '</soapenv:Header><soapenv:Body><cor:GetAccountBalanceRequest><cor:AcctNum>1000123456</cor:AcctNum></cor:GetAccountBalanceRequest></soapenv:Body></soapenv:Envelope>';
const digestHeader = (user, pass, created) => {
  const nonce = crypto.randomBytes(16);
  const dg = crypto.createHash('sha1').update(Buffer.concat([nonce, Buffer.from(created), Buffer.from(pass)])).digest('base64');
  return '<wsse:Security xmlns:wsse="' + WSSE + '" xmlns:wsu="' + WSU + '"><wsse:UsernameToken><wsse:Username>' + user + '</wsse:Username><wsse:Password Type="' + PD + '">' + dg +
    '</wsse:Password><wsse:Nonce>' + nonce.toString('base64') + '</wsse:Nonce><wsu:Created>' + created + '</wsu:Created></wsse:UsernameToken></wsse:Security>';
};
const soapPost = (port, header) => request(port, 'POST', '/soap/CoreBankingService', { headers: { 'Content-Type': 'text/xml' }, body: balanceEnvelope(header) });

async function integration() {
  const servers = [];
  try {
    // --- .env file drives accounts, realm and port
    const f1 = writeEnv('hosted.env', ['PORT=8131', 'CORE_FUSION_USER=alice', 'CORE_FUSION_PASSWORD=Alice-Pass-9', 'CORE_FUSION_APIKEY=alice-api-key-1', 'CORE_AUTH_REALM=Acme Core', 'CORE_HOST=127.0.0.1', ''].join('\n'));
    const A = await start(null, [], { CORE_ENV_FILE: f1, PORT: '' }, 8131); servers.push(A);
    check('integration: port comes from the .env file (PORT=8131)', A.port === 8131);
    let x = await request(8131, 'GET', '/api/v1/accounts/1000123456/balance', { headers: { Authorization: basic('alice', 'Alice-Pass-9') } });
    check('integration: renamed account with its own password works', x.status === 200);
    x = await request(8131, 'GET', '/api/v1/accounts/1000123456/balance', { headers: { Authorization: basic('fusion_svc', 'Fusion-Demo-2026') } });
    check('integration: the old default account no longer exists', x.status === 401);
    x = await request(8131, 'GET', '/api/v1/accounts/1000123456/balance');
    check('integration: CORE_AUTH_REALM appears in the Basic challenge', /realm="Acme Core"/.test(x.headers['www-authenticate'] || ''), x.headers['www-authenticate']);
    x = await request(8131, 'GET', '/api/v1/accounts/1000123456/balance', { headers: { 'X-API-Key': 'alice-api-key-1' } });
    check('integration: configured API key works', x.status === 200);
    await sleep(100);
    check('integration: banner shows the .env file, host and account names (no secrets)', A.logs().includes('hosted.env') && A.logs().includes('alice') && !A.logs().includes('Alice-Pass-9') && !A.logs().includes('alice-api-key-1'), A.logs());

    // --- a real environment variable beats the same setting in .env
    const B = await start(8132, [], { CORE_ENV_FILE: f1, CORE_FUSION_PASSWORD: 'Env-Wins-Pass-1' }); servers.push(B);
    x = await request(8132, 'GET', '/api/v1/accounts/1000123456/balance', { headers: { Authorization: basic('alice', 'Env-Wins-Pass-1') } });
    const y = await request(8132, 'GET', '/api/v1/accounts/1000123456/balance', { headers: { Authorization: basic('alice', 'Alice-Pass-9') } });
    check('integration: environment variable overrides .env (and the user name still comes from .env)', x.status === 200 && y.status === 401);

    // --- CORE_AUTH=false equals --no-auth; truthy spellings work for CORE_DEBUG
    const C = await start(8133, [], { CORE_AUTH: 'off', CORE_DEBUG: 'true' }); servers.push(C);
    x = await request(8133, 'GET', '/api/v1/accounts/1000123456/balance');
    await soapPost(8133);
    await sleep(150);
    check('integration: CORE_AUTH=off opens the API', x.status === 200);
    check('integration: CORE_DEBUG=true turns on request logging', C.logs().includes('DEBUG: on') && C.logs().includes('DEBUG POST /soap/CoreBankingService'));

    // --- CORE_PUBLIC_URL controls the addresses in the WSDL and the index
    const D = await start(8134, [], { CORE_PUBLIC_URL: 'https://core.example.com/' }); servers.push(D);
    x = await request(8134, 'GET', '/soap/CoreBankingService?wsdl', { headers: { Host: 'internal-name:8134', 'X-Forwarded-Proto': 'http' } });
    check('integration: CORE_PUBLIC_URL sets the WSDL endpoint address (ignoring Host and X-Forwarded-Proto)', x.text.includes('location="https://core.example.com/soap/CoreBankingService"') && !x.text.includes('internal-name'), x.text.match(/location="[^"]*"/));
    x = await request(8134, 'GET', '/soap12/CoreBankingService?wsdl&plain');
    check('integration: CORE_PUBLIC_URL also applies to the SOAP 1.2 and plain WSDL', x.text.includes('location="https://core.example.com/soap12/CoreBankingService"'));
    x = await request(8134, 'GET', '/');
    check('integration: CORE_PUBLIC_URL also applies to GET /', JSON.parse(x.text).soap12 === 'https://core.example.com/soap12/CoreBankingService');

    // --- the size of the demo data set
    const adm = { Authorization: basic('demo_admin', 'Admin-Demo-2026') };
    const count = async (port) => JSON.parse((await request(port, 'GET', '/api/v1/customers', { headers: adm })).text).Count;
    const SD = await start(8139, [], { CORE_SEED_CUSTOMERS: '7' }); servers.push(SD);
    check('integration: CORE_SEED_CUSTOMERS=7 gives 7 customers', (await count(8139)) === 7);
    await request(8139, 'POST', '/admin/reset', { headers: adm });
    check('integration: a reset keeps the configured size', (await count(8139)) === 7);
    const SD2 = await start(8140, [], {}); servers.push(SD2);
    check('integration: with nothing set the data set has 30 customers', (await count(8140)) === 30);
    const SD3 = await start(8130, [], { CORE_ENV_FILE: writeEnv('seed.env', 'CORE_SEED_CUSTOMERS=12\n') }); servers.push(SD3);
    check('integration: the size can come from the .env file', (await count(8130)) === 12);

    // --- limits and tolerances
    const E = await start(8135, [], { CORE_MAX_BODY_BYTES: '2048', CORE_WSSE_CLOCK_SKEW_SECONDS: '5' }); servers.push(E);
    x = await request(8135, 'POST', '/soap/CoreBankingService', { headers: { 'Content-Type': 'text/xml', Authorization: basic('fusion_svc', 'Fusion-Demo-2026') }, body: '<x>' + 'a'.repeat(3000) + '</x>' }).catch(() => ({ status: 'reset' }));
    check('integration: CORE_MAX_BODY_BYTES=2048 rejects a 3000 byte body', x.status === 413 || x.status === 'reset', x.status);
    x = await soapPost(8135, digestHeader('fusion_svc', 'Fusion-Demo-2026', new Date().toISOString()));
    check('integration: skew limit 5s accepts a fresh digest token', x.status === 200, x.status);
    x = await soapPost(8135, digestHeader('fusion_svc', 'Fusion-Demo-2026', new Date(Date.now() - 30000).toISOString()));
    check('integration: skew limit 5s rejects a 30 second old digest token', x.status === 500, x.status);
    const F = await start(8136, [], {}); servers.push(F);
    x = await soapPost(8136, digestHeader('fusion_svc', 'Fusion-Demo-2026', new Date(Date.now() - 30000).toISOString()));
    check('integration: the default 300s skew accepts the same 30 second old token', x.status === 200, x.status);

    // --- contracts protection and flags still work, and beat the environment
    const G = await start(8137, ['--protect-contracts'], { CORE_PROTECT_CONTRACTS: 'false' }); servers.push(G);
    x = await request(8137, 'GET', '/openapi.yaml');
    check('integration: a flag beats the environment (--protect-contracts over CORE_PROTECT_CONTRACTS=false)', x.status === 401);

    // --- the shipped .env is picked up automatically from the project directory
    const H = spawn(process.execPath, [path.join(here, 'server.js'), '8138'], { cwd: here, env: Object.assign({}, process.env, { CORE_ENV_FILE: '' }), stdio: ['ignore', 'pipe', 'pipe'] });
    let hout = ''; H.stdout.on('data', (d) => { hout += d; }); H.stderr.on('data', (d) => { hout += d; });
    servers.push({ stop: () => H.kill() });
    for (let i = 0; i < 60; i++) { try { await request(8138, 'GET', '/health'); break; } catch (e) { await sleep(100); } }
    x = await request(8138, 'GET', '/api/v1/accounts/1000123456/balance', { headers: { Authorization: basic('fusion_svc', 'Fusion-Demo-2026') } });
    check('integration: the shipped .env is found next to server.js and works out of the box', x.status === 200 && hout.includes(path.join(here, '.env')), hout.slice(0, 300));
  } finally {
    servers.forEach((s) => s.stop());
  }

  // --- startup failures and informational modes (these exit instead of serving)
  const run = (args, env) => spawnSync(process.execPath, [path.join(here, 'server.js')].concat(args || []), { cwd: tmp, env: Object.assign({}, process.env, { CORE_ENV_FILE: 'none' }, env || {}), encoding: 'utf8', timeout: 15000 });
  let res = run([], { CORE_AUTH: 'maybe', PORT: '0', CORE_FUSION_PASSWORD: ' pw-with-space' });
  check('startup: invalid configuration exits with code 2 and lists every problem', res.status === 2 && res.stderr.includes('CORE_AUTH') && res.stderr.includes('PORT') && res.stderr.includes('CORE_FUSION_PASSWORD') && !res.stderr.includes('pw-with-space'), res.stderr);
  res = run([], { CORE_ENV_FILE: writeEnv('broken.env', 'A=1\nnot valid\n') });
  check('startup: a malformed .env line exits with code 2 and names the line', res.status === 2 && /broken\.env line 2/.test(res.stderr), res.stderr);
  res = run([], { CORE_ENV_FILE: path.join(tmp, 'nope.env') });
  check('startup: a missing explicit CORE_ENV_FILE exits with code 2', res.status === 2 && res.stderr.includes('env file not found'), res.stderr);
  res = run(['--show-config'], { CORE_FUSION_PASSWORD: 'Show-Config-Secret-1', PORT: '9191' });
  check('startup: --show-config prints the effective configuration, masks secrets, and exits 0 without serving',
    res.status === 0 && /PORT\s+9191\s+\(environment\)/.test(res.stdout) && !res.stdout.includes('Show-Config-Secret-1') && res.stdout.includes('Effective configuration'), res.stdout.slice(0, 300));
  res = run(['--help']);
  check('startup: --help prints usage and exits 0', res.status === 0 && res.stdout.includes('Usage: node server.js') && res.stdout.includes('.env'), res.stdout);
  res = run(['--nonsense']);
  check('startup: an unknown flag exits with code 2', res.status === 2 && res.stderr.includes('--nonsense'), res.stderr);
}

(async () => {
  try {
    if (fs.existsSync(path.join(here, 'server.js')) && process.argv[2] !== '--unit') await integration();
  } catch (e) {
    failures++;
    console.log('FAIL unexpected error: ' + (e && e.stack ? e.stack : e));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
  console.log('\n' + passes + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
})();
