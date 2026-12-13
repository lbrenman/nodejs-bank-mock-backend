#!/usr/bin/env python3
"""Tests for the REST / SOAP protocol toggle in backend_webapp.html (headless Chromium against the real mock).

    python3 test_console_soap.py                 run every group
    python3 test_console_soap.py --only equiv,xsd
    python3 test_console_soap.py --mutants       negative controls: inject defects into the page, each must be caught
    python3 test_console_soap.py --shots DIR     also save screenshots

Groups
  schema     the schema table embedded in the page matches legacy-core.wsdl (gen_console_schema.py --check)
  equiv      the same UI sweep over REST (the oracle) and over SOAP 1.1, 1.2 and 1.1 + WS-Security renders identically
  xsd        every SOAP request the page sent validates against the WSDL's XSD; headers, namespaces and actions are right
  wsse       WS-Security: no Authorization header, token present, password masked in the page's activity log
  roles      reader / teller / admin and API-key logins: same role and same enabled controls as REST; probes change nothing
  authfail   wrong password / wrong API key give the same message in every protocol
  mutations  create, edit, delete, transfer, adjust and reset through the UI over SOAP; each verified against the server over REST
  errors     business errors (insufficient funds, duplicate ID) show the same text over REST and SOAP
  switch     switching protocol in a session, the discard-changes guard, and the choice surviving a reload
  logfull    a long reply (100 transactions) is shown in full in the activity log, over REST and SOAP
  resize     the activity panel can be dragged taller or shorter, by keyboard too, is clamped, resets, and is remembered
  perf       500 customers over SOAP: the page loads, and how long it takes (informational)

Needs: node 16+, python3 with lxml and playwright (Chromium). Uses fixed ports 8190 (suite), 8191 (mutants), 8192 (perf); fails fast if taken.
It does not test Firefox or Safari, a real Fusion/gateway in front of the core, or TLS.
"""
import argparse, base64, hashlib, json, os, re, shutil, socket, subprocess, sys, tempfile, time, urllib.request, urllib.error
from pathlib import Path
from lxml import etree
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
RUNTIME = ['server.js', 'config.js', 'crud.js', 'seed.js', 'store.js', 'backend_webapp.html', 'openapi.yaml', 'legacy-core.wsdl']


def find_asset(name):
    """A runtime or contract file next to this script, or in WSDL/ or OpenAPI/ (the repository layout)."""
    for d in ('', 'WSDL', 'OpenAPI'):
        if (HERE / d / name).exists():
            return HERE / d / name
    return HERE / name

ADMIN, TELLER, READER = ('demo_admin', 'Admin-Demo-2026'), ('fusion_svc', 'Fusion-Demo-2026'), ('readonly_svc', 'Readonly-Demo-2026')
KEYS = {'fusion_svc': 'fusion-demo-key-7f3a9c1e', 'readonly_svc': 'readonly-demo-key-2b8d4e6f'}
PORT_SUITE, PORT_MUTANT, PORT_PERF = 8190, 8191, 8192
NS = 'http://legacybank.example.com/core/v1'
ENV = {'1.1': 'http://schemas.xmlsoap.org/soap/envelope/', '1.2': 'http://www.w3.org/2003/05/soap-envelope'}
WSSE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd'
PROTOS = {'rest': 'REST (JSON)', 'soap11': 'SOAP 1.1', 'soap12': 'SOAP 1.2'}

RESULTS = []


def check(name, cond, detail=''):
    RESULTS.append((name, bool(cond), str(detail)))
    print(('PASS  ' if cond else 'FAIL  ') + name + ((' -> ' + str(detail)[:600]) if detail and not cond else ''), flush=True)
    return bool(cond)


# ------------------------------------------------------------------ the mock core
class Core:
    def __init__(self, port, html_patch=None, customers=None):
        s = socket.socket()
        if s.connect_ex(('127.0.0.1', port)) == 0:
            sys.exit('Port %d is already in use (stale server?). Stop it and run again.' % port)
        s.close()
        self.port = port
        self.dir = Path(tempfile.mkdtemp(prefix='coretest_'))
        for f in RUNTIME:
            shutil.copy(find_asset(f), self.dir / f)
        if html_patch:
            p = self.dir / 'backend_webapp.html'
            h = p.read_text(encoding='utf-8')
            old, new = html_patch
            if h.count(old) != 1:
                sys.exit('mutant anchor not found exactly once: ' + old[:70])
            p.write_text(h.replace(old, new), encoding='utf-8')
        env = dict(os.environ, PORT=str(port))
        if customers:
            env['CORE_SEED_CUSTOMERS'] = str(customers)
        self.logf = open(self.dir / 'server.log', 'w')
        self.proc = subprocess.Popen(['node', 'server.js'], cwd=str(self.dir), env=env, stdout=self.logf, stderr=self.logf)
        for _ in range(100):
            try:
                socket.create_connection(('127.0.0.1', port), 0.2).close()
                break
            except OSError:
                time.sleep(0.1)
        else:
            sys.exit('server did not start: ' + (self.dir / 'server.log').read_text())
        self.base = 'http://127.0.0.1:%d' % port

    def log(self):
        self.logf.flush()
        return (self.dir / 'server.log').read_text(errors='replace')

    def stop(self):
        self.proc.terminate()
        try:
            self.proc.wait(5)
        except subprocess.TimeoutExpired:
            self.proc.kill()
        shutil.rmtree(self.dir, ignore_errors=True)

    def rest(self, method, path, body=None, cred=ADMIN):
        req = urllib.request.Request(self.base + path, method=method, data=json.dumps(body).encode() if body is not None else None)
        req.add_header('Authorization', 'Basic ' + base64.b64encode(('%s:%s' % cred).encode()).decode())
        if body is not None:
            req.add_header('Content-Type', 'application/json')
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                return r.status, json.loads(r.read() or b'null')
        except urllib.error.HTTPError as e:
            raw = e.read()
            try:
                return e.code, json.loads(raw)
            except ValueError:
                return e.code, raw

    def fingerprint(self):
        c = self.rest('GET', '/api/v1/customers')[1]
        a = self.rest('GET', '/api/v1/accounts')[1]
        t = {x['AcctNum']: self.rest('GET', '/api/v1/accounts/%s/transactions?MaxRows=100' % x['AcctNum'])[1] for x in a['Accounts']}
        return hashlib.sha256(json.dumps([c, a, t], sort_keys=True).encode()).hexdigest()


