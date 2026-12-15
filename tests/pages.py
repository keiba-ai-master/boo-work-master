"""GitHub Pages 相当のパスで 0.1 からの更新を再現する。ネット上には公開しない。"""
import json
import shutil
import subprocess
import threading
from urllib.parse import urljoin

from playwright.sync_api import expect, sync_playwright

from browser import login, phrase, unpack, App, PREFIX, ROOT, ThreadingHTTPServer

FILES = {
    "index.html", "manifest.json", "icon.png", "sw.js", "style.css",
    "app.js", "model.js", "security.js", "crypto.js", "forms.js", "photos.js", "storage.js", "ui.js"
}
OLD_FILES = {
    name: subprocess.check_output(["git", "show", "09859e0:" + name], cwd=ROOT)
    for name in ("index.html", "manifest.json", "icon.png", "sw.js")
}


class Pages(App):
    legacy = True
    requests = []

    def do_GET(self):
        self.requests.append((self.command, self.path))
        name = self.path.removeprefix(PREFIX) or "index.html"
        if self.legacy and name in OLD_FILES:
            self.send_response(200)
            self.send_header("Content-Type", {"js": "text/javascript", "html": "text/html",
                                              "json": "application/json", "png": "image/png"}[name.split(".")[-1]])
            self.end_headers()
            self.wfile.write(OLD_FILES[name])
        elif not self.legacy and name in FILES:
            super().do_GET()
        else:
            self.send_error(404)


def test(browser, url):
    manifest = json.loads((ROOT / "manifest.json").read_text())
    assert urljoin(url, manifest["scope"]) == url
    assert urljoin(url, manifest["start_url"]) == url + "index.html"
    assert manifest["display"] == "standalone"
    ctx = browser.new_context(viewport={"width": 375, "height": 812}, has_touch=True,
                              is_mobile=True, locale="ja-JP", timezone_id="Asia/Tokyo")
    ctx.set_default_timeout(6000)
    requests, errors = [], []
    ctx.on("request", lambda req: requests.append((req.method, req.url, req.post_data)))
    ctx.on("page", lambda p: p.on("pageerror", lambda e: errors.append(str(e))))
    p = ctx.new_page()
    p.goto(url + "index.html")
    p.evaluate("navigator.serviceWorker.ready.then(() => true)")
    p.reload()
    # 0.1 の実フォームから入力し、旧キャッシュ・旧 JSON・保存領域を作る。
    p.get_by_text("新規案件", exact=True).tap()
    fields = dict(name="架空の移行試験", phone="000-0000-0000", address="架空住所",
                  model="TEST-ONLY", notes="\n確認 & <テスト>", height="1820",
                  survey="2028-01-31", available="2028-02-01", work="2028-02-29",
                  delivery="2028-02-29", due="2028-03-01")
    for key, value in fields.items():
        p.locator(f"[name={key}]").fill(value)
    p.locator("select[name=stage]").select_option(label="上司承認待ち")
    p.locator("button[type=submit]").tap()
    old = p.evaluate("localStorage.getItem('boo-v1')")
    assert json.loads(old)[0]["notes"] == fields["notes"]
    assert p.evaluate("caches.has('boo-v1')")
    assert p.evaluate("navigator.serviceWorker.controller !== null")
    Pages.legacy = False
    p.reload()
    login(p, True)
    expect(p.locator("#list strong")).to_have_text(fields["name"])
    p.locator("nav [href='#settings']").tap()
    p.evaluate("navigator.serviceWorker.getRegistration().then(r => r.update()).then(() => true)")
    expect(p.locator("#offline")).to_contain_text("更新中", timeout=9000)
    p.close()
    p = ctx.new_page()
    p.goto(url + "#settings")
    login(p)
    expect(p.locator("#offline")).to_have_text("オフライン利用：準備完了")
    assert p.evaluate("localStorage.getItem('boo-v1')") is None
    assert p.evaluate("navigator.serviceWorker.getRegistration().then(r=>r.scope)") == url
    keys = p.evaluate("""async () => {
      const names = (await caches.keys()).filter(name => name.startsWith('boo-work:'));
      if (names.length !== 1) return [];
      return (await (await caches.open(names[0])).keys()).map(req => req.url);
    }""")
    assert set(keys) == {url + name for name in FILES - {"sw.js"}}
    print("OK actual 0.1 update, manifest, scope, waiting worker, static cache")
    ctx.set_offline(True)
    p.goto(url + "index.html#home")
    login(p)
    p.locator(".stats a:nth-child(2)").tap()
    p.locator("#list a").tap()
    p.locator("a[href$='/survey']").tap()
    for key in ["notes", "model", "height"]:
        expect(p.locator(f"[name={key}]")).to_have_value(fields[key])
    p.locator("[data-tab=dates]").tap()
    for key in ["survey", "available", "work", "delivery", "due"]:
        expect(p.locator(f"[name={key}]")).to_have_value(fields[key])
    p.locator("[name=work]").fill("")
    p.locator("[data-tab=progress]").tap()
    p.locator("[name=stage]").select_option(label="契約")
    p.locator("footer button").tap()
    expect(p.locator(".tag")).to_have_text("契約")
    p.reload()
    login(p)
    expect(p.locator(".tag")).to_have_text("契約")
    expect(p.locator("details").first).to_contain_text("契約")
    p.locator("nav [href='#calendar']").tap()
    p.locator("a[href='#calendar/all']").tap()
    expect(p.locator(".event")).to_have_count(4)
    expect(p.locator(".work")).to_have_count(0)
    assert p.evaluate("localStorage.getItem('boo-v1')") is None
    ctx.set_offline(False)
    p.goto(url + "#settings")
    login(p)
    with p.expect_download() as download:
        p.locator("[data-action=backup]").tap()
        phrase(p, True)
    data = unpack(p, download.value.path())
    assert len(data["customers"]) == len(data["jobs"]) == 1
    assert data["jobs"][0]["id"] == json.loads(old)[0]["id"]
    for key in ["name", "address", "phone"]:
        assert data["customers"][0][key] == fields[key]
    assert data["jobs"][0]["notes"] == fields["notes"]
    assert not errors, errors
    allowed = {url + name for name in FILES} | {url, urljoin(url, "/favicon.ico")}
    for method, target, body in requests:
        assert method == "GET" and target.split("#")[0] in allowed and body is None, target
    assert all(method == "GET" and urljoin(url, path) in allowed for method, path in Pages.requests)
    print("OK offline tap editing, stage history, date removal, legacy plaintext removed, static GET requests only")
    ctx.close()


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        try:
            test(browser, f"http://127.0.0.1:{server.server_port}{PREFIX}")
        finally:
            browser.close()
            server.shutdown()
