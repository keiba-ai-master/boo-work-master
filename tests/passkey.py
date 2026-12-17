"""実際の WebAuthn API を Chromium の仮想プラットフォーム認証器で実行する。"""
import mimetypes
import secrets
import shutil
import subprocess
import threading

from playwright.sync_api import expect, sync_playwright

from browser import App, CODE, PREFIX, ROOT, ThreadingHTTPServer, login, phrase, unpack
from security import screenshot


class Upgrade(App):
    old = True

    def do_GET(self):
        path = self.path.removeprefix(PREFIX) or "index.html"
        if self.old and path == "sw.js":
            # キャッシュを介さず、同一の保存領域で旧版から切り替える。
            self.send_error(404)
        elif self.old and "/" not in path and path.endswith((".js", ".html", ".css", ".json", ".png")):
            content = subprocess.check_output(["git", "show", "addd38f:" + path], cwd=ROOT)
            self.send_response(200)
            self.send_header("Content-Type", mimetypes.guess_type(path)[0])
            self.end_headers()
            self.wfile.write(content)
        else:
            super().do_GET()


def vault(p):
    # レコードの種類と暗号文のハッシュのみを取得。パスコードや鍵は返さない。
    return p.evaluate("""async () => {
      const db = await new Promise(resolve => {
        const r = indexedDB.open('boo-work-master');
        r.onsuccess = () => resolve(r.result);
      });
      const tx = db.transaction(['state','images','drafts']);
      const read = r => new Promise(resolve => { r.onsuccess = () => resolve(r.result); });
      const [active, record, images, drafts] = await Promise.all([
        read(tx.objectStore('state').get('current')), read(tx.objectStore('state').get('passkey')),
        read(tx.objectStore('images').getAll()), read(tx.objectStore('drafts').getAll())
      ]);
      db.close();
      const hash = async r => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', r.box)));
      return {
        hashes: await Promise.all([active,...images,...drafts].map(hash)),
        binding: !record ? null : { fields: Object.keys(record).sort(), size: record.box.byteLength,
          iv: record.iv.length, seed: record.input.length, visible: Object.values(record).some(
            v => v instanceof CryptoKey || typeof v === 'string') }
      };
    }""")


def authenticator(ctx, p, prf=True):
    dev = ctx.new_cdp_session(p)
    dev.send("WebAuthn.enable")
    auth = dev.send("WebAuthn.addVirtualAuthenticator", {"options": {
        "protocol": "ctap2", "ctap2Version": "ctap2_1", "transport": "internal",
        "hasResidentKey": True, "hasUserVerification": True, "isUserVerified": True, "hasPrf": prf
    }})
    return dev, auth


def start_setup(p, code=CODE):
    p.locator("#passkeyToggle").tap()
    p.locator("dialog [name=current]").fill(code)
    p.locator("dialog [type=submit]").tap()


def register(p):
    start_setup(p)
    p.get_by_role("button", name="作成する", exact=True).tap()
    p.get_by_role("button", name="復号を確認", exact=True).tap()
    expect(p.locator("#passkeyToggle")).to_have_attribute("aria-checked", "true")