# ------------------------------------------------------------------ the browser side
class Session:
    """One browser context (clean storage) with a page that records every request it sends."""

    def __init__(self, browser, core, shots=None):
        self.core, self.shots = core, shots
        self.ctx = browser.new_context(viewport={'width': 1360, 'height': 860})
        self.reqs, self.errors = [], []
        self.inflight = 0
        self.ctx.on('request', lambda r: setattr(self, 'inflight', self.inflight + 1))
        self.ctx.on('requestfinished', lambda r: setattr(self, 'inflight', self.inflight - 1))
        self.ctx.on('requestfailed', lambda r: setattr(self, 'inflight', self.inflight - 1))
        self.ctx.on('request', lambda r: self.reqs.append({'method': r.method, 'path': r.url.replace(core.base, ''), 'headers': {k.lower(): v for k, v in r.headers.items()}, 'body': r.post_data}))
        self.page = self.ctx.new_page()
        self.page.on('pageerror', lambda e: self.errors.append(str(e)))
        self.page.on('console', lambda m: self.errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)

    def close(self):
        self.ctx.close()

    @property
    def soap_reqs(self):
        return [r for r in self.reqs if r['path'].startswith('/soap') and r['method'] == 'POST']

    def login(self, cred=None, key=None, proto='rest', wsse=False, remember=False, via_query=False):
        """Returns the login error text, or None when signed in."""
        p = self.page
        p.goto(self.core.base + '/backend_webapp' + ('?protocol=' + proto if via_query else ''))
        p.wait_for_selector('#loginView:not([hidden])')
        if not via_query:
            p.select_option('#loginProto', proto)
        if key:
            p.click('#toggleKey')
            p.fill('#loginKey', key)
        else:
            p.fill('#loginUser', cred[0])
            p.fill('#loginPass', cred[1])
            if wsse:
                p.check('#loginWsse')
        if remember:
            p.check('#remember')
        else:
            p.uncheck('#remember')   # ticked by default since the sign-in is kept on the device
        p.click('#loginBtn')
        p.wait_for_selector('#custList button.row, #loginError:not([hidden])', timeout=20000)
        if p.locator('#loginError').is_visible():
            return p.inner_text('#loginError')
        self.settle()
        return None

    def poll(self, fn_js, arg=None, timeout=8.0):
        end = time.time() + timeout
        while time.time() < end:
            v = self.page.evaluate(fn_js, arg)
            if v:
                return v
            time.sleep(0.03)
        return None

    def pick_customer(self, cid):
        self.page.locator('#custList button.row', has=self.page.locator('.meta', has_text=re.compile(r'^%s\b' % cid))).first.click()
        # done only when the list AND the inspector (customer form) show this customer: the page swaps them together
        return self.poll("c => { const m = document.querySelector('#custList [aria-current=\"true\"] .meta'); const f = document.querySelector('#inspector #f-CustId'); return m && m.textContent.split(',')[0] === c && f && f.value === c && !document.querySelector('#f-AcctNum'); }", cid)

    def pick_account(self, i):
        rows = self.page.locator('#acctBody tbody tr')
        num = rows.nth(i).locator('.sub').inner_text()
        rows.nth(i).click()
        return self.poll("n => { const s = document.querySelector('#acctBody tr[aria-current=\"true\"] .sub'); const f = document.querySelector('#inspector #f-AcctNum'); return s && s.textContent === n && f && f.value === n; }", num)

    def inspector_values(self):
        return self.page.evaluate("() => Array.from(document.querySelectorAll('#inspector [name]')).map(e => e.name + '=' + e.value).join('|')")

    def toast(self, contains, timeout=8.0):
        return self.poll("t => Array.from(document.querySelectorAll('.toast')).some(e => e.textContent.includes(t))", contains, timeout)

    def settle(self, quiet=0.3, timeout=15.0):
        """Wait until the page has had no request in flight for `quiet` seconds (Playwright's networkidle can return early)."""
        end, since = time.time() + timeout, None
        while time.time() < end:
            self.page.wait_for_timeout(30)
            if self.inflight <= 0:
                since = since or time.time()
                if time.time() - since >= quiet:
                    return True
            else:
                since = None
        return False

    def wait_value(self, sel):
        return self.poll("s => { const e = document.querySelector(s); return e && e.value ? e.value : null; }", sel)

    def confirm(self, label):
        self.page.wait_for_selector('#dlg[open]')
        self.page.locator('#dlg button', has_text=label).click()
        self.poll("() => !document.getElementById('dlg').open")  # fully closed before the next step starts
        # the page's openDialog() resolves on a queued 'close' event: let it fire before another dialog can open
        # (a person cannot open two dialogs within a few milliseconds; automation can)
        self.page.wait_for_timeout(120)

    def log_text(self):
        return self.page.evaluate("() => document.querySelector('#log').textContent")

    def sweep(self, ids, who):
        """Everything a person would see, customer by customer, account by account."""
        out = {'who': self.page.inner_text('#who'), 'list': self.page.locator('#custList button.row').all_inner_texts(), 'count': self.page.inner_text('#custCount')}
        for cid in ids:
            if not self.pick_customer(cid):
                out[cid] = 'could not select'
                continue
            out[cid] = {'accts': self.page.inner_text('#acctBody'), 'insp': self.inspector_values()}
            n = self.page.locator('#acctBody tbody tr').count()
            for i in range(n):
                if not self.pick_account(i):
                    out[(cid, i)] = 'could not select'
                    continue
                snap = {'txns': self.page.inner_text('#txnBody'), 'insp': self.inspector_values()}
                if self.page.locator('#txnBody tbody tr').count():
                    self.page.locator('#txnBody tbody tr').first.click()
                    self.poll("() => document.querySelector('#txnBody tr[aria-current=\"true\"]') && document.querySelector('#inspector #f-Descr')")
                    snap['txn_insp'] = self.inspector_values()
                out[(cid, i)] = snap
        return out


