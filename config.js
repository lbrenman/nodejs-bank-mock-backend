'use strict';
/**
 * Configuration for the legacy core mock. Zero dependencies.
 *
 * Precedence, highest first:
 *   1. command-line flag            (--no-auth, --tls, 8081, ...)
 *   2. real environment variable    (set by your host, shell, Docker, systemd, ...)
 *   3. .env file                    (first found: --env-file / CORE_ENV_FILE, ./.env, <server dir>/.env)
 *   4. built-in default
 *
 * An environment variable or .env entry that is empty counts as "not set".
 * Run `node server.js --show-config` to see the effective values and where each came from.
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_ACCOUNTS = [
  { id: 'FUSION', role: 'teller', user: 'fusion_svc', password: 'Fusion-Demo-2026', apikey: 'fusion-demo-key-7f3a9c1e' },
  { id: 'READONLY', role: 'reader', user: 'readonly_svc', password: 'Readonly-Demo-2026', apikey: 'readonly-demo-key-2b8d4e6f' },
  { id: 'ADMIN', role: 'admin', user: 'demo_admin', password: 'Admin-Demo-2026', apikey: null },
];

// ---------------------------------------------------------------------------
// The single list of settings: used for validation, --show-config, and the docs consistency test.
// type: port | host | url | bool | int | path | asof | tursourl | token | realm | user | secret | apikey
// ---------------------------------------------------------------------------
const SPEC = [
  { name: 'PORT', type: 'port', def: 8080, group: 'Server', desc: 'TCP port to listen on. Hosting platforms usually set this for you.' },
  { name: 'CORE_HOST', type: 'host', def: '0.0.0.0', group: 'Server', desc: 'Address to bind. 0.0.0.0 = all interfaces, 127.0.0.1 = this machine only.' },
  { name: 'CORE_PUBLIC_URL', type: 'url', def: '', group: 'Server', desc: 'Public base URL used for the endpoint addresses inside the WSDL and for GET /. Set it behind a proxy or load balancer, e.g. https://core.example.com. Empty = derived from each request (Host and X-Forwarded-Proto).' },
  { name: 'CORE_WEBAPP', type: 'bool', def: true, group: 'Server', desc: 'Serve the backend_webapp page (view and edit the data) at /backend_webapp. The page itself is public but holds no data; every call it makes needs credentials, and editing needs the admin role. Set false to switch it off when hosting.' },
  { name: 'CORE_TLS', type: 'bool', def: false, group: 'Server', desc: 'Serve HTTPS directly. Leave false when a proxy or the platform terminates TLS.' },
  { name: 'CORE_TLS_CERT', type: 'path', def: '', group: 'Server', desc: 'Certificate file for CORE_TLS. Empty = server-cert.pem next to server.js (a self-signed one is generated if missing; needs openssl).' },
  { name: 'CORE_TLS_KEY', type: 'path', def: '', group: 'Server', desc: 'Private key file for CORE_TLS. Empty = server-key.pem next to server.js.' },

  { name: 'CORE_AUTH', type: 'bool', def: true, group: 'Security', desc: 'false disables authentication entirely (anyone who can reach the port has admin access). For debugging only.' },
  { name: 'CORE_PROTECT_CONTRACTS', type: 'bool', def: false, group: 'Security', desc: 'true also requires credentials to fetch the WSDL files and openapi.yaml.' },
  { name: 'CORE_AUTH_REALM', type: 'realm', def: 'CoreBanking', group: 'Security', desc: 'Realm name in the WWW-Authenticate: Basic challenge.' },
  { name: 'CORE_WSSE_CLOCK_SKEW_SECONDS', type: 'int', min: 1, max: 86400, def: 300, group: 'Security', desc: 'How far a WS-Security Created timestamp may be from the server clock, in seconds. Digest nonces are remembered for twice this long.' },

  { name: 'CORE_FUSION_USER', type: 'user', def: 'fusion_svc', group: 'Accounts', desc: 'Teller account: all operations, full SSN.' },
  { name: 'CORE_FUSION_PASSWORD', type: 'secret', def: 'Fusion-Demo-2026', group: 'Accounts', desc: 'Password of the teller account. CHANGE BEFORE HOSTING.' },
  { name: 'CORE_FUSION_APIKEY', type: 'apikey', def: 'fusion-demo-key-7f3a9c1e', group: 'Accounts', desc: 'X-API-Key of the teller account. "none" disables it. CHANGE BEFORE HOSTING.' },
  { name: 'CORE_READONLY_USER', type: 'user', def: 'readonly_svc', group: 'Accounts', desc: 'Reader account: read-only, SSN masked.' },
  { name: 'CORE_READONLY_PASSWORD', type: 'secret', def: 'Readonly-Demo-2026', group: 'Accounts', desc: 'Password of the reader account. CHANGE BEFORE HOSTING.' },
  { name: 'CORE_READONLY_APIKEY', type: 'apikey', def: 'readonly-demo-key-2b8d4e6f', group: 'Accounts', desc: 'X-API-Key of the reader account. "none" disables it. CHANGE BEFORE HOSTING.' },
  { name: 'CORE_ADMIN_USER', type: 'user', def: 'demo_admin', group: 'Accounts', desc: 'Admin account: everything, including POST /admin/reset.' },
  { name: 'CORE_ADMIN_PASSWORD', type: 'secret', def: 'Admin-Demo-2026', group: 'Accounts', desc: 'Password of the admin account. CHANGE BEFORE HOSTING.' },
  { name: 'CORE_ADMIN_APIKEY', type: 'apikey', def: 'none', group: 'Accounts', desc: 'X-API-Key of the admin account. Default: none (admin uses Basic or WS-Security only).' },

  { name: 'CORE_SEED_CUSTOMERS', type: 'int', min: 3, max: 500, def: 30, group: 'Demo data', desc: 'How many customers the demo data set has (3 to 500). C1001 to C1003 are hand-made; the rest are generated deterministically, each account with a realistic history of dozens of transactions. The same number always gives the same data. 3 is the smallest set; applies at start-up and on every reset.' },
  { name: 'CORE_SEED_ASOF', type: 'asof', def: 'fixed', group: 'Demo data', desc: 'Which date the demo data is "as of". fixed = the built-in data set, newest transactions on 2026-12-08 (what the tests and captured fixtures expect). today = every transaction date is moved forward so the newest history ends on the current day, used when the data is created from the seed: at first start-up, on every start without saved data, and on every reset (saved data is moved forward only by CORE_ROLL_ON_START or the refresh-dates API). A date such as 20270115 does the same for that day (not earlier than 20261208). Amounts, balances and IDs never change.' },
  { name: 'CORE_DATA_FILE', type: 'path', def: '', group: 'Demo data', desc: 'File that keeps the data between restarts (JSON, written atomically after every change). Empty = off: data lives in memory and every restart reseeds. If the file exists it is loaded instead of reseeding (CORE_SEED_CUSTOMERS then applies only to the next reset); if it does not exist it is created from the seed. A file that cannot be read or written stops the start-up. On hosts with an ephemeral file system (for example Render without a persistent disk) point this at the mounted disk, or the file is lost on every restart. POST /admin/reset reseeds and overwrites it.' },
  { name: 'CORE_ROLL_ON_START', type: 'bool', def: false, group: 'Demo data', desc: 'When saved data (CORE_DATA_FILE or CORE_TURSO_URL) is loaded on a later day than it is dated, move its transaction dates forward to today automatically. Default false: a restart never changes the data, so a host that restarts often (an idle Render Free service) leaves it alone; refresh the dates yourself with POST /admin/refresh-dates or the Refresh dates button in the web app. Has no effect without saved data.' },
  { name: 'CORE_TURSO_URL', type: 'tursourl', def: '', group: 'Demo data', desc: 'Keep the data in a Turso (libSQL) database instead of a file, so it survives restarts on hosts with no persistent disk (for example the Render Free plan). The database URL from "turso db show <name> --url" (the https:// form from --http-url works too), such as libsql://mydb-myorg.turso.io. The data is one compressed row in a table named core_state, created on first use; saved after every change, loaded at start-up (then CORE_SEED_CUSTOMERS applies only to the next reset). Needs CORE_TURSO_AUTH_TOKEN. Use either this or CORE_DATA_FILE, not both. If the database cannot be reached or rejects the token the start-up stops.' },
  { name: 'CORE_TURSO_AUTH_TOKEN', type: 'token', def: '', group: 'Demo data', desc: 'Auth token for CORE_TURSO_URL, from "turso db tokens create <name>". Treat it like a password: set it as an environment variable on the host, never commit it. Not needed only for a local sqld on http://.' },
  { name: 'CORE_DEBUG', type: 'bool', def: false, group: 'Operations', desc: 'Log every SOAP request body (passwords masked) and the full reason for each rejected call.' },
  { name: 'CORE_MAX_BODY_BYTES', type: 'int', min: 1024, max: 104857600, def: 1000000, group: 'Operations', desc: 'Largest request body accepted, in bytes. Larger requests get HTTP 413.' },
];
const SPEC_BY_NAME = Object.fromEntries(SPEC.map((v) => [v.name, v]));
const SECRET_TYPES = new Set(['secret', 'apikey', 'token']);
// Settings that exist only as real environment variables or flags (they cannot be set inside the .env file itself)
const ENV_ONLY = ['CORE_ENV_FILE'];

// ---------------------------------------------------------------------------
// .env parser (a small, dotenv-compatible subset; no variable expansion)
//   KEY=value            unquoted: surrounding spaces trimmed, " #comment" stripped
//   KEY="va lue # x"     double quotes: \n \r \t \" \\ escapes, anything after the closing quote must be a comment
//   KEY='literal'        single quotes: taken literally
//   export KEY=value     the "export " prefix is allowed
//   # comment            and blank lines are ignored
// ---------------------------------------------------------------------------
function parseEnvFile(text) {
  const vars = {};
  const errors = [];
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) { errors.push({ line: i + 1, message: 'not in KEY=value form' }); continue; }
    const key = m[1];
    const rest = m[2];
    let value;
    if (rest.startsWith('"')) {
      let j = 1;
      let out = '';
      let closed = false;
      while (j < rest.length) {
        const ch = rest[j];
        if (ch === '\\' && j + 1 < rest.length) {
          const n = rest[j + 1];
          out += n === 'n' ? '\n' : n === 'r' ? '\r' : n === 't' ? '\t' : n;
          j += 2;
          continue;
        }
        if (ch === '"') { closed = true; break; }
        out += ch;
        j++;
      }
      if (!closed) { errors.push({ line: i + 1, message: 'unterminated double quote for ' + key }); continue; }
      const after = rest.slice(j + 1).trim();
      if (after && !after.startsWith('#')) { errors.push({ line: i + 1, message: 'unexpected text after the closing quote for ' + key }); continue; }
      value = out;
    } else if (rest.startsWith("'")) {
      const end = rest.indexOf("'", 1);
      if (end < 0) { errors.push({ line: i + 1, message: 'unterminated single quote for ' + key }); continue; }
      const after = rest.slice(end + 1).trim();
      if (after && !after.startsWith('#')) { errors.push({ line: i + 1, message: 'unexpected text after the closing quote for ' + key }); continue; }
      value = rest.slice(1, end);
    } else {
      value = rest.replace(/\s+#.*$/, '').trim();
    }
    vars[key] = value;
  }
  return { vars, errors };
}

// ---------------------------------------------------------------------------
// Value parsers: return { value } or { error }
// ---------------------------------------------------------------------------
const TRUE = new Set(['1', 'true', 'yes', 'on', 'y']);
const FALSE = new Set(['0', 'false', 'no', 'off', 'n']);
const PARSERS = {
  bool: (raw) => {
    const v = raw.trim().toLowerCase();
    if (TRUE.has(v)) return { value: true };
    if (FALSE.has(v)) return { value: false };
    return { error: 'must be true or false (also accepted: 1/0, yes/no, on/off)' };
  },
  int: (raw, spec) => {
    const v = raw.trim();
    if (!/^\d+$/.test(v)) return { error: 'must be a whole number' };
    const n = Number(v);
    if (n < spec.min || n > spec.max) return { error: 'must be between ' + spec.min + ' and ' + spec.max };
    return { value: n };
  },
  port: (raw) => {
    const v = raw.trim();
    if (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > 65535) return { error: 'must be a port number between 1 and 65535' };
    return { value: Number(v) };
  },
  host: (raw) => {
    const v = raw.trim();
    if (!/^[A-Za-z0-9.\-:[\]]{1,255}$/.test(v)) return { error: 'must be a host name or IP address' };
    return { value: v };
  },
  url: (raw) => {
    let u;
    try { u = new URL(raw.trim()); } catch (e) { return { error: 'must be a full URL such as https://core.example.com' }; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: 'must start with http:// or https://' };
    if (u.search || u.hash) return { error: 'must not contain a query string or fragment' };
    return { value: (u.origin + u.pathname).replace(/\/+$/, '') };
  },
  path: (raw) => ({ value: raw.trim() }),
  tursourl: (raw) => {
    const v = raw.trim();
    const m = /^([a-z]+):\/\/(.+)$/i.exec(v);
    if (!m) return { error: 'must be a database URL such as libsql://mydb-myorg.turso.io' };
    const scheme = m[1].toLowerCase();
    const proto = { libsql: 'https', wss: 'https', https: 'https', ws: 'http', http: 'http' }[scheme];
    if (!proto) return { error: 'must start with libsql://, https:// (or http:// for a local sqld), not ' + scheme + '://' };
    let u;
    try { u = new URL(proto + '://' + m[2]); } catch (e) { return { error: 'is not a valid URL' }; }
    if (u.username || u.password) return { error: 'must not contain a user name or password; the token goes in CORE_TURSO_AUTH_TOKEN' };
    if (u.search || u.hash) return { error: 'must not contain a query string or fragment' };
    const p = u.pathname.replace(/\/v2\/pipeline\/?$/, '').replace(/\/+$/, '');
    return { value: u.origin + p };
  },
  token: (raw) => {
    const v = raw.trim();
    if (!/^[A-Za-z0-9._~+/=-]{8,4096}$/.test(v)) return { error: 'must be 8 to 4096 characters from a Turso token (letters, digits and . _ ~ + / = -); check for a stray quote or line break' };
    return { value: v };
  },
  asof: (raw) => {
    const v = raw.trim().toLowerCase();
    if (v === 'fixed' || v === 'today') return { value: v };
    if (!/^\d{8}$/.test(v)) return { error: 'must be fixed, today or a date written YYYYMMDD (for example 20270115)' };
    const d = new Date(Date.UTC(+v.slice(0, 4), +v.slice(4, 6) - 1, +v.slice(6, 8)));
    const back = String(d.getUTCFullYear()) + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0');
    if (back !== v) return { error: 'is not a real calendar date' };
    if (v < '20261208') return { error: 'must not be earlier than 20261208, the date the built-in data ends on' };
    return { value: v };
  },
  realm: (raw) => (/^[A-Za-z0-9 ._-]{1,60}$/.test(raw) ? { value: raw } : { error: 'must be 1 to 60 characters: letters, digits, space, dot, underscore, hyphen' }),
  user: (raw) => (/^[A-Za-z0-9._@-]{1,64}$/.test(raw.trim()) ? { value: raw.trim() } : { error: 'must be 1 to 64 characters: letters, digits, dot, underscore, at sign, hyphen (no colon or spaces)' }),
  secret: (raw) => {
    if (raw !== raw.trim()) return { error: 'must not start or end with whitespace (check for a stray newline or space)' };
    if (/[\u0000-\u001f\u007f]/.test(raw)) return { error: 'must not contain control characters' };
    if (raw.length > 256) return { error: 'must be at most 256 characters' };
    return { value: raw };
  },
  apikey: (raw) => {
    const v = raw.trim();
    if (v.toLowerCase() === 'none') return { value: null };
    if (!/^[A-Za-z0-9._~+/=-]{8,128}$/.test(v)) return { error: 'must be 8 to 128 characters (letters, digits and . _ ~ + / = -), or the word none to disable it' };
    return { value: v };
  },
};

// ---------------------------------------------------------------------------
// Command-line flags (still supported; they override everything else)
// ---------------------------------------------------------------------------
function parseFlags(argv, errors) {
  const f = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-auth') f.noAuth = true;
    else if (a === '--protect-contracts') f.protectContracts = true;
    else if (a === '--tls') f.tls = true;
    else if (a === '--debug') f.debug = true;
    else if (a === '--show-config') f.showConfig = true;
    else if (a === '--help' || a === '-h') f.help = true;
    else if (a === '--cert' || a === '--key' || a === '--env-file') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) errors.push(a + ' needs a value');
      else f[a === '--cert' ? 'cert' : a === '--key' ? 'key' : 'envFile'] = v;
    } else if (/^\d+$/.test(a)) {
      const p = PARSERS.port(a);
      if (p.error) errors.push('port argument ' + a + ': ' + p.error); else f.port = p.value;
    } else errors.push('unknown argument: ' + a + ' (try --help)');
  }
  return f;
}

function usage() {
  return [
    'Usage: node server.js [port] [options]',
    '',
    'Configuration comes from a .env file and/or environment variables (see .env.example).',
    'Precedence: command-line flag > environment variable > .env file > built-in default.',
    '',
    'Options (each overrides the matching setting):',
    '  [port]                  listen port                          (PORT)',
    '  --no-auth               disable authentication               (CORE_AUTH=false)',
    '  --protect-contracts     require credentials for WSDL/OpenAPI (CORE_PROTECT_CONTRACTS=true)',
    '  --tls                   serve HTTPS                          (CORE_TLS=true)',
    '  --cert FILE --key FILE  certificate and key for --tls        (CORE_TLS_CERT, CORE_TLS_KEY)',
    '  --debug                 log SOAP request bodies, masked      (CORE_DEBUG=true)',
    '  --env-file FILE         use this .env file, or "none"        (CORE_ENV_FILE)',
    '  --show-config           print the effective configuration (secrets masked) and exit',
    '  --help                  this text',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// loadConfig
// ---------------------------------------------------------------------------
function loadConfig(options) {
  const o = options || {};
  const env = o.env || process.env;
  const cwd = o.cwd || process.cwd();
  const baseDir = o.baseDir || __dirname;
  const errors = [];
  const warnings = [];
  const sources = {};
  const flags = parseFlags(o.argv || [], errors);

  // ---- locate and read the .env file
  const envFile = { path: null, searched: [], skipped: false };
  let fileVars = {};
  const explicit = flags.envFile || (env.CORE_ENV_FILE && String(env.CORE_ENV_FILE).trim()) || '';
  let toRead = null;
  if (o.skipFile || explicit.toLowerCase() === 'none') envFile.skipped = true;
  else if (explicit) {
    toRead = path.resolve(cwd, explicit);
    if (!fs.existsSync(toRead)) { errors.push('env file not found: ' + toRead + (flags.envFile ? ' (--env-file)' : ' (CORE_ENV_FILE)')); toRead = null; }
  } else {
    for (const c of [path.join(cwd, '.env'), path.join(baseDir, '.env')]) {
      if (envFile.searched.includes(c)) continue;
      envFile.searched.push(c);
      if (!toRead && fs.existsSync(c)) toRead = c;
    }
  }
  if (toRead) {
    envFile.path = toRead;
    let text = '';
    try { text = fs.readFileSync(toRead, 'utf8'); } catch (e) { errors.push('cannot read ' + toRead + ': ' + e.message); }
    const parsed = parseEnvFile(text);
    fileVars = parsed.vars;
    for (const e of parsed.errors) errors.push(toRead + ' line ' + e.line + ': ' + e.message);
    for (const k of Object.keys(fileVars)) {
      if (!SPEC_BY_NAME[k] && /^CORE_/.test(k)) warnings.push(toRead + ': unknown setting ' + k + ' (typo? it is ignored)');
    }
  }
  for (const k of Object.keys(env)) {
    if (/^CORE_/.test(k) && !SPEC_BY_NAME[k] && !ENV_ONLY.includes(k)) warnings.push('environment: unknown setting ' + k + ' (typo? it is ignored)');
  }

  // ---- resolve each setting: environment > .env > default
  const resolve = (name) => {
    const e = env[name];
    if (e !== undefined && String(e).trim() !== '') return { raw: String(e), source: 'environment' };
    const f = fileVars[name];
    if (f !== undefined && String(f).trim() !== '') return { raw: String(f), source: '.env' };
    return { raw: undefined, source: 'default' };
  };
  const values = {};
  for (const spec of SPEC) {
    const r = resolve(spec.name);
    sources[spec.name] = r.source;
    let value;
    if (r.raw === undefined) {
      value = spec.type === 'apikey' && spec.def === 'none' ? null : spec.def;
    } else {
      const parsed = PARSERS[spec.type](r.raw, spec);
      if (parsed.error) {
        const shown = SECRET_TYPES.has(spec.type) ? '' : ' (got "' + r.raw.slice(0, 80) + '")';
        errors.push(spec.name + ' [' + r.source + ']: ' + parsed.error + shown);
        value = spec.def;
      } else value = parsed.value;
    }
    values[spec.name] = value;
  }

  // ---- flags win over everything
  const flagOverride = (name, v) => { values[name] = v; sources[name] = 'flag'; };
  if (flags.port !== undefined) flagOverride('PORT', flags.port);
  if (flags.noAuth) flagOverride('CORE_AUTH', false);
  if (flags.protectContracts) flagOverride('CORE_PROTECT_CONTRACTS', true);
  if (flags.tls) flagOverride('CORE_TLS', true);
  if (flags.debug) flagOverride('CORE_DEBUG', true);
  if (flags.cert) flagOverride('CORE_TLS_CERT', flags.cert);
  if (flags.key) flagOverride('CORE_TLS_KEY', flags.key);

  // ---- accounts
  const accounts = DEFAULT_ACCOUNTS.map((a) => ({
    id: a.id, role: a.role,
    user: values['CORE_' + a.id + '_USER'],
    password: values['CORE_' + a.id + '_PASSWORD'],
    apikey: values['CORE_' + a.id + '_APIKEY'],
  }));
  const seenUsers = new Map();
  const seenKeys = new Map();
  for (const a of accounts) {
    if (seenUsers.has(a.user)) errors.push('CORE_' + a.id + '_USER and CORE_' + seenUsers.get(a.user) + '_USER are both "' + a.user + '"; user names must be unique');
    else seenUsers.set(a.user, a.id);
    if (a.apikey) {
      if (seenKeys.has(a.apikey)) errors.push('CORE_' + a.id + '_APIKEY and CORE_' + seenKeys.get(a.apikey) + '_APIKEY are identical; API keys must be unique');
      else seenKeys.set(a.apikey, a.id);
    }
  }
  const defaultCredentialUsers = [];
  for (const a of accounts) {
    const d = DEFAULT_ACCOUNTS.find((x) => x.id === a.id);
    if (a.password === d.password || (a.apikey && a.apikey === d.apikey)) defaultCredentialUsers.push(a.user);
    if (a.password && a.password !== d.password && a.password.length < 8) warnings.push('CORE_' + a.id + '_PASSWORD is shorter than 8 characters');
  }

  if (values.CORE_DATA_FILE && values.CORE_TURSO_URL) errors.push('CORE_DATA_FILE and CORE_TURSO_URL are both set; choose one place to keep the data');
  if (values.CORE_TURSO_URL && values.CORE_TURSO_URL.startsWith('https://') && !values.CORE_TURSO_AUTH_TOKEN) errors.push('CORE_TURSO_URL is set but CORE_TURSO_AUTH_TOKEN is not (create one with: turso db tokens create <database-name>)');
  if (values.CORE_TURSO_AUTH_TOKEN && !values.CORE_TURSO_URL) warnings.push('CORE_TURSO_AUTH_TOKEN is set but CORE_TURSO_URL is not, so it is ignored');

  const resolvePath = (v, fallbackName) => (v ? path.resolve(cwd, v) : path.join(baseDir, fallbackName));
  const config = {
    port: values.PORT,
    host: values.CORE_HOST,
    publicUrl: values.CORE_PUBLIC_URL || '',
    webapp: values.CORE_WEBAPP,
    tls: values.CORE_TLS,
    tlsCert: resolvePath(values.CORE_TLS_CERT, 'server-cert.pem'),
    tlsKey: resolvePath(values.CORE_TLS_KEY, 'server-key.pem'),
    auth: values.CORE_AUTH,
    protectContracts: values.CORE_PROTECT_CONTRACTS,
    realm: values.CORE_AUTH_REALM,
    wsseSkewMs: values.CORE_WSSE_CLOCK_SKEW_SECONDS * 1000,
    seedCustomers: values.CORE_SEED_CUSTOMERS,
    seedAsOf: values.CORE_SEED_ASOF,
    rollOnStart: values.CORE_ROLL_ON_START,
    tursoUrl: values.CORE_TURSO_URL || '',
    tursoToken: values.CORE_TURSO_AUTH_TOKEN || '',
    dataFile: values.CORE_DATA_FILE ? path.resolve(cwd, values.CORE_DATA_FILE) : '',
    debug: values.CORE_DEBUG,
    maxBody: values.CORE_MAX_BODY_BYTES,
    accounts,
    defaultCredentialUsers,
  };
  return { config, values, sources, envFile, errors, warnings, help: !!flags.help, showConfig: !!flags.showConfig };
}

// A default configuration with no .env file and no environment (used when server.js is only required, e.g. by tests)
function defaultConfig(baseDir) {
  return loadConfig({ env: {}, argv: [], cwd: baseDir || __dirname, baseDir: baseDir || __dirname, skipFile: true }).config;
}

// ---------------------------------------------------------------------------
// --show-config output (secrets are never printed)
// ---------------------------------------------------------------------------
function describeConfig(loaded) {
  const rows = [];
  let lastGroup = '';
  for (const spec of SPEC) {
    if (spec.group !== lastGroup) { rows.push({ header: spec.group }); lastGroup = spec.group; }
    const v = loaded.values[spec.name];
    let shown;
    if (spec.type === 'secret') shown = '******** (' + String(v).length + ' characters)';
    else if (spec.type === 'apikey' || spec.type === 'token') shown = v ? '******** (' + v.length + ' characters)' : (spec.type === 'token' ? '(empty)' : 'none');
    else if (v === '' || v === undefined) shown = '(empty)';
    else shown = String(v);
    rows.push({ name: spec.name, shown, source: loaded.sources[spec.name] });
  }
  const w1 = Math.max(...rows.filter((r) => r.name).map((r) => r.name.length)) + 2;
  const w2 = Math.max(...rows.filter((r) => r.name).map((r) => r.shown.length)) + 2;
  const out = [];
  out.push('Effective configuration (flag > environment > .env > default)');
  out.push('.env file: ' + (loaded.envFile.skipped ? 'skipped (CORE_ENV_FILE=none)' : loaded.envFile.path ? loaded.envFile.path : 'none found (looked in ' + loaded.envFile.searched.join(', ') + ')'));
  for (const r of rows) {
    if (r.header) { out.push(''); out.push(r.header); continue; }
    out.push('  ' + r.name.padEnd(w1) + r.shown.padEnd(w2) + '(' + r.source + ')');
  }
  out.push('');
  out.push('  Derived: tls cert = ' + loaded.config.tlsCert + ', tls key = ' + loaded.config.tlsKey);
  if (loaded.config.defaultCredentialUsers.length) out.push('\nWARNING: default demo credentials are in use for: ' + loaded.config.defaultCredentialUsers.join(', ') + '. Change them before hosting.');
  for (const w of loaded.warnings) out.push('WARNING: ' + w);
  return out.join('\n');
}

module.exports = { loadConfig, defaultConfig, parseEnvFile, describeConfig, usage, SPEC, ENV_ONLY, DEFAULT_ACCOUNTS };
