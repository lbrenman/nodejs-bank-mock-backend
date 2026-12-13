#!/usr/bin/env python3
"""
Browser test for the "Keep alive" toggle in backend_webapp (headless Chromium, Playwright's fake clock).
    python3 webapp_keepalive_test.py            (E2E_SHOTS=dir saves screenshots)
Starts its own server on port 8171 and counts the GET /health requests that really reach it (from the server's request log),
while a fake browser clock fast-forwards minutes. Ignores your .env. Does not test Firefox or Safari, or a real sleeping host.
"""
import os, re, shutil, socket, subprocess, sys, tempfile, time, urllib.request

PORT = 8171
HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get('E2E_SHOTS')
passes = failures = 0

def check(name, cond, extra=None):
    global passes, failures
    if cond: passes += 1; print('PASS ' + name)
    else: failures += 1; print('FAIL ' + name + ('  -> ' + str(extra) if extra is not None else ''))

def free(port):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try: s.bind(('127.0.0.1', port)); return True
    except OSError: return False
    finally: s.close()

if not free(PORT): print('FAIL port %d is already in use (stale test server?)' % PORT); sys.exit(1)
tmp = tempfile.mkdtemp(prefix='corekeep-')
logpath = os.path.join(tmp, 'server.log')
logf = open(logpath, 'w')
env = dict(os.environ, CORE_ENV_FILE='none', CORE_SEED_CUSTOMERS='5')
srv = subprocess.Popen(['node', os.path.join(HERE, 'server.js'), str(PORT)], env=env, stdout=logf, stderr=subprocess.STDOUT)

def hits():
    logf.flush()
    return len(re.findall(r'GET /health -> 200', open(logpath).read()))