def diff(a, b, limit=3):
    bad = []
    for k in sorted(set(a) | set(b), key=str):
        if a.get(k) != b.get(k):
            bad.append((k, str(a.get(k))[:160], str(b.get(k))[:160]))
    return bad[:limit]


def load_xsd():
    root = etree.parse(str(find_asset('legacy-core.wsdl'))).getroot()
    sch = root.find('.//{http://www.w3.org/2001/XMLSchema}schema')
    return etree.XMLSchema(etree.fromstring(etree.tostring(sch)))


# ------------------------------------------------------------------ groups
def g_schema(**_):
    r = subprocess.run([sys.executable, str(HERE / 'gen_console_schema.py'), '--check'], capture_output=True, text=True, cwd=str(HERE))
    check('schema: embedded table matches legacy-core.wsdl', r.returncode == 0, r.stdout + r.stderr)


def ids_for(core, n=None):
    ids = [c['CustId'] for c in core.rest('GET', '/api/v1/customers')[1]['Customers']]
    return ids if n is None else ids[:n]


def g_equiv(core, browser, shots, quick=False, **_):
    core.rest('POST', '/admin/reset')
    ids = ids_for(core, 6 if quick else None)
    oracle = None
    sessions = {}
    for label, kw, sub in [('rest', dict(proto='rest'), None), ('soap11', dict(proto='soap11'), None), ('soap12', dict(proto='soap12'), 6), ('soap11+wsse', dict(proto='soap11', wsse=True), 6)]:
        s = Session(browser, core)
        err = s.login(ADMIN, **kw)
        check('equiv: sign in over %s' % label, err is None, err)
        if err:
            s.close()
            continue
        snap = s.sweep(ids if sub is None else ids[:sub], label)
        check('equiv: no page errors over %s' % label, not s.errors, s.errors)
        if oracle is None:
            oracle = snap
            ctl = Session(browser, core)
            ctl.login(ADMIN, proto='rest')
            again = ctl.sweep(ids, 'rest-again')
            ctl.close()
            d = diff(again, oracle)
            check('equiv: control, two REST sweeps of the same data are identical (the comparison itself is stable)', not d, d)
        else:
            swept = len([k for k in snap if isinstance(k, str) and k.startswith('C')])
            d = diff(snap, {k: oracle[k] for k in snap if k in oracle})
            check('equiv: %s renders exactly like REST (%d customers swept, every account and transaction view)' % (label, swept), not d, d)
        sessions[label] = s
        if shots and label == 'soap11':
            s.page.click('#activity summary')
            s.page.screenshot(path=str(Path(shots) / 'console_soap11_main.png'))
    return sessions


def g_xsd(sessions, **_):
    xsd = load_xsd()
    for label, s in sessions.items():
        if label == 'rest':
            continue
        ver = '1.2' if label == 'soap12' else '1.1'
        reqs = s.soap_reqs
        check('xsd: %s sent SOAP requests' % label, len(reqs) > 5, len(reqs))
        bad, ops = [], {}
        for r in reqs:
            try:
                root = etree.fromstring(r['body'].encode())
                body = root.find('{%s}Body' % ENV[ver])
                op = body[0]
                ops[etree.QName(op).localname] = ops.get(etree.QName(op).localname, 0) + 1
                if root.tag != '{%s}Envelope' % ENV[ver] or etree.QName(op).namespace != NS:
                    bad.append(('envelope/namespace', r['body'][:200]))
                    continue
                if not xsd.validate(etree.fromstring(etree.tostring(op))):
                    bad.append((str(xsd.error_log.last_error), r['body'][:300]))
                action = '%s/%s' % (NS, etree.QName(op).localname[:-7])
                ct = r['headers'].get('content-type', '')
                if ver == '1.1' and not (ct.startswith('text/xml') and r['headers'].get('soapaction') == '"%s"' % action):
                    bad.append(('1.1 headers', ct + ' ' + str(r['headers'].get('soapaction'))))
                if ver == '1.2' and not (ct.startswith('application/soap+xml') and 'action="%s"' % action in ct):
                    bad.append(('1.2 headers', ct))
                if (ver == '1.1') != r['path'].startswith('/soap/'):
                    bad.append(('path', r['path']))
            except Exception as e:  # malformed XML etc.
                bad.append((repr(e), str(r['body'])[:200]))
        check('xsd: every %s request validates against the WSDL schema, with the right envelope, headers and path (%d requests, ops %s)' % (label, len(reqs), sorted(ops)), not bad, bad[:2])
    s11 = sessions.get('soap11')
    if s11:
        n_list = sum(1 for r in s11.soap_reqs if 'ListCustomerAccountsRequest' in (r['body'] or ''))
        check('xsd: one ListCustomerAccounts call per customer on load (fan-out)', n_list >= 30, n_list)


