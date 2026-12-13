#!/usr/bin/env python3
"""
Browser test for the "Refresh dates" button and the "Dates as of" text in backend_webapp (headless Chromium, Playwright).
    python3 webapp_refresh_test.py            (E2E_SHOTS=dir saves screenshots)
Starts its own server on port 8170 with a data file dated 2026-12-08 so the data is "old" whatever today's date is
(it needs today to be after 2026-12-08, otherwise it reports the date-dependent checks as skipped). Ignores your .env.
"""
import json, os, shutil, socket, subprocess, sys, tempfile, time, urllib.request, base64, datetime

PORT = 8170
HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get('E2E_SHOTS')
passes = failures = 0

def check(name, cond, extra=None):
    global passes, failures
    if cond: passes += 1; print('PASS ' + name)
    else: failures += 1; print('FAIL ' + name + ('  -> ' + str(extra) if extra is not None else ''))

def free(port):
    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try: s.bind(('127.0.0.1', port)); return True
    except OSError: return False
    finally: s.close()

def api(method, path, user='demo_admin', pw='Admin-Demo-2026', body=None):
    req = urllib.request.Request('http://127.0.0.1:%d%s' % (PORT, path), method=method, data=(json.dumps(body).encode() if body is not None else None))
    req.add_header('Authorization', 'Basic ' + base64.b64encode((user + ':' + pw).encode()).decode())
    if body is not None: req.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read() or b'{}')
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b'{}')

