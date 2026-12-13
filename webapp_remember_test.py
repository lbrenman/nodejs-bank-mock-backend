#!/usr/bin/env python3
"""
Test that backend_webapp keeps you signed in (headless Chromium, Playwright).
    python3 webapp_remember_test.py
Starts its own server on port 8174 (admin API key 'demo-admin-key-0123456789') and ignores your .env. What it checks:
  * "Keep me signed in on this device" is ticked by default and says what it does
  * the sign-in is stored in localStorage (not sessionStorage), so it survives a reload, a new tab, closing the
    tab and a browser restart (simulated by saving and restoring the browser's storage into a new browser context)
  * the REST/SOAP choice is remembered the same way
  * unticking it stores nothing; Sign out forgets it, here and in other tabs
  * a saved sign-in the server rejects is dropped with an explanation; one that could not be tried because the
    server was unreachable is kept
  * API keys work the same way; a sign-in saved by the older version (sessionStorage) is still honoured; a phone works
Not tested: Safari or Firefox, a real browser restart, private-browsing modes that block storage.
"""
import os, shutil, socket, subprocess, sys, tempfile, time, urllib.request

PORT = 8174
HERE = os.path.dirname(os.path.abspath(__file__))
URL = 'http://127.0.0.1:%d/backend_webapp' % PORT
ADMIN, READER = ('demo_admin', 'Admin-Demo-2026'), ('readonly_svc', 'Readonly-Demo-2026')
KEY = 'demo-admin-key-0123456789'
passes = failures = 0

def check(name, cond, extra=None):
    global passes, failures
    if cond: passes += 1; print('PASS ' + name)
    else: failures += 1; print('FAIL ' + name + ('  -> ' + str(extra)[:300] if extra is not None else ''))

def free(port):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try: s.bind(('127.0.0.1', port)); return True
    except OSError: return False
    finally: s.close()