def g_wsse(sessions, core, **_):
    s = sessions.get('soap11+wsse')
    if not s:
        return check('wsse: session available', False)
    auth = [r for r in s.soap_reqs if 'authorization' in r['headers']]
    check('wsse: no Authorization header on any SOAP request', not auth, len(auth))
    tok = [r for r in s.soap_reqs if etree.fromstring(r['body'].encode()).find('.//{%s}UsernameToken' % WSSE) is not None]
    check('wsse: every SOAP request carries a UsernameToken', len(tok) == len(s.soap_reqs) and tok, '%d of %d' % (len(tok), len(s.soap_reqs)))
    x = etree.fromstring(tok[0]['body'].encode())
    pw = x.find('.//{%s}Password' % WSSE)
    check('wsse: Username, plain-text Password type and mustUnderstand are right', x.find('.//{%s}Username' % WSSE).text == ADMIN[0] and pw.get('Type', '').endswith('#PasswordText') and x.find('.//{%s}Security' % WSSE).get('{%s}mustUnderstand' % ENV['1.1']) == '1', tok[0]['body'][:400])
    # the page's own activity log must show the envelope with the password masked, and never the real one
    shown = s.log_text()
    check('wsse: activity log shows the token with the password masked', '********' in shown and 'UsernameToken' in shown)
    check('wsse: the real password never appears in the activity log', ADMIN[1] not in shown)
    check('wsse: server saw WS-Security logins (not Basic)', 'wsse-text' in core.log() or '[demo_admin/wsse-text]' in core.log())
    # switch the token off mid-session: calls must go back to an Authorization header
    n0 = len(s.soap_reqs)
    s.page.uncheck('#wsseSel')
    s.toast('HTTP Authorization header')
    later = s.soap_reqs[n0:]
    check('wsse: unticking it sends the Authorization header again', later and all('authorization' in r['headers'] for r in later), len(later))


def role_state(s):
    return {'who': re.sub(r'\s+', ' ', s.page.inner_text('#who')).strip(), 'controls': s.page.evaluate("() => ['newCustBtn','newAcctBtn','newTxnBtn','transferBtn','resetBtn'].map(id => { const e = document.getElementById(id); return id + ':' + (e.hidden || e.offsetParent === null ? 'hidden' : e.disabled ? 'disabled' : 'on'); }).join(',')"),
            'readonly': s.page.evaluate("() => Array.from(document.querySelectorAll('#inspector input[name]')).filter(e => !e.readOnly).length")}


def g_roles(core, browser, **_):
    before = core.fingerprint()
    mark = len(core.log())
    for name, cred in [('admin', ADMIN), ('teller', TELLER), ('reader', READER)]:
        ref = Session(browser, core)
        ref.login(cred, proto='rest')
        ref.pick_customer('C1001')
        want = role_state(ref)
        ref_insp = ref.inspector_values()
        ref.close()
        for proto, kw in [('soap11', {}), ('soap12', {}), ('soap11', {'wsse': True})]:
            s = Session(browser, core)
            err = s.login(cred, proto=proto, **kw)
            s.pick_customer('C1001')
            got = role_state(s)
            check('roles: %s over %s%s sees the same role and controls as REST' % (name, proto, ' + WS-Security' if kw else ''), err is None and got == want, (err, got, want))
            if name != 'admin':
                check('roles: %s over %s%s sees the same (masked or full) SSN as REST' % (name, proto, ' + WS-Security' if kw else ''), s.inspector_values() == ref_insp, (s.inspector_values()[:90], ref_insp[:90]))
            s.close()
    for user, cred in [('fusion_svc', TELLER), ('readonly_svc', READER)]:
        ref = Session(browser, core)
        ref.login(key=KEYS[user], proto='rest')
        want = role_state(ref)
        ref.close()
        s = Session(browser, core)
        err = s.login(key=KEYS[user], proto='soap11')
        got = role_state(s)
        same = {k: v for k, v in got.items() if k != 'who'} == {k: v for k, v in want.items() if k != 'who'}
        check('roles: API-key login (%s) over SOAP has the same role controls as REST; user shown as "API key"' % user, err is None and same and 'API key' in got['who'], (err, got, want))
        s.close()
    after = core.fingerprint()
    check('roles: the permission probes (and all these logins) changed no data', before == after)
    new = core.log()[mark:]
    check('roles: no AUDIT line (no write) was logged by any of these logins', 'AUDIT' not in new, [l for l in new.splitlines() if 'AUDIT' in l][:3])


def g_authfail(core, browser, **_):
    msgs = {}
    for label, kw in [('rest', dict(proto='rest')), ('soap11', dict(proto='soap11')), ('soap12', dict(proto='soap12')), ('soap11+wsse', dict(proto='soap11', wsse=True)), ('soap12+wsse', dict(proto='soap12', wsse=True))]:
        s = Session(browser, core)
        msgs[label] = s.login(('demo_admin', 'wrong-password'), **kw)
        s.close()
    ref = msgs['rest']
    check('authfail: REST shows a clear "not accepted" message', ref and 'not accepted' in ref, ref)
    for label, m in msgs.items():
        if label != 'rest':
            check('authfail: wrong password over %s shows the same message as REST' % label, m == ref, m)
    keyref = None
    for label, proto in [('rest', 'rest'), ('soap11', 'soap11'), ('soap12', 'soap12')]:
        s = Session(browser, core)
        m = s.login(key='not-a-real-key', proto=proto)
        s.close()
        keyref = keyref or m
        check('authfail: wrong API key over %s shows %r' % (label, keyref), m == keyref and m and 'API key' in m, m)