if not free(PORT): print('FAIL port %d is already in use (stale test server?)' % PORT); sys.exit(1)
tmp = tempfile.mkdtemp(prefix='corewebapp-')
datafile = os.path.join(tmp, 'state.json')
env = dict(os.environ, CORE_ENV_FILE='none', CORE_SEED_CUSTOMERS='5', CORE_DATA_FILE=datafile, CORE_SEED_ASOF='fixed')
srv = subprocess.Popen(['node', os.path.join(HERE, 'server.js'), str(PORT)], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
try:
    for _ in range(60):
        try: urllib.request.urlopen('http://127.0.0.1:%d/health' % PORT); break
        except Exception: time.sleep(0.1)
    today = datetime.date.today().strftime('%Y%m%d')
    behind = (datetime.date.today() - datetime.date(2026, 12, 8)).days
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        def shot(page, name):
            if SHOTS: os.makedirs(SHOTS, exist_ok=True); page.screenshot(path=os.path.join(SHOTS, name + '.png'))
        def login(page, user, pw_):
            page.goto('http://127.0.0.1:%d/backend_webapp' % PORT)
            page.fill('#loginUser', user); page.fill('#loginPass', pw_); page.click('#loginBtn')
            page.wait_for_selector('#appView:not([hidden])')
        def poll(fn, tries=60):
            for _ in range(tries):
                if fn(): return True
                time.sleep(0.1)
            return False

        # ---- a teller must not see the admin controls
        ctx = browser.new_context(viewport={'width': 1280, 'height': 800}); page = ctx.new_page()
        csp = []; page.on('console', lambda m: csp.append(m.text) if 'Content Security Policy' in m.text else None)
        login(page, 'fusion_svc', 'Fusion-Demo-2026')
        check('teller: no Refresh dates button and no "Dates as of" text', page.is_hidden('#refreshBtn') and page.is_hidden('#asOf'))
        ctx.close()

        # ---- the admin
        ctx = browser.new_context(viewport={'width': 1280, 'height': 800}); page = ctx.new_page()
        page.on('console', lambda m: csp.append(m.text) if 'Content Security Policy' in m.text else None)
        login(page, 'demo_admin', 'Admin-Demo-2026')
        check('admin: the Refresh dates button is visible', page.is_visible('#refreshBtn'))
        check('admin: the as-of text appears', poll(lambda: page.is_visible('#asOf')), page.inner_text('#asOf') if page.is_visible('#asOf') else None)
        txt = page.inner_text('#asOf')
        if behind > 0:
            check('the text shows the as-of date and the age in days', 'Dates as of 2026-12-08' in txt and ('(%d day%s old)' % (behind, '' if behind == 1 else 's')) in txt, txt)
            check('the button is highlighted when dates are old', 'primary' in (page.get_attribute('#refreshBtn', 'class') or ''))
            shot(page, 'refresh_1_old')
            # cancel first: nothing changes
            page.click('#refreshBtn'); page.wait_for_selector('#dlg[open]', timeout=3000)
            dlg = page.inner_text('#dlg')
            check('the dialog says how many days will move and that balances and edits stay', ('%d day' % behind) in dlg and 'not changed' in dlg, dlg)
            shot(page, 'refresh_2_dialog')
            page.click('#dlg button:has-text("Cancel")')
            time.sleep(0.4)
            st, d = api('GET', '/admin/status')
            check('Cancel changes nothing', st == 200 and d['asOf'] == '20261208', d)
            # confirm
            page.click('#refreshBtn'); page.wait_for_selector('#dlg[open]', timeout=3000)
            page.click('#dlg .btn.primary')
            check('a success toast appears', poll(lambda: 'Dates refreshed: moved %d' % behind in page.inner_text('#toasts')), page.inner_text('#toasts'))
            check('the as-of text now says current', poll(lambda: 'Dates as of %s-%s-%s (current)' % (today[:4], today[4:6], today[6:]) in page.inner_text('#asOf')), page.inner_text('#asOf'))
            check('the button is no longer highlighted', 'primary' not in (page.get_attribute('#refreshBtn', 'class') or ''))
            shot(page, 'refresh_3_done')
            st, d = api('GET', '/admin/status')
            check('the server agrees (asOf = today, 0 days behind)', d['asOf'] == today and d['daysBehind'] == 0, d)
            # second press: friendly no-op, no dialog
            page.click('#refreshBtn')
            check('pressing it again only says the dates are already current', poll(lambda: 'already current' in page.inner_text('#toasts')), page.inner_text('#toasts'))
        else:
            check('SKIPPED date-dependent checks: today is not after 2026-12-08', True)
        # ---- the page's SOAP mode: the admin calls must still work (they stay REST there)
        if behind > 0:
            st, d = api('POST', '/admin/reset')                      # back to the 2026-12-08 data
            for proto in ('soap11', 'soap12'):
                ctx2 = browser.new_context(viewport={'width': 1280, 'height': 800}); p2 = ctx2.new_page()
                p2.on('console', lambda m: csp.append(m.text) if 'Content Security Policy' in m.text else None)
                p2.goto('http://127.0.0.1:%d/backend_webapp?protocol=%s' % (PORT, proto))
                p2.fill('#loginUser', 'demo_admin'); p2.fill('#loginPass', 'Admin-Demo-2026'); p2.click('#loginBtn')
                p2.wait_for_selector('#appView:not([hidden])')
                check('%s mode: the as-of text appears' % proto, poll(lambda: p2.is_visible('#asOf') and 'days old' in p2.inner_text('#asOf')), p2.inner_text('#asOf'))
                p2.click('#refreshBtn'); p2.wait_for_selector('#dlg[open]', timeout=3000); p2.click('#dlg .btn.primary')
                check('%s mode: Refresh dates works' % proto, poll(lambda: 'Dates refreshed: moved %d' % behind in p2.inner_text('#toasts')) and api('GET', '/admin/status')[1]['daysBehind'] == 0, p2.inner_text('#toasts'))
                shot(p2, 'refresh_5_' + proto)
                ctx2.close()
                api('POST', '/admin/reset')
        check('no Content-Security-Policy violations', not csp, csp[:2])
        # phone width: the new controls must not break the layout
        page.set_viewport_size({'width': 390, 'height': 800}); time.sleep(0.3)
        shot(page, 'refresh_4_phone')
        overflow = page.evaluate('document.documentElement.scrollWidth > document.documentElement.clientWidth + 1')
        check('at phone width the page does not scroll sideways', not overflow)
        ctx.close(); browser.close()
finally:
    srv.terminate()
    try: srv.wait(timeout=3)
    except Exception: srv.kill()
    shutil.rmtree(tmp, ignore_errors=True)
print('\n%d passed, %d failed' % (passes, failures))
sys.exit(1 if failures else 0)
