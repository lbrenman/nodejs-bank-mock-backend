#!/usr/bin/env python3
"""
End-to-end test of backend_webapp in a real (headless) browser. OPTIONAL: it needs Playwright, which the rest of
this project does not.

    pip install playwright && playwright install chromium
    python3 webapp_e2e_test.py

It starts its own server (CORE_ENV_FILE=none, so your .env is ignored) on E2E_PORT (default 8180), refuses to run if
that port is already taken, and always stops the server afterwards. Set E2E_SHOTS=some/dir to save screenshots.
The page's Content-Security-Policy stays enforced during the run, so any violation fails the test.
"""
import subprocess, time, json, re, urllib.request, base64, sys, os
try:
    from playwright.sync_api import sync_playwright, expect
except ImportError:
    print('This optional test needs Playwright:  pip install playwright && playwright install chromium'); sys.exit(2)
HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get('E2E_SHOTS')
def shot(pg, name, **kw):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=os.path.join(SHOTS, name + '.png'), **kw)

PORT = int(os.environ.get('E2E_PORT', '8180'))
BASE = f"http://localhost:{PORT}"
ADMIN = ("demo_admin", "Admin-Demo-2026"); TELLER = ("fusion_svc", "Fusion-Demo-2026"); READER = ("readonly_svc", "Readonly-Demo-2026")
import socket
_probe = socket.socket(); _probe.settimeout(0.3)
if _probe.connect_ex(("127.0.0.1", PORT)) == 0:
    print("Port %d is already in use by another process; refusing to test against an unknown server." % PORT); sys.exit(2)
_probe.close()
srv = subprocess.Popen(["node", os.path.join(HERE, "server.js"), str(PORT)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                       env={**os.environ, "CORE_ENV_FILE": "none", "CORE_SEED_CUSTOMERS": os.environ.get("E2E_SEED_CUSTOMERS", "3")})   # the main flow needs the small, predictable set
import threading, atexit
_srv_out = []
threading.Thread(target=lambda: [_srv_out.append(l) for l in iter(srv.stdout.readline, b"")], daemon=True).start()
atexit.register(lambda: srv.poll() is None and srv.terminate())
time.sleep(1.2)
fails = 0
def check(name, cond, extra=""):
    global fails
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"   {extra}")); fails += (not cond)
def api(method, path, body=None, creds=ADMIN):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": "Basic " + base64.b64encode(f"{creds[0]}:{creds[1]}".encode()).decode(), "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read())

