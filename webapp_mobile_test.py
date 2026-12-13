#!/usr/bin/env python3
"""
Phone test for backend_webapp (headless Chromium, touch and phone emulation, Playwright).
    python3 webapp_mobile_test.py            (E2E_SHOTS=dir saves screenshots)
Starts its own server on port 8172 (30 customers) and ignores your .env. What it checks:
  * every screen at 390x844, 360x740 and 320x640: no sideways scrolling, 40px+ tap targets, 16px+ text in fields
    (anything smaller makes iOS Safari zoom the page when a field is tapped)
  * one screen at a time (list, customer, edit), the back bar, the discard-changes guard, save, cancel, delete
  * the menu, sticky Save and activity bars, cards instead of tables, SOAP mode on a phone
  * a phone held sideways, and that a desktop-sized window still shows all three panes unchanged
Not tested: Safari or Firefox, real touch hardware, the on-screen keyboard.
"""
import os, re, shutil, socket, subprocess, sys, tempfile, time, urllib.request

PORT = 8172
HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get('E2E_SHOTS')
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

AUDIT = r"""
(min) => {
  const vw = document.documentElement.clientWidth;
  const vis = (el) => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !el.closest('[hidden]'); };
  const name = (el) => { const t = (el.innerText || el.value || el.getAttribute('aria-label') || el.id || '').trim().replace(/\s+/g, ' ').slice(0, 24); return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (t ? ' "' + t + '"' : ''); };
  const out = { sideways: document.documentElement.scrollWidth - vw, small: [], smallText: [] };
  const tap = 'button, select, input:not([type=hidden]), textarea, summary, tbody tr[tabindex]';
  for (const el of document.querySelectorAll(tap)) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    if (el.type === 'checkbox') { const lab = el.closest('label'); const lr = (lab || el).getBoundingClientRect(); if (lr.height < min) out.small.push(name(el) + ' ' + Math.round(lr.height)); continue; }
    if (r.height < min) out.small.push(name(el) + ' h=' + Math.round(r.height));
    if (r.width < min && el.tagName !== 'SUMMARY') out.small.push(name(el) + ' w=' + Math.round(r.width));
  }
  for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]), select, textarea')) {
    if (vis(el) && parseFloat(getComputedStyle(el).fontSize) < 16) out.smallText.push(name(el) + ' ' + getComputedStyle(el).fontSize);
  }
  return out;
}
"""

if not free(PORT): print('FAIL port %d is already in use (stale test server?)' % PORT); sys.exit(1)
tmp = tempfile.mkdtemp(prefix='coremobile-')
logf = open(os.path.join(tmp, 'server.log'), 'w')
env = dict(os.environ, CORE_ENV_FILE='none', CORE_SEED_CUSTOMERS='30')
srv = subprocess.Popen(['node', os.path.join(HERE, 'server.js'), str(PORT)], env=env, stdout=logf, stderr=subprocess.STDOUT)
URL = 'http://127.0.0.1:%d/backend_webapp' % PORT

