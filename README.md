# Legacy Core Banking Mock (Node.js, SOAP + REST, secured)

A fake "legacy core" for the modernization demo. One backend, three interfaces (SOAP 1.1, SOAP 1.2,
REST/JSON), identical data, real authentication. **Zero dependencies**: just Node 16+ (built-in modules only, no `npm install`).

| File | Purpose |
|---|---|
| `server.js` | The mock backend (SOAP, REST, security, serves the contracts) |
| `config.js` | Configuration: loads `.env` and environment variables, validates them, `--show-config` |
| `.env` | Your local configuration (ships with the defaults) |
| `.env.example` | Template with `change-me-*` placeholders for secrets; commit this one |
| `.gitignore` | Keeps `.env` and generated certificates out of git |
| `legacy-core.wsdl` | SOAP 1.1 contract (document/literal wrapped) |
| `legacy-core-soap12.wsdl` | SOAP 1.2 contract (same operations, SOAP 1.2 binding) |
| `legacy-core-both.wsdl` | Both bindings and ports in one document |
| `plain/*.wsdl` | The same three contracts with elements only (no comments, documentation or whitespace) for importers that choke on the annotated files |
| `openapi.yaml` | OpenAPI 3.0.3 contract for the REST/JSON mirror, including security schemes |
| `smoke_test.js` | 132 automated checks (SOAP 1.1, SOAP 1.2, REST, security, contracts, WSDL import, connector compatibility, diagnostics) |
| `config_test.js` | 94 automated checks (`.env` parser, precedence, validation, hosting scenarios against real server processes) |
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
- **Files a deployment needs:** `server.js`, `config.js`, the three `legacy-core*.wsdl` files and `openapi.yaml`
  (verified: this six-file set runs on its own). The `plain/` copies, tests, Postman collection and README are
  optional (`?plain` WSDLs are generated on the fly).
- **State is in memory** and per process: run a single instance, and expect a restart to reset the data
  (`POST /admin/reset` does the same on demand).

## Operations (each exists as SOAP 1.1, SOAP 1.2 and REST)

| SOAP operation | REST | Needs role |
|---|---|---|
| `GetCustomer` | `GET /api/v1/customers/{custId}` | reader+ |
| `ListCustomerAccounts` | `GET /api/v1/customers/{custId}/accounts` | reader+ |
| `GetAccountBalance` | `GET /api/v1/accounts/{acctNum}/balance` | reader+ |
| `GetTransactionHistory` | `GET /api/v1/accounts/{acctNum}/transactions?FromDate=&ToDate=&MaxRows=` | reader+ |
| `TransferFunds` | `POST /api/v1/transfers` | teller+ |

JSON field names equal the XML element names, so one transformation mapping works for both.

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

| Customer | Name | Accounts |
|---|---|---|
| `C1001` | Maria Gonzalez | `1000123456` CHK ($2,543.12), `1000123457` SAV ($12,500.00) |
| `C1002` | James Whitfield | `1000234567` CHK ($876.54), `1000234568` SAV ($5,400.25) |
| `C1003` | Priya Raman | `1000345678` CHK ($15,233.99), `1000345679` SAV **frozen** |

All PII is fictitious (SSNs are in the never-issued 900-series). Customer records carry SSN, DOB,
email, phone and address: ideal fuel for the AI Gateway redaction moment.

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

`00` OK, `12` invalid txn, `13` invalid amount, `14` account not found, `15` customer not found,
`51` insufficient funds, `62` account restricted, `63` security violation.

| | SOAP | REST |
|---|---|---|
| Business error (12-62) | HTTP 200 + RespCode in body (true legacy behaviour) | 404 for 14/15, 422 for others |
| Malformed request | SOAP 1.1: HTTP 500 + Fault. SOAP 1.2: HTTP 400 + Sender fault | HTTP 400 |

Easy triggers: unknown ID `NOPE` (14/15), `AmtCents` 99999999 from `1000123456` (51), a transfer to
`1000345679` (62).

## Demo tips

- **Security story for the gateway:** the backend only trusts Basic / WS-Security / API keys, and
  shows full SSNs to tellers. Put your API gateway in front to offer modern OAuth, rate limits and
  consumer-specific policies, with the gateway holding the backend credential (swap `fusion_svc` for
  `readonly_svc` to demonstrate least privilege).
- **State persists in memory.** Run `POST /admin/reset` (as `demo_admin`) before each demo.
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

`postman/Legacy-Core-Mock.postman_collection.json` (64 requests, ~305 assertions) and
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

Folders 1, 2 and 3 begin with an admin reset so results are repeatable. To aim the collection at your
gateway or iPaaS, change `baseUrl`, or override `restBase`, `soapUrl` and `soap12Url` separately.

## Tests

```bash
npm test                  # runs both suites: config_test.js, then smoke_test.js
node config_test.js       # configuration only (add --unit to skip the server-process checks)
node smoke_test.js        # the API behaviour
```

`config_test.js` covers the `.env` parser, precedence (flag > environment > `.env` > default), validation, secret
masking, a check that `.env` and `.env.example` document exactly the settings the code knows, and hosting
scenarios against real server processes (ports 8131-8138). `smoke_test.js` starts its own server instances on
ports 8091-8095 (auth on, `--no-auth`, `--protect-contracts` with env overrides, `--tls`, `--debug`) and ignores any
`.env` file, so your local settings cannot change its results. Both exit non-zero on any failure. SOAP 1.2 coverage
includes version negotiation, fault formats, WS-Security, roles and the WSDL variants.