problems = []   # console errors, page errors, CSP violations
with sync_playwright() as p:
    browser = p.chromium.launch()
    def new_page(**kw):
        ctx = browser.new_context(**kw)
        pg = ctx.new_page()
        # Chrome logs "Failed to load resource ... 401" for every expected rejection (wrong password, 403, 409 ...); anything else is a real error
        pg.on("console", lambda m: problems.append(("console." + m.type, m.text)) if m.type == "error" and not re.match(r"Failed to load resource: (the server responded with a status of 4\d\d|net::ERR_FAILED)", m.text) else None)
        pg.on("pageerror", lambda e: problems.append(("pageerror", str(e))))
        pg.on("requestfailed", lambda r: print("REQUEST FAILED:", r.method, r.url, "->", r.failure))
        pg.on("dialog", lambda d: (problems.append(("native-dialog", d.message)), d.dismiss()))
        return ctx, pg
    def login(pg, creds, remember=False):
        pg.fill("#loginUser", creds[0]); pg.fill("#loginPass", creds[1])
        (pg.check if remember else pg.uncheck)("#remember")   # the box is ticked by default; tests say what they mean
        pg.click("#loginBtn")
    def toasts(pg): return [t.inner_text() for t in pg.locator("#toasts .toast").all()]
    def wait_toast(pg, text, timeout=4000):
        pg.locator("#toasts .toast", has_text=text).first.wait_for(state="attached", timeout=timeout)
        pg.evaluate("() => document.querySelectorAll('#toasts .toast').forEach(t => t.remove())")
    def wait_text(pg, selector, text, timeout=5000):
        pg.locator(selector, has_text=text).first.wait_for(state="attached", timeout=timeout)
    def confirm(pg, label):
        pg.wait_for_selector("#dlg[open]"); pg.click(f"#dlgActions button:has-text('{label}')"); pg.wait_for_selector("#dlg:not([open])", state="attached")

    ctx, pg = new_page(viewport={"width": 1440, "height": 900})
    pg.goto(BASE + "/backend_webapp")
    check("page loads with the sign-in view and no app yet", pg.is_visible("#loginView") and not pg.is_visible("#appView") and "core ledger" in pg.title().lower())
    shot(pg, "01-login")

    # ---------------- sign in problems
    login(pg, ("demo_admin", "wrong-password"))
    pg.wait_for_selector("#loginError:not([hidden])")
    check("wrong password: clear message, still on the sign-in view", "not accepted" in pg.inner_text("#loginError") and pg.is_visible("#loginView"))
    pg.fill("#loginUser", ""); pg.fill("#loginPass", ""); pg.click("#loginBtn")
    check("empty sign-in: asks for user name and password", "Enter your user name and password" in pg.inner_text("#loginError"))
    pg.click("#toggleKey")
    check("toggle switches to API key entry", pg.is_visible("#loginKey") and not pg.is_visible("#loginUser") and "user name and password instead" in pg.inner_text("#toggleKey"))
    pg.fill("#loginKey", "not-a-real-key"); pg.click("#loginBtn")
    wait_text(pg, '#loginError', 'API key')
    check("bad API key: specific message", "API key was not accepted" in pg.inner_text("#loginError"))
    pg.click("#toggleKey")
    pg.route("**/api/v1/me", lambda r: r.abort())
    login(pg, ADMIN)
    wait_text(pg, '#loginError', 'Cannot reach')
    check("server unreachable: says so and names the address", "Cannot reach the server at " + BASE in pg.inner_text("#loginError"))
    pg.unroute("**/api/v1/me")

    # ---------------- admin session
    login(pg, ADMIN, remember=True)
    pg.wait_for_selector("#appView:not([hidden])")
    pg.wait_for_selector("#custList .row")
    check("signed in: header shows who and the role; reset is available", "demo_admin" in pg.inner_text("#who") and "admin" in pg.inner_text("#who") and pg.is_visible("#resetBtn"))
    check("password field is emptied after signing in", pg.input_value("#loginPass") == "")
    check("three seeded customers are listed, count shown", pg.locator("#custList .row").count() == 3 and "3 customers" in pg.inner_text("#custCount"))
    check("first customer is selected, with highlighter state", pg.locator("#custList .row[aria-current=true]").count() == 1 and "Maria Gonzalez" in pg.inner_text("#custList .row[aria-current=true]"))
    check("accounts of the selected customer are shown with money formatting", pg.locator("#acctBody tbody tr").count() == 2 and "$2,543.12" in pg.inner_text("#acctBody") and "Checking" in pg.inner_text("#acctBody"))
    check("a long history loads as the latest 100 rows, newest first, debits in minus form", pg.locator("#txnBody tbody tr").count() == 100 and "latest 100" in pg.inner_text("#txnSub") and "\u2212$150.75" in pg.inner_text("#txnBody") and "Dec 5, 2026" in pg.inner_text("#txnBody tbody tr:first-child"))
    check("inspector shows the customer with legacy storage hints", pg.input_value("#f-FirstName") == "Maria" and pg.input_value("#f-SSN") == "900-12-3456" and "stored as 19820614" in pg.inner_text("#inspector"))
    check("customer ID is read-only on an existing record, and is not labelled optional", pg.get_attribute("#f-CustId", "readonly") is not None and "optional" not in pg.inner_text("label[for=f-CustId]"))
    check("debits use the true minus sign (no hyphen-minus) and no balance goes negative", "\u2212$" in pg.inner_text("#txnBody") and "-$" not in pg.inner_text("#txnBody") and pg.locator("#txnBody td.num.debit:nth-child(4)").count() == 0)
    check("Delete sits in its own separated row below Save and Revert", pg.locator("#inspector .form-danger button:has-text('Delete customer')").count() == 1 and pg.locator("#inspector .form-actions button:has-text('Delete')").count() == 0)
    shot(pg, "02-app-desktop-light")

    # ---------------- selection and search
    pg.click("#custList .row:has-text('James Whitfield')")
    wait_text(pg, '#acctTitle', 'James')
    check("selecting another customer swaps accounts, transactions and inspector", pg.locator("#acctBody tbody tr").count() == 2 and pg.input_value("#f-LastName") == "Whitfield" and "$876.54" in pg.inner_text("#acctBody"))
    pg.fill("#search", "priya")
    check("search filters the customer list", pg.locator("#custList .row").count() == 1 and "5 shown" not in pg.inner_text("#custCount") and "1 shown" in pg.inner_text("#custCount"))
    pg.fill("#search", "zzzz")
    check("search with no match explains itself", "No customer matches" in pg.inner_text("#custList"))
    pg.fill("#search", "")
    pg.click("#acctBody tbody tr:nth-child(2)")
    wait_text(pg, '#inspector h2', 'Savings')
    check("selecting an account shows its form with stored-value hints (cents, code)", "stored as 540025 cents" in pg.inner_text("#inspector") and "stored as SAV" in pg.inner_text("#inspector") and pg.input_value("#f-CurrBalCents") == "5400.25")
    pg.focus("#custList .row:nth-child(1)"); pg.keyboard.press("Tab")
    pg.focus("#acctBody tbody tr:nth-child(1)"); pg.keyboard.press("Enter")
    wait_text(pg, '#inspector h2', 'Checking')
    check("keyboard: Enter on a focused account row selects it", "Checking" in pg.inner_text("#inspector h2"))

    # ---------------- create a customer (validation first)
    pg.click("#newCustBtn")
    check("New customer opens an empty form with the 'next free ID' hint", pg.input_value("#f-FirstName") == "" and "next free ID" in pg.inner_text("#inspector") and "New customer" in pg.inner_text("#inspector h2"))
    pg.click("#inspector button[type=submit]")
    check("empty required fields are flagged inline before any request is made", pg.locator("#inspector .error:visible").count() >= 4 and "Enter a value for first name" in pg.inner_text("#inspector"))
    pg.fill("#f-FirstName", "Lena"); pg.fill("#f-LastName", "Okafor"); pg.fill("#f-SSN", "123"); pg.fill("#f-DOB", "1988-02-14"); pg.fill("#f-Email", "not-an-email")
    pg.click("#inspector button[type=submit]")
    wait_text(pg, '#inspector', 'must look like')
    check("server-side validation errors appear under the right fields, bad fields are marked", "SSN must look like 123-45-6789" in pg.inner_text("#inspector") and "Email must look like" in pg.inner_text("#inspector") and pg.locator("#f-SSN.invalid").count() == 1)
    pg.fill("#f-SSN", "903-11-2222"); pg.fill("#f-Email", "lena@example.com"); pg.fill("#f-City", "Racine"); pg.fill("#f-State", "wi")
    check("state is upper-cased as you type, DOB shows the legacy format", pg.input_value("#f-State") == "WI" and "stored as 19880214" in pg.inner_text("#inspector"))
    pg.click("#inspector button[type=submit]")
    wait_toast(pg, "Customer created")
    check("created: toast, list updated, new customer selected, ID assigned", pg.locator("#custList .row").count() == 4 and "Lena Okafor" in pg.inner_text("#custList .row[aria-current=true]") and "C1004" in pg.inner_text("#inspector"))
    st, d = api("GET", "/api/v1/customers/C1004")
    check("the backend really has it (REST), in legacy form", st == 200 and d["Customer"]["DOB"] == "19880214" and d["Customer"]["State"] == "WI")
    check("an empty-accounts customer shows an invitation, not a blank", "no accounts" in pg.inner_text("#acctBody") and pg.is_visible("#acctBody button:has-text('Open an account')"))

    # ---------------- edit and the unsaved-changes guard
    pg.fill("#f-City", "Kenosha")
    pg.click("#custList .row:has-text('Maria')")
    pg.wait_for_selector("#dlg[open]")
    check("leaving a form with unsaved edits asks first", "Discard your changes" in pg.inner_text("#dlgBody"))
    pg.click("#dlgActions button:has-text('Keep editing')"); pg.wait_for_selector("#dlg:not([open])", state="attached")
    check("'Keep editing' stays put with the edit intact", pg.input_value("#f-City") == "Kenosha" and "Lena" in pg.inner_text("#inspector h2"))
    pg.click("#inspector button[type=submit]")
    wait_toast(pg, "Customer saved")
    check("saved: REST shows the new city", api("GET", "/api/v1/customers/C1004")[1]["Customer"]["City"] == "Kenosha")
    pg.fill("#f-City", "Elsewhere"); pg.click("#inspector button:has-text('Revert')")
    pg.wait_for_selector("#dlg[open]"); pg.click("#dlgActions button:has-text('Discard changes')"); pg.wait_for_selector("#dlg:not([open])", state="attached")
    check("Revert (after confirming) restores the saved value", pg.input_value("#f-City") == "Kenosha")

    # ---------------- accounts
    pg.click("#newAcctBtn")
    check("New account preselects the current customer as owner", pg.input_value("#f-CustId") == "C1004" and "New account" in pg.inner_text("#inspector h2"))
    pg.fill("#f-CurrBalCents", "500.00")
    check("available balance follows the current balance on a new account; cents hint updates live", pg.input_value("#f-AvailBalCents") == "500.00" and "stored as 50000 cents" in pg.inner_text("#inspector"))
    pg.fill("#f-CurrBalCents", "12x")
    pg.click("#inspector button[type=submit]")
    check("a malformed amount is caught inline with an example", "Enter an amount such as 1250.00" in pg.inner_text("#inspector"))
    pg.fill("#f-CurrBalCents", "500.00"); pg.click("#inspector button[type=submit]")
    wait_toast(pg, "Account created")
    check("account created, selected, its history shows the OPENING BALANCE deposit", pg.locator("#acctBody tbody tr").count() == 1 and "OPENING BALANCE" in pg.inner_text("#txnBody") and "$500.00" in pg.inner_text("#txnBody"))
    pg.fill("#f-CurrBalCents", "650.00")
    check("editing the balance shows what will be recorded, and moves the available balance with it", "adjustment (ADJ)" in pg.inner_text("#inspector") and "credit of $150.00" in pg.inner_text("#inspector") and pg.input_value("#f-AvailBalCents") == "650.00")
    pg.click("#inspector button[type=submit]")
    pg.locator("#toasts .toast", has_text="Account saved").first.wait_for(state="attached")
    adj_toast = " ".join(toasts(pg))
    pg.evaluate("() => document.querySelectorAll('#toasts .toast').forEach(t => t.remove())")
    wait_text(pg, "#txnBody", "Adjustment")
    check("saved: toast mentions the adjustment, history has the ADJ row, header balance updated", "adjustment of $150.00" in adj_toast and "Adjustment" in pg.inner_text("#txnBody") and "$650.00" in pg.inner_text("#txnBody .balance-line"))
    pg.select_option("#f-Status", "F"); pg.click("#inspector button[type=submit]"); wait_toast(pg, "Account saved")
    wait_text(pg, "#acctBody .status-frozen", "Frozen")
    check("status change shows as Frozen in red in the table", pg.locator("#acctBody .status-frozen").count() == 1)
    pg.select_option("#f-Status", "A"); pg.click("#inspector button[type=submit]"); wait_toast(pg, "Account saved")
    wait_text(pg, "#acctBody tbody tr:first-child", "Active")

    # ---------------- transactions
    pg.click("#newTxnBtn")
    pg.fill("#f-AmtCents", "25.50"); pg.select_option("#f-DrCrInd", "D"); pg.select_option("#f-TxnType", "POS"); pg.fill("#f-Descr", "BOOKSTORE")
    pg.click("#inspector button[type=submit]")
    wait_toast(pg, "Transaction created")
    check("posted: appears first as a red debit, balance falls to $624.50", "\u2212$25.50" in pg.inner_text("#txnBody tbody tr:first-child") and "$624.50" in pg.inner_text("#txnBody .balance-line"))
    pg.click("#newTxnBtn"); pg.fill("#f-AmtCents", "0"); pg.fill("#f-Descr", "ZERO"); pg.click("#inspector button[type=submit]")
    wait_text(pg, '#inspector', 'greater than zero')
    check("a zero amount is refused by the server with a clear reason on the field", "greater than zero" in pg.inner_text("#inspector"))
    pg.click("#inspector button:has-text('Cancel')")
    pg.wait_for_selector("#dlg[open]")
    check("Cancel on a new form with typed-in values asks before throwing them away", "Discard your changes" in pg.inner_text("#dlgBody"))
    confirm(pg, "Discard changes")
    check("after discarding, the inspector goes back to the account", "Checking" in pg.inner_text("#inspector h2"))
    pg.click("#txnBody tbody tr:first-child")
    expect(pg.locator('#f-Descr')).to_have_value('BOOKSTORE')
    pg.fill("#f-AmtCents", "30.00"); pg.click("#inspector button[type=submit]"); wait_toast(pg, "Transaction saved")
    check("edited amount moves the balance by the difference ($620.00)", "$620.00" in pg.inner_text("#txnBody .balance-line") and "\u2212$30.00" in pg.inner_text("#txnBody tbody tr:first-child"))
    st, hist = api("GET", "/api/v1/accounts/1000345680/transactions?MaxRows=100")
    check("backend history reconciles after UI edits (newest running balance equals current)", hist["Transactions"][0]["RunBalCents"] == 62000, hist["Transactions"][0])
    pg.click("#inspector button:has-text('Delete transaction')")
    pg.wait_for_selector("#dlg[open]")
    check("deleting a transaction explains the effect on the balance", "changes the account balance by +$30.00" in pg.inner_text("#dlgBody"))
    shot(pg, "03-confirm-delete")
    pg.click("#dlgActions button:has-text('Delete transaction')"); wait_toast(pg, "Transaction deleted")
    check("deleted: balance restored to $650.00 and the inspector returns to the account", "$650.00" in pg.inner_text("#txnBody .balance-line") and "Checking" in pg.inner_text("#inspector h2"))

    # ---------------- transfer
    pg.click("#acctBody tbody tr:first-child")
    pg.click("#transferBtn"); pg.wait_for_selector("#dlg[open]")
    pg.fill("#tf-amt", "1000000"); pg.click("#dlgActions button:has-text('Transfer money')")
    pg.wait_for_selector('#dlgBody .banner:not([hidden])')
    check("transfer: a legacy business error (insufficient funds) is shown inside the dialog", "Insufficient funds" in pg.inner_text("#dlgBody"))
    pg.fill("#tf-amt", "50"); pg.fill("#tf-memo", "From the console"); pg.click("#dlgActions button:has-text('Transfer money')")
    pg.locator("#toasts .toast", has_text="Transfer posted").first.wait_for(state="attached")
    tf_toast = " ".join(toasts(pg))
    pg.evaluate("() => document.querySelectorAll('#toasts .toast').forEach(t => t.remove())")
    wait_text(pg, "#txnBody .balance-line", "$600.00")
    check("transfer posted: toast shows the new balance, table updated", "$600.00" in tf_toast and "$600.00" in pg.inner_text("#txnBody .balance-line"), tf_toast)
    shot(pg, "04-after-edits")

    # ---------------- deleting with dependents
    pg.click("#inspector button:has-text('Delete account')")
    pg.wait_for_selector("#dlg[open]")
    check("deleting an account with money warns about the balance and transactions", "holds $600.00" in pg.inner_text("#dlgBody") and "all of its transactions" in pg.inner_text("#dlgBody"))
    confirm(pg, "Delete account"); wait_toast(pg, "Account deleted")
    st, _ = api("GET", "/api/v1/accounts/1000345680")
    check("account deleted in the backend", st == 404 and pg.locator("#acctBody tbody tr").count() == 0)
    pg.click("#custList .row:has-text('Priya')"); wait_text(pg, '#acctTitle', 'Priya')
    pg.click("#inspector button:has-text('Delete customer')"); pg.wait_for_selector("#dlg[open]")
    check("deleting a customer with accounts names the cascade (2 accounts and their transactions)", "still has 2 accounts" in pg.inner_text("#dlgBody") and "every transaction" in pg.inner_text("#dlgBody") and "Delete customer and accounts" in pg.inner_text("#dlgActions"))
    pg.click("#dlgActions button:has-text('Cancel')"); pg.wait_for_selector("#dlg:not([open])", state="attached")
    check("cancel leaves everything in place", api("GET", "/api/v1/customers/C1003")[0] == 200)
    pg.click("#inspector button:has-text('Delete customer')"); confirm(pg, "Delete customer and accounts"); wait_toast(pg, "Customer deleted")
    check("customer and its accounts are gone from the backend and the list", api("GET", "/api/v1/customers/C1003")[0] == 404 and api("GET", "/api/v1/accounts?CustId=C1003")[1]["Count"] == 0 and pg.locator("#custList .row").count() == 3)

    # ---------------- hostile data is shown as text
    st, d = api("POST", "/api/v1/customers", {"FirstName": "<img src=x onerror=window.__xss=1>", "LastName": "<script>window.__xss=2</script>", "SSN": "903-55-6666", "DOB": "19900101", "City": "\"><b>bold</b>"})
    pg.click("#reloadBtn"); pg.wait_for_selector("#custList .row:has-text('<img')")
    pg.click("#custList .row:has-text('<img')"); wait_text(pg, '#inspector h2', '<img')
    row_box = pg.locator("#custList .row[aria-current=true]").bounding_box(); side_box = pg.locator("#custList .row[aria-current=true] .side").bounding_box()
    check("a very long name wraps and the account count stays fully inside its row", side_box["x"] >= row_box["x"] and side_box["x"] + side_box["width"] <= row_box["x"] + row_box["width"] + 1, (row_box, side_box))
    shot(pg, "11-long-names")
    check("markup in data is displayed literally and never executes", pg.evaluate("window.__xss") is None and pg.locator("#custList img, #inspector img, #custList b").count() == 0 and "<script>" in pg.input_value("#f-LastName"))
    api("DELETE", f"/api/v1/customers/{d['Customer']['CustId']}")

    # ---------------- activity log
    check("API activity lists the calls the page made, newest first", pg.locator("#log .call").count() >= 20 and "API activity" in pg.inner_text("#activitySummary"))
    pg.click("#activitySummary")
    pg.locator("#log .call").first.locator("summary").click()
    log_text = pg.inner_text("#log")
    check("log entries show method, path, status; request and response bodies are expandable", re.search(r"(GET|POST|PUT|DELETE)\s+/api/v1/", log_text) is not None and "Response" in log_text)
    check("the log never contains credentials", "Admin-Demo-2026" not in log_text and "Authorization" not in log_text and base64.b64encode(b"demo_admin:Admin-Demo-2026").decode() not in log_text)
    shot(pg, "05-activity-open")
    pg.click("#activitySummary")

    # ---------------- reset
    pg.click("#resetBtn"); pg.wait_for_selector("#dlg[open]")
    check("reset asks for confirmation and says what is lost", "original demo set" in pg.inner_text("#dlgBody"))
    confirm(pg, "Reset demo data"); wait_toast(pg, "Demo data reset")
    check("reset restores the seeded data in the UI and the backend", pg.locator("#custList .row").count() == 3 and api("GET", "/api/v1/accounts")[1]["Count"] == 6)

    # ---------------- remember-me, 401 handling, sign out
    pg.reload(); pg.wait_for_selector("#custList .row")
    check("'Keep me signed in' survives a reload", pg.is_visible("#appView") and "demo_admin" in pg.inner_text("#who"))
    pg.route("**/api/v1/customers", lambda r: r.fulfill(status=401, content_type="application/json", body='{"RespCode":"63","RespMsg":"Authentication failed"}'))
    pg.click("#reloadBtn")
    pg.wait_for_selector("#loginView:not([hidden])")
    check("a 401 from the server returns to sign-in with an explanation", "did not accept your sign-in" in pg.inner_text("#loginError") and not pg.is_visible("#appView"))
    check("...and forgets the saved session", pg.evaluate("localStorage.getItem('coreLedgerAuth')") is None and pg.evaluate("sessionStorage.getItem('coreLedgerAuth')") is None)
    pg.unroute("**/api/v1/customers")
    login(pg, ADMIN); pg.wait_for_selector("#custList .row")
    pg.click("#signOutBtn"); pg.wait_for_selector("#loginView:not([hidden])")
    check("sign out returns to the sign-in view and clears state", pg.input_value("#loginPass") == "" and not pg.is_visible("#appView"))
    ctx.close()

    # ---------------- reader: browse only
    ctx, pg = new_page(viewport={"width": 1440, "height": 900})
    pg.goto(BASE + "/backend_webapp"); login(pg, READER); pg.wait_for_selector("#custList .row")
    check("reader: read-only fields carry no '(optional)' noise", "optional" not in pg.inner_text("#inspector"))
    check("reader: SSN is masked and the form is read-only", re.match(r"\*\*\*-\*\*-\d{4}", pg.input_value("#f-SSN")) is not None and pg.get_attribute("#f-FirstName", "readonly") is not None)
    check("reader: explanatory note, no save/delete buttons, create buttons disabled, no reset or transfer", "look at the data but not change it" in pg.inner_text("#inspector") and pg.locator("#inspector button[type=submit]").count() == 0 and pg.locator("#inspector button:has-text('Delete')").count() == 0
          and pg.is_disabled("#newCustBtn") and pg.is_disabled("#newAcctBtn") and pg.is_disabled("#newTxnBtn") and not pg.is_visible("#resetBtn") and not pg.is_visible("#transferBtn"))
    check("reader: disabled buttons explain why", "admin role" in (pg.get_attribute("#newCustBtn", "title") or ""))
    pg.click("#acctBody tbody tr:first-child")
    check("reader: account and transactions are browsable and read-only", pg.get_attribute("#f-CurrBalCents", "readonly") is not None and pg.locator("#txnBody tbody tr").count() > 0 and pg.is_disabled("#f-Status"))
    shot(pg, "06-reader")
    ctx.close()

    # ---------------- teller: can transfer, cannot edit
    ctx, pg = new_page(viewport={"width": 1440, "height": 900})
    pg.goto(BASE + "/backend_webapp"); login(pg, TELLER); pg.wait_for_selector("#custList .row")
    check("teller: full SSN visible, editing disabled, transfer button available", pg.input_value("#f-SSN") == "900-12-3456" and pg.is_disabled("#newCustBtn") and pg.is_visible("#transferBtn") and pg.is_enabled("#transferBtn"))
    pg.click("#transferBtn"); pg.fill("#tf-amt", "10.00"); pg.click("#dlgActions button:has-text('Transfer money')"); wait_toast(pg, "Transfer posted")
    check("teller: a transfer goes through", api("GET", "/api/v1/accounts/1000123456")[1]["Account"]["CurrBalCents"] == 254312 - 1000)
    api("POST", "/admin/reset")
    ctx.close()

    # ---------------- API key sign-in
    ctx, pg = new_page(viewport={"width": 1440, "height": 900})
    pg.goto(BASE + "/backend_webapp"); pg.click("#toggleKey"); pg.fill("#loginKey", "readonly-demo-key-2b8d4e6f"); pg.click("#loginBtn")
    pg.wait_for_selector("#custList .row")
    check("API key sign-in works and shows the role it maps to", "readonly_svc" in pg.inner_text("#who") and "reader" in pg.inner_text("#who"))
    ctx.close()

    # ---------------- responsive and colour schemes
    ctx, pg = new_page(viewport={"width": 390, "height": 844}, color_scheme="light")
    pg.goto(BASE + "/backend_webapp"); login(pg, ADMIN); pg.wait_for_selector("#custList .row")
    overflow = pg.evaluate("document.documentElement.scrollWidth - window.innerWidth")
    check("phone width: no horizontal page scroll", overflow <= 1, overflow)
    check("phone width: the least important account column is hidden", not pg.is_visible("#acctBody th.col-opened"))
    shot(pg, "07-phone", full_page=True)
    ctx.close()
    ctx, pg = new_page(viewport={"width": 900, "height": 900})
    pg.goto(BASE + "/backend_webapp"); login(pg, ADMIN); pg.wait_for_selector("#custList .row")
    check("tablet width: no horizontal page scroll", pg.evaluate("document.documentElement.scrollWidth - window.innerWidth") <= 1)
    shot(pg, "08-tablet", full_page=True)
    ctx.close()
    ctx, pg = new_page(viewport={"width": 1440, "height": 900}, color_scheme="dark")
    pg.goto(BASE + "/backend_webapp"); shot(pg, "09-login-dark"); login(pg, ADMIN); pg.wait_for_selector("#custList .row")
    pg.click("#acctBody tbody tr:first-child"); pg.wait_for_selector("#txnBody tbody tr")
    shot(pg, "10-app-dark")
    ctx.close()


    # ---------------- the default data set: 30 customers, long histories
    import socket
    s2 = socket.socket(); s2.settimeout(0.3)
    if s2.connect_ex(("127.0.0.1", PORT + 1)) == 0:
        print("Port %d is in use; skipping the default-data session" % (PORT + 1)); skip_default = True
    else:
        skip_default = False
    s2.close()
    if not skip_default:
        srv2 = subprocess.Popen(["node", os.path.join(HERE, "server.js"), str(PORT + 1)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env={**os.environ, "CORE_ENV_FILE": "none", "CORE_SEED_CUSTOMERS": "30"})
        try:
            time.sleep(1.2)
            ctx, pg = new_page(viewport={"width": 1440, "height": 900})
            t0 = time.time()
            pg.goto(f"http://localhost:{PORT + 1}/backend_webapp"); login(pg, ADMIN); pg.wait_for_selector("#custList .row")
            check("default data: 30 customers load quickly", pg.locator("#custList .row").count() == 30 and "30 customers" in pg.inner_text("#custCount") and time.time() - t0 < 5, time.time() - t0)
            check("default data: the customer list scrolls inside its pane and the page does not scroll sideways", pg.evaluate("() => { const l = document.querySelector('#custList'); return l.scrollHeight > l.clientHeight && document.documentElement.scrollWidth <= window.innerWidth + 1; }"))
            pg.fill("#search", "C1020")
            check("default data: search narrows 30 customers to one", pg.locator("#custList .row").count() == 1 and "1 shown" in pg.inner_text("#custCount"))
            pg.fill("#search", "")
            pg.click("#custList .row:has-text('C1012')"); wait_text(pg, "#acctTitle", "Accounts of")
            check("default data: a generated customer shows its accounts with balances", pg.locator("#acctBody tbody tr").count() >= 1 and "$" in pg.inner_text("#acctBody"))
            pg.click("#acctBody tbody tr:first-child"); pg.wait_for_selector("#txnBody tbody tr")
            n = pg.locator("#txnBody tbody tr").count()
            check("default data: the account's history is long (dozens of rows), newest first", n >= 20, n)
            check("default data: no figure is negative in the history shown", "-$" not in pg.inner_text("#txnBody") and pg.locator("#txnBody td.num.debit:nth-child(4)").count() == 0)
            shot(pg, "12-default-data")
            for sel in ("#custList .row:nth-child(5)", "#custList .row:nth-child(9)", "#custList .row:nth-child(21)"):
                pg.click(sel); pg.wait_for_selector("#acctBody tbody tr, #acctBody .empty")
            check("default data: moving through several generated customers works without errors", pg.is_visible("#inspector h2"))
            pg.click("#newCustBtn"); pg.fill("#f-FirstName", "Zed"); pg.fill("#f-LastName", "Last"); pg.fill("#f-SSN", "905-00-0001"); pg.fill("#f-DOB", "1990-01-01")
            pg.click("#inspector button[type=submit]"); wait_toast(pg, "Customer created")
            check("default data: a created customer gets the next free ID (C1031) and the list grows to 31", "C1031" in pg.inner_text("#inspector") and "31 customers" in pg.inner_text("#custCount"))
            ctx.close()
        finally:
            srv2.terminate()

    browser.close()
srv.terminate()
bad = [p for p in problems]
check("no console errors, page errors, CSP violations or native dialogs during the whole run", not bad, bad[:5])
print(f"\n{'FAILURES: ' + str(fails) if fails else 'all browser checks passed'}")
sys.exit(1 if fails else 0)