def g_errors(core, browser, **_):
    core.rest('POST', '/admin/reset')
    res = {}
    for label, proto in [('rest', 'rest'), ('soap11', 'soap11'), ('soap12', 'soap12')]:
        s = Session(browser, core)
        s.login(ADMIN, proto=proto)
        s.pick_customer('C1001')
        s.pick_account(0)
        s.page.click('#transferBtn')
        s.page.wait_for_selector('#tf-amt')
        s.page.fill('#tf-amt', '999999.00')
        s.page.locator('#dlg button', has_text='Transfer money').click()
        s.page.wait_for_selector('#dlg .banner.error:not([hidden])')
        tf = s.page.inner_text('#dlg .banner.error')
        s.page.locator('#dlg button', has_text='Cancel').click()
        s.page.click('#newCustBtn')
        s.page.wait_for_selector('#f-CustId')
        for k, v in dict(CustId='C1001', FirstName='Dup', LastName='Licate', SSN='123-45-6789', DOB='1990-01-01').items():
            s.page.fill('#f-' + k, v)
        s.page.click('#inspector button[type=submit]')
        s.page.wait_for_selector('#inspector .banner.error:not([hidden]), #inspector .error:not([hidden])')
        dup = s.page.evaluate("() => Array.from(document.querySelectorAll('#inspector .banner.error, #inspector .error')).filter(e => !e.hidden).map(e => e.textContent).join(' / ')")
        res[label] = {'transfer': tf, 'duplicate': dup}
        check('errors: %s shows insufficient funds' % label, 'nsufficient' in tf, tf)
        s.close()
    check('errors: SOAP 1.1 error texts equal REST', res['soap11'] == res['rest'], (res['soap11'], res['rest']))
    check('errors: SOAP 1.2 error texts equal REST', res['soap12'] == res['rest'], (res['soap12'], res['rest']))
    check('errors: the duplicate-ID error is shown (not an empty banner)', bool(res['rest']['duplicate']), res['rest'])


def g_mutations(core, browser, shots, **_):
    core.rest('POST', '/admin/reset')
    s = Session(browser, core)
    s.login(ADMIN, proto='soap11')
    P = s.page
    check('mutations: starts with 30 customers', P.inner_text('#custCount').startswith('30'))

    def fill(vals):
        for k, v in vals.items():
            loc = P.locator('#f-' + k)
            if loc.evaluate('e => e.tagName') == 'SELECT':
                loc.select_option(v)
            else:
                loc.fill(v)

    def save(kind_toast):
        P.click('#inspector button[type=submit]')
        ok = s.toast(kind_toast)
        s.settle()
        return ok

    # create customer
    P.click('#newCustBtn')
    P.wait_for_selector('#f-FirstName')
    fill(dict(FirstName='Test', LastName='Soap', SSN='555-12-3456', DOB='1990-02-03', Email='t.soap@example.com', City='Madison', State='wi', Zip='53703'))
    check('mutations: create customer shows a toast', save('Customer created'))
    cid = s.wait_value('#f-CustId')
    st, d = core.rest('GET', '/api/v1/customers/' + cid)
    c = d.get('Customer', {}) if isinstance(d, dict) else {}
    check('mutations: created customer is in the core with the right fields (DOB as YYYYMMDD, state upper-cased)', st == 200 and c.get('DOB') == '19900203' and c.get('State') == 'WI' and c.get('SSN') == '555-12-3456' and c.get('LastName') == 'Soap', d)
    # edit customer, clear an optional field
    fill(dict(City='Racine', Email=''))
    check('mutations: edit customer shows a toast', save('Customer saved'))
    c = core.rest('GET', '/api/v1/customers/' + cid)[1].get('Customer', {})
    check('mutations: edit applied; the cleared optional field is empty in the core', c.get('City') == 'Racine' and not c.get('Email') and c.get('FirstName') == 'Test', c)
    # create account
    P.click('#newAcctBtn')
    P.wait_for_selector('#f-AcctType')
    fill(dict(CustId=cid, AcctType='SAV', Status='A', CurrBalCents='100.00', AvailBalCents='100.00', OpenDate='2026-12-01'))
    check('mutations: create account shows a toast', save('Account created'))
    acct = s.wait_value('#f-AcctNum')
    a = core.rest('GET', '/api/v1/accounts/' + acct)[1].get('Account', {})
    check('mutations: new account has the right owner and balance in the core', a.get('CustId') == cid and a.get('CurrBalCents') == 10000 and a.get('AcctType') == 'SAV', a)
    # post a transaction
    P.click('#newTxnBtn')
    P.wait_for_selector('#f-Descr')
    fill(dict(PostDate='2026-12-02', TxnType='POS', DrCrInd='D', AmtCents='25.50', Descr='TEST COFFEE'))
    check('mutations: post transaction shows a toast', save('Transaction created'))
    a = core.rest('GET', '/api/v1/accounts/' + acct)[1]['Account']
    check('mutations: the transaction changed the balance (100.00 - 25.50)', a['CurrBalCents'] == 7450, a)
    # edit that transaction
    fill(dict(AmtCents='30.00'))
    check('mutations: edit transaction shows a toast', save('Transaction saved'))
    a = core.rest('GET', '/api/v1/accounts/' + acct)[1]['Account']
    check('mutations: the edited amount rebalanced the account (100.00 - 30.00)', a['CurrBalCents'] == 7000, a)
    # edit account balance -> adjustment
    s.page.locator('#acctBody tbody tr').first.click()
    s.poll("n => { const e = document.querySelector('#f-AcctNum'); return e && e.value === n; }", acct)
    fill(dict(CurrBalCents='80.00'))
    check('mutations: changing the balance reports an adjustment of $10.00', save('adjustment of $10.00'))
    t = core.rest('GET', '/api/v1/accounts/%s/transactions?MaxRows=5' % acct)[1]['Transactions']
    check('mutations: an ADJ transaction was recorded and the history still reconciles', t[0]['TxnType'] == 'ADJ' and t[0]['RunBalCents'] == 8000, t[:1])
    # transfer
    P.click('#transferBtn')
    P.wait_for_selector('#tf-to')
    P.select_option('#tf-to', '1000123457')
    P.fill('#tf-amt', '5.00')
    P.fill('#tf-memo', 'soap test memo that is longer than thirty characters')
    P.locator('#dlg button', has_text='Transfer money').click()
    check('mutations: transfer reports the new balance ($75.00)', s.toast('New balance $75.00'))
    s.settle()
    a1 = core.rest('GET', '/api/v1/accounts/' + acct)[1]['Account']
    a2 = core.rest('GET', '/api/v1/accounts/1000123457')[1]['Account']
    s.settle()
    check('mutations: both accounts moved by exactly $5.00 (one transfer, no retry)', a1['CurrBalCents'] == 7500 and a2['CurrBalCents'] == 1250000 + 500, (a1, a2))
    # delete transaction, account (non-zero balance needs force), customer
    t = core.rest('GET', '/api/v1/accounts/%s/transactions?MaxRows=100' % acct)[1]['Transactions']
    n_before = len(t)
    P.locator('#txnBody tbody tr').first.click()
    s.poll("() => document.querySelector('#txnBody tr[aria-current=\"true\"]')")
    P.locator('#inspector button', has_text='Delete transaction').click()
    s.confirm('Delete transaction')
    check('mutations: delete transaction shows a toast', s.toast('Transaction deleted'))
    s.settle()
    t = core.rest('GET', '/api/v1/accounts/%s/transactions?MaxRows=100' % acct)[1]['Transactions']
    check('mutations: the transaction is gone from the core', len(t) == n_before - 1, (n_before, len(t)))
    s.page.locator('#acctBody tbody tr').first.click()
    s.poll("n => { const e = document.querySelector('#f-AcctNum'); return e && e.value === n; }", acct)
    P.locator('#inspector button', has_text='Delete account').click()
    s.confirm('Delete account')
    check('mutations: delete account (with a balance, so Force) shows a toast', s.toast('Account deleted'))
    s.settle()
    check('mutations: the account is gone from the core', core.rest('GET', '/api/v1/accounts/' + acct)[0] == 404)
    s.settle()
    P.locator('#inspector button', has_text='Delete customer').click()
    s.confirm('Delete customer')
    check('mutations: delete customer shows a toast', s.toast('Customer deleted'))
    s.settle()
    check('mutations: the customer is gone from the core', core.rest('GET', '/api/v1/customers/' + cid)[0] == 404)
    s.pick_customer('C1003')
    # cascade: a seeded customer with accounts and history
    accts = [x['AcctNum'] for x in core.rest('GET', '/api/v1/customers/C1003/accounts')[1]['Accounts']]
    P.locator('#inspector button', has_text='Delete customer').click()
    s.confirm('Delete customer and accounts')
    check('mutations: cascade delete of a customer with accounts shows a toast', s.toast('Customer deleted'))
    s.settle()
    gone = [core.rest('GET', '/api/v1/accounts/' + n)[0] for n in accts]
    check('mutations: cascade removed the customer and every account (%s)' % accts, core.rest('GET', '/api/v1/customers/C1003')[0] == 404 and all(g == 404 for g in gone), gone)
    # reset is REST-only: it must still work from a SOAP session and show up as a REST call in the log
    P.click('#resetBtn')
    s.confirm('Reset demo data')
    check('mutations: reset (REST only) works from a SOAP session', s.toast('Demo data reset'))
    check('mutations: ...and C1003 is back', core.rest('GET', '/api/v1/customers/C1003')[0] == 200)
    check('mutations: the activity log shows the reset as a REST call', 'POST' in s.log_text() and '/admin/reset' in s.log_text())
    check('mutations: no page errors during all of this', not s.errors, s.errors)
    s.close()
    # WS-Security session: a write and the REST-only reset (which must fall back to Basic)
    w = Session(browser, core)
    w.login(ADMIN, proto='soap12', wsse=True)
    w.page.click('#newCustBtn')
    w.page.wait_for_selector('#f-FirstName')
    for k, v in dict(FirstName='Wss', LastName='Test', SSN='555-98-7654', DOB='1985-05-05').items():
        w.page.fill('#f-' + k, v)
    w.page.click('#inspector button[type=submit]')
    check('mutations: a write over SOAP 1.2 + WS-Security works', w.toast('Customer created'))
    w.page.click('#resetBtn')
    w.confirm('Reset demo data')
    check('mutations: reset from a WS-Security session works (falls back to Basic for the REST call)', w.toast('Demo data reset'))
    w.close()


