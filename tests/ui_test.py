"""Click-through test in a real browser against the fake Twitch (test mode).
Run:  python3 tests/ui_test.py   (starts its own server)"""
import os, re, subprocess, time, tempfile, urllib.request
from playwright.sync_api import sync_playwright

PORT = 3917
BASE = f"http://127.0.0.1:{PORT}"
SHOTS = os.environ.get("SHOTS", tempfile.mkdtemp(prefix="dm-shots-"))
BANNED = re.compile(r"\b(cheer\w*|donat\w*|support\w*|purchas\w*|spend\w*|spent|buy\w*|insert\w*|cost\w*|sell\w*|price\w*|bet|bets|betting|wager\w*|gambl\w*|real money|\$\d|usd|dollars?)\b", re.I)

env = dict(os.environ, DEV_HARNESS="1", PORT=str(PORT), DEV_TIMER_SCALE="0.05", ADMIN_KEY="ui-test-admin-key-1234",
           DATA_FILE=os.path.join(tempfile.mkdtemp(), "d.json"))
env.pop("NODE_ENV", None)
srv = subprocess.Popen(["node", "server.js"], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
failures, texts = [], []

def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: failures.append(msg)

try:
    for _ in range(50):
        try:
            urllib.request.urlopen(BASE + "/health"); break
        except Exception: time.sleep(0.2)

    with sync_playwright() as p:
        b = p.chromium.launch()
        errors = []
        def page(path, w=360, h=640):
            ctx = b.new_context(viewport={"width": w, "height": h})
            pg = ctx.new_page()
            pg.on("pageerror", lambda e: errors.append(str(e)))
            pg.on("console", lambda m: errors.append(m.text) if m.type == "error" and "favicon" not in m.text else None)
            pg.goto(BASE + path)
            return pg
        def body(pg):
            t = pg.inner_text("body"); texts.append(t); return t
        def shot(pg, name): pg.screenshot(path=f"{SHOTS}/{name}.png", full_page=True)
        def tab(pg, name): pg.get_by_role("tab", name=re.compile("^" + name)).click(); time.sleep(0.3)
        def btn(pg, name, nth=0): pg.get_by_role("button", name=re.compile(name)).nth(nth).click(); time.sleep(0.5)
        def see(pg, text, timeout=9000):
            try:
                pg.get_by_text(text, exact=False).first.wait_for(timeout=timeout); return True
            except Exception: return False

        streamer = page("/dev/live_config.html?role=broadcaster&user=7", 500, 800)
        v1 = page("/dev/viewer.html?role=viewer&user=1001")
        v2 = page("/dev/mobile.html?role=viewer&user=1002")
        v3 = page("/dev/viewer.html?role=viewer&user=1003&bits=0")
        anon = page("/dev/viewer.html?role=viewer&user=1004&anon=1&linked=0")
        ovl = page("/dev/video_overlay.html?role=viewer&user=1005", 480, 300)
        for pg in (streamer, v1, v2, v3, anon): pg.wait_for_selector(".top", timeout=8000)

        check("DARE ME" in body(v1), "viewer panel shows DARE ME")
        t = body(v1)
        for name in ["Dance Break", "Sing a Song", "Funny Accent", "10 Push-ups", "One-Hand Game", "Embarrassing Story"]:
            check(name in t, f"menu has {name}")
        check(v1.get_by_role("button", name=re.compile(r"^Use \d+ Bits")).count() == 6, "each dare has a Use Bits button")
        check("Log in to Twitch" in body(anon), "logged-out viewer is asked to log in")
        check("Bits are not available" in body(v3), "channel without Bits is view-only with a clear message")
        check(v3.get_by_role("button", name=re.compile("Bits")).count() == 0, "no Bits buttons when Bits are off")
        check("Dare the streamer" in body(ovl), "Twitch video overlay shows DARE ME idle message")
        check(v1.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), "viewer page has no sideways scroll on a phone")
        shot(v1, "viewer-menu")

        # --- dare 1: pay, accept, countdown, done ---
        v1.get_by_role("button", name=re.compile("Use 100 Bits")).first.click()
        check(see(v1, "Sent!"), "paying with (fake) Bits sends the dare")
        check(see(streamer, "ACCEPT"), "dare appears on the streamer screen")
        check("Dance Break" in body(streamer) and "1001" not in body(streamer).replace("Viewer-1001", ""), "streamer sees the dare")
        shot(streamer, "streamer-waiting")
        check(see(ovl, "WAITING"), "overlay shows WAITING")
        btn(streamer, "^ACCEPT")
        check(see(streamer, "Promised (1)"), "accepting makes it PROMISED")
        check(streamer.locator(".bigcount").count() == 1, "streamer sees a countdown")
        check(see(ovl, "PROMISED"), "overlay shows PROMISED")
        check(ovl.locator(".ov-count").count() == 1, "overlay shows the countdown")
        shot(ovl, "overlay-promised")
        check(see(v1, "PROMISED"), "viewer sees PROMISED")
        shot(streamer, "streamer-promised")
        btn(streamer, "^DONE")
        check(see(ovl, "COMPLETED"), "overlay shows COMPLETED after DONE")
        shot(ovl, "overlay-completed")
        tab(v1, "History")
        check(see(v1, "Dance Break") and see(v1, "COMPLETED"), "history lists the completed dare")
        check("1\nCompleted" in body(v1), "history counts 1 completed")

        # --- dare 2: pay, accept, never performed, report, explain, admin confirms ---
        v2.get_by_role("button", name=re.compile("Use 50 Bits")).first.click()
        check(see(v2, "Sent!"), "second viewer sends a dare on a phone page")
        check(see(streamer, "ACCEPT"), "second dare reaches the streamer")
        btn(streamer, "^ACCEPT")
        tab(v2, "My dares")
        check(see(v2, "You can report after the countdown ends"), "report is not offered before time is up")
        check(see(v2, "Time is up", 15000), "report is offered after the countdown ends")
        check(see(streamer, "Time is up"), "streamer is warned time is up (no automatic completion)")
        check("COMPLETED" not in body(ovl) or "PROMISED" in body(ovl), "overlay does not auto-complete")
        shot(v2, "viewer-report")
        v2.fill("textarea", "Nothing happened")
        btn(v2, "Report: not performed")
        check(see(v2, "Report sent"), "viewer report is saved")
        check("do not automatically return Bits" in body(v2) or "Report sent" in body(v2), "report confirmation shown without refund promise")
        check("refund" not in body(v2).lower(), "no refund wording on viewer screen")
        tab(streamer, "Reports")
        check(see(streamer, "reported by"), "streamer sees the report")
        streamer.fill("textarea", "My game crashed, sorry!")
        btn(streamer, "Send explanation")
        check(see(streamer, "Explanation saved"), "streamer explanation is saved")
        check(see(v2, "My game crashed"), "viewer sees the streamer's explanation")
        shot(streamer, "streamer-reports")

        adm = page("/extension/admin.html", 700, 800)
        adm.fill("#key", "wrong-key"); adm.click("#go"); time.sleep(0.6)
        check("Wrong admin key" in body(adm), "admin page refuses a wrong key")
        adm.fill("#key", "ui-test-admin-key-1234"); adm.click("#go"); time.sleep(0.6)
        check("My game crashed" in body(adm), "admin sees report with the streamer's explanation")
        shot(adm, "admin")
        adm.get_by_role("button", name=re.compile("Confirm: NOT COMPLETED")).click(); time.sleep(0.8)
        check("No open reports" in body(adm), "admin decision closes the report")
        v2.reload(); v2.wait_for_selector(".top"); tab(v2, "My dares")
        check(see(v2, "marked NOT COMPLETED"), "viewer sees the NOT COMPLETED decision")
        tab(v2, "History")
        check(see(v2, "NOT COMPLETED"), "history shows NOT COMPLETED")
        t = body(v2)
        check("1\nCompleted" in t and "1\nNot completed" in t, "history keeps both completed and not completed counts")
        shot(v2, "viewer-history")

        # --- streamer "could not do it" ---
        tab(v1, "Dares")
        v1.get_by_role("button", name=re.compile("Use 150 Bits")).first.click()
        check(see(v1, "Sent!"), "third dare sent")
        tab(streamer, "Dares")
        check(see(streamer, "ACCEPT"), "third dare reaches the streamer")
        btn(streamer, "^ACCEPT")
        btn(streamer, "couldn't do it")
        check("Yes, i couldn't do it" in body(streamer).lower() or "yes, i couldn" in body(streamer).lower(), "'could not do it' asks to confirm first")
        btn(streamer, "^Yes")
        tab(streamer, "History")
        check(see(streamer, "streamer said they could not do it"), "self-reported NOT COMPLETED is recorded")

        # --- streamer menu, test mode, OBS overlay link ---
        tab(streamer, "Menu")
        streamer.get_by_label(re.compile("Funny Accent")).uncheck(); time.sleep(0.6)
        v3.reload(); v3.wait_for_selector(".top")
        check("Funny Accent" not in body(v3), "streamer menu change hides the dare from viewers")
        streamer.get_by_label(re.compile("Test mode")).check(); time.sleep(0.6)
        v3.reload(); v3.wait_for_selector(".top")
        check(see(v3, "Test mode is on"), "test mode message shows for viewers")
        check(v3.get_by_role("button", name=re.compile("Send for free")).count() == 5, "free test buttons shown for the 5 remaining dares")
        streamer.get_by_label(re.compile("Test mode")).uncheck(); time.sleep(0.6)
        tab(streamer, "Overlay")
        btn(streamer, "Create my overlay link")
        link = streamer.input_value("input[readonly]")
        check("/extension/overlay.html?key=" in link, "streamer gets an OBS overlay link")
        obs = b.new_context(viewport={"width": 1280, "height": 720}).new_page()
        obs.goto(link); time.sleep(2.5)
        check("DARE ME" in obs.inner_text("body"), "OBS overlay page shows DARE ME")
        shot(obs, "obs-overlay")
        check(streamer.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), "streamer page has no sideways scroll")
        shot(streamer, "streamer-menu")

        # wording and errors
        for tx in texts:
            m = BANNED.search(tx)
            if m: check(False, "banned word on screen: " + m.group(0)); break
        else: check(True, "no banned Twitch wording on any screen")
        errors[:] = [e for e in errors if "401" not in e]
        check(not errors, "no browser errors " + str(errors[:3]))
        b.close()
finally:
    srv.terminate()
    try: out = srv.communicate(timeout=5)[0]
    except Exception: out = ""
    if "unexpected error" in (out or ""): failures.append("server error:\n" + out); print(out)

print("\nScreenshots:", SHOTS)
print("FAILED" if failures else "ALL PASSED", len(failures))
raise SystemExit(1 if failures else 0)
