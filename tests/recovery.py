"""0.3.3 からの更新、初期化と復元の境界を、使い捨ての保存領域と架空データで確認。"""
import json
import mimetypes
import secrets
import shutil
import subprocess
import threading

from playwright.sync_api import expect, sync_playwright

from browser import App, ROOT, PREFIX, CODE, PHRASE, ThreadingHTTPServer, fixture, login, phrase
from passkey import authenticator, register
from security import inspect_vault, screenshot


class Previous(App):
    old = True

    def do_GET(self):
        path = self.path.removeprefix(PREFIX) or "index.html"
        if self.old and path == "sw.js":
            self.send_error(404)
        elif self.old and path in {f.name for f in ROOT.iterdir() if f.suffix in {
                ".html", ".js", ".json", ".png", ".css"}}:
            content = subprocess.check_output(["git", "show", "b50ee95:" + path], cwd=ROOT)
            self.send_response(200)
            self.send_header("Content-Type", mimetypes.guess_type(path)[0])
            self.end_headers()
            self.wfile.write(content)
        else:
            super().do_GET()


def fingerprint(p):
    # 暗号文、パスキー連携、設定、下書きの破損・取り違えを検出。生の内容は返さない。
    return p.evaluate("""async () => {
      const rows = await new Promise((resolve, reject) => {
        const q = indexedDB.open('boo-work-master');
        q.onsuccess = () => {
          const db = q.result, tx = db.transaction(db.objectStoreNames);
          const refs = [...tx.objectStoreNames].flatMap(name => {
            const s = tx.objectStore(name);
            return [s.getAllKeys(), s.getAll()];
          });
          tx.oncomplete = () => { db.close(); resolve(refs.map(r => r.result)); };
          tx.onabort = reject;
        };
      });
      const bytes = new TextEncoder().encode(JSON.stringify(rows, (_, v) =>
        v instanceof ArrayBuffer ? [...new Uint8Array(v)] : v));
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
    }""")


def fail_last_write(p):
    p.evaluate("""() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(value, key) {
        if (this.name === "state" && key === "current") {
          IDBObjectStore.prototype.put = put;
          throw new DOMException('Simulated failure', 'QuotaExceededError');
        }
        return put.apply(this, arguments);
      };
    }""")


def hide(p, ms):
    p.evaluate("""() => {
      Object.defineProperty(document, 'hidden', {configurable:true, value:true});
      document.dispatchEvent(new Event("visibilitychange"));
    }""")
    p.clock.fast_forward(ms)
    p.evaluate("""() => {
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    }""")


def layout(p):
    for width, height, top in [(320, 568, 20), (390, 844, 59), (844, 390, 0)]:
        p.set_viewport_size({"width": width, "height": height})
        assert p.evaluate("""top => {
          document.documentElement.style.setProperty('--top', top + 'px');
          const main = document.querySelector('main');
          const box = s => document.querySelector(s).getBoundingClientRect();
          const before = box('.bar').top;
          for (const y of [0, 250, main.scrollHeight]) {
            main.scrollTop = y;
            if (window.scrollY || box('.bar').top !== before || before < top ||
                box('main').top < box('header').bottom || main.scrollWidth > main.clientWidth) return false;
          }
          return main.scrollTop > 0 && box('#offline').bottom <= box('nav').top;
        }""", top)
    p.set_viewport_size({"width": 390, "height": 844})
    p.evaluate("document.documentElement.style.setProperty('--top','59px')")
    p.locator(".backup").evaluate("el => el.scrollIntoView()")
    screenshot(p, "backup")
    print("OK separate scrolling below 0/20/59px safe areas, landscape and bottom tabs")