def g_switch(core, browser, shots, **_):
    core.rest('POST', '/admin/reset')
    s = Session(browser, core)
    s.login(ADMIN, proto='soap11')
    P = s.page
    s.pick_customer('C1002')
    first = P.inner_text('#acctBody')
    # discard guard
    P.fill('#f-FirstName', 'Edited')
    P.select_option('#protoSel', 'rest')
    P.wait_for_selector('#dlg[open]')
    s.confirm('Keep editing')
    check('switch: "Keep editing" keeps SOAP and puts the selector back', P.input_value('#protoSel') == 'soap11')
    n0 = len(s.reqs)
    P.select_option('#protoSel', 'soap12')
    P.wait_for_selector('#dlg[open]')
    s.confirm('Discard changes')
    check('switch: SOAP 1.1 -> 1.2 reloads and says so', s.toast('SOAP 1.2'))
    s.settle()
    later = s.reqs[n0:]
    check('switch: after the switch, calls go to the 1.2 endpoint with the 1.2 content type', later and all(r['path'].startswith('/soap12/') and r['headers'].get('content-type', '').startswith('application/soap+xml') for r in later if r['path'].startswith('/soap')), [r['path'] for r in later][:3])
    s.pick_customer('C1002')
    check('switch: the data is identical after switching to 1.2', P.inner_text('#acctBody') == first)
    n1 = len(s.reqs)
    P.select_option('#protoSel', 'rest')
    check('switch: SOAP -> REST reloads and says so', s.toast('REST (JSON)'))
    s.settle()
    later = s.reqs[n1:]
    check('switch: after the switch, only REST calls are made', later and all(r['path'].startswith('/api/v1/') for r in later), [r['path'] for r in later][:3])
    check('switch: no page errors', not s.errors, s.errors)
    s.close()
    # remembered on the device: sign-in kept + protocol kept across a reload
    s = Session(browser, core)
    s.login(ADMIN, proto='soap12', remember=True)
    s.page.reload()
    ok = s.poll("() => document.querySelectorAll('#custList button.row').length > 0")
    check('switch: a kept sign-in resumes after a reload', ok)
    check('switch: ...in the same protocol', s.page.input_value('#protoSel') == 'soap12')
    s.close()
    s = Session(browser, core)
    err = s.login(ADMIN, proto='soap11', via_query=True)
    check('switch: /backend_webapp?protocol=soap11 preselects SOAP 1.1', err is None and s.page.input_value('#protoSel') == 'soap11' and len(s.soap_reqs) > 0)
    s.close()


