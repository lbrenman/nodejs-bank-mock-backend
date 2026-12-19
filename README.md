# Legacy Core Banking Mock (Node.js, SOAP + REST, secured)

A fake "legacy core" for the modernization demo. One backend, three interfaces (SOAP 1.1, SOAP 1.2,
REST/JSON), identical data, real authentication. Every interface can read **and** create, update and delete data (SOAP
included), and a browser console (`backend_webapp`) lets you view and edit it. The demo data is realistic: 30 customers by
default, each account with dozens to over a hundred transactions. **Zero dependencies**: just Node 16+ (built-in modules only, no `npm install`).

| File | Purpose |
|---|---|
| `server.js` | The mock backend (SOAP, REST, security, serves the contracts) |
| `config.js` | Configuration: loads `.env` and environment variables, validates them, `--show-config` |
| `crud.js` | The rules behind the admin CRUD operations, shared by REST and SOAP (customers, accounts, transactions) |
| `seed.js` | The demo data generator: hand-made C1001 to C1003 plus generated customers with long, realistic histories |
| `backend_webapp.html` | `backend_webapp`: a single-page browser console for viewing and editing the data (served at `/backend_webapp`) |
| `.env` | Your local configuration (ships with the defaults) |
| `.env.example` | Template with `change-me-*` placeholders for secrets; commit this one |
| `.gitignore` | Keeps `.env` and generated certificates out of git |
| `legacy-core.wsdl` | SOAP 1.1 contract (document/literal wrapped): 17 operations |
| `legacy-core-soap12.wsdl` | SOAP 1.2 contract (same operations, SOAP 1.2 binding) |
| `legacy-core-both.wsdl` | Both bindings and ports in one document |
| `plain/*.wsdl` | The same three contracts with elements only (no comments, documentation or whitespace) for importers that choke on the annotated files |
| `openapi.yaml` | OpenAPI 3.0.3 contract for the REST/JSON mirror and the admin CRUD API, including security schemes |
| `smoke_test.js` | 132 automated checks (SOAP 1.1, SOAP 1.2, REST, security, contracts, WSDL import, connector compatibility, diagnostics) |
| `config_test.js` | 102 automated checks (`.env` parser, precedence, validation, hosting scenarios against real server processes) |
| `seed_test.js` | 31 automated checks (the demo data: determinism, reconciliation, no negative balances, valid records, size limits) |
| `crud_test.js` | 172 automated checks (CRUD over REST and SOAP, roles, validation, history reconciliation, paging, the web app page) |
| `webapp_e2e_test.py` | 85 browser checks that drive `backend_webapp` in headless Chromium. Optional: needs Playwright (see Tests) |
| `test_console_soap.py` | 118 browser checks for the REST/SOAP toggle and the resizable activity panel in `backend_webapp`, plus 11 injected-defect negative controls. Optional: needs Playwright and lxml |
| `gen_console_schema.py` | Generates the SOAP schema table embedded in `backend_webapp.html` from `legacy-core.wsdl`; `--check` fails when they drift apart. Development only, not needed to run |
| `package.json` | `npm start`, `npm test` shortcuts (no dependencies) |

## Run it

```bash
node server.js                      # settings from .env / environment (defaults: port 8080, auth on)
node server.js 9090                 # custom port
node server.js --tls                # HTTPS with an auto-generated self-signed cert (needs openssl)
node server.js --protect-contracts  # WSDL and OpenAPI also require credentials
node server.js --no-auth            # open mode, handy for debugging a connector
node server.js --debug              # also log every SOAP request body (passwords masked) to see what a connector really sends
node server.js --show-config        # print the effective configuration (secrets masked) and exit
node server.js --help               # list the options
```