try:
    for _ in range(60):
        try: urllib.request.urlopen('http://127.0.0.1:%d/health' % PORT); break
        except Exception: time.sleep(0.1)
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        problems = []
        def phone(w=390, h=844, **kw):
            ctx = browser.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2, is_mobile=True, has_touch=True, **kw)
            page = ctx.new_page()
            page.on('pageerror', lambda e: problems.append('pageerror: ' + str(e)))
            page.on('console', lambda m: problems.append(m.text) if m.type == 'error' or 'Content Security Policy' in m.text else None)
            return ctx, page
        def shot(page, name):
            if SHOTS: os.makedirs(SHOTS, exist_ok=True); page.screenshot(path=os.path.join(SHOTS, name + '.png'))
        def settle(page, ms=450): time.sleep(ms / 1000)
        def login(page, user='demo_admin', pw_='Admin-Demo-2026', touch=True):
            page.goto(URL); page.fill('#loginUser', user); page.fill('#loginPass', pw_); (page.tap if touch else page.click)('#loginBtn')
            page.wait_for_selector('#appView:not([hidden])'); settle(page, 700)
        def vis(page, sel): return page.is_visible(sel)
        def audit(page, label):
            a = page.evaluate(AUDIT, 40)
            check('%s: no sideways scrolling' % label, a['sideways'] <= 1, a['sideways'])
            check('%s: every tap target is at least 40px' % label, not a['small'], a['small'][:6])
            check('%s: text in fields is 16px or larger (no iOS zoom)' % label, not a['smallText'], a['smallText'][:6])

        # ======================================================================== every screen, three phone sizes
        for (w, h) in ((390, 844), (360, 740), (320, 640)):
            tag = '%dx%d' % (w, h)
            ctx, page = phone(w, h)
            page.goto(URL); settle(page)
            audit(page, tag + ' sign-in')
            if w == 390: shot(page, 'm_login')
            page.fill('#loginUser', 'demo_admin'); page.fill('#loginPass', 'Admin-Demo-2026'); page.tap('#loginBtn')
            page.wait_for_selector('#appView:not([hidden])'); settle(page, 700)
            audit(page, tag + ' customer list')
            if w == 390: shot(page, 'm_list')
            page.tap('#menuBtn'); settle(page, 250)
            audit(page, tag + ' menu open')
            if w == 390: shot(page, 'm_menu')
            page.tap('#menuBtn')
            page.tap('#custList .row >> nth=1'); page.wait_for_selector('#mbar:not([hidden])'); settle(page)
            audit(page, tag + ' customer screen')
            if w == 390: shot(page, 'm_detail')
            page.tap('#mEdit'); settle(page)
            audit(page, tag + ' edit screen')
            if w == 390: shot(page, 'm_edit')
            page.tap('#mBack'); settle(page)
            page.tap('#transferBtn'); page.wait_for_selector('#dlg[open]'); settle(page, 250)
            audit(page, tag + ' dialog')
            page.keyboard.press('Escape'); settle(page, 250)
            page.tap('#activitySummary'); settle(page, 300)
            audit(page, tag + ' activity panel open')
            ctx.close()

        # ======================================================================== navigation, one screen at a time
        ctx, page = phone(); login(page)
        check('list screen: only the customer list is shown', vis(page, '#custList') and not vis(page, '#acctBody') and not vis(page, '#inspector') and not vis(page, '#mbar'))
        page.tap('#custList .row >> nth=1'); page.wait_for_selector('#mbar:not([hidden])'); settle(page)
        check('tapping a customer opens their screen: accounts shown, the list is not', vis(page, '#acctBody') and not vis(page, '#custList') and not vis(page, '#inspector'))
        check('the bar shows the customer name and the way back', page.inner_text('#mTitle') == 'James Whitfield' and 'Customers' in page.inner_text('#mBack'), page.inner_text('#mTitle'))
        first = page.query_selector('#txnBody tbody tr').bounding_box()
        d_box = page.query_selector('#txnBody tbody tr td:nth-child(2)').bounding_box(); a_box = page.query_selector('#txnBody tbody tr td:nth-child(3)').bounding_box()
        check('a transaction is a card: description and amount sit on one line, amount on the right', abs(d_box['y'] - a_box['y']) < 6 and a_box['x'] > d_box['x'] + 60, (d_box, a_box))
        th = page.query_selector('#acctBody thead').bounding_box()
        check('account cards do not show the Opened column, and the table header row is hidden from sight (but kept for screen readers)', not page.is_visible('#acctBody td.col-opened') and th['width'] <= 2 and th['height'] <= 2, th)
        check('the sticky API activity bar is reachable without scrolling to the bottom', page.evaluate("(() => { const r = document.querySelector('#activitySummary').getBoundingClientRect(); return r.bottom <= window.innerHeight + 1 && r.top > window.innerHeight - 120; })()"))
        page.tap('#mBack'); settle(page)
        check('Back returns to the list', vis(page, '#custList') and not vis(page, '#mbar'))

        # editing: the discard guard, then save
        page.tap('#custList .row >> nth=1'); page.wait_for_selector('#mbar:not([hidden])'); page.tap('#mEdit'); settle(page)
        check('Edit opens the form alone, with a Back bar titled Customer', vis(page, '#inspector input') and not vis(page, '#acctBody') and page.inner_text('#mTitle') == 'Customer')
        orig = page.input_value('#f-FirstName')
        page.fill('#f-FirstName', 'Jimmy'); page.dispatch_event('#f-FirstName', 'input')
        page.tap('#mBack'); page.wait_for_selector('#dlg[open]')
        check('Back with unsaved edits asks first', 'Discard' in page.inner_text('#dlg'), page.inner_text('#dlg'))
        page.tap('#dlg button:has-text("Keep editing")'); settle(page, 250)
        check('Keep editing stays on the form with the edit intact', vis(page, '#f-FirstName') and page.input_value('#f-FirstName') == 'Jimmy')
        page.tap('#mBack'); page.wait_for_selector('#dlg[open]'); page.tap('#dlg .btn.danger'); settle(page)
        check('Discard goes back to the customer screen', vis(page, '#acctBody') and not vis(page, '#inspector'))
        page.tap('#mEdit'); settle(page)
        check('and the form is back to the stored value, not the discarded edit', page.input_value('#f-FirstName') == orig, page.input_value('#f-FirstName'))
        page.fill('#f-FirstName', 'Jimmy'); page.dispatch_event('#f-FirstName', 'input')
        bar = page.query_selector('#inspector .form-actions').bounding_box()
        check('Save and Revert stay at the bottom edge of the screen while the form is taller than the screen', bar['y'] + bar['height'] > 844 - 4 and bar['y'] + bar['height'] <= 844 + 1 and page.evaluate('document.documentElement.scrollHeight') > 844 + 100, bar)
        check('the activity bar is hidden while editing', not vis(page, '#activitySummary'))
        page.tap('#inspector button[type=submit]'); page.wait_for_selector('#acctBody', state='visible'); settle(page, 600)
        check('Save returns to the customer screen with the new name and a confirmation', page.inner_text('#mTitle') == 'Jimmy Whitfield' and 'Customer saved' in page.inner_text('#toasts'), page.inner_text('#mTitle'))
        check('the server holds the change', 'Jimmy' in urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:%d/api/v1/customers/C1002' % PORT, headers={'Authorization': 'Basic ZGVtb19hZG1pbjpBZG1pbi1EZW1vLTIwMjY='})).read().decode())

        # a transaction opens its own editor; account editor via its button; new transaction
        page.tap('#txnBody tbody tr >> nth=0'); settle(page)
        check('tapping a transaction opens its form', vis(page, '#inspector') and page.inner_text('#mTitle') == 'Transaction' and not vis(page, '#txnBody'))
        page.tap('#mBack'); settle(page)
        page.tap('#editAcctBtn'); settle(page)
        check('Edit account opens the account form', vis(page, '#inspector') and page.inner_text('#mTitle') == 'Account')
        page.tap('#mBack'); settle(page)
        page.tap('#newTxnBtn'); settle(page)
        check('Post transaction opens an empty form titled New transaction, with no keyboard forced open', page.inner_text('#mTitle') == 'New transaction' and page.evaluate('document.activeElement === document.body || !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)'))
        page.tap('#mBack'); settle(page)
        check('Back out of a new record returns to the customer screen', vis(page, '#acctBody'))

        # a new customer from the list, cancel, then create and delete one
        page.tap('#mBack'); settle(page)
        page.tap('#newCustBtn'); settle(page)
        check('New customer opens an empty form', page.inner_text('#mTitle') == 'New customer' and page.input_value('#f-FirstName') == '')
        page.tap('#inspector button:has-text("Cancel")'); settle(page)
        check('Cancel goes back to the list', vis(page, '#custList') and not vis(page, '#inspector'))
        page.tap('#newCustBtn'); settle(page)
        page.fill('#f-FirstName', 'Zed'); page.fill('#f-LastName', 'Mobile'); page.fill('#f-SSN', '123-45-6789'); page.fill('#f-DOB', '1990-01-02')
        page.tap('#inspector button[type=submit]'); page.wait_for_selector('#mTitle:has-text("Zed Mobile")', timeout=5000); settle(page, 500)
        check('creating a customer lands on their screen', vis(page, '#acctBody') and page.inner_text('#mTitle') == 'Zed Mobile')
        page.tap('#mEdit'); settle(page)
        page.tap('#inspector .btn.danger'); page.wait_for_selector('#dlg[open]'); page.tap('#dlg .btn.danger'); settle(page, 700)
        check('deleting the customer returns to the list, where they are gone', vis(page, '#custList') and 'Zed Mobile' not in page.inner_text('#custList'))
        ctx.close()

        # ======================================================================== the menu and keep-alive on a phone
        ctx, page = phone(); login(page)
        check('the controls are tucked into the Menu: closed by default', not vis(page, '#tools') and page.get_attribute('#menuBtn', 'aria-expanded') == 'false')
        page.tap('#menuBtn'); settle(page, 250)
        check('Menu opens the protocol, keep-alive and action buttons', vis(page, '#protoSel') and vis(page, '#keepSel') and vis(page, '#reloadBtn') and vis(page, '#signOutBtn') and page.get_attribute('#menuBtn', 'aria-expanded') == 'true')
        page.tap('#keepSel'); settle(page, 300)
        check('Keep alive can be switched on from the menu', page.is_checked('#keepSel') and vis(page, '#keepInfo') and 'Last ping' in page.inner_text('#keepInfo'), page.inner_text('#keepInfo') if vis(page, '#keepInfo') else None)
        page.tap('#reloadBtn'); settle(page, 500)
        check('using a menu command closes the menu', not vis(page, '#tools'))
        page.tap('#menuBtn'); page.select_option('#protoSel', 'soap12'); settle(page, 1200)
        check('SOAP mode on a phone: the list loads', page.locator('#custList .row').count() >= 10, page.locator('#custList .row').count())
        page.tap('#menuBtn'); settle(page, 200)
        page.tap('#custList .row >> nth=0'); page.wait_for_selector('#mbar:not([hidden])'); settle(page, 900)
        check('SOAP mode on a phone: the customer screen shows accounts and transactions', page.locator('#acctBody tbody tr').count() >= 1 and page.locator('#txnBody tbody tr').count() >= 1)
        page.tap('#mBack'); page.tap('#menuBtn'); page.tap('#signOutBtn'); settle(page, 400)
        check('Sign out from the menu shows the sign-in page, with the bar and menu button gone', vis(page, '#loginForm') and not vis(page, '#mbar') and not vis(page, '#menuBtn'))
        ctx.close()

        # ======================================================================== a phone held sideways
        ctx, page = phone(844, 390); login(page)
        check('landscape phone: still one screen at a time with the Menu button', vis(page, '#menuBtn') and vis(page, '#custList') and not vis(page, '#acctBody'))
        a = page.evaluate(AUDIT, 40)
        check('landscape phone: no sideways scrolling', a['sideways'] <= 1, a['sideways'])
        check('landscape phone: tap targets are at least 40px and field text 16px', not a['small'] and not a['smallText'], (a['small'][:4], a['smallText'][:4]))
        shot(page, 'm_landscape')
        ctx.close()

        # ======================================================================== read-only roles
        ctx, page = phone(); login(page, 'readonly_svc', 'Readonly-Demo-2026')
        page.tap('#custList .row >> nth=0'); page.wait_for_selector('#mbar:not([hidden])'); settle(page)
        check('reader: the bar offers Details instead of Edit, and the form is read-only', page.inner_text('#mEdit') == 'Details')
        page.tap('#mEdit'); settle(page)
        check('reader: the form has no Save and shows the read-only note', not vis(page, '#inspector button[type=submit]') and 'look at the data but not change it' in page.inner_text('#inspector'))
        ctx.close()

        # ======================================================================== desktop is unchanged
        ctx = browser.new_context(viewport={'width': 1280, 'height': 800}); page = ctx.new_page()
        page.on('pageerror', lambda e: problems.append('pageerror: ' + str(e)))
        login(page, touch=False)
        check('desktop: all three panes are visible at once, no Menu button, no phone bar', vis(page, '#custList') and vis(page, '#acctBody') and vis(page, '#inspector input') and not vis(page, '#menuBtn') and not vis(page, '#mbar'))
        check('desktop: the controls sit in the header, not in a menu', vis(page, '#protoSel') and vis(page, '#reloadBtn') and vis(page, '#signOutBtn'))
        check('desktop: tables are still tables', page.evaluate("getComputedStyle(document.querySelector('#txnBody table')).display") == 'table' and vis(page, '#txnBody th'))
        check('desktop: the Edit account button is not shown', not vis(page, '#editAcctBtn'))
        # resize from a phone-sized window to desktop: every pane comes back
        page.set_viewport_size({'width': 390, 'height': 844}); settle(page, 300)
        page.click('#custList .row >> nth=2'); settle(page, 500)
        check('resized to phone width: one screen at a time', not vis(page, '#custList') and vis(page, '#acctBody'))
        page.set_viewport_size({'width': 1280, 'height': 800}); settle(page, 400)
        check('resized back to desktop: all panes return', vis(page, '#custList') and vis(page, '#acctBody') and vis(page, '#inspector input') and not vis(page, '#mbar'))
        ctx.close()

        check('no script errors or Content-Security-Policy violations in any of it', not problems, problems[:3])
        browser.close()
finally:
    srv.terminate()
    try: srv.wait(timeout=3)
    except Exception: srv.kill()
    logf.close()
    shutil.rmtree(tmp, ignore_errors=True)
print('\n%d passed, %d failed' % (passes, failures))
sys.exit(1 if failures else 0)