try:
    for _ in range(60):
        try: urllib.request.urlopen('http://127.0.0.1:%d/health' % PORT); break
        except Exception: time.sleep(0.1)
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        csp = []
        def shot(page, name):
            if SHOTS: os.makedirs(SHOTS, exist_ok=True); page.screenshot(path=os.path.join(SHOTS, name + '.png'))
        def poll(fn, tries=40):
            for _ in range(tries):
                if fn(): return True
                time.sleep(0.1)
            return False
        def expect_hits(n, what):
            ok = poll(lambda: hits() == n)
            time.sleep(0.3)                                 # nothing extra may arrive
            check(what, ok and hits() == n, 'expected %d, server saw %d' % (n, hits()))
        def new_page(user, pw_):
            ctx = browser.new_context(viewport={'width': 1280, 'height': 800}); page = ctx.new_page()
            page.on('console', lambda m: csp.append(m.text) if 'Content Security Policy' in m.text else None)
            page.clock.install()
            page.goto('http://127.0.0.1:%d/backend_webapp' % PORT)
            page.fill('#loginUser', user); page.fill('#loginPass', pw_); page.click('#loginBtn')
            page.wait_for_selector('#appView:not([hidden])')
            return ctx, page
        def ncalls():
            m = re.search(r'(\d+) calls? made', page_ref[0].inner_text('#activity'))
            return int(m.group(1)) if m else -1
        page_ref = [None]
        MIN = 60 * 1000

        # ------------------------------------------------------------ a teller (not only admins) can use it
        ctx, page = new_page('fusion_svc', 'Fusion-Demo-2026')
        check('teller: the Keep alive toggle is visible and off by default', page.is_visible('#keepSel') and not page.is_checked('#keepSel') and page.is_hidden('#keepEvery') and page.is_hidden('#keepInfo'))
        base = hits()
        page.clock.run_for(20 * MIN); time.sleep(0.3)
        expect_hits(base, 'off: no health requests are sent, however long the page stays open')
        ctx.close()

        # ------------------------------------------------------------ the admin
        ctx, page = new_page('demo_admin', 'Admin-Demo-2026')
        page_ref[0] = page
        time.sleep(0.8)                                  # let the page finish loading its data
        base = hits()
        calls_before = ncalls()
        page.check('#keepSel')
        check('on: the interval selector and status text appear', page.is_visible('#keepEvery') and page.is_visible('#keepInfo'))
        check('on: the default interval is 5 minutes', page.input_value('#keepEvery') == '300')
        expect_hits(base + 1, 'on: one health request is sent immediately')
        check('the status text shows the time of the last ping', poll(lambda: re.search(r'Last ping \d', page.inner_text('#keepInfo'))), page.inner_text('#keepInfo'))
        shot(page, 'keep_1_on')
        page.clock.run_for(4 * MIN); time.sleep(0.3)
        expect_hits(base + 1, 'after 4 minutes (interval 5): still no new request')
        page.clock.run_for(1 * MIN)
        expect_hits(base + 2, 'after 5 minutes: one more')
        page.clock.run_for(10 * MIN)
        poll(lambda: hits() >= base + 4)
        check('after 15 minutes in total: the timer has fired 3 times (plus the first, immediate one)', hits() == base + 4, hits() - base)

        page.select_option('#keepEvery', '60')
        expect_hits(base + 5, 'changing the interval pings at once and restarts the timer')
        page.clock.run_for(3 * MIN)
        poll(lambda: hits() >= base + 8); time.sleep(0.3)
        check('interval 1 minute: one request per minute', hits() == base + 8, hits() - base)
        check('pings are not counted in the API activity log (%d calls before, %d now)' % (calls_before, ncalls()), calls_before > 0 and ncalls() == calls_before)

        # a failing ping: shown in red, the page keeps working, recovery is picked up
        page.route('**/health', lambda r: r.abort())
        page.clock.run_for(1 * MIN)
        check('a failed ping is shown as a failure', poll(lambda: 'Ping failed' in page.inner_text('#keepInfo')) and 'bad' in (page.get_attribute('#keepInfo', 'class') or ''), page.inner_text('#keepInfo'))
        shot(page, 'keep_2_failed')
        check('the toggle stays on after a failure and the page still works', page.is_checked('#keepSel') and page.is_enabled('#reloadBtn'))
        page.unroute('**/health')
        page.clock.run_for(1 * MIN)
        check('the next ping recovers', poll(lambda: 'Last ping' in page.inner_text('#keepInfo')) and 'bad' not in (page.get_attribute('#keepInfo', 'class') or ''), page.inner_text('#keepInfo'))

        # off stops it
        page.uncheck('#keepSel')
        check('off: selector and status text are hidden again', page.is_hidden('#keepEvery') and page.is_hidden('#keepInfo'))
        n = hits()
        page.clock.run_for(10 * MIN); time.sleep(0.4)
        expect_hits(n, 'off: no more requests after switching it off')

        # remembered across a reload (within the tab), starts again at once
        page.check('#keepSel'); page.select_option('#keepEvery', '600'); time.sleep(0.6)   # both send a ping; let them arrive
        n = hits()
        page.reload()
        if poll(lambda: page.is_visible('#loginUser'), 15):
            page.fill('#loginUser', 'demo_admin'); page.fill('#loginPass', 'Admin-Demo-2026'); page.click('#loginBtn')
        page.wait_for_selector('#appView:not([hidden])')
        check('after a reload the toggle and the interval are remembered', poll(lambda: page.is_checked('#keepSel')) and page.input_value('#keepEvery') == '600')
        poll(lambda: hits() > n)
        check('after a reload it pings again at once', hits() == n + 1, hits() - n)

        # sign out ends it
        page.click('#signOutBtn')
        page.wait_for_selector('#loginView:not([hidden])')
        n = hits()
        page.clock.run_for(30 * MIN); time.sleep(0.4)
        expect_hits(n, 'sign out: no more requests')
        page.fill('#loginUser', 'demo_admin'); page.fill('#loginPass', 'Admin-Demo-2026'); page.click('#loginBtn')
        page.wait_for_selector('#appView:not([hidden])')
        check('after signing in again the toggle is off', not page.is_checked('#keepSel'))
        check('no Content-Security-Policy violations', not csp, csp[:2])

        # phone width
        page.check('#keepSel')
        page.set_viewport_size({'width': 390, 'height': 800}); time.sleep(0.3)
        shot(page, 'keep_3_phone')
        check('at phone width the page does not scroll sideways', not page.evaluate('document.documentElement.scrollWidth > document.documentElement.clientWidth + 1'))
        ctx.close(); browser.close()
finally:
    srv.terminate()
    try: srv.wait(timeout=3)
    except Exception: srv.kill()
    logf.close()
    shutil.rmtree(tmp, ignore_errors=True)
print('\n%d passed, %d failed' % (passes, failures))
sys.exit(1 if failures else 0)