Every flag is a shortcut for a setting (see [Configuration](#configuration-env-file-and-environment-variables)),
so the same behaviour can be set permanently in `.env` or an environment variable; a flag wins over both.

| | URL |
|---|---|
| SOAP 1.1 endpoint | `http://localhost:8080/soap/CoreBankingService` |
| SOAP 1.1 WSDL | `http://localhost:8080/soap/CoreBankingService?wsdl` |
| SOAP 1.2 endpoint | `http://localhost:8080/soap12/CoreBankingService` |
| SOAP 1.2 WSDL | `http://localhost:8080/soap12/CoreBankingService?wsdl` |
| Both bindings in one WSDL | `http://localhost:8080/soap/CoreBankingService?wsdl&version=both` |
| Elements-only WSDL (any of the above) | add `&plain`, e.g. `http://localhost:8080/soap/CoreBankingService?wsdl&plain` |
| OpenAPI | `http://localhost:8080/openapi.yaml` |
| Health | `http://localhost:8080/health` |
| Reset demo data | `POST /admin/reset` (admin only) |
| How old the data's dates are | `GET /admin/status` (admin only) |
| Refresh the dates, keep the data | `POST /admin/refresh-dates` (admin only; also the **Refresh dates** button in the web app) |
| Web app (view and edit the data) | `http://localhost:8080/backend_webapp` |

![image](images/backend-web-app.png)

The WSDL's endpoint address is rewritten to match the URL you fetched it from, and it honours
`X-Forwarded-Proto`, so it stays correct behind an ngrok/cloudflared tunnel (https). To pin it to a fixed
public address instead, set `CORE_PUBLIC_URL`.

## Configuration (.env file and environment variables)

All settings live in `config.js` and are read from a `.env` file and/or environment variables, so you can
host the server and change behaviour without touching code. Precedence, highest first:

1. **Command-line flag** (`--no-auth`, `--tls`, `8081`, ...), for quick one-off changes
2. **Real environment variable**, as set by your host, shell, Docker or systemd
3. **`.env` file** (found via `--env-file` / `CORE_ENV_FILE`, then `./.env`, then the folder containing `server.js`)
4. **Built-in default**

An empty value counts as "not set". Nothing is required: with no `.env` and no variables, the server runs
with the defaults below.

```bash
cp .env.example .env            # start from the template (the shipped .env already holds the defaults)
node server.js --show-config    # print every setting, where it came from, secrets masked
node server.js                  # start (a bad setting stops startup with a list of every problem)
```

`.env` is the file you edit locally; `.env.example` is the template to commit (it holds `change-me-*`
placeholders instead of the demo passwords). `.gitignore` keeps `.env` and generated certificates out of git.

### Settings

**Server**

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `8080` | TCP port to listen on. Hosting platforms usually set this for you. |
| `CORE_HOST` | `0.0.0.0` | Address to bind. 0.0.0.0 = all interfaces, 127.0.0.1 = this machine only. |
| `CORE_PUBLIC_URL` | (empty) | Public base URL used for the endpoint addresses inside the WSDL and for GET /. Set it behind a proxy or load balancer, e.g. https://core.example.com. Empty = derived from each request (Host and X-Forwarded-Proto). |
| `CORE_WEBAPP` | `true` | Serve the backend_webapp page (view and edit the data) at /backend_webapp. The page itself is public but holds no data; every call it makes needs credentials, and editing needs the admin role. Set false to switch it off when hosting. |
| `CORE_TLS` | `false` | Serve HTTPS directly. Leave false when a proxy or the platform terminates TLS. |
| `CORE_TLS_CERT` | (empty) | Certificate file for CORE_TLS. Empty = server-cert.pem next to server.js (a self-signed one is generated if missing; needs openssl). |
| `CORE_TLS_KEY` | (empty) | Private key file for CORE_TLS. Empty = server-key.pem next to server.js. |

**Security**

| Variable | Default | What it does |
|---|---|---|
| `CORE_AUTH` | `true` | false disables authentication entirely (anyone who can reach the port has admin access). For debugging only. |
| `CORE_PROTECT_CONTRACTS` | `false` | true also requires credentials to fetch the WSDL files and openapi.yaml. |
| `CORE_AUTH_REALM` | `CoreBanking` | Realm name in the WWW-Authenticate: Basic challenge. |
| `CORE_WSSE_CLOCK_SKEW_SECONDS` | `300` | How far a WS-Security Created timestamp may be from the server clock, in seconds. Digest nonces are remembered for twice this long. |

**Accounts**

| Variable | Default | What it does |
|---|---|---|
| `CORE_FUSION_USER` | `fusion_svc` | Teller account: all operations, full SSN. |
| `CORE_FUSION_PASSWORD` | `Fusion-Demo-2026` | Password of the teller account. CHANGE BEFORE HOSTING. |
| `CORE_FUSION_APIKEY` | `fusion-demo-key-7f3a9c1e` | X-API-Key of the teller account. "none" disables it. CHANGE BEFORE HOSTING. |
| `CORE_READONLY_USER` | `readonly_svc` | Reader account: read-only, SSN masked. |
| `CORE_READONLY_PASSWORD` | `Readonly-Demo-2026` | Password of the reader account. CHANGE BEFORE HOSTING. |
| `CORE_READONLY_APIKEY` | `readonly-demo-key-2b8d4e6f` | X-API-Key of the reader account. "none" disables it. CHANGE BEFORE HOSTING. |
| `CORE_ADMIN_USER` | `demo_admin` | Admin account: everything, including POST /admin/reset. |
| `CORE_ADMIN_PASSWORD` | `Admin-Demo-2026` | Password of the admin account. CHANGE BEFORE HOSTING. |
| `CORE_ADMIN_APIKEY` | `none` | X-API-Key of the admin account. Default: none (admin uses Basic or WS-Security only). |

**Demo data**

| Variable | Default | What it does |
|---|---|---|
| `CORE_SEED_CUSTOMERS` | `30` | How many customers the demo data set has (3 to 500). C1001 to C1003 are hand-made; the rest are generated deterministically, each account with a realistic history of dozens of transactions. The same number always gives the same data. 3 is the smallest set; applies at start-up and on every reset. |
| `CORE_SEED_ASOF` | `fixed` | Which date the demo data is "as of". fixed = the built-in data set, newest transactions on 2026-12-08 (what the tests and captured fixtures expect). today = every transaction date is moved forward so the newest history ends on the current day, used when the data is created from the seed: at first start-up, on every start without saved data, and on every reset (saved data is moved forward only by CORE_ROLL_ON_START or the refresh-dates API). A date such as 20270115 does the same for that day (not earlier than 20261208). Amounts, balances and IDs never change. |
| `CORE_ROLL_ON_START` | `false` | When saved data (CORE_DATA_FILE or CORE_TURSO_URL) is loaded on a later day than it is dated, move its transaction dates forward to today automatically. Default false: a restart never changes the data, so a host that restarts often (an idle Render Free service) leaves it alone; refresh the dates yourself with POST /admin/refresh-dates or the Refresh dates button in the web app. Has no effect without saved data. |
| `CORE_DATA_FILE` | (empty) | File that keeps the data between restarts (JSON, written atomically after every change). Empty = off: data lives in memory and every restart reseeds. If the file exists it is loaded instead of reseeding (CORE_SEED_CUSTOMERS then applies only to the next reset); if it does not exist it is created from the seed. A file that cannot be read or written stops the start-up. On hosts with an ephemeral file system (for example Render without a persistent disk) point this at the mounted disk, or the file is lost on every restart. POST /admin/reset reseeds and overwrites it. |
| `CORE_TURSO_URL` | (empty) | Keep the data in a Turso (libSQL) database instead of a file, so it survives restarts on hosts with no persistent disk (for example the Render Free plan). The database URL from "turso db show <name> --url" (the https:// form from --http-url works too), such as libsql://mydb-myorg.turso.io. The data is one compressed row in a table named core_state, created on first use; saved after every change, loaded at start-up (then CORE_SEED_CUSTOMERS applies only to the next reset). Needs CORE_TURSO_AUTH_TOKEN. Use either this or CORE_DATA_FILE, not both. If the database cannot be reached or rejects the token the start-up stops. |
| `CORE_TURSO_AUTH_TOKEN` | (empty) | Auth token for CORE_TURSO_URL, from "turso db tokens create <name>". Treat it like a password: set it as an environment variable on the host, never commit it. Not needed only for a local sqld on http://. |

**Operations**

| Variable | Default | What it does |
|---|---|---|
| `CORE_DEBUG` | `false` | Log every SOAP request body (passwords masked) and the full reason for each rejected call. |
| `CORE_MAX_BODY_BYTES` | `1000000` | Largest request body accepted, in bytes. Larger requests get HTTP 413. |

`CORE_ENV_FILE` (a path, or `none` to ignore any `.env`) is the one setting that must be a real environment
variable or `--env-file`, because it says which file to read.

### `.env` file format

`NAME=value`, one per line. Blank lines and lines starting with `#` are ignored; `export NAME=value` is
accepted. Values need no quotes. Put comments on their own line, not after a value (that also keeps the file
valid for `docker run --env-file` and systemd's `EnvironmentFile`). If a value contains ` #` or leading or
trailing spaces, wrap it in double quotes (`\n`, `\"` and `\\` escapes work) or single quotes (literal); note
that Docker keeps the quotes. `$` is not expanded. Mistakes are reported with a line number, and misspelled
`CORE_*` names produce a warning instead of being silently ignored.

### Hosting

- **Set your own secrets.** The demo passwords and API keys are published in this README. Change every
  `CORE_*_PASSWORD` and `CORE_*_APIKEY` (the startup banner and `--show-config` warn while any demo value is in use). Keep
  `CORE_AUTH=true`.
- **Platforms that inject environment variables** (most PaaS and container hosts): set the variables in the
  platform's settings; no `.env` file is needed. They normally provide `PORT` themselves.
- **Behind a proxy or load balancer that terminates TLS:** leave `CORE_TLS=false` and set
  `CORE_PUBLIC_URL=https://your-host`, so the endpoint addresses inside the WSDL (and the index at `GET /`) are
  your public ones whatever `Host` header the proxy forwards. Without it, the server derives them from `Host`
  and `X-Forwarded-Proto`.
- **Docker:** `docker run --env-file .env ...` reads the same file. **systemd:** point `EnvironmentFile=` at it.
  **A plain VM:** keep a `.env` next to `server.js` (restrict it with `chmod 600 .env`) and start it with your
  process manager.
- **Health checks:** `GET /health` returns `{"status":"UP"}` without credentials. The server shuts down cleanly on
  `SIGTERM`/`SIGINT`.
- **Files a deployment needs:** `server.js`, `config.js`, `crud.js`, `seed.js`, `store.js`, `backend_webapp.html`, the three
  `legacy-core*.wsdl` files and `openapi.yaml` (this ten-file set runs on its own). The `plain/` copies, tests, Postman collection and README are
  optional (`?plain` WSDLs are generated on the fly). `server.js` finds the WSDLs and `openapi.yaml` next to itself or in `WSDL/` and
  `OpenAPI/` (this repository's layout). A contract file that is in neither place makes that one `?wsdl` or `/openapi.yaml` request fail.
- **The web app and edit API are on by default.** With default or shared credentials that means anyone who can reach the
  server and knows the admin password can change the data. Set your own passwords, and set `CORE_WEBAPP=false` if you do
  not want the page served at all (the REST edit endpoints stay protected by the admin role either way).
- **State is in memory by default** and per process: run a single instance, and expect a restart to reset the data, including
  everything edited through the web app (`POST /admin/reset` does the same on demand). Set `CORE_DATA_FILE` to keep it
  (see "Keeping the data between restarts" below).

### Keeping the data between restarts, and keeping it fresh

Two independent settings, both off by default (so tests and captured fixtures see the same data as always):

- **`CORE_DATA_FILE=/path/state.json`** keeps the data between restarts. On start the file is loaded if it exists (the seed
  is not used), otherwise it is created from the seed. After every change (any `POST`, `PUT`, `PATCH` or `DELETE`, SOAP
  included) the state is written atomically (temp file, then rename) about a quarter of a second later, and once more on
  `SIGTERM`/`SIGINT`. Requests that change nothing do not rewrite it. The server stops at start-up, with exit code 2 and
  the file untouched, if the file is not valid JSON, is of another format version, or its folder cannot be written.
  `POST /admin/reset` reseeds and overwrites the file. A saved file wins over `CORE_SEED_CUSTOMERS` until the next reset.
- **`CORE_TURSO_URL` + `CORE_TURSO_AUTH_TOKEN`** keep the same data in a [Turso](https://turso.tech) (libSQL) database
  instead, which is the way to persist on a host with no disk (the Render Free plan). Use it instead of `CORE_DATA_FILE`
  (setting both stops the start-up). It talks to Turso's SQL-over-HTTP endpoint (`POST <url>/v2/pipeline`) with Node's own
  `https` module, so there is still no dependency. The whole state is one gzip-compressed row in a table `core_state`
  (created on first use; about 90 KB for the default 30 customers, about 1.3 MB for 500), written with a single statement,
  so a save is all-or-nothing. Saves are debounced, never overlap, are coalesced during a burst, are retried every 5 seconds
  if the database is unreachable (the API keeps answering meanwhile and the failure is logged once), and are flushed on
  `SIGTERM`. At start-up the database must be reachable and the token valid, or the server stops with exit code 2 and says
  why; saved data that cannot be read is never overwritten. The token is never printed (`--show-config` shows only its
  length). To set it up:

  ```bash
  turso db create legacy-core-demo
  turso db show legacy-core-demo --url            # libsql://legacy-core-demo-<org>.turso.io  -> CORE_TURSO_URL
  turso db tokens create legacy-core-demo         # -> CORE_TURSO_AUTH_TOKEN (keep it secret)
  ```

  To look at the data, or to start over, in the Turso shell: `SELECT id, as_of, customers, saved_at FROM core_state;` and
  `DELETE FROM core_state;` (the next start reseeds).
- **`CORE_SEED_ASOF=today`** moves every transaction date forward by the same number of days, so the newest history ends
  on the current day instead of 2026-12-08. Amounts, running balances, transaction IDs, account open dates and birth dates
  do not change, so C1001's checking account still shows $2,543.12 current and $2,493.12 available. Use `20270115` (not
  earlier than `20261208`) to pick the date yourself. Applied at start-up and on every reset. Day-of-month habits (pay day, rent day) and
  weekdays shift with the dates; that is cosmetic.
- **You decide when dates move.** By default nothing moves saved data by itself: a restart (even one every 15 minutes on an
  idle Render Free service) loads exactly what was saved, and the start-up line says how old the dates are. Two ways to
  bring them to today:
  - **On demand (the default way):** `POST /admin/refresh-dates` as `demo_admin`, or **Refresh dates** in the web app
    (it shows "Dates as of 2026-12-08 (5 days old)" next to the buttons and asks before it acts). Every transaction date
    moves forward by the same number of days so the newest history ends today; balances, IDs and all your edits stay. It
    never moves dates backward, so pressing it twice does nothing the second time. Transactions posted after the data's
    as-of date (a transfer you made today) are kept in order and never pushed past today. `{"asOf":"20261210"}` in the body
    targets another day (a real date, not later than today). Saved data is updated a moment later.
  - **Automatically at start (opt-in):** `CORE_ROLL_ON_START=true` does the same refresh whenever saved data is loaded on a
    later day.
  `POST /admin/reset` is the other button: it throws the data away and reseeds (dated per `CORE_SEED_ASOF`).
  `CORE_SEED_ASOF` itself only matters when data is created from the seed: the first start, a start with no saved data, and
  a reset.

**On Render** the file system is ephemeral unless a persistent disk is attached, and disks are available only on paid
instance types (not on the Free plan; Free web services also spin down after 15 idle minutes, and their local files
are lost whenever they spin down, restart or redeploy). So:

| Render setup | What you get |
|---|---|
| Free web service, `CORE_SEED_ASOF=today`, no saved data | Every cold start reseeds, so dates are fresh; edits and transfers are lost at every spin-down. First request after idle takes about a minute. |
| Free web service, Turso (`CORE_TURSO_URL`, `CORE_TURSO_AUTH_TOKEN`), `CORE_SEED_ASOF=today` | Edits and transfers survive spin-downs, restarts and deploys, and dates stay as they are until you press Refresh dates (or set `CORE_ROLL_ON_START=true`). The first request after idle still takes about a minute (the service itself sleeps), and each start reads the database. |
| Paid web service, persistent disk at `/var/data`, `CORE_DATA_FILE=/var/data/core-state.json`, `CORE_SEED_ASOF=today` | Edits survive restarts and deploys; dates move only when you refresh them; no idle spin-down. |

Only data under the disk's mount path survives, so point `CORE_DATA_FILE` inside it. If the folder is missing or not
writable the server refuses to start and says so, rather than silently running without persistence; but a path
inside the project folder is writable on Render and would be lost on the next restart, so check the start-up line
`Data     : loaded ...` or `created ...` in the Render log (it also shows the as-of date). Run a single instance.

For a live demo on the Free plan, wake the service a few minutes before you start (open `/health`), then tick **Keep alive** in the
web app so it does not go back to sleep while you present.

## Operations (each exists as SOAP 1.1, SOAP 1.2 and REST)

**Read and transfer** (the original operations)

| SOAP operation | REST | Needs role |
|---|---|---|
| `GetCustomer` | `GET /api/v1/customers/{custId}` | reader+ |
| `ListCustomerAccounts` | `GET /api/v1/customers/{custId}/accounts` | reader+ |
| `GetAccountBalance` | `GET /api/v1/accounts/{acctNum}/balance` | reader+ |
| `GetTransactionHistory` | `GET /api/v1/accounts/{acctNum}/transactions?FromDate=&ToDate=&MaxRows=` | reader+ |
| `TransferFunds` | `POST /api/v1/transfers` | teller+ |

**Create, read, update and delete** (the SOAP service is no longer read-only; these apply exactly the same rules as the REST API)

| SOAP operation | REST | Needs role |
|---|---|---|
| `GetCustomers` (`MaxRows`, `Offset`) | `GET /api/v1/customers?MaxRows=&Offset=` | reader+ |
| `CreateCustomer` | `POST /api/v1/customers` | admin |
| `UpdateCustomer` | `PATCH /api/v1/customers/{custId}` | admin |
| `DeleteCustomer` (`Cascade`) | `DELETE /api/v1/customers/{custId}?cascade=true` | admin |
| `GetAccount` | `GET /api/v1/accounts/{acctNum}` | reader+ |
| `CreateAccount` | `POST /api/v1/accounts` | admin |
| `UpdateAccount` | `PATCH /api/v1/accounts/{acctNum}` | admin |
| `DeleteAccount` (`Force`) | `DELETE /api/v1/accounts/{acctNum}?force=true` | admin |
| `GetTransaction` | `GET /api/v1/transactions/{txnId}` | reader+ |
| `CreateTransaction` | `POST /api/v1/accounts/{acctNum}/transactions` | admin |
| `UpdateTransaction` | `PATCH /api/v1/transactions/{txnId}` | admin |
| `DeleteTransaction` | `DELETE /api/v1/transactions/{txnId}` | admin |

How the SOAP versions behave:

- **Updates are partial.** Send the identifier and only the elements that change; an *empty* element clears an optional field
  (`<c:Email/>`). Elements that are not fields of the record are rejected, never silently ignored.
- **Outcomes ride in the body, with HTTP 200**, like every other operation here: `RespCode` `00` OK, `12` validation failed
  (an `Errors` list names every bad field), `14` or `15` not found, `16` already exists, `17` still in use (add
  `<Cascade>true</Cascade>` or `<Force>true</Force>` to delete anyway). A role that may not change data gets a SOAP fault with
  HTTP 403, and nothing is changed.
- **One data set.** What SOAP writes is what REST, the web app and the classic read operations return, and the other way
  round. Histories stay reconciled: setting an account balance records an `ADJ` transaction, editing a transaction moves the
  balance by the difference.

JSON field names equal the XML element names, so one transformation mapping works for both.

## backend_webapp and the admin CRUD API

### The web app

Start the server and open `http://localhost:8080/backend_webapp`. It is one self-contained HTML file served by the
mock: no build step, no libraries, no external requests.

- **Layout.** Customers on the left; the selected customer's accounts and the selected account's transactions in the
  middle; an inspector on the right. Creating, editing and deleting all happen in the inspector, with inline
  validation. Each coded field shows how the core stores it ("stored as 254312 cents", "stored as 20120305",
  "stored as A"), which is exactly what your iPaaS mapping has to translate.
- **Signing in.** User name and password (HTTP Basic), or an API key. **Keep me signed in on this device** is ticked by
  default: the sign-in (and your REST/SOAP choice) is saved in the browser's local storage, so a reload, a new tab, closing
  the browser and coming back later all open straight into the app. It is stored **as plain text**, readable by anyone who can
  use that browser profile; untick the box on a shared computer and nothing is saved (a reload then signs you out).
  **Sign out** deletes it, and signs out your other open tabs too (a tab with unsaved edits is left alone). If the saved
  sign-in is later rejected (a changed password or key) it is deleted and you are asked to sign in again; if the server
  just cannot be reached it is kept and a reload tries again. Keep-alive and the activity panel size are not saved: they
  last for the tab.
- **Roles.** `admin` can create, edit and delete anything and reset the data. `teller` can browse and use
  **Transfer money**. `reader` can browse (SSNs are masked). Buttons the role cannot use are disabled and say why.
- **Safe by default.** Unsaved edits ask before being discarded. Deleting a customer with accounts, or an account
  holding money, says exactly what will go and needs an explicit confirmation. Changing an account's current balance
  directly records an `ADJ` transaction for the difference (the form tells you before you save), so the history
  always adds up.
- **API activity.** The panel at the bottom lists every call the page makes, with request and response bodies. It is
  a handy way to show the REST call behind each click. Credentials are never shown in it. Each message is kept in full up to 300,000 characters (a 100-transaction reply is about 60 KB of XML); anything longer ends with a note saying how much was not shown. Drag the bar on the panel's top
  edge up to make it taller (it keeps at least 200 px of the page visible); the Up and Down arrow keys work on the bar
  too (Shift for bigger steps), double-click or End resets it. The size is remembered for the browser tab.
- **REST or SOAP.** The **Protocol** selector (on the sign-in form and in the header) makes the page talk to the same
  core over REST (JSON), SOAP 1.1 or SOAP 1.2, so you can show the legacy XML behind every click. Switching reloads
  the data and, if you have unsaved edits, asks first. `/backend_webapp?protocol=soap12` opens it in a given mode. With a
  password login, **WS-Security** sends the credentials as a UsernameToken (plain text; digest is not offered) instead
  of an `Authorization` header; the activity log shows the token with the password masked. SOAP has no operation for
  three things the page needs, so in SOAP mode it works around them, visibly, in the activity log:
  - *Who am I / what may I do:* two harmless probe calls (a delete of a transaction that does not exist, and a transfer
    of zero) show whether the login is denied (HTTP 403) or allowed. They change nothing. A login by API key shows the
    user as "API key" because SOAP cannot report the name.
  - *All accounts:* there is no such operation, so the page calls `ListCustomerAccounts` once per customer (six at a
    time). With 500 customers that is 500 calls (about 2.4 s on loopback); the log shows them as one row.
  - *Reset demo data:* REST only, so that one call stays REST in every mode.
  The SOAP layer is generated from the WSDL: after changing a request or response element, run
  `python3 gen_console_schema.py --write` and then `python3 test_console_soap.py`.
- **Sees what SOAP sees.** There is one data set. Anything changed here is immediately what `GetCustomer`,
  `GetAccountBalance` and the other SOAP operations return (and the reverse for transfers).

How it is locked down: the page is public but contains no data, and every call it makes needs credentials. It is
served with a strict Content-Security-Policy (scripts and styles only via a per-response nonce, connections only to its
own origin, no framing), it renders all data as text, and it makes its requests with `credentials: 'omit'` so the
browser never shows its own login box over the page. It works on the same origin as the server only. Set
`CORE_WEBAPP=false` to stop serving it.

### The admin CRUD API (REST only)

These are the REST forms of the CRUD operations; the SOAP forms (`CreateCustomer`, `UpdateAccount` and so on, see the table
above) are in the WSDL and follow the same rules. Reads need any role; creating, changing and deleting need `admin`. All of them
are in `openapi.yaml`, and `GET /api/v1/me` tells a client who it is and what it may do.

| Operation | Endpoint | Role |
|---|---|---|
| Who am I | `GET /api/v1/me` | any |
| List / create customers | `GET /api/v1/customers` (`?MaxRows=&Offset=` to page), `POST /api/v1/customers` | reader+ / admin |
| Read / replace / change / delete a customer | `GET`, `PUT`, `PATCH`, `DELETE /api/v1/customers/{custId}` (`?cascade=true`) | reader+ / admin |
| List / open accounts | `GET /api/v1/accounts` (`?CustId=`), `POST /api/v1/accounts` | reader+ / admin |
| Read / replace / change / delete an account | `GET`, `PUT`, `PATCH`, `DELETE /api/v1/accounts/{acctNum}` (`?force=true`) | reader+ / admin |
| Post a transaction | `POST /api/v1/accounts/{acctNum}/transactions` | admin |
| Read / replace / change / delete a transaction | `GET`, `PUT`, `PATCH`, `DELETE /api/v1/transactions/{txnId}` | reader+ / admin |

The rules that keep the data consistent however it is edited:

- **Whole records or parts.** `PUT` replaces every editable field (omitted optional ones are cleared); `PATCH` changes only
  what you send, and `""` or `null` clears an optional field. Identifiers (`CustId`, `AcctNum`, `TxnId`) cannot change.
- **Strict input.** Unknown fields are rejected and every problem is reported at once as `Errors: [{Field, Message}]`
  with HTTP 422 and `RespCode` 12. Dates are real `YYYYMMDD` dates, a transaction cannot predate the account or be in
  the future, amounts are whole cents, and a masked SSN (`***-**-1234`) cannot be saved back.
- **Reconciled history.** Whatever you change, the newest running balance equals the current balance. Posting, editing
  or deleting a transaction moves the balance by the difference; setting an account's balance directly records an `ADJ`
  transaction. Back-dated transactions are slotted into date order and the running balances recomputed. Editing one
  side of a transfer does not touch the other.
- **Dependents are protected.** `DELETE` of a customer with accounts, or an account with a non-zero balance, returns
  HTTP 409 with `RespCode` 17 unless you add `cascade=true` or `force=true`.
- **Same fields on the wire.** Stored records keep the field order the WSDL's schema requires, so SOAP responses stay
  schema-valid after any edit (checked against the WSDL's own XSD, for every SOAP operation in both SOAP versions).

## SOAP 1.1 and SOAP 1.2

Both versions are served by the same code and return identical data.

- **Which version is used?** The Envelope namespace decides, and the reply always uses the same
  version as the request. Both `/soap` and `/soap12` accept either version; the paths exist so each
  WSDL port has its own address (handy for gateway routing demos).
- **Which WSDL?** `/soap?wsdl` returns the SOAP 1.1 contract (unchanged, so existing imports keep
  working), `/soap12?wsdl` the SOAP 1.2 contract, and `?wsdl&version=both` one document with both
  ports. `?version=1.1|1.2|both` overrides the default on either path.

| | SOAP 1.1 | SOAP 1.2 |
|---|---|---|
| Envelope namespace | `http://schemas.xmlsoap.org/soap/envelope/` | `http://www.w3.org/2003/05/soap-envelope` |
| Request Content-Type | `text/xml` + `SOAPAction` header | `application/soap+xml; action="..."` (no SOAPAction header) |
| Response Content-Type | `text/xml; charset=utf-8` | `application/soap+xml; charset=utf-8` |
| Fault format | `faultcode` / `faultstring` | `env:Code` / `env:Reason` (with `xml:lang`) |
| Malformed request, unknown operation | HTTP 500 | HTTP 400, `env:Sender` |
| Failed WS-Security token | HTTP 500, faultcode `wsse:FailedAuthentication` | HTTP 400, `env:Sender` with Subcode `wsse:FailedAuthentication` |
| Business errors (RespCode 12-62) | HTTP 200 + RespCode | HTTP 200 + RespCode |
| Missing/invalid Basic credentials | HTTP 401 + challenge + Fault | HTTP 401 + challenge + Fault |
| Role not allowed | HTTP 403 + Fault | HTTP 403 + Fault |

A SOAP `POST` to the bare host (`/`) is also served, for connectors configured with only a host URL;
the server logs a one-time note recommending the real endpoint. `GET /` returns a small index of the endpoints.

If the Envelope cannot be read at all, the reply version falls back to the Content-Type
(`application/soap+xml` means 1.2). An Envelope in any other namespace gets a `VersionMismatch` fault.

## Security

### Accounts (default demo credentials)

| User | Password | API key | Role | Can do |
|---|---|---|---|---|
| `fusion_svc` | `Fusion-Demo-2026` | `fusion-demo-key-7f3a9c1e` | teller | all operations; **sees full SSN** |
| `readonly_svc` | `Readonly-Demo-2026` | `readonly-demo-key-2b8d4e6f` | reader | read operations only; **SSN masked** (`***-**-3456`) |
| `demo_admin` | `Admin-Demo-2026` | none | admin | everything, plus `/admin/reset` |

Everything in this table is configurable (user names, passwords and API keys, plus `CORE_ADMIN_APIKEY`) through
`.env` or environment variables; see [Configuration](#configuration-env-file-and-environment-variables).

> **These defaults are published in this README.** Set your own before exposing the mock through a
> tunnel or public host. The server prints a warning at startup when defaults are in use.

### Authentication methods

| Method | SOAP | REST |
|---|---|---|
| WS-Security UsernameToken, PasswordText | yes | n/a |
| WS-Security UsernameToken, PasswordDigest (nonce + created, replay-protected, 5 min clock skew) | yes | n/a |
| HTTP Basic | yes | yes |
| `X-API-Key` header | yes | yes |

### What failures look like

| Situation | SOAP | REST |
|---|---|---|
| No credentials | HTTP 401 + `WWW-Authenticate: Basic` + SOAP Fault | HTTP 401 + challenge + `RespCode 63` |
| Bad Basic / API key | HTTP 401 + SOAP Fault | HTTP 401 + `RespCode 63` |
| Bad WS-Security token (wrong password, stale, replayed nonce) | SOAP 1.1: HTTP 500 + `wsse:FailedAuthentication` Fault. SOAP 1.2: HTTP 400 + Sender fault with that Subcode | n/a |
| Valid user, wrong role | HTTP 403 + SOAP Fault | HTTP 403 + `RespCode 63` |

Errors are deliberately generic ("Authentication failed"), so an attacker cannot tell a wrong
username from a wrong password. Reasons are written to the server log only.

### Examples

Quick samples below; the [curl cookbook](#curl-cookbook) has every operation for REST, SOAP 1.1 and SOAP 1.2.

```bash
# REST, Basic
curl -u fusion_svc:Fusion-Demo-2026 http://localhost:8080/api/v1/accounts/1000123456/balance

# REST, API key
curl -H 'X-API-Key: fusion-demo-key-7f3a9c1e' http://localhost:8080/api/v1/customers/C1001

# REST, show the field-level control: reader gets a masked SSN
curl -u readonly_svc:Readonly-Demo-2026 http://localhost:8080/api/v1/customers/C1001

# REST, show the role control: reader cannot transfer (403)
curl -u readonly_svc:Readonly-Demo-2026 -X POST http://localhost:8080/api/v1/transfers \
  -H 'Content-Type: application/json' -d '{"FromAcct":"1000123456","ToAcct":"1000123457","AmtCents":100}'

# SOAP, Basic
curl -u fusion_svc:Fusion-Demo-2026 -X POST http://localhost:8080/soap/CoreBankingService \
  -H 'Content-Type: text/xml' \
  -H 'SOAPAction: "http://legacybank.example.com/core/v1/GetAccountBalance"' \
  -d '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cor="http://legacybank.example.com/core/v1">
        <soapenv:Body><cor:GetAccountBalanceRequest><cor:AcctNum>1000123456</cor:AcctNum></cor:GetAccountBalanceRequest></soapenv:Body>
      </soapenv:Envelope>'
```

SOAP 1.2 (note the media type, the different namespace and the missing SOAPAction header):

```bash
curl -u fusion_svc:Fusion-Demo-2026 -X POST http://localhost:8080/soap12/CoreBankingService \
  -H 'Content-Type: application/soap+xml; charset=utf-8; action="http://legacybank.example.com/core/v1/GetAccountBalance"' \
  -d '<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope" xmlns:cor="http://legacybank.example.com/core/v1">
        <env:Body><cor:GetAccountBalanceRequest><cor:AcctNum>1000123456</cor:AcctNum></cor:GetAccountBalanceRequest></env:Body>
      </env:Envelope>'
```

SOAP with WS-Security (PasswordText); drop this inside the SOAP Header (`<soapenv:Header>` for 1.1,
`<env:Header>` for 1.2; the security block is identical):

```xml
<wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
  <wsse:UsernameToken>
    <wsse:Username>fusion_svc</wsse:Username>
    <wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText">Fusion-Demo-2026</wsse:Password>
  </wsse:UsernameToken>
</wsse:Security>
```

For PasswordDigest, set `Type="...#PasswordDigest"`, add `<wsse:Nonce>` (base64) and
`<wsu:Created>` (UTC ISO-8601), and compute the password value as:

```js
const digest = crypto.createHash('sha1')
  .update(Buffer.concat([nonceBytes, Buffer.from(created), Buffer.from(password)]))
  .digest('base64');
```

### Hardening included

Constant-time credential comparison, nonce replay cache, DOCTYPE/entity rejection in the XML parser
(blocks XXE), 1 MB request limit, XML nesting depth limit, `X-Content-Type-Options: nosniff` and
`Cache-Control: no-store` on every response, log-injection-safe audit lines (`AUTH FAIL`,
`AUTH DENY`, `AUDIT transfer ...`), optional TLS 1.2+.

### What this is not

Mock-grade security, good for demonstrating a gateway in front of it, not for protecting real data:
passwords are held in plain text in memory, there is no lockout or rate limiting (do that at the
gateway, which is part of the story), the self-signed certificate is not trusted by default, and
there is no WS-Policy, XML signature or encryption, and no `mustUnderstand` processing or other WS-*
headers (WS-Addressing and so on are ignored). Both SOAP 1.1 and 1.2 are supported.

## curl cookbook

Every operation, three ways: REST, SOAP 1.1 and SOAP 1.2. The commands use shell variables, so point
`BASE` at the mock, a tunnel or your gateway and everything else keeps working. Run the setup block
first, then paste any command. The data-changing ones (transfers) are marked.

```bash
# Setup: change BASE to target the mock, a tunnel, or your gateway
BASE=http://localhost:8080
CREDS='fusion_svc:Fusion-Demo-2026'        # teller: all operations, full SSN
READER='readonly_svc:Readonly-Demo-2026'   # reader: read-only, masked SSN
ADMIN='demo_admin:Admin-Demo-2026'         # admin: also allowed to reset
```

Reset the in-memory data to the seeded state (admin only), especially before a transfer demo:

```bash
curl -u "$ADMIN" -X POST "$BASE/admin/reset"
```

How old are the dates, and bring them to today without losing anything (admin only; see "Keeping the data between restarts"):

```bash
curl -u "$ADMIN" "$BASE/admin/status"
# {"asOf":"20261208","today":"20261213","daysBehind":5,"persistence":"turso","rollOnStart":false,"customers":30}
curl -u "$ADMIN" -X POST "$BASE/admin/refresh-dates"
# {"status":"refreshed","previousAsOf":"20261208","asOf":"20261213","daysMoved":5}
curl -u "$ADMIN" -X POST "$BASE/admin/refresh-dates" -H 'Content-Type: application/json' -d '{"asOf":"20261210"}'   # another day
```

Tip: append `| jq .` to REST commands and `| xmllint --format -` to SOAP commands for readable output.
Add `-i` to any command to see the HTTP status line and headers.

### REST (JSON)

```bash
# GetCustomer (contains PII)
curl -u "$CREDS" "$BASE/api/v1/customers/C1001"

# ListCustomerAccounts
curl -u "$CREDS" "$BASE/api/v1/customers/C1001/accounts"

# GetAccountBalance
curl -u "$CREDS" "$BASE/api/v1/accounts/1000123456/balance"

# GetTransactionHistory: newest 5
curl -u "$CREDS" "$BASE/api/v1/accounts/1000123456/transactions?MaxRows=5"

# GetTransactionHistory: date range (YYYYMMDD)
curl -u "$CREDS" "$BASE/api/v1/accounts/1000123456/transactions?FromDate=20261101&ToDate=20261130&MaxRows=20"

# TransferFunds (changes balances): 150.00 from checking to savings
curl -u "$CREDS" -X POST "$BASE/api/v1/transfers" \
  -H 'Content-Type: application/json' \
  -d '{"FromAcct":"1000123456","ToAcct":"1000123457","AmtCents":15000,"Memo":"Move to savings"}'
```

### SOAP 1.1

Endpoint `/soap/CoreBankingService`. Content-Type `text/xml` and a `SOAPAction` header.

```bash
# GetCustomer
curl -u "$CREDS" -X POST "$BASE/soap/CoreBankingService" \
  -H 'Content-Type: text/xml; charset=utf-8' \
  -H 'SOAPAction: "http://legacybank.example.com/core/v1/GetCustomer"' \
  -d '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cor="http://legacybank.example.com/core/v1">
  <soapenv:Body>
    <cor:GetCustomerRequest>
      <cor:CustId>C1001</cor:CustId>
    </cor:GetCustomerRequest>
  </soapenv:Body>
</soapenv:Envelope>'

# ListCustomerAccounts
curl -u "$CREDS" -X POST "$BASE/soap/CoreBankingService" \
  -H 'Content-Type: text/xml; charset=utf-8' \
  -H 'SOAPAction: "http://legacybank.example.com/core/v1/ListCustomerAccounts"' \
  -d '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cor="http://legacybank.example.com/core/v1">
  <soapenv:Body>
    <cor:ListCustomerAccountsRequest>
      <cor:CustId>C1001</cor:CustId>
    </cor:ListCustomerAccountsRequest>
  </soapenv:Body>
</soapenv:Envelope>'

# GetAccountBalance
curl -u "$CREDS" -X POST "$BASE/soap/CoreBankingService" \
  -H 'Content-Type: text/xml; charset=utf-8' \
  -H 'SOAPAction: "http://legacybank.example.com/core/v1/GetAccountBalance"' \
  -d '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cor="http://legacybank.example.com/core/v1">
  <soapenv:Body>
    <cor:GetAccountBalanceRequest>
      <cor:AcctNum>1000123456</cor:AcctNum>
    </cor:GetAccountBalanceRequest>
  </soapenv:Body>
</soapenv:Envelope>'

# GetTransactionHistory: date range and row limit are optional
curl -u "$CREDS" -X POST "$BASE/soap/CoreBankingService" \
  -H 'Content-Type: text/xml; charset=utf-8' \
  -H 'SOAPAction: "http://legacybank.example.com/core/v1/GetTransactionHistory"' \
  -d '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cor="http://legacybank.example.com/core/v1">
  <soapenv:Body>
    <cor:GetTransactionHistoryRequest>
      <cor:AcctNum>1000123456</cor:AcctNum>
      <cor:FromDate>20261101</cor:FromDate>
      <cor:ToDate>20261130</cor:ToDate>
      <cor:MaxRows>20</cor:MaxRows>
    </cor:GetTransactionHistoryRequest>
  </soapenv:Body>
</soapenv:Envelope>'

# TransferFunds (changes balances)
curl -u "$CREDS" -X POST "$BASE/soap/CoreBankingService" \
  -H 'Content-Type: text/xml; charset=utf-8' \
  -H 'SOAPAction: "http://legacybank.example.com/core/v1/TransferFunds"' \
  -d '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cor="http://legacybank.example.com/core/v1">
  <soapenv:Body>
    <cor:TransferFundsRequest>
      <cor:FromAcct>1000123456</cor:FromAcct>
      <cor:ToAcct>1000123457</cor:ToAcct>
      <cor:AmtCents>15000</cor:AmtCents>
      <cor:Memo>Move to savings</cor:Memo>
    </cor:TransferFundsRequest>
  </soapenv:Body>
</soapenv:Envelope>'
```

### SOAP 1.2

Endpoint `/soap12/CoreBankingService` (the `/soap` path accepts 1.2 too). Different namespace,
Content-Type `application/soap+xml` with the action inside it, and no `SOAPAction` header.

```bash
# GetCustomer
curl -u "$CREDS" -X POST "$BASE/soap12/CoreBankingService" \
  -H 'Content-Type: application/soap+xml; charset=utf-8; action="http://legacybank.example.com/core/v1/GetCustomer"' \
  -d '<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope" xmlns:cor="http://legacybank.example.com/core/v1">
  <env:Body>
    <cor:GetCustomerRequest>
      <cor:CustId>C1001</cor:CustId>
    </cor:GetCustomerRequest>
  </env:Body>
</env:Envelope>'

# ListCustomerAccounts
curl -u "$CREDS" -X POST "$BASE/soap12/CoreBankingService" \
  -H 'Content-Type: application/soap+xml; charset=utf-8; action="http://legacybank.example.com/core/v1/ListCustomerAccounts"' \
  -d '<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope" xmlns:cor="http://legacybank.example.com/core/v1">
  <env:Body>
    <cor:ListCustomerAccountsRequest>
      <cor:CustId>C1001</cor:CustId>
    </cor:ListCustomerAccountsRequest>
  </env:Body>
</env:Envelope>'

# GetAccountBalance
curl -u "$CREDS" -X POST "$BASE/soap12/CoreBankingService" \
  -H 'Content-Type: application/soap+xml; charset=utf-8; action="http://legacybank.example.com/core/v1/GetAccountBalance"' \
  -d '<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope" xmlns:cor="http://legacybank.example.com/core/v1">
  <env:Body>
    <cor:GetAccountBalanceRequest>
      <cor:AcctNum>1000123456</cor:AcctNum>
    </cor:GetAccountBalanceRequest>
  </env:Body>
</env:Envelope>'

# GetTransactionHistory: date range and row limit are optional
curl -u "$CREDS" -X POST "$BASE/soap12/CoreBankingService" \
  -H 'Content-Type: application/soap+xml; charset=utf-8; action="http://legacybank.example.com/core/v1/GetTransactionHistory"' \
  -d '<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope" xmlns:cor="http://legacybank.example.com/core/v1">
  <env:Body>
    <cor:GetTransactionHistoryRequest>
      <cor:AcctNum>1000123456</cor:AcctNum>
      <cor:FromDate>20261101</cor:FromDate>
      <cor:ToDate>20261130</cor:ToDate>
      <cor:MaxRows>20</cor:MaxRows>
    </cor:GetTransactionHistoryRequest>
  </env:Body>
</env:Envelope>'

# TransferFunds (changes balances)
curl -u "$CREDS" -X POST "$BASE/soap12/CoreBankingService" \
  -H 'Content-Type: application/soap+xml; charset=utf-8; action="http://legacybank.example.com/core/v1/TransferFunds"' \
  -d '<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope" xmlns:cor="http://legacybank.example.com/core/v1">
  <env:Body>
    <cor:TransferFundsRequest>
      <cor:FromAcct>1000123456</cor:FromAcct>
      <cor:ToAcct>1000123457</cor:ToAcct>
      <cor:AmtCents>15000</cor:AmtCents>
      <cor:Memo>Move to savings</cor:Memo>
    </cor:TransferFundsRequest>
  </env:Body>
</env:Envelope>'
```

### Other ways to authenticate

API key (REST and both SOAP versions accept `X-API-Key` instead of Basic):

```bash
# REST with an API key
curl -H 'X-API-Key: fusion-demo-key-7f3a9c1e' "$BASE/api/v1/accounts/1000123456/balance"

# SOAP 1.1 with an API key
curl -H 'X-API-Key: fusion-demo-key-7f3a9c1e' -X POST "$BASE/soap/CoreBankingService" \
  -H 'Content-Type: text/xml; charset=utf-8' \
  -d '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cor="http://legacybank.example.com/core/v1"><soapenv:Body><cor:GetAccountBalanceRequest><cor:AcctNum>1000123456</cor:AcctNum></cor:GetAccountBalanceRequest></soapenv:Body></soapenv:Envelope>'

# SOAP 1.2 with an API key
curl -H 'X-API-Key: fusion-demo-key-7f3a9c1e' -X POST "$BASE/soap12/CoreBankingService" \
  -H 'Content-Type: application/soap+xml; charset=utf-8' \
  -d '<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope" xmlns:cor="http://legacybank.example.com/core/v1"><env:Body><cor:GetAccountBalanceRequest><cor:AcctNum>1000123456</cor:AcctNum></cor:GetAccountBalanceRequest></env:Body></env:Envelope>'
```

WS-Security UsernameToken with the password in clear text (no `-u`; only safe over TLS):

```bash
# SOAP 1.1, WS-Security PasswordText
curl -X POST "$BASE/soap/CoreBankingService" \
  -H 'Content-Type: text/xml; charset=utf-8' \
  -d '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cor="http://legacybank.example.com/core/v1">
  <soapenv:Header>
    <wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
      <wsse:UsernameToken>
        <wsse:Username>fusion_svc</wsse:Username>
        <wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText">Fusion-Demo-2026</wsse:Password>
      </wsse:UsernameToken>
    </wsse:Security>
  </soapenv:Header>
  <soapenv:Body>
    <cor:GetAccountBalanceRequest><cor:AcctNum>1000123456</cor:AcctNum></cor:GetAccountBalanceRequest>
  </soapenv:Body>
</soapenv:Envelope>'

# SOAP 1.2, WS-Security PasswordText (same security block, different envelope)
curl -X POST "$BASE/soap12/CoreBankingService" \
  -H 'Content-Type: application/soap+xml; charset=utf-8' \
  -d '<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope" xmlns:cor="http://legacybank.example.com/core/v1">
  <env:Header>
    <wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
      <wsse:UsernameToken>
        <wsse:Username>fusion_svc</wsse:Username>
        <wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText">Fusion-Demo-2026</wsse:Password>
      </wsse:UsernameToken>
    </wsse:Security>
  </env:Header>
  <env:Body>
    <cor:GetAccountBalanceRequest><cor:AcctNum>1000123456</cor:AcctNum></cor:GetAccountBalanceRequest>
  </env:Body>
</env:Envelope>'
```

WS-Security PasswordDigest. The digest is `Base64(SHA-1(nonce + created + password))` and each token works
once, so this helper builds a fresh one for every call (needs `openssl` and `base64`):

```bash
# Helper: print a fresh PasswordDigest UsernameToken header block
wsse_digest_header() {
  local user="$1" pass="$2" created nonce_file nonce_b64 digest
  created=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  nonce_file=$(mktemp)
  openssl rand 16 > "$nonce_file"
  nonce_b64=$(base64 < "$nonce_file" | tr -d '\n')
  digest=$({ cat "$nonce_file"; printf '%s' "$created$pass"; } | openssl dgst -sha1 -binary | base64 | tr -d '\n')
  rm -f "$nonce_file"
  cat <<EOF
<wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd" xmlns:wsu="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">
  <wsse:UsernameToken>
    <wsse:Username>$user</wsse:Username>
    <wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">$digest</wsse:Password>
    <wsse:Nonce>$nonce_b64</wsse:Nonce>
    <wsu:Created>$created</wsu:Created>
  </wsse:UsernameToken>
</wsse:Security>
EOF
}
```

```bash
# SOAP 1.1, WS-Security PasswordDigest
curl -X POST "$BASE/soap/CoreBankingService" \
  -H 'Content-Type: text/xml; charset=utf-8' \
  --data-binary @- <<EOF
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cor="http://legacybank.example.com/core/v1">
  <soapenv:Header>$(wsse_digest_header fusion_svc Fusion-Demo-2026)</soapenv:Header>
  <soapenv:Body>
    <cor:GetAccountBalanceRequest><cor:AcctNum>1000123456</cor:AcctNum></cor:GetAccountBalanceRequest>
  </soapenv:Body>
</soapenv:Envelope>
EOF

# SOAP 1.2, WS-Security PasswordDigest
curl -X POST "$BASE/soap12/CoreBankingService" \
  -H 'Content-Type: application/soap+xml; charset=utf-8' \
  --data-binary @- <<EOF
<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope" xmlns:cor="http://legacybank.example.com/core/v1">
  <env:Header>$(wsse_digest_header fusion_svc Fusion-Demo-2026)</env:Header>
  <env:Body>
    <cor:GetAccountBalanceRequest><cor:AcctNum>1000123456</cor:AcctNum></cor:GetAccountBalanceRequest>
  </env:Body>
</env:Envelope>
EOF
```

### The same call on all three interfaces: what differs

These use `-i` so you can see the HTTP status. Business errors (here: insufficient funds, `RespCode` 51)
are HTTP 422 on REST but HTTP 200 on both SOAP versions, which is how a legacy core behaves.

```bash
# REST: HTTP 422, RespCode 51
curl -i -u "$CREDS" -X POST "$BASE/api/v1/transfers" \
  -H 'Content-Type: application/json' \
  -d '{"FromAcct":"1000123456","ToAcct":"1000123457","AmtCents":99999999}'

# SOAP 1.1: HTTP 200, RespCode 51 in the body
curl -i -u "$CREDS" -X POST "$BASE/soap/CoreBankingService" \
  -H 'Content-Type: text/xml; charset=utf-8' \
  -d '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cor="http://legacybank.example.com/core/v1"><soapenv:Body><cor:TransferFundsRequest><cor:FromAcct>1000123456</cor:FromAcct><cor:ToAcct>1000123457</cor:ToAcct><cor:AmtCents>99999999</cor:AmtCents></cor:TransferFundsRequest></soapenv:Body></soapenv:Envelope>'

# SOAP 1.2: HTTP 200, RespCode 51 in the body
curl -i -u "$CREDS" -X POST "$BASE/soap12/CoreBankingService" \
  -H 'Content-Type: application/soap+xml; charset=utf-8' \
  -d '<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope" xmlns:cor="http://legacybank.example.com/core/v1"><env:Body><cor:TransferFundsRequest><cor:FromAcct>1000123456</cor:FromAcct><cor:ToAcct>1000123457</cor:ToAcct><cor:AmtCents>99999999</cor:AmtCents></cor:TransferFundsRequest></env:Body></env:Envelope>'
```

A malformed request (here an unknown operation) is a SOAP Fault: HTTP 500 on SOAP 1.1, HTTP 400 on SOAP 1.2.

```bash
# SOAP 1.1 Fault: HTTP 500, faultcode / faultstring
curl -i -u "$CREDS" -X POST "$BASE/soap/CoreBankingService" \
  -H 'Content-Type: text/xml; charset=utf-8' \
  -d '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cor="http://legacybank.example.com/core/v1"><soapenv:Body><cor:BogusRequest/></soapenv:Body></soapenv:Envelope>'

# SOAP 1.2 Fault: HTTP 400, env:Sender with env:Reason
curl -i -u "$CREDS" -X POST "$BASE/soap12/CoreBankingService" \
  -H 'Content-Type: application/soap+xml; charset=utf-8' \
  -d '<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope" xmlns:cor="http://legacybank.example.com/core/v1"><env:Body><cor:BogusRequest/></env:Body></env:Envelope>'
```

The reader role gets a masked SSN everywhere, and cannot transfer (HTTP 403):

```bash
# REST: SSN comes back as ***-**-3456
curl -u "$READER" "$BASE/api/v1/customers/C1001"

# SOAP 1.1: masked SSN
curl -u "$READER" -X POST "$BASE/soap/CoreBankingService" \
  -H 'Content-Type: text/xml; charset=utf-8' \
  -d '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cor="http://legacybank.example.com/core/v1"><soapenv:Body><cor:GetCustomerRequest><cor:CustId>C1001</cor:CustId></cor:GetCustomerRequest></soapenv:Body></soapenv:Envelope>'

# SOAP 1.2: masked SSN
curl -u "$READER" -X POST "$BASE/soap12/CoreBankingService" \
  -H 'Content-Type: application/soap+xml; charset=utf-8' \
  -d '<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope" xmlns:cor="http://legacybank.example.com/core/v1"><env:Body><cor:GetCustomerRequest><cor:CustId>C1001</cor:CustId></cor:GetCustomerRequest></env:Body></env:Envelope>'

# REST: reader cannot transfer, HTTP 403
curl -i -u "$READER" -X POST "$BASE/api/v1/transfers" \
  -H 'Content-Type: application/json' \
  -d '{"FromAcct":"1000123456","ToAcct":"1000123457","AmtCents":100}'

# No credentials at all: HTTP 401 with a Basic challenge
curl -i "$BASE/api/v1/accounts/1000123456/balance"
```

### Admin CRUD (REST)

Reads work for any role; everything that changes data needs the admin account. Add `-i` to see status codes.

```bash
# List customers and accounts (the reader role sees masked SSNs)
curl -u "$ADMIN" "$BASE/api/v1/customers"
curl -u "$ADMIN" "$BASE/api/v1/accounts?CustId=C1001"

# Who am I, and what may I do?
curl -u "$CREDS" "$BASE/api/v1/me"
```

One customer's whole life, as a single block. IDs the server assigns are captured in shell variables.

```bash
H='Content-Type: application/json'
# Create a customer (the ID is assigned: C1004 on a fresh data set)
CUST=$(curl -s -u "$ADMIN" -X POST "$BASE/api/v1/customers" -H "$H" -d '{"FirstName":"Lena","LastName":"Okafor","SSN":"903-11-2222","DOB":"19880214","City":"Racine","State":"WI"}' | sed -n 's/.*"CustId": "\([^"]*\)".*/\1/p'); echo "created customer $CUST"
# Change part of it (PATCH); PUT would replace the whole record
curl -u "$ADMIN" -X PATCH "$BASE/api/v1/customers/$CUST" -H "$H" -d '{"City":"Kenosha","Phone":"555-0104"}'
# Open an account with an opening balance of $500.00 (the number is assigned)
ACCT=$(curl -s -u "$ADMIN" -X POST "$BASE/api/v1/accounts" -H "$H" -d "{\"CustId\":\"$CUST\",\"AcctType\":\"CHK\",\"CurrBalCents\":50000}" | sed -n 's/.*"AcctNum": "\([^"]*\)".*/\1/p' | head -1); echo "opened account $ACCT"
# Set the balance directly: an ADJ transaction records the $125.00 difference (see AdjustmentCents)
curl -u "$ADMIN" -X PATCH "$BASE/api/v1/accounts/$ACCT" -H "$H" -d '{"CurrBalCents":62500}'
# Post a $25.50 debit, then correct it to $30.00; the balance follows each change
TXN=$(curl -s -u "$ADMIN" -X POST "$BASE/api/v1/accounts/$ACCT/transactions" -H "$H" -d '{"TxnType":"POS","DrCrInd":"D","AmtCents":2550,"Descr":"BOOKSTORE"}' | sed -n 's/.*"TxnId": "\([^"]*\)".*/\1/p' | head -1); echo "posted $TXN"
curl -u "$ADMIN" -X PATCH "$BASE/api/v1/transactions/$TXN" -H "$H" -d '{"AmtCents":3000}'
# The history: opening balance, adjustment and the debit, newest first, running balances adding up
curl -u "$ADMIN" "$BASE/api/v1/accounts/$ACCT/transactions"
# The same customer over SOAP (a teller can read it): REST edits are visible to SOAP clients at once
curl -u "$CREDS" -X POST "$BASE/soap/CoreBankingService" -H 'Content-Type: text/xml; charset=utf-8' --data-binary @- <<EOF
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cor="http://legacybank.example.com/core/v1"><soapenv:Body><cor:GetCustomerRequest><cor:CustId>$CUST</cor:CustId></cor:GetCustomerRequest></soapenv:Body></soapenv:Envelope>
EOF
# A customer who still has accounts cannot be deleted by accident: HTTP 409, RespCode 17
curl -i -u "$ADMIN" -X DELETE "$BASE/api/v1/customers/$CUST"
# Clean up: transaction, account (force, it still holds money), then the customer
curl -u "$ADMIN" -X DELETE "$BASE/api/v1/transactions/$TXN"
curl -u "$ADMIN" -X DELETE "$BASE/api/v1/accounts/$ACCT?force=true"
curl -u "$ADMIN" -X DELETE "$BASE/api/v1/customers/$CUST"
```

Validation reports every problem at once (HTTP 422), and a teller or reader is refused (HTTP 403):

```bash
curl -i -u "$ADMIN" -X POST "$BASE/api/v1/customers" -H 'Content-Type: application/json' -d '{"FirstName":"","LastName":"X","SSN":"123","DOB":"2099-01-01"}'

curl -i -u "$CREDS" -X POST "$BASE/api/v1/customers" -H 'Content-Type: application/json' -d '{"FirstName":"No","LastName":"Way","SSN":"903-11-3333","DOB":"19900101"}'
```

### SOAP CRUD

The same lifecycle over SOAP. `soap_call` is a small helper that wraps the elements you give it in an envelope (SOAP 1.1 by
default, pass `1.2` as the third argument for SOAP 1.2) and sends it as the admin. Run the block as a whole; IDs the server
assigns are captured in shell variables. Every reply says what happened in `RespCode` (`00` OK, `12` validation, `15` not
found, `17` still in use); the HTTP status is 200 for all of them.

```bash
soap_call() {
  local op="$1" inner="$2" ver="${3:-1.1}" ns path ct
  if [ "$ver" = 1.2 ]; then ns='http://www.w3.org/2003/05/soap-envelope'; path=soap12; ct='application/soap+xml; charset=utf-8'
  else ns='http://schemas.xmlsoap.org/soap/envelope/'; path=soap; ct='text/xml; charset=utf-8'; fi
  curl -s -u "$ADMIN" -X POST "$BASE/$path/CoreBankingService" -H "Content-Type: $ct" -d "<e:Envelope xmlns:e=\"$ns\" xmlns:c=\"http://legacybank.example.com/core/v1\"><e:Body><c:${op}Request>${inner}</c:${op}Request></e:Body></e:Envelope>"; echo
}
pick_id() { sed -n "s/.*<tns:$1>\([^<]*\)<\/tns:$1>.*/\1/p" | head -1; }
# A page of customers (MaxRows and Offset are optional; TotalCount says how many exist)
soap_call GetCustomers '<c:MaxRows>3</c:MaxRows><c:Offset>0</c:Offset>'
# Create a customer: the ID is assigned and captured
CUST=$(soap_call CreateCustomer '<c:FirstName>Lena</c:FirstName><c:LastName>Okafor</c:LastName><c:SSN>903-11-2222</c:SSN><c:DOB>19880214</c:DOB><c:City>Racine</c:City><c:State>WI</c:State>' | pick_id CustId); echo "created customer $CUST"
# Change part of it: City changes, the empty <c:Email/> clears the email, everything else stays
soap_call UpdateCustomer "<c:CustId>$CUST</c:CustId><c:City>Kenosha</c:City><c:Email/>"
# Open an account with $500.00, then set the balance directly (an ADJ transaction records the difference)
ACCT=$(soap_call CreateAccount "<c:CustId>$CUST</c:CustId><c:AcctType>CHK</c:AcctType><c:CurrBalCents>50000</c:CurrBalCents>" | pick_id AcctNum); echo "opened account $ACCT"
soap_call UpdateAccount "<c:AcctNum>$ACCT</c:AcctNum><c:CurrBalCents>62500</c:CurrBalCents>"
# Post a $25.50 debit, then correct it to $30.00 over SOAP 1.2; the balance follows
TXN=$(soap_call CreateTransaction "<c:AcctNum>$ACCT</c:AcctNum><c:TxnType>POS</c:TxnType><c:DrCrInd>D</c:DrCrInd><c:AmtCents>2550</c:AmtCents><c:Descr>BOOKSTORE</c:Descr>" | pick_id TxnId); echo "posted $TXN"
soap_call UpdateTransaction "<c:TxnId>$TXN</c:TxnId><c:AmtCents>3000</c:AmtCents>" 1.2
soap_call GetAccount "<c:AcctNum>$ACCT</c:AcctNum>"
# Protected deletes: RespCode 17 while the customer has an account (add <c:Cascade>true</c:Cascade> to override)
soap_call DeleteCustomer "<c:CustId>$CUST</c:CustId>"
# Clean up: the transaction, the account (Force, it still holds money), then the customer
soap_call DeleteTransaction "<c:TxnId>$TXN</c:TxnId>"
soap_call DeleteAccount "<c:AcctNum>$ACCT</c:AcctNum><c:Force>true</c:Force>"
soap_call DeleteCustomer "<c:CustId>$CUST</c:CustId>"
```

Bad data gives `RespCode` 12 and an `Errors` list naming every problem (still HTTP 200). A teller or reader is refused with a SOAP
fault and HTTP 403:

```bash
curl -u "$ADMIN" -X POST "$BASE/soap/CoreBankingService" -H 'Content-Type: text/xml; charset=utf-8' -d '<e:Envelope xmlns:e="http://schemas.xmlsoap.org/soap/envelope/" xmlns:c="http://legacybank.example.com/core/v1"><e:Body><c:CreateCustomerRequest><c:FirstName></c:FirstName><c:LastName>X</c:LastName><c:SSN>123</c:SSN><c:DOB>2099-01-01</c:DOB></c:CreateCustomerRequest></e:Body></e:Envelope>'

curl -i -u "$CREDS" -X POST "$BASE/soap/CoreBankingService" -H 'Content-Type: text/xml; charset=utf-8' -d '<e:Envelope xmlns:e="http://schemas.xmlsoap.org/soap/envelope/" xmlns:c="http://legacybank.example.com/core/v1"><e:Body><c:DeleteCustomerRequest><c:CustId>C1001</c:CustId><c:Cascade>true</c:Cascade></c:DeleteCustomerRequest></e:Body></e:Envelope>'
```

### Contracts and health

```bash
# WSDL: SOAP 1.1 (default on /soap), SOAP 1.2 (default on /soap12), or both in one document
curl "$BASE/soap/CoreBankingService?wsdl"
curl "$BASE/soap12/CoreBankingService?wsdl"
curl "$BASE/soap/CoreBankingService?wsdl&version=both"

# OpenAPI spec and health check
curl "$BASE/openapi.yaml"
curl "$BASE/health"
```

## Troubleshooting connector calls

**Amplify Fusion SOAP Client: where to put the credentials.** Configure them on the *connection*, not in
the component's request mapping. Settings that were verified working against this mock:

| Connection setting (WS-Security section) | Value |
|---|---|
| Security Profile | User Name Token |
| User Name | `fusion_svc` |
| Password | `Fusion-Demo-2026` |
| Password Type | Plain Text |
| Add Nonce / Add Created | unchecked |

With these, Fusion sends a standard WS-Security `UsernameToken` (and adds a `wsu:Timestamp`, which the
server accepts), and the log shows `[fusion_svc/wsse-text]`. Filling in the `usernameToken` fields
(`username`, `password`, `passwordType`) under the component's SOAP Header does *not* work: Fusion sends
those as a plain `<usernameToken>` element, not as WS-Security, and the server answers `401`. Leave
those fields empty.

Also remember that `GetCustomer` takes a customer ID (`C1001`, `C1002`, `C1003`), not an account number.
An account number such as `1000123456` returns HTTP 200 with `RespCode 15` (customer not found), because a
legacy core reports business errors in the body. Password Digest has not been tried from Fusion; if you
choose it, tick both Add Nonce and Add Created, as the server requires them for digest tokens.

**Terminal shows `POST / -> 404`.** The connector's endpoint is set to the bare host (for example
`http://localhost:8080`) instead of the service address. Set the connection's endpoint URL to:

| Binding chosen in the connector | Endpoint URL |
|---|---|
| `CoreBankingSoap12Binding` (SOAP 1.2) | `http://localhost:8080/soap12/CoreBankingService` |
| `CoreBankingSoapBinding` (SOAP 1.1) | `http://localhost:8080/soap/CoreBankingService` |

The server now also accepts SOAP on `/` and answers in the version of the request, so a bare-host
connection works, but a correct endpoint avoids ambiguity and keeps gateway routes clean. Replace
`localhost:8080` with your tunnel or gateway host where relevant.

**WS-Security settings that work** (the fields a SOAP connector typically exposes): username
`fusion_svc`, password `Fusion-Demo-2026`, password type `PasswordText` or `PasswordDigest`. The
server accepts `mustUnderstand` on the Security header and an optional `wsu:Timestamp` (it is ignored,
not enforced). A digest token must be fresh (within 5 minutes) and its nonce can be used only once.
Alternatively configure HTTP Basic with the same credentials, or send `X-API-Key`.

**Getting `401` on `/soap` or `/soap12`?** Read the `AUTH FAIL` line the server prints just above the
request line. On SOAP it lists what actually arrived (Content-Type, Authorization scheme, API key,
SOAP header blocks and their namespaces). Start the server with `--debug` to also see the full request
body, with passwords replaced by `***REDACTED***`. Passwords and API keys are never written to the log.

A useful rule: a WS-Security token that is *recognised but wrong* (bad password, stale timestamp,
replayed nonce) is answered with **HTTP 400 on SOAP 1.2** (500 on SOAP 1.1) and a
`wsse:FailedAuthentication` fault. So a plain **401 means nothing usable was received**.

| `AUTH FAIL` reason | What it means | Fix |
|---|---|---|
| `no credentials ... SOAP Header=absent` or `SOAP Header=empty` | The call carried no credentials of any kind | In the connector, give `username`, `password` and `passwordType` actual values (constants such as `fusion_svc`, `Fusion-Demo-2026`, `PasswordText`), or configure HTTP Basic on the connection |
| `... Security block has no UsernameToken (children: Timestamp)` | Only a timestamp was sent | The username/password fields are empty or unmapped |
| `... Header blocks=[usernameToken@no-namespace] ... no Security block` | A plain element named `usernameToken` was sent instead of a WS-Security header | The connector is not turning those fields into WS-Security. In Amplify Fusion, configure the **WS-Security section on the connection** (see below), not the component's `usernameToken` fields |
| `... Security block is in an unexpected namespace` | A different WS-Security namespace version | The server expects `http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd` |
| `bad basic credentials`, `user=...` | Basic auth was sent, but the user or password is wrong | Fix the credentials (user is shown in the log, never the password) |
| `bad API key` | `X-API-Key` was sent but does not match | Use the key from the account table |

To split "is it the credentials?" from "is it everything else?", run `node server.js --no-auth`. If the
call succeeds there, the endpoint, WSDL, binding and request mapping are fine and only authentication is
left to fix.

**401 or a Fault after the URL is right.** Check the credentials, that the digest timestamp is not skewed
(compare the machine clocks), and that the role may call the operation (`readonly_svc` cannot call
`TransferFunds`). The server log prints the reason for every rejection (`AUTH FAIL ... reason=...`).

## Troubleshooting backend_webapp

- **404 at `/backend_webapp`:** `CORE_WEBAPP=false`, or `backend_webapp.html` is not next to `server.js`.
- **"The server did not accept your sign-in":** wrong user name, password or API key (the account table lists the defaults;
  check `node server.js --show-config` if you changed them).
- **Buttons are greyed out and the form is read-only:** the signed-in account is a `teller` or `reader`. Editing needs the
  `admin` role. Transfers need `teller` or `admin`.
- **"Cannot reach the server":** the page only talks to the origin it was loaded from. Open it through the same host and
  port as the API (a tunnel or proxy must forward both).
- **Nothing loads behind a proxy that injects scripts or styles:** the Content-Security-Policy only allows the page's own
  nonce-tagged script and style, so injected tags are blocked by design. Exclude `/backend_webapp` from the injection.
- **A 422 on save:** the message under the field says what to fix; the call and the full list of problems are in the
  API activity panel.

## Troubleshooting WSDL import

**Symptom:** the connector fails on import with a Java error such as
`java.lang.NullPointerException: Cannot invoke "org.w3c.dom.NamedNodeMap.getLength()" because "namespaces" is null`.

**What it means:** the connector's WSDL parser reads the `xmlns` declarations from a DOM node it assumes
is an element. In the W3C DOM, `getAttributes()` returns `null` for anything that is not an element
(comments, text, whitespace, the document itself), so that call fails. It is a parser limitation, not a
problem with the service.

**What was changed:** the annotated WSDLs used to begin with a long comment *before* the root element, so
`document.getFirstChild()` was a comment instead of `wsdl:definitions`. The root element is now the first
and only top-level node. The files still contain comments and `wsdl:documentation` for human readers.

**If it still fails, work down this list:**

1. **Re-import the current `?wsdl`** (or the `.wsdl` file) after pulling the updated files.
2. **Use the plain WSDL.** It contains only elements: no comments, no documentation text, no whitespace
   between tags, and the inline schema redeclares its own namespaces. It describes exactly the same
   operations, types and bindings (verified by comparing the canonical XML).
   `curl "http://localhost:8080/soap/CoreBankingService?wsdl&plain" -o legacy-core-plain.wsdl`, or use
   `plain/legacy-core-plain.wsdl` directly. If this one imports and the annotated one does not, the cause
   was non-element nodes.
3. **Match the SOAP version your connector expects.** Start with the single-binding files
   (`legacy-core-plain.wsdl` for 1.1, `legacy-core-soap12-plain.wsdl` for 1.2). The combined `both` file has
   two ports, which some importers do not handle.
4. **Check reachability.** A cloud-hosted connector cannot fetch `http://localhost:8080/...`. Upload the
   file instead, or expose the mock through a tunnel (the WSDL's endpoint address follows the host you
   fetched it from, including `X-Forwarded-Proto`).
5. **Fall back to REST.** Import `openapi.yaml` instead; every operation is available there with the same
   field names.
6. **Still stuck?** Capture the first 10 to 15 lines of the Java stack trace. The frame just below the
   `NamedNodeMap.getLength()` line shows which parser method failed and usually points at the exact
   construct it dislikes.

## Seed data

The demo data is generated by `seed.js` and is **deterministic**: the same size always gives the same customers, accounts and
transactions, and every restart or reset returns to exactly that. Set how many customers with `CORE_SEED_CUSTOMERS` (3 to 500,
default 30). The dates are fixed (newest history on 2026-12-08) unless you set `CORE_SEED_ASOF=today`; see "Keeping the data between restarts, and keeping it fresh".

| Size | Customers | Accounts | Transactions |
|---|---|---|---|
| `3` | 3 | 6 | about 350 |
| `30` (default) | 30 | 53 | about 3,850 |
| `100` | 100 | 172 | about 12,300 |
| `500` | 500 | 819 | about 60,000 |

- **The hand-made three** (`C1001` Maria Gonzalez, `C1002` James Whitfield, `C1003` Priya Raman) are always present, with the
  same account numbers, balances and newest transactions as in earlier versions, so existing demos and tests keep working:
  `1000123456` CHK $2,543.12, `1000123457` SAV $12,500.00, `1000234567` CHK $876.54, `1000234568` SAV $5,400.25,
  `1000345678` CHK $15,233.99, `1000345679` SAV (frozen). Their accounts now also have months of older history.
- **Generated customers** (`C1004` upwards) have varied names, addresses and cities across the Midwest. Some lack an email,
  phone or address, which exercises the optional SOAP elements. Most have a checking account, many also savings, a few have a
  frozen or closed account (closed ones end at zero). Account numbers continue from `1000400001`.
- **Realistic histories.** Checking accounts show payroll (monthly or twice a month), rent or mortgage, utilities, phone,
  subscriptions, groceries, fuel, dining, shopping, ATM withdrawals, fees and transfers to savings, typically 60 to 160
  transactions each. Savings accounts show monthly interest and transfers. Every history reconciles (the newest running
  balance equals the current balance) and **no running balance is ever negative**.
- **Transaction IDs** run from `T0000001`; the first 29 are the original ones. Account histories are in date order.

All PII is fictitious (SSNs are in the never-issued 9xx range; phone numbers use the reserved 555-01xx block; emails use
`example.com`, `example.org` or `example.net`). Customer records carry SSN, DOB, email, phone and address: ideal fuel for the AI
Gateway redaction moment.

## Deliberately "legacy" quirks (this is what your iPaaS mapping fixes)

| Legacy | Canonical target |
|---|---|
| Amounts as integer cents (`254312`) | decimal `2543.12` |
| Dates as `YYYYMMDD` (`20261205`) | ISO `2026-12-05` |
| Status `A` / `C` / `F` | `ACTIVE` / `CLOSED` / `FROZEN` |
| Type `CHK` / `SAV` | `CHECKING` / `SAVINGS` |
| `DrCrInd` `D`/`C` + unsigned amount | signed amount |
| `RespCode` + `RespMsg` in the body | proper HTTP status and error object |
| PascalCase names (`CurrBalCents`) | camelCase |

## Business error codes

`00` OK, `12` invalid txn (also: validation failed on the CRUD API), `13` invalid amount, `14` account not found,
`15` customer not found, `16` already exists, `17` still in use, `51` insufficient funds, `62` account restricted,
`63` security violation. `16` and `17` come only from the CRUD operations (HTTP 409 on REST, RespCode in the body over SOAP);
creating returns HTTP 201 on REST. Over SOAP, `12` from a CRUD operation comes with an `Errors` list naming each bad field.

| | SOAP | REST |
|---|---|---|
| Business error (12-62) | HTTP 200 + RespCode in body (true legacy behaviour) | 404 for 14/15, 409 for 16/17, 422 for others |
| Malformed request | SOAP 1.1: HTTP 500 + Fault. SOAP 1.2: HTTP 400 + Sender fault | HTTP 400 |

Easy triggers: unknown ID `NOPE` (14/15), `AmtCents` 99999999 from `1000123456` (51), a transfer to
`1000345679` (62).

## Demo tips

- **Security story for the gateway:** the backend only trusts Basic / WS-Security / API keys, and
  shows full SSNs to tellers. Put your API gateway in front to offer modern OAuth, rate limits and
  consumer-specific policies, with the gateway holding the backend credential (swap `fusion_svc` for
  `readonly_svc` to demonstrate least privilege).
- **On a phone.** The page shows one screen at a time: the customer list, then the customer (accounts and transactions as
  cards instead of tables, with *Edit* and *Edit account* buttons), then the edit form, with a back bar at the top. The
  header collapses to a **Menu** button that holds the protocol, keep-alive, reload, refresh, reset and sign-out controls.
  Save and Revert stay at the bottom edge while you edit, and the API activity bar stays at the bottom of the list and
  customer screens. Buttons are at least 44px tall and text fields use 16px type, so iOS Safari does not zoom in when you
  tap one. A phone held sideways gets the same layout; a window wider than 760px gets the three-pane desktop layout.
- **Pick the data size.** Run `CORE_SEED_CUSTOMERS=3 node server.js` for the small original set (easy to talk through), or
  the default 30 (or more) for a more convincing browse, search and paging story. `GetCustomers` pages with `MaxRows` and `Offset`.
- **Change the data live.** Open `/backend_webapp` as the admin, edit a customer or a balance, and call the same record
  through Fusion or Postman to show the change arriving. Its API activity panel shows the REST call behind every click.
- **State persists in memory** unless `CORE_DATA_FILE` is set. Run `POST /admin/reset` (as `demo_admin`), or use **Reset demo data** in the web app,
  before each demo (with `CORE_SEED_ASOF=today` this also makes the dates current). To make the dates current **without** losing edits, use **Refresh dates**.
- **Keep alive for demos.** A host that sleeps when idle (the Render Free plan, after 15 idle minutes) takes about a minute to
  wake. Tick **Keep alive** in the page header before you start (every 1, 5 or 10 minutes; 5 is the default): the page then
  sends `GET /health` on that timer and shows "Last ping 04:01:09 PM" (red "Ping failed ..." if one does not get through; it
  keeps trying). It works for any role, is remembered across a reload of the tab, switches off when you sign out, and does not
  appear in the API activity panel. Limits: it only runs while this tab is open (a hidden tab's timers run late, which is why
  the default is 5 minutes and not 14, and the page pings at once when the tab becomes visible again), and it cannot wake a
  host that is already asleep, because the page itself would not have loaded. Wake the service first, then tick it. For
  traffic from other places (the gateway, an AI agent), any request to the service counts as activity, not just this one.
- **Backend swap punchline:** run a second instance (`node server.js 8081`) as the "modern core"
  stand-in and repoint the integration from `:8080` to `:8081`.
- **If the SOAP connector struggles:** try Basic first (most widely supported), then WS-Security
  PasswordText, then digest. If your connector prefers one SOAP version, import that version's WSDL;
  if the WSDL import itself fails, switch to the REST endpoints (the field names are identical).
- **SOAP 1.1 vs 1.2 as a talking point:** the iPaaS can expose one canonical API while the legacy
  side speaks both dialects, and the gateway can enforce the same policy on either.
- **Reachability:** a cloud iPaaS cannot see `localhost`. Use a tunnel (ngrok, cloudflared) or host
  the mock on a small VM, and import the WSDL from the public URL. Set your own passwords first.

## Postman

`postman/Legacy-Core-Mock.postman_collection.json` (100 requests, ~445 assertions) and
`postman/Legacy-Core-Mock.postman_environment.json`.

1. Start the mock, then import both files into Postman and select the environment.
2. Run the collection top to bottom (Collection Runner), or from a terminal:
   `npx newman run postman/Legacy-Core-Mock.postman_collection.json -e postman/Legacy-Core-Mock.postman_environment.json`

| Folder | What it shows |
|---|---|
| 1 · REST | Every operation as JSON, plus the six business error cases |
| 2 · SOAP 1.1 | The same operations as SOAP 1.1, plus errors (note: business errors are HTTP 200) |
| 3 · SOAP 1.2 | The same operations as SOAP 1.2, 1.2-style faults (HTTP 400 Sender), and a 1.1 Envelope sent to the 1.2 endpoint |
| 4 · SOAP WS-Security | UsernameToken text and digest in both SOAP versions (pre-request script builds nonce, timestamp, digest), replay, stale and wrong-password rejection |
| 5 · Security and roles | 401/403 behaviour, API keys, masked SSN for the reader role, XXE rejection, in SOAP 1.1, 1.2 and REST |
| 6 · Contracts | The three WSDL variants, the elements-only WSDL, OpenAPI, health |
| 7 · Admin CRUD | A customer's whole life over REST (create, patch, open an account, adjust the balance, post and edit a transaction, protected deletes, validation errors, role refusal), with SOAP calls showing the same data |
| 8 · SOAP CRUD | The same lifecycle over SOAP (and SOAP 1.2): paged `GetCustomers`, create, partial update, balance adjustment, transactions, protected deletes, validation errors, and a teller refused with a fault |

Folders 1, 2, 3, 7 and 8 begin with an admin reset so results are repeatable. To aim the collection at your
gateway or iPaaS, change `baseUrl`, or override `restBase`, `soapUrl` and `soap12Url` separately.

## Tests

```bash
npm test                  # runs the six Node suites: config_test.js, seed_test.js, crud_test.js, smoke_test.js, persist_test.js, turso_test.js
node config_test.js       # configuration only (add --unit to skip the server-process checks)
node seed_test.js         # the demo data generator (no server needed)
node crud_test.js         # CRUD over REST and SOAP, its rules, paging, and the web app page
node smoke_test.js        # the SOAP, REST and security behaviour
node persist_test.js      # CORE_DATA_FILE and CORE_SEED_ASOF against real server processes (ports 8144-8149)
python3 webapp_remember_test.py   # stay-signed-in: localStorage, new tabs, browser restart, sign-out, rejected or unreachable restore (port 8174)
python3 webapp_mobile_test.py     # the page on phones: every screen at 390, 360 and 320px, navigation, touch sizes, sideways phone, desktop unchanged (port 8172)
python3 webapp_keepalive_test.py  # the Keep alive toggle (Playwright fake clock, counts real /health requests; port 8171)
python3 webapp_refresh_test.py   # the Refresh dates button and the "Dates as of" text in headless Chromium (Playwright; port 8170)
node turso_test.js        # CORE_TURSO_URL against an in-process fake of Turso's /v2/pipeline endpoint (ports 8151-8157, 8160)

# optional: drive backend_webapp in a real headless browser (needs Playwright)
pip install playwright && playwright install chromium
npm run test:e2e          # or: python3 webapp_e2e_test.py

# optional: the REST/SOAP toggle (needs Playwright and lxml; ports 8190-8192)
python3 test_console_soap.py             # 118 checks, about 100 s; --only equiv,xsd to pick groups
python3 test_console_soap.py --mutants   # negative controls: 11 injected defects, each must be caught (--match TEXT runs just one)
```

`test_console_soap.py` renders every customer, account and transaction over REST (the oracle) and over SOAP 1.1, 1.2 and
1.1 with WS-Security and requires identical output; validates every SOAP request the page sends against the WSDL's XSD;
drives create, edit, delete, cascade, transfer, adjustment and reset through the page over SOAP and verifies each in the
core; and checks roles, sign-in failures, error messages, protocol switching and that the WS-Security password never
appears in the page.

`seed_test.js` checks the generator directly: determinism, the size limits, that the hand-made accounts keep their balances
and original transactions, that every history reconciles and never goes negative, that every customer passes the CRUD validation, and that the
data is varied. `crud_test.js` (ports 8141-8143) covers roles on every create/update/delete, validation per field, dependent-record
protection, that every account's history still reconciles after each kind of edit, that SOAP sees the changes, and the
web app route with its Content-Security-Policy nonce. `webapp_e2e_test.py` runs the real page in headless Chromium:
sign-in failures, full create/edit/delete flows for all three record types, the unsaved-changes guard, the three roles,
hostile markup shown as text, no CSP violations, and phone, tablet and dark layouts. It starts its own server, ignores
your `.env`, and `E2E_SHOTS=dir` saves screenshots.

`turso_test.js` proves our side of the Turso protocol (request shape, typed arguments, bearer token, retries, error messages, start-up failures, slow and failing databases) against a fake of the endpoint; it cannot prove what the real service does.

`config_test.js` covers the `.env` parser, precedence (flag > environment > `.env` > default), validation, secret
masking, a check that `.env` and `.env.example` document exactly the settings the code knows, and hosting
scenarios against real server processes (ports 8131-8138). `smoke_test.js` starts its own server instances on
ports 8091-8095 (auth on, `--no-auth`, `--protect-contracts` with env overrides, `--tls`, `--debug`) and ignores any
`.env` file, so your local settings cannot change its results. Both exit non-zero on any failure. SOAP 1.2 coverage
includes version negotiation, fault formats, WS-Security, roles and the WSDL variants.