if not free(PORT): print('FAIL port %d is already in use (stale test server?)' % PORT); sys.exit(1)
tmp = tempfile.mkdtemp(prefix='coreremember-')
logf = open(os.path.join(tmp, 'server.log'), 'w')
env = dict(os.environ, CORE_ENV_FILE='none', CORE_SEED_CUSTOMERS='5', CORE_ADMIN_APIKEY=KEY)
srv = subprocess.Popen(['node', os.path.join(HERE, 'server.js'), str(PORT)], env=env, stdout=logf, stderr=subprocess.STDOUT)
try:
    for _ in range(60):
        try: urllib.request.urlopen('http://127.0.0.1:%d/health' % PORT); break
        except Exception: time.sleep(0.1)
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        problems = []
        def ctx_new(storage_state=None, phone=False):
            kw = {'viewport': {'width': 1280, 'height': 800}}
            if phone: kw = dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
            if storage_state: kw['storage_state'] = storage_state
            c = browser.new_context(**kw); return c
        def page_new(ctx):
            p = ctx.new_page()
            p.on('pageerror', lambda e: problems.append('pageerror: ' + str(e)))
            p.on('console', lambda m: problems.append(m.text) if 'Content Security Policy' in m.text else None)
            return p
        def settle(): time.sleep(0.5)
        def signed_in(p, who=None, timeout=8000):
            try: p.wait_for_selector('#appView:not([hidden])', timeout=timeout)
            except Exception: return False
            return who is None or who in p.inner_text('#who')
        def on_login(p):
            try: p.wait_for_selector('#loginView:not([hidden])', timeout=8000); return True
            except Exception: return False
        def login(p, cred=ADMIN, key=None, untick=False, proto=None):
            p.goto(URL); p.wait_for_selector('#loginView:not([hidden])')
            if proto: p.select_option('#loginProto', proto)
            if key: p.click('#toggleKey'); p.fill('#loginKey', key)
            else: p.fill('#loginUser', cred[0]); p.fill('#loginPass', cred[1])
            if untick: p.uncheck('#remember')
            p.click('#loginBtn'); p.wait_for_selector('#appView:not([hidden])'); settle()
        ls = lambda p, k='coreLedgerAuth': p.evaluate("k => localStorage.getItem(k)", k)
        ss = lambda p, k='coreLedgerAuth': p.evaluate("k => sessionStorage.getItem(k)", k)

        # ---------------------------------------------------------------- the box and its wording
        ctx = ctx_new(); p = page_new(ctx); p.goto(URL); p.wait_for_selector('#loginView:not([hidden])')
        check('the Keep me signed in box is ticked by default', p.is_checked('#remember'))
        check('its label says "on this device" (no longer "for this browser tab")', 'on this device' in p.inner_text('label:has(#remember)') and 'tab' not in p.inner_text('label:has(#remember)'))
        t = p.inner_text('#rememberHelp')
        check('and says in plain words what it does: plain text, until you sign out, untick on a shared computer', 'plain text' in t and 'until you sign out' in t and 'shared computer' in t, t)
        ctx.close()

        # ---------------------------------------------------------------- default sign-in is remembered
        ctx = ctx_new(); p = page_new(ctx); login(p)
        saved = ls(p)
        check('signing in with the default settings stores the sign-in in localStorage', saved is not None and '"header":"Authorization"' in saved and 'Basic ' in saved, saved)
        check('and not in sessionStorage (which a closed tab would lose)', ss(p) is None)
        p.reload(); check('a reload keeps you signed in', signed_in(p, 'demo_admin'))
        p2 = page_new(ctx); p2.goto(URL)
        check('a new tab opens already signed in (sessionStorage would not have been shared)', signed_in(p2, 'demo_admin'))
        p2.close(); p.close()
        p3 = page_new(ctx); p3.goto(URL)
        check('closing every tab and opening the page again: still signed in', signed_in(p3, 'demo_admin'))
        # a browser restart keeps localStorage and drops sessionStorage: save the storage, throw the browser context away, start a new one
        state = ctx.storage_state(); ctx.close()
        ctx2 = ctx_new(storage_state=state); p4 = page_new(ctx2); p4.goto(URL)
        check('after a browser restart (storage restored into a fresh browser): still signed in', signed_in(p4, 'demo_admin'))
        check('and the data loaded, not just the shell', p4.locator('#custList .row').count() >= 3)
        # the sign-in is for demo_admin, so editing is available
        check('with the same rights as before (admin: Reset and Refresh buttons exist)', p4.locator('#resetBtn').count() == 1 and not p4.is_hidden('#appView'))
        ctx2.close()

        # ---------------------------------------------------------------- protocol is remembered
        ctx = ctx_new(); p = page_new(ctx); login(p, proto='soap12')
        check('SOAP 1.2 is chosen and the data loads over SOAP', p.input_value('#protoSel') == 'soap12' and p.locator('#custList .row').count() >= 3)
        check('the protocol choice is kept in localStorage', ls(p, 'coreLedgerProto') is not None and '"soap12"' in ls(p, 'coreLedgerProto'), ls(p, 'coreLedgerProto'))
        p2 = page_new(ctx); p2.goto(URL); signed_in(p2); settle()
        check('a new tab comes up in SOAP 1.2 too', p2.input_value('#protoSel') == 'soap12' and p2.locator('#custList .row').count() >= 3)
        ctx.close()

        # ---------------------------------------------------------------- unticked: nothing is kept
        ctx = ctx_new(); p = page_new(ctx); login(p, untick=True)
        check('unticked: nothing is stored in either storage', ls(p) is None and ss(p) is None, (ls(p), ss(p)))
        p.reload(); check('unticked: a reload goes back to the sign-in page', on_login(p))
        ctx.close()
        ctx = ctx_new(); p = page_new(ctx); login(p)
        p.click('#signOutBtn'); on_login(p)
        check('Sign out removes the saved sign-in', ls(p) is None and ss(p) is None)
        p2 = page_new(ctx); p2.goto(URL)
        check('and a new tab afterwards asks for a sign-in', on_login(p2))
        check('the protocol choice is not a credential: it stays after sign-out', ls(p, 'coreLedgerProto') is not None)
        ctx.close()

        # ---------------------------------------------------------------- signing out in one tab signs out the others
        ctx = ctx_new(); a = page_new(ctx); login(a); b = page_new(ctx); b.goto(URL); signed_in(b)
        a.click('#signOutBtn'); on_login(a); time.sleep(0.6)
        check('signing out in one tab signs out the other open tab', on_login(b) and 'another tab' in b.inner_text('#loginError'), b.inner_text('#loginError'))
        ctx.close()
        ctx = ctx_new(); a = page_new(ctx); login(a); b = page_new(ctx); b.goto(URL); signed_in(b)
        b.click('#custList .row >> nth=0'); b.click('#f-FirstName') if b.locator('#f-FirstName').count() else None
        b.fill('#f-FirstName', 'Unsaved'); b.dispatch_event('#f-FirstName', 'input')
        a.click('#signOutBtn'); on_login(a); time.sleep(0.6)
        check('but a tab with unsaved edits is not signed out under your hands', b.is_visible('#appView') and b.input_value('#f-FirstName') == 'Unsaved')
        ctx.close()

        # ---------------------------------------------------------------- bad or unreachable at restore time
        ctx = ctx_new(); p = page_new(ctx)
        import base64
        bad = {'header': 'Authorization', 'value': 'Basic ' + base64.b64encode(b'demo_admin:wrong-now').decode()}
        p.goto(URL); p.evaluate("v => localStorage.setItem('coreLedgerAuth', JSON.stringify(v))", bad); p.reload()
        check('a saved sign-in the server rejects: back to the sign-in page with an explanation', on_login(p) and 'saved sign-in was not accepted' in p.inner_text('#loginError'), p.inner_text('#loginError'))
        check('and the rejected sign-in is deleted', ls(p) is None)
        ctx.close()
        ctx = ctx_new(); p = page_new(ctx); login(p)
        p.route('**/api/v1/me', lambda r: r.abort()); p.reload()
        check('server unreachable while restoring: the sign-in page explains, and says the sign-in is kept', on_login(p) and 'Cannot reach the server' in p.inner_text('#loginError') and 'kept' in p.inner_text('#loginError'), p.inner_text('#loginError'))
        check('and the saved sign-in is still there (a blip must not log you out for good)', ls(p) is not None)
        p.unroute('**/api/v1/me'); p.reload()
        check('then a reload once the server answers signs you straight in', signed_in(p, 'demo_admin'))
        ctx.close()

        # ---------------------------------------------------------------- API keys, older saved sign-ins, other roles, phones
        ctx = ctx_new(); p = page_new(ctx); login(p, key=KEY)
        check('an API-key sign-in is remembered the same way', '"header":"X-API-Key"' in (ls(p) or ''), ls(p))
        p2 = page_new(ctx); p2.goto(URL)
        check('and a new tab is signed in as the key owner', signed_in(p2, 'demo_admin'))
        ctx.close()
        ctx = ctx_new(); p = page_new(ctx); p.goto(URL); p.wait_for_selector('#loginView:not([hidden])')
        old = {'header': 'Authorization', 'value': 'Basic ' + base64.b64encode(b'readonly_svc:Readonly-Demo-2026').decode()}
        p.evaluate("v => sessionStorage.setItem('coreLedgerAuth', JSON.stringify(v))", old); p.reload()
        check('a sign-in saved by the older version (sessionStorage) is still honoured once', signed_in(p, 'readonly_svc'))
        ctx.close()
        ctx = ctx_new(); p = page_new(ctx); login(p, cred=READER)
        p2 = page_new(ctx); p2.goto(URL)
        check('a read-only role is remembered as read-only (no Reset button)', signed_in(p2, 'readonly_svc') and p2.is_hidden('#resetBtn'))
        ctx.close()
        ctx = ctx_new(phone=True); p = page_new(ctx)
        p.goto(URL); p.wait_for_selector('#loginView:not([hidden])'); p.fill('#loginUser', ADMIN[0]); p.fill('#loginPass', ADMIN[1]); p.tap('#loginBtn'); p.wait_for_selector('#appView:not([hidden])'); settle()
        p2 = page_new(ctx); p2.goto(URL)
        check('on a phone: a new tab opens on the customer list, already signed in', signed_in(p2, 'demo_admin') and p2.is_visible('#custList') and not p2.is_visible('#mbar'))
        ctx.close()

        check('no script errors or Content-Security-Policy violations', not problems, problems[:3])
        browser.close()
finally:
    srv.terminate()
    try: srv.wait(timeout=3)
    except Exception: srv.kill()
    logf.close()
    shutil.rmtree(tmp, ignore_errors=True)
print('\n%d passed, %d failed' % (passes, failures))
sys.exit(1 if failures else 0)
