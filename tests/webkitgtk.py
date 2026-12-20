"""WebKitGTK 4.1 での補助試験。iOS Safari 固有の UI は検証対象外。"""
import json
import tempfile
import secrets
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]


class App(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_GET(self):
        if self.path != "/" and self.path[1:] not in {
            "icon.png", "index.html", "manifest.json", "style.css", "sw.js",
            "app.js", "model.js", "passkey.js", "crypto.js", "security.js", "photos.js", "storage.js", "forms.js", "ui.js"
        }:
            self.send_error(404)
            return
        super().do_GET()

    def log_message(self, *args):
        pass


def wait_for(predicate, timeout=10):
    end = time.monotonic() + timeout
    while not predicate():
        if time.monotonic() > end:
            raise TimeoutError("WebKitGTK did not finish")
        GLib.MainContext.default().iteration(False)
        time.sleep(.005)


def check(url, backup_path):
    win = Gtk.Window()
    win.set_default_size(390, 844)
    view = WebKit2.WebView()
    win.add(view)
    win.show_all()
    dialogs = []

    def dialog(_, event):
        dialogs.append(event.get_message())
        if event.get_dialog_type() == WebKit2.ScriptDialogType.CONFIRM:
            event.confirm_set_confirmed(True)
        return True

    finished = []
    selected = ROOT / "icon.png"

    def download(_, item):
        def destination(target, name):
            target.set_destination(backup_path.as_uri())
            return True

        item.connect("decide-destination", destination)
        item.connect("finished", lambda *_: finished.append(True))

    handler = view.get_context().connect("download-started", download)
    view.connect("script-dialog", dialog)
    view.connect("run-file-chooser", lambda _, r: r.select_files([str(selected)]) or True)
    view.load_uri(url)

    def js(source):
        output = []

        def result(_, res, *args):
            try:
                output.append(view.evaluate_javascript_finish(res).to_string())
            except GLib.Error as e:
                output.append(e)

        view.evaluate_javascript(source, -1, None, None, None, result, None)
        wait_for(lambda: output)
        if isinstance(output[0], Exception):
            raise output[0]
        return output[0]

    def wait(script):
        try:
            wait_for(lambda: js("Boolean(" + script + ")") == "true")
        except TimeoutError:
            print("Failed", script, js("location.hash"), js("document.body.innerText"), dialogs)
            raise

    def click(selector):
        query = "document.querySelector(" + json.dumps(selector) + ")"
        wait(query)
        js(query + ".click()")

    def fit():
        assert js("innerWidth") == "390"
        assert js("document.documentElement.scrollWidth <= innerWidth") == "true"

    def fill(key, value):
        js(f"""(() => {{
            const el = (document.querySelector('dialog[open]') || document).querySelector('[name={key}]');
            el.value = {json.dumps(value)};
            el.dispatchEvent(new Event('input', {{bubbles:true}}));
            el.dispatchEvent(new Event('change', {{bubbles:true}}));
        }})()""")

    code, phrase = secrets.token_urlsafe(20), secrets.token_urlsafe(22)
    wait("document.querySelector('#access')")
    fill("secret", code)
    fill("repeat", code)
    click("#access [type=submit]")
    wait("document.querySelector('.start')")
    fit()
    click('.start a')
    wait("document.querySelector('[name=name]')")
    fill("name", "架空WebKit試験")
    click("[data-tab=survey]")
    fill("model", "TEST-WebKit")
    fill("width", "755")
    fit()
    click("[data-tab=progress]")
    fill("stage", "現調予定")
    click("[data-tab=dates]")
    fill("survey", "2028-02-29")
    fill("surveyTime", "09:30")
    fit()
    click("footer button")
    wait("document.querySelector('main').innerText.includes('2028-02-29 09:30')")
    click('a[href$="/survey"]')
    wait("document.querySelector('[name=model]')?.value==='TEST-WebKit'")
    fill("model", "TEST-EDIT")
    click("footer button")
    click('a[href^="#photos/"]')
    click('input[type=file]:not([capture])')
    wait("document.querySelector('.gallery img')?.naturalWidth===512")
    print("OK WebKitGTK customer, job, survey, progress, dates, photo via file chooser")
    view.reload()
    wait_for(lambda: not view.is_loading())
    wait("document.querySelector('#access')")
    fill("secret", code)
    click("#access [type=submit]")
    wait("document.querySelector('.gallery img')?.naturalWidth===512")
    click("nav [href='#settings']")
    click("[data-action=backup]")
    wait("document.querySelector('dialog[open]')")
    fill("secret", phrase)
    fill("current", code)
    fill("repeat", phrase)
    click("dialog [type=submit]")
    wait_for(lambda: finished)
    data = json.loads(backup_path.read_text())
    assert data["box"] and "photos" not in data
    click("nav [href='#calendar']")
    click("a[href='#calendar/all']")
    wait("document.querySelector('.event')?.innerText.includes('09:30')")
    click(".event")
    click('a[href^="#sheet/"]')
    wait("document.querySelector('.paper')?.innerText.includes('TEST-EDIT')")
    fit()
    click(".back")
    click("[data-action=removeJob]")
    wait("document.querySelector('#list .empty')")
    assert len(dialogs) == 1 and "削除" in dialogs[0], dialogs
    print("OK WebKitGTK reload, calendar, sheet, deletion and 390px layout")
    selected = backup_path
    click("nav [href='#settings']")
    click("input[type=file]")
    wait("document.querySelector('dialog[open]')")
    fill("secret", phrase)
    click("dialog [type=submit]")
    wait("document.querySelector('#list a')")
    click("#list a")
    click('a[href^="#photos/"]')
    wait("document.querySelector('.gallery img')?.naturalWidth===512")
    print("OK WebKitGTK photo backup download and restore")
    click("nav [href='#settings']")
    wait("document.querySelector('#idleToggle')?.getAttribute('aria-checked')==='false'")
    click("#idleToggle")
    wait("document.querySelector('#idleToggle')?.getAttribute('aria-checked')==='true'")
    js("""(() => {
        document.documentElement.style.setProperty('--top','59px');
        const scroller = document.querySelector('main');
        scroller.scrollTop = scroller.scrollHeight;
    })()""")
    wait("""document.querySelector('main').scrollTop > 0 && window.scrollY === 0 &&
          document.querySelector('.bar').getBoundingClientRect().top >= 59 &&
          document.querySelector('#offline').getBoundingClientRect().bottom <=
          document.querySelector('nav').getBoundingClientRect().top""")
    click("#lock")
    click("#access .reveal")
    wait("document.querySelector('#access input').type==='text'")
    click("#access .reveal")
    wait("document.querySelector('#access input').type==='password'")
    click("#forgot")
    click("#continueReset")
    new = secrets.token_urlsafe(22)
    fill("secret", new)
    fill("repeat", new)
    fill("erase", "初期化")
    click(".erase")
    wait("document.querySelector('#toast').textContent.includes('初期化しました')")
    fill("secret", new)
    click("#access [type=submit]")
    wait("document.querySelector('.start')")
    click("nav [href='#settings']")
    wait("document.querySelector('#idleToggle')?.getAttribute('aria-checked')==='false'")
    print("OK WebKitGTK safe area, idle switch, masked input and fresh encrypted vault")
    view.get_context().disconnect(handler)
    view.load_uri("about:blank")
    wait_for(lambda: not view.is_loading())
    win.destroy()


if __name__ == "__main__":
    print("WebKitGTK", WebKit2.get_major_version(), WebKit2.get_minor_version(), WebKit2.get_micro_version())
    with ThreadingHTTPServer(("127.0.0.1", 0), App) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as dest:
                check(f"http://127.0.0.1:{server.server_port}/", Path(dest) / "backup.json")
        finally:
            server.shutdown()