def check(browser, url):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                              timezone_id="Asia/Tokyo", locale="ja-JP")
    ctx.set_default_timeout(8500)
    p = ctx.new_page()
    p.clock.install()
    errors, network = [], []
    p.on("pageerror", lambda error: errors.append(str(error)))
    ctx.on("request", lambda r: network.append((r.method, r.url, r.post_data)))
    dev, auth = authenticator(ctx, p)
    loc = p.locator
    p.goto(url + "#new")
    login(p, True)
    loc("[name=name]").fill("架空の顔認証試験")
    loc("[name=title]").fill("テスト用交換")
    loc("footer button").tap()
    loc('a[href^="#photos/"]').tap()
    loc("[capture]").set_input_files(ROOT / "icon.png")
    expect(loc(".gallery img")).to_have_js_property("naturalWidth", 512)
    loc("nav [href='#settings']").tap()
    original = vault(p)
    assert len(original["hashes"]) == 2 and original["binding"] is None
    Upgrade.old = False
    p.reload()
    expect(loc(".bar")).to_contain_text("0.3.4")
    login(p)
    expect(loc("#offline")).to_contain_text("準備完了")
    expect(loc("#passkeyToggle")).to_have_text("オフ")
    start_setup(p, secrets.token_urlsafe(24))
    expect(loc("#access")).to_be_visible()
    assert vault(p) == original
    login(p)
    loc("nav [href='#settings']").tap()
    start_setup(p)
    expect(loc("dialog")).to_contain_text("作成する")
    loc("dialog .cancel").tap()
    assert vault(p) == original
    # 作成できても認証時に PRF が返らない組合せを模擬。
    start_setup(p)
    p.get_by_role("button", name="作成する", exact=True).tap()
    expect(loc("dialog")).to_contain_text("復号を確認")
    p.evaluate("""() => {
      const proto = PublicKeyCredential.prototype;
      const original = proto.getClientExtensionResults;
      proto.getClientExtensionResults = function() {
        proto.getClientExtensionResults = original;
        return {};
      };
    }""")
    p.get_by_role("button", name="復号を確認", exact=True).tap()
    expect(loc("#passkeyStatus")).to_contain_text("PRF")
    expect(loc("#passkeyHelp")).to_be_visible()
    assert vault(p) == original
    print("OK missing assertion PRF does not enable unlock")
    register(p)
    stored = vault(p)
    assert stored["hashes"] == original["hashes"]
    assert stored["binding"] == dict(fields=["box", "id", "input", "iv", "spki", "version"],
                                      size=48, iv=12, seed=32, visible=False)
    expect(loc("#toast")).to_be_hidden()
    screenshot(p, "passkey-settings")
    print("OK existing 0.3 data unchanged, wrong passcode and cancel, verified PRF registration")
    loc("#lock").tap()
    expect(loc("#passkeyUnlock")).to_be_visible()
    screenshot(p, "passkey-gate")
    # 検証待ちの間に画面を離れると認証要求を打ち切る。
    dev.send("WebAuthn.setAutomaticPresenceSimulation", {**auth, "enabled": False})
    loc("#passkeyUnlock").tap()
    expect(loc("#passkeyUnlock")).to_be_disabled()
    p.evaluate("""() => {
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    expect(loc("#passkeyUnlock")).to_be_enabled()
    expect(loc("#access")).to_be_visible()
    dev.send("WebAuthn.setAutomaticPresenceSimulation", {**auth, "enabled": True})
    print("OK interrupted passkey request stays locked")
    for flag in ("isBadUV", "isBadUP", "isBogusSignature"):
        dev.send("WebAuthn.setResponseOverrideBits", {**auth, flag: True})
        loc("#passkeyUnlock").tap()
        expect(loc("#passkeyUnlock")).to_be_enabled()
        expect(loc("[role=alert]")).to_contain_text("パスキーで解除できません")
        expect(loc("body")).not_to_contain_text("架空の顔認証試験")
        dev.send("WebAuthn.setResponseOverrideBits", {**auth, flag: False})
    login(p)
    loc("#lock").tap()
    ctx.set_offline(True)
    p.reload()
    loc("#passkeyUnlock").tap()
    expect(loc("#list strong")).to_contain_text("架空の顔認証試験")
    loc('nav [href="#settings"]').tap()
    loc("#idleToggle").tap()
    expect(loc("#idleToggle")).to_have_attribute("aria-checked", "true")
    p.clock.fast_forward(301000)
    expect(loc("#access")).to_be_visible()
    loc("#passkeyUnlock").tap()
    loc("#list a").tap()
    loc('a[href^="#photos/"]').tap()
    expect(loc(".gallery img")).to_have_js_property("naturalWidth", 512)
    loc(".back").tap()
    loc('a[href$="/survey"]').tap()
    loc("[name=notes]").fill("架空の現調メモ")
    expect(loc("[data-draft-status]")).to_have_text("下書き保存済み")
    loc("#lock").tap()
    loc("#passkeyUnlock").tap()
    p.get_by_text("入力を再開", exact=True).tap()
    expect(loc("[name=notes]")).to_have_value("架空の現調メモ")
    loc("footer button").tap()
    expect(loc(".tag")).to_be_visible()
    loc("nav [href='#settings']").tap()
    with p.expect_download() as download:
        loc("[data-action=backup]").tap()
        phrase(p, True)
    payload = unpack(p, download.value.path())
    assert payload["jobs"][0]["notes"] == "架空の現調メモ"
    assert len(payload["photos"]) == 1 and set(payload) == {"version", "customers", "jobs", "photos"}
    ctx.set_offline(False)
    print("OK rejected invalid UV/UP/signature, passcode fallback, offline unlock, photo, draft and backup")
    # 保存済みの鍵を改変。正しい WebAuthn 署名でも復号できない。
    p.evaluate("""async () => new Promise(resolve => {
      const request = indexedDB.open('boo-work-master');
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction('state','readwrite');
        const store = tx.objectStore('state'), req = store.get('passkey');
        req.onsuccess = () => {
          const record = req.result;
          new Uint8Array(record.box)[0] ^= 1;
          store.put(record,'passkey');
        };
        tx.oncomplete = () => { db.close(); resolve(); };
      };
    })""")
    p.reload()
    loc("#passkeyUnlock").tap()
    expect(loc("[role=alert]")).to_contain_text("パスキーで解除できません")
    login(p)
    before = vault(p)
    start_setup(p)
    expect(loc("#passkeyToggle")).to_have_attribute("aria-checked", "false")
    assert vault(p) == {**before, "binding": None}
    p.reload()
    expect(loc("#access")).to_be_visible()
    expect(loc("#passkeyUnlock")).to_be_hidden()
    login(p)
    register(p)
    dev.send("WebAuthn.clearCredentials", auth)
    loc("#lock").tap()
    loc("#passkeyUnlock").tap()
    expect(loc("[role=alert]")).to_contain_text("パスキーで解除できません")
    login(p)
    expect(loc("#list strong")).to_contain_text("架空の顔認証試験")
    assert all(method == "GET" and not body and "?" not in target and
               target.startswith((url, "blob:", "data:")) for method, target, body in network)
    assert not errors, errors
    print("OK corrupted wrapped key, disable/re-enable, missing passkey, no external data requests")
    ctx.close()


def fallback(browser, url):
    ctx = browser.new_context(has_touch=True)
    p = ctx.new_page()
    p.set_default_timeout(7000)
    authenticator(ctx, p, False)
    p.goto(url + "#settings")
    login(p, True)
    start_setup(p)
    p.get_by_role("button", name="作成する", exact=True).tap()
    expect(p.locator("#passkeyStatus")).to_contain_text("登録できません")
    assert vault(p)["binding"] is None
    p.add_init_script("Object.defineProperty(window,'PublicKeyCredential',{value:undefined})")
    p.reload()
    login(p)
    toggle = p.locator("#passkeyToggle")
    expect(toggle).to_be_enabled()
    expect(p.locator("#passkeyStatus")).to_contain_text("Safari")
    toggle.tap()
    expect(p.locator("#passkeyHelp")).to_be_visible()
    expect(p.locator("dialog")).to_be_hidden()
    p.evaluate("""() => {
      history.replaceState(null, '', '?sample=fictional#settings');
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true, value: {writeText: async text => { window.testCopy = text; }}
      });
    }""")
    p.locator("#copyAppLink").tap()
    expect(p.locator("#copyStatus")).to_contain_text("コピーしました")
    assert p.evaluate("window.testCopy") == url
    p.evaluate("Object.defineProperty(navigator, 'clipboard', {value:undefined})")
    p.locator("#copyAppLink").tap()
    expect(p.locator("#copyStatus a")).to_have_attribute("href", url)
    assert vault(p)["binding"] is None
    toggle.tap()
    expect(p.locator("#passkeyHelp")).to_be_hidden()
    print("OK unsupported browser shows Safari help and copies only the base link")
    ctx.close()


def unreliable_preflight(browser, url):
    ctx = browser.new_context(has_touch=True, is_mobile=True, viewport={"width": 390, "height": 844})
    p = ctx.new_page()
    p.set_default_timeout(6500)
    authenticator(ctx, p)
    p.add_init_script("""
      PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = async () => false;
      PublicKeyCredential.getClientCapabilities = async () => ({'extension:prf': false});
    """)
    p.goto(url + "#settings")
    login(p, True)
    register(p)
    p.add_init_script("""
      PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = () => new Promise(() => {});
      PublicKeyCredential.getClientCapabilities = () => new Promise(() => {});
    """)
    p.reload()
    p.locator("#passkeyUnlock").tap()
    start_setup(p)
    expect(p.locator("#passkeyToggle")).to_have_text("オフ")
    p.locator("#passkeyToggle").tap()
    expect(p.locator("dialog [name=current]")).to_be_visible()
    p.locator("dialog .cancel").tap()
    assert vault(p)["binding"] is None
    print("OK inaccurate or stalled advisory checks do not block verified registration or unlock")
    p.evaluate("""() => {
        Object.defineProperty(navigator, "credentials", {configurable:true, get() {
          throw new DOMException("Restricted", "SecurityError");
        }});
    }""")
    p.locator("nav [href='#home']").tap()
    expect(p.locator(".start")).to_be_visible()
    p.locator("nav [href='#settings']").tap()
    expect(p.locator("#passkeyStatus")).to_contain_text("制限")
    p.locator("#passkeyToggle").tap()
    expect(p.locator("#passkeyHelp")).to_be_visible()
    p.add_init_script("Object.defineProperty(navigator, 'credentials', {value: undefined})")
    p.reload()
    login(p)
    p.locator("#passkeyToggle").tap()
    expect(p.locator("#passkeyHelp")).to_be_visible()
    for width in (320, 375, 390, 430):
        p.set_viewport_size({"width": width, "height": 844})
        assert p.evaluate("document.documentElement.scrollWidth <= innerWidth")
    screenshot(p, "no-browser")
    print("OK no credential API, guidance visible on small screens")
    ctx.close()


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), Upgrade) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        try:
            url = f"http://localhost:{server.server_port}{PREFIX}"
            check(browser, url)
            fallback(browser, url)
            unreliable_preflight(browser, url)
        finally:
            browser.close()
            server.shutdown()