def g_logfull(core, browser, **_):
    core.rest('POST', '/admin/reset')
    for proto in ('rest', 'soap11', 'soap12'):
        s = Session(browser, core)
        s.login(ADMIN, proto=proto)
        rows = 0
        for cid in ids_for(core):
            s.pick_customer(cid)
            for i in range(s.page.locator('#acctBody tbody tr').count()):
                s.pick_account(i)
                rows = s.page.locator('#txnBody tbody tr').count()
                if rows >= 40:
                    break
            if rows >= 40:
                break
        check('logfull: found an account with a long history to test with (%s)' % proto, rows >= 40, rows)
        # the newest entry is the GetTransactionHistory call that filled the table
        text = s.page.evaluate("() => { const d = document.querySelector('#log details.call'); return d ? Array.from(d.querySelectorAll('pre')).map(p => p.textContent).join('\\n=====\\n') : ''; }")
        resp = text.split('=====\n')[-1].replace('Response\n', '', 1)
        if proto == 'rest':
            try:
                n = len(json.loads(resp)['Transactions'])
            except ValueError:
                n = -1
            check('logfull: REST log entry holds the complete JSON reply (%d transactions, %d characters)' % (rows, len(resp)), n == rows and len(resp) > 6000, (n, rows, len(resp)))
        else:
            ver = 'env' if proto == 'soap12' else 'soapenv'
            n = resp.count('<tns:Transaction>')
            check('logfull: %s log entry holds all %d transactions and the closing envelope tag (%d characters)' % (proto, rows, len(resp)), n == rows and resp.rstrip().endswith('</%s:Envelope>' % ver) and len(resp) > 6000, (n, rows, len(resp), resp[-60:]))
        s.close()


def g_resize(core, browser, shots, **_):
    s = Session(browser, core)
    s.login(ADMIN, proto='soap11', remember=True)
    P = s.page
    P.click('#activity summary')
    h = lambda: P.evaluate("() => Math.round(document.getElementById('log').getBoundingClientRect().height)")
    ws = lambda: P.evaluate("() => Math.round(document.getElementById('appView').getBoundingClientRect().height)")
    ws0, h0 = ws(), h()
    check('resize: the panel starts at its default size (at most 220 px)', 0 < h0 <= 220, h0)

    def drag(dy):
        b = P.locator('#logGrip').bounding_box()
        x, y = b['x'] + b['width'] / 2, b['y'] + b['height'] / 2
        P.mouse.move(x, y)
        P.mouse.down()
        P.mouse.move(x, y + dy, steps=8)
        P.mouse.up()
    drag(-150)
    h1 = h()
    check('resize: dragging the bar up 150 px makes the panel 150 px taller', abs(h1 - (h0 + 150)) <= 3, (h0, h1))
    check('resize: ...and the page above gives way by the same amount', abs((ws0 - ws()) - (h1 - h0)) <= 3, (ws0, ws(), h0, h1))
    drag(-3000)
    check('resize: dragging far up stops while at least 190 px of the page stays visible', ws() >= 190 and h() > h1, (ws(), h()))
    drag(+3000)
    check('resize: dragging far down stops at the minimum (80 px)', abs(h() - 80) <= 2, h())
    P.focus('#logGrip')
    h2 = h()
    P.keyboard.press('ArrowUp')
    check('resize: the Up arrow key on the bar grows the panel by 40 px', abs(h() - (h2 + 40)) <= 2, (h2, h()))
    P.keyboard.press('ArrowDown')
    check('resize: the Down arrow key shrinks it again', abs(h() - h2) <= 2, (h2, h()))
    P.keyboard.press('ArrowUp'); P.keyboard.press('ArrowUp')
    saved = h()
    P.reload()
    s.poll("() => document.querySelectorAll('#custList button.row').length > 0")
    P.click('#activity summary')
    s.poll("() => document.getElementById('activity').classList.contains('sized')")
    check('resize: the size is remembered for the tab after a reload', abs(h() - saved) <= 2, (saved, h()))
    P.dblclick('#logGrip')
    check('resize: double-clicking the bar resets to the default size', P.evaluate("() => !document.getElementById('activity').classList.contains('sized')") and h() <= 220, h())
    P.reload()
    s.poll("() => document.querySelectorAll('#custList button.row').length > 0")
    P.click('#activity summary')
    check('resize: a reset stays reset after a reload', h() <= 220 and P.evaluate("() => !document.getElementById('activity').classList.contains('sized')"))
    if shots:
        drag(-300)
        P.screenshot(path=str(Path(shots) / 'console_activity_resized.png'))
    check('resize: no page errors', not s.errors, s.errors)
    s.close()