def check(browser, url):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                              timezone_id="Asia/Tokyo", locale="ja-JP")
    ctx.set_default_timeout(8500)
    p = ctx.new_page()
    p.clock.install()
    loc = p.locator
    errors, dialogs, requests = [], [], []
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.on("dialog", lambda d: (dialogs.append(d.message), d.accept()))
    ctx.on("request", lambda r: requests.append((r.method, r.url, r.post_data)))
    authenticator(ctx, p)
    p.goto(url + "manifest.json")
    p.evaluate("""localStorage.setItem('boo-v1',JSON.stringify([{
      id:'legacy',name:'架空の検証案件',stage:'契約'}]))""")
    p.goto(url + "#home")
    expect(loc(".bar")).to_contain_text("0.3.3")
    login(p, True)
    loc("#list a").tap()
    loc('a[href^="#photos/"]').tap()
    loc("[capture]").set_input_files(ROOT / "icon.png")
    expect(loc(".gallery img")).to_have_js_property("naturalWidth", 512)
    loc("nav [href='#settings']").tap()
    register(p)
    with p.expect_download() as download:
        loc("[data-action=backup]").tap()
        phrase(p, True)
    old = json.loads(download.value.path().read_text())
    baseline = fingerprint(p)
    Previous.old = False
    p.reload()
    expect(loc(".bar")).to_contain_text("0.3.4")
    loc("#passkeyUnlock").tap()
    expect(loc("#offline")).to_contain_text("準備完了")
    expect(loc("#idleToggle")).to_have_attribute("aria-checked", "false")
    assert fingerprint(p) == baseline
    layout(p)
    hide(p, 28000)
    expect(loc("#lock")).to_be_visible()
    p.clock.fast_forward(302000)
    expect(loc("#lock")).to_be_visible()
    hide(p, 30000)
    expect(loc("#access")).to_be_visible()
    print("OK 0.3.3 passkey and ciphertext unchanged, 28s return, default idle off, 30s away")

    secret = loc('#access [name=secret]')
    secret.fill(secrets.token_urlsafe(18))
    reveal = loc('#access .reveal')
    reveal.tap()
    expect(secret).to_have_attribute("type", "text")
    reveal.tap()
    expect(secret).to_have_attribute("type", "password")
    reveal.tap()
    p.clock.fast_forward(16000)
    expect(secret).to_have_attribute("type", "password")
    reveal.tap()
    hide(p, 500)
    expect(secret).to_have_attribute("type", "password")
    expect(secret).to_have_value("")
    loc("#passkeyUnlock").tap()
    loc("nav [href='#settings']").tap()
    loc("[data-action=backup]").tap()
    expect(loc("dialog .reveal")).to_have_count(3)
    loc("dialog .reveal").first.tap()
    loc("dialog .reveal").last.tap()
    expect(loc("dialog [type=text]")).to_have_count(1)
    expect(loc("dialog [name=current]")).to_have_attribute("type", "password")
    loc("dialog .cancel").tap()
    print("OK show/hide, remask on timeout, hide and field switch")

    # 本物の旧版が保存した写真付き暗号化ファイルを確認だけする。
    upload = loc("input[type=file]:not([data-legacy])")
    upload.set_input_files(fixture(old))
    loc("dialog [name=secret]").fill(PHRASE)
    loc("dialog .verifyOnly").tap()
    expect(loc("main")).to_have_js_property("inert", False)
    assert "写真 1枚" in dialogs[-1] and "変更していません" in dialogs[-1]
    assert fingerprint(p) == baseline
    loc("#idleToggle").tap()
    expect(loc("#idleToggle")).to_have_attribute("aria-checked", "true")
    p.reload()
    login(p)
    expect(loc("#idleToggle")).to_have_attribute("aria-checked", "true")
    loc("nav [href='#home']").tap()
    loc('a[href="#new"]').tap()
    loc("[name=name]").fill("架空の編集中データ")
    expect(loc("[data-draft-status]")).to_have_text("下書き保存済み")
    loc("#lock").tap()
    login(p)
    loc("nav [href='#settings']").tap()
    baseline = fingerprint(p)
    fail_last_write(p)
    upload.set_input_files(fixture(old))
    phrase(p)
    expect(loc("main")).to_have_js_property("inert", False)
    assert "失敗" in dialogs[-1] and "下書き1件" in dialogs[-2]
    assert fingerprint(p) == baseline
    print("OK read-only check, encrypted restore rolls back after last write failure including draft and keys")

    # 版番号の変わらない別タブの下書きも復元確認中の上書き対象にしない。
    other = ctx.new_page()
    other.goto(url + "#home")
    login(other)
    other.locator('a[href="#new"]').tap()
    upload.set_input_files(fixture(old))
    expect(loc("dialog")).to_be_visible()
    other.locator("[name=name]").fill("架空の別タブ")
    expect(other.locator("[data-draft-status]")).to_have_text("下書き保存済み")
    changed = fingerprint(p)
    assert changed != baseline
    phrase(p)
    expect(loc("main")).to_have_js_property("inert", False)
    assert "別の画面" in dialogs[-1] and fingerprint(p) == changed
    loc("#lock").tap()
    expect(other.locator("#access")).to_be_visible()
    login(other)
    other.locator('a[href="#new"]').tap()
    loc("#forgot").tap()
    expect(loc("dialog")).to_contain_text("元には戻せません")
    screenshot(p, "reset-warning")
    loc("dialog .cancel").tap()
    assert fingerprint(p) == changed
    new = secrets.token_urlsafe(24)

    def prepare():
        loc("#forgot").tap()
        loc("#continueReset").tap()
        expect(loc(".erase")).to_be_disabled()
        loc("dialog [name=erase]").fill("初期")
        expect(loc(".erase")).to_be_disabled()
        loc("dialog [name=secret]").fill(new)
        loc("dialog [name=repeat]").fill(new)
        loc("dialog [name=erase]").fill("初期化")
        expect(loc(".erase")).to_be_enabled()

    prepare()
    loc("dialog [name=repeat]").fill(secrets.token_urlsafe(18))
    loc("dialog .erase").tap()
    expect(loc("dialog [role=alert]")).to_contain_text("一致しません")
    hide(p, 100)
    expect(loc("dialog")).to_be_hidden()
    assert fingerprint(p) == changed
    prepare()
    other.locator("[name=name]").fill("確認中に別タブで変更")
    expect(other.locator("[data-draft-status]")).to_have_text("下書き保存済み")
    baseline = fingerprint(p)
    assert baseline != changed
    loc(".erase").tap()
    expect(loc("#access [role=alert]")).to_contain_text("別の画面")
    assert fingerprint(p) == baseline
    prepare()
    fail_last_write(p)
    loc(".erase").tap()
    expect(loc("#access [role=alert]")).to_contain_text("初期化に失敗")
    assert fingerprint(p) == baseline
    p.evaluate("localStorage.setItem('boo-v1', 'legacy-pending')")
    prepare()
    loc(".erase").tap()
    expect(loc("#access [role=alert]")).to_contain_text("未移行")
    assert fingerprint(p) == baseline and p.evaluate("localStorage.getItem('boo-v1')") == 'legacy-pending'
    p.evaluate("localStorage.removeItem('boo-v1')")
    print("OK concurrent drafts block restore/reset, reset cancel, mismatch, interruption, write failure")
    ctx.set_offline(True)
    prepare()
    loc(".erase").tap()
    expect(loc("#toast")).to_contain_text("初期化しました")
    expect(other.locator("#access")).to_be_visible()
    expect(loc("#passkeyUnlock")).to_be_hidden()
    records = inspect_vault(p)
    assert len(records["state"]) == 1 and records["state"][0]["boxed"]
    assert records["images"] == records["drafts"] == []
    assert not p.evaluate("localStorage.getItem('boo-v1')")
    secret.fill(CODE)
    loc("#access [type=submit]").tap()
    expect(loc("#access [role=alert]")).to_contain_text("解除できません")
    login(p, code=new)
    expect(loc(".start")).to_be_visible()
    loc("nav [href='#settings']").tap()
    expect(loc("#idleToggle")).to_have_attribute("aria-checked", "false")
    expect(loc("#passkeyToggle")).to_have_attribute("aria-checked", "false")
    expect(loc(".backup")).to_contain_text("写真 0枚")
    upload.set_input_files(fixture(old))
    phrase(p)
    expect(loc("#list strong")).to_contain_text("架空の検証案件")
    p.reload()
    expect(loc("#access")).to_be_visible()
    login(p, code=new)
    loc("#list a").tap()
    loc('a[href^="#photos/"]').tap()
    expect(loc(".gallery img")).to_have_js_property("naturalWidth", 512)
    assert inspect_vault(p)["images"][0]["boxed"]
    assert not errors, errors
    assert all(m == "GET" and not b and target.startswith((url, "blob:", "data:"))
               for m, target, b in requests)
    print("OK offline reset, no old passkey/key/archive, tab lock, restore 0.3.3 backup and reload")
    ctx.close()


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), Previous) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        try:
            check(browser, f"http://localhost:{server.server_port}{PREFIX}")
        finally:
            browser.close()
            server.shutdown()