def g_perf(browser, shots, **_):
    core = Core(PORT_PERF, customers=500)
    try:
        s = Session(browser, core)
        t0 = time.time()
        err = s.login(ADMIN, proto='soap11')
        dt = time.time() - t0
        n = len([r for r in s.soap_reqs if 'ListCustomerAccountsRequest' in (r['body'] or '')])
        check('perf: 500 customers load over SOAP (%d ListCustomerAccounts calls, %.1f s on loopback)' % (n, dt), err is None and n == 500 and s.page.inner_text('#custCount').startswith('500'), err)
        check('perf: the activity log stayed readable (fan-out logged as one row)', s.page.locator('#log details.call').count() <= 10, s.page.locator('#log details.call').count())
        print('INFO  500-customer SOAP load: %.1f s, %d SOAP requests' % (dt, len(s.soap_reqs)))
        s.close()
    finally:
        core.stop()


# ------------------------------------------------------------------ mutants (negative controls)
MUTANTS = [
    ('requests sent in reverse element order', ("const keys = order.filter(has).concat(Object.keys(fields).filter((k) => order.indexOf(k) < 0 && has(k)));", "const keys = Object.keys(fields).filter(has).reverse();"), ['xsd']),
    ('lists no longer forced to arrays', ("    if (SOAP_LIST[name]) return ch.map(decodeEl); // a list is always an array: none, one or many items\n", ""), ['equiv']),
    ('numbers left as text', ("if (SOAP_NUM.has(name) && /^\\s*-?\\d+\\s*$/.test(t)) return Number(t);", "if (false) return Number(t);"), ['equiv', 'mutations']),
    ('WS-Security password not masked in the log', ("(maskSecrets ? '********' : xmlEsc(creds.pass))", "xmlEsc(creds.pass)"), ['wsse']),
    ('WS-Security failure not treated as "not signed in"', ("/FailedAuthentication/.test(r.code) ? 401 : raw.http", "raw.http"), ['authfail']),
    ('every login looks like an admin', ("CanAdminister: admin })", "CanAdminister: true })"), ['roles']),
    ('cascade flag dropped on customer delete', ("Cascade: flag('cascade')", "Cascade: undefined"), ['mutations']),
    ('one customer missing from the account fan-out', ("const results = await pool(ids, 6,", "const results = await pool(ids.slice(1), 6,"), ['equiv']),
    ('activity log cuts every message at 6,000 characters', ("const LOG_LIMIT = 300000;", "const LOG_LIMIT = 6000;"), ['logfull']),
    ('dragging the activity bar moves the wrong way', ("setH(startH + (startY - e.clientY), false)", "setH(startH + (e.clientY - startY), false)"), ['resize']),
    ('WS-Security header sent AND Authorization header', ("if (!creds) Object.assign(headers, authHeaders());", "Object.assign(headers, authHeaders());"), ['wsse']),
]


def run_mutants(browser, match=''):
    survivors = []
    for name, patch, groups in MUTANTS:
        if match and match not in name:
            continue
        before = len(RESULTS)
        core = Core(PORT_MUTANT, html_patch=patch)
        sess = {}
        try:
            quiet_run(groups, core, browser, None, quick=True, sessions_out=sess)
        except Exception as e:  # a defect that hangs or breaks the page is a detected defect too
            RESULTS.append(('crashed: ' + type(e).__name__ + ' ' + str(e).splitlines()[0][:80], False, ''))
        finally:
            for s in sess.values():
                s.close()
            core.stop()
        failed = [n for n, ok, _ in RESULTS[before:] if not ok]
        del RESULTS[before:]
        print('%s  mutant "%s": %s' % ('CAUGHT  ' if failed else 'SURVIVED', name, ('; '.join(f[:90] for f in failed[:2]) if failed else 'every check still passed')), flush=True)
        if not failed:
            survivors.append(name)
    return survivors


def quiet_run(groups, core, browser, shots, quick=False, sessions_out=None):
    import io, contextlib
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        run(groups, core, browser, shots, quick=quick, sessions_out=sessions_out)


def run(groups, core, browser, shots, quick=False, sessions_out=None):
    sessions = {}
    need_sessions = any(g in groups for g in ('equiv', 'xsd', 'wsse'))
    if need_sessions:
        sessions = g_equiv(core=core, browser=browser, shots=shots, quick=quick)
        if sessions_out is not None:
            sessions_out.update(sessions)
    if 'schema' in groups:
        g_schema()
    if 'xsd' in groups:
        g_xsd(sessions=sessions)
    if 'wsse' in groups:
        g_wsse(sessions=sessions, core=core)
    for g, fn in [('roles', g_roles), ('authfail', g_authfail), ('mutations', g_mutations), ('errors', g_errors), ('switch', g_switch), ('logfull', g_logfull), ('resize', g_resize)]:
        if g in groups:
            fn(core=core, browser=browser, shots=shots)
    if not sessions_out and sessions:
        for s in sessions.values():
            s.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--only', default='')
    ap.add_argument('--mutants', action='store_true')
    ap.add_argument('--match', default='', help='with --mutants: only mutants whose name contains this text')
    ap.add_argument('--shots', default='')
    a = ap.parse_args()
    allg = ['schema', 'equiv', 'xsd', 'wsse', 'roles', 'authfail', 'errors', 'mutations', 'switch', 'logfull', 'resize', 'perf']
    groups = [g for g in a.only.split(',') if g] or allg
    if a.shots:
        Path(a.shots).mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        try:
            if a.mutants:
                surv = run_mutants(browser, a.match)
                print('\n%d mutants, %d survived%s' % (len(MUTANTS), len(surv), (': ' + ', '.join(surv)) if surv else ''))
                return 1 if surv else 0
            core = Core(PORT_SUITE)
            try:
                keep = {}
                run([g for g in groups if g != 'perf'], core, browser, a.shots or None, sessions_out=keep)
                for s in keep.values():
                    s.close()
            finally:
                core.stop()
            if 'perf' in groups:
                g_perf(browser=browser, shots=a.shots or None)
        finally:
            browser.close()
    bad = [r for r in RESULTS if not r[1]]
    print('\n%d checks, %d passed, %d failed' % (len(RESULTS), len(RESULTS) - len(bad), len(bad)))
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
