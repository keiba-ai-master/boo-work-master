"""実データを使わず、保存境界とロック前後の挙動を確かめる。"""
import json
import os
import secrets
import shutil
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from browser import App, CODE, PHRASE, PREFIX, ThreadingHTTPServer, fixture, login, phrase, unpack


def inspect_vault(page):
    return page.evaluate("""() => new Promise((resolve, reject) => {
      const request = indexedDB.open('boo-work-master');
      request.onerror = reject;
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction(db.objectStoreNames);
        const info = {version: db.version};
        for (const name of tx.objectStoreNames) {
          const q = tx.objectStore(name).getAll();
          q.onsuccess = () => {
            info[name] = q.result.map(value => ({
              fields: Object.keys(value).sort(),
              boxed: value.box instanceof ArrayBuffer && value.iv?.length === 12,
              salt: value.salt?.length, revision: value.revision
            }));
          };
        }
        tx.oncomplete = () => { db.close(); resolve(info); };
      };
    })""")


def screenshot(p, name):
    if os.getenv("TEST_OUTPUT"):
        p.screenshot(path=str(Path(os.environ["TEST_OUTPUT"], name + ".png")))


def check(browser, url):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True,
                              has_touch=True, locale="ja-JP", timezone_id="Asia/Tokyo")
    ctx.set_default_timeout(6000)
    p = ctx.new_page()
    p.clock.install()
    errors, dialogs, requests = [], [], []
    p.on("pageerror", lambda error: errors.append(str(error)))
    p.on("dialog", lambda dialog: (dialogs.append(dialog.message), dialog.accept()))
    ctx.on("request", lambda r: requests.append((r.method, r.url, r.post_data)))
    loc = p.locator
    # 同じ保存領域に残っている 0.2 の IndexedDB と、内容の異なる 0.1 原本を再現する。
    p.goto(url + "manifest.json")
    p.evaluate("""async () => {
      const c = document.createElement('canvas');
      c.width = 320; c.height = 240;
      const image = await new Promise(resolve => c.toBlob(resolve, 'image/jpeg'));
      localStorage.setItem('boo-v1', JSON.stringify([{id:'old', name:'架空原本', stage:'問い合わせ'}]));
      await new Promise((resolve, reject) => {
        const q = indexedDB.open('boo-work-master', 1);
        q.onupgradeneeded = () => {
          q.result.createObjectStore('state').put({
            revision: 4, version: 2, customers: [{id:'a', name:'架空テスト02', phone:'000-0000-0000'}],
            jobs: [{id:'b', customerId:'a', stage:'契約', checks:{}, history:[], model:'TEST-MODEL'}],
            photos: [{id:'c', jobId:'b', at:new Date().toISOString(), category:'銘板'}]
          },'current');
          q.result.createObjectStore('images').put(image,'c');
        };
        q.onsuccess = () => { q.result.close(); resolve(); };
        q.onerror = reject;
      });
    }""")
    p.goto(url + "#job/b")
    expect(loc("#access")).to_be_visible()
    screenshot(p, "access")
    assert inspect_vault(p)["version"] == 1
    expect(loc("body")).not_to_contain_text("架空テスト02")
    # 移行中の画像書き込みを中断しても旧版の記録は残る。
    p.evaluate("""() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(...args) {
        if (this.name === 'images') {
          IDBObjectStore.prototype.put = put;
          throw new DOMException('Test failure', 'QuotaExceededError');
        }
        return put.apply(this,args);
      };
    }""")
    for key in ["secret", "repeat"]:
        loc(f"[name={key}]").fill(CODE)
    loc("#access [type=submit]").click()
    expect(loc("[role=alert]")).to_contain_text("移行できません")
    assert "架空原本" in p.evaluate("localStorage.getItem('boo-v1')")
    before = inspect_vault(p)
    assert before["version"] == 1 and "drafts" not in before
    assert "customers" in before["state"][0]["fields"] and len(before["images"]) == 1
    login(p, True)
    expect(loc("main")).to_contain_text("架空テスト02")
    assert p.evaluate("localStorage.getItem('boo-v1')") is None
    records = inspect_vault(p)
    assert records["version"] == 2
    assert len(records["state"]) == 2 and len(records["images"]) == 1
    for row in records["state"] + records["images"]:
        assert row["boxed"] and set(row["fields"]) <= {"box", "iv", "format", "revision", "salt"}
    loc('a[href^="#photos/"]').tap()
    expect(loc(".gallery img")).to_have_js_property("naturalWidth", 320)
    loc(".back").tap()
    loc('a[href$="/survey"]').tap()
    expect(loc("[name=width]")).to_have_attribute("inputmode", "decimal")
    loc("[name=width]").fill("706")
    loc("[name=notes]").fill("入力中の試験メモ")
    expect(loc("[data-draft-status]")).to_have_text("下書き保存済み")
    assert inspect_vault(p)["drafts"][0]["boxed"]
    print("OK failed migration rollback, 0.2 images and 0.1 archive, encrypted state and draft")
    loc("#lock").tap()
    expect(loc("#access")).to_be_visible()
    expect(loc("body")).not_to_contain_text("架空テスト02")
    assert not loc("[data-image], [name=notes]").count()
    loc("#access [name=secret]").fill(secrets.token_urlsafe(20))
    loc("#access [type=submit]").tap()
    expect(loc("[role=alert]")).to_contain_text("解除できません")
    # パスコード照合の最中に画面を離れてすぐ戻っても、古い認証結果で解錠しない。
    loc("#access [name=secret]").fill(CODE)
    p.evaluate("""() => {
      document.querySelector('#access').requestSubmit();
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    expect(loc("#access [type=submit]")).to_be_enabled()
    expect(loc("body")).not_to_contain_text("架空テスト02")
    print("OK interrupted unlock stays locked")
    p.goto(url + "#job/b")
    expect(loc("#access")).to_be_visible()
    login(p)
    p.get_by_text("入力を再開", exact=True).tap()
    expect(loc("[name=notes]")).to_have_value("入力中の試験メモ")
    expect(loc("[name=width]")).to_have_value("706")
    loc("[data-tab=dates]").tap()
    group = loc("[data-panel=dates] .dateGroup").first
    group.get_by_text("明日", exact=True).tap()
    assert loc("[name=survey]").input_value()
    loc("[name=surveyTime]").fill("09:20")
    group.get_by_text("時刻を消す", exact=True).tap()
    expect(loc("[name=surveyTime]")).to_have_value("")
    group.get_by_text("日程を消す", exact=True).tap()
    expect(loc("[name=survey]")).to_have_value("")
    for width, height in [(320, 568), (375, 667), (430, 932), (390, 844)]:
        p.set_viewport_size({"width": width, "height": height})
        group = loc("[data-panel=dates] .dateGroup").last
        group.scroll_into_view_if_needed()
        assert p.evaluate("""() => {
          const rect = s => document.querySelector(s).getBoundingClientRect();
          const panes = rect('.panes');
          return document.documentElement.scrollWidth <= innerWidth &&
            rect('.tabs').y >= 0 && panes.y >= rect('.tabs').bottom && panes.bottom <= rect('footer').y + 1 &&
            rect('footer').bottom <= innerHeight + 1 &&
            rect('[name=due]').bottom <= panes.bottom + 1;
        }"""), width
    print("OK tab, input and save bar separation at 320, 375, 390, 430px")
    p.evaluate("document.querySelector('.panes').scrollTop = 0")
    screenshot(p, "dates")
    loc("footer button").tap()
    expect(loc(".tag")).to_have_text("契約")
    assert not inspect_vault(p)["drafts"]
    p.clock.fast_forward(301000)
    expect(loc("#lock")).to_be_visible()
    loc('nav [href="#settings"]').tap()
    expect(loc("#idleToggle")).to_have_attribute("aria-checked", "false")
    loc("#idleToggle").tap()
    expect(loc("#idleToggle")).to_have_attribute("aria-checked", "true")
    p.clock.fast_forward(301000)
    expect(loc("#access")).to_be_visible()
    login(p)
    loc('nav [href="#settings"]').tap()
    expect(loc("#idleToggle")).to_have_attribute("aria-checked", "true")
    loc("#idleToggle").tap()
    expect(loc("#idleToggle")).to_have_attribute("aria-checked", "false")
    p.evaluate("""() => {
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    expect(loc("main")).to_be_hidden()
    p.clock.fast_forward(31000)
    p.evaluate("""() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    expect(loc("#access")).to_be_visible()
    login(p)
    print("OK wrong passcode, hash guard, draft recovery, date controls, manual, idle and background lock")
    loc('nav [href="#settings"]').tap()
    loc("[data-action=backup]").tap()
    loc("dialog [name=current]").fill(secrets.token_urlsafe(20))
    for name in ["secret", "repeat"]:
        loc(f"dialog [name={name}]").fill(PHRASE)
    loc("dialog [type=submit]").tap()
    expect(loc("#access")).to_be_visible()
    login(p)
    loc('nav [href="#settings"]').tap()
    with p.expect_download() as download:
        loc("[data-action=archive]").tap()
        phrase(p, True)
    assert unpack(p, download.value.path())[0]["name"] == "架空原本"
    with p.expect_download() as download:
        loc("[data-action=backup]").tap()
        phrase(p, True)
    text = download.value.path().read_text()
    assert all(value not in text for value in ["架空テスト02", "TEST-MODEL", "jpeg", CODE, PHRASE])
    original = json.loads(text)
    corrupt = {**original, "box": original["box"][4:]}
    for value, key in [(original, CODE), (corrupt, PHRASE)]:
        loc("input[type=file]:not([data-legacy])").set_input_files(fixture(value))
        phrase(p, value=key)
        expect(loc("main")).to_have_js_property("inert", False)
        assert "復元できない" in dialogs[-1]
        expect(loc("main")).to_contain_text("写真 1枚")
    # 復元の暗号処理中にロックした場合、旧セッションの一括置換を止める。
    p.evaluate("""() => {
      const original = crypto.subtle.encrypt.bind(crypto.subtle);
      crypto.subtle.encrypt = async (...args) => {
        crypto.subtle.encrypt = original;
        await new Promise(resolve => {
          window.releaseWrite = resolve;
          document.body.dataset.writeTest = 'paused';
        });
        const result = await original(...args);
        document.body.dataset.writeTest = 'encrypted';
        return result;
      };
    }""")
    loc("[data-legacy]").set_input_files(fixture([{"id": "old", "name": "架空置換", "stage": "契約"}]))
    expect(loc("body")).to_have_attribute("data-write-test", "paused")
    loc("#lock").tap()
    p.evaluate("window.releaseWrite()")
    expect(loc("body")).to_have_attribute("data-write-test", "encrypted")
    login(p)
    expect(loc("#list strong")).to_contain_text("架空テスト02")
    assert inspect_vault(p)["state"][0]["revision"] == records["state"][0]["revision"] + 1
    assert len(inspect_vault(p)["images"]) == 1
    print("OK lock cancels pending replacement")
    # 解錠した他タブからの手動ロックが、このタブにも届く。
    second = ctx.new_page()
    second.goto(url)
    login(second)
    second.locator("#lock").click()
    expect(loc("#access")).to_be_visible()
    expect(loc("main")).not_to_contain_text("写真 1枚")
    second.close()
    print("OK manual lock propagated between tabs")
    assert not errors, errors
    assert all(method == "GET" and not body and "?" not in target and
               target.startswith((url, "blob:", "data:")) for method, target, body in requests)
    ctx.close()
    # 別の保存領域・別の端末用パスコードに復元。
    dest = browser.new_context()
    p = dest.new_page()
    p.on("dialog", lambda dialog: dialog.accept())
    p.goto(url + "#settings")
    dest_code = secrets.token_urlsafe(20)
    login(p, True, dest_code)
    p.locator("input[type=file]:not([data-legacy])").set_input_files(fixture(original))
    phrase(p)
    p.locator("#list a").click()
    p.locator('a[href^="#photos/"]').click()
    expect(p.locator(".gallery img")).to_have_js_property("naturalWidth", 320)
    assert inspect_vault(p)["images"][0]["boxed"]
    print("OK separate encrypted archive, wrong phrase, tamper rejection, encrypted cross-profile restore, static GET only")
    # 暗号文破損を保存領域内で模擬。正しいパスコードでも破損した内容は表示しない。
    for name in ("images", "state"):
        p.evaluate("""name => new Promise((resolve, reject) => {
          const req = indexedDB.open('boo-work-master');
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction(name, 'readwrite');
            const request = tx.objectStore(name).openCursor();
            request.onsuccess = () => {
              const cursor = request.result;
              const row = cursor.value;
              new Uint8Array(row.box)[0] ^= 1;
              cursor.update(row);
            };
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onabort = reject;
          };
        })""", name)
        p.reload()
        if name == "images":
            login(p, code=dest_code)
            expect(p.locator(".gallery img")).to_have_attribute("alt", "写真を読み込めません")
        else:
            p.locator("#access [name=secret]").fill(dest_code)
            p.locator("#access [type=submit]").click()
            expect(p.locator("[role=alert]")).to_contain_text("解除できません")
            expect(p.locator("body")).not_to_contain_text("架空テスト02")
    print("OK local photo and record ciphertext corruption rejected")
    dest.close()


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), App) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        try:
            check(browser, f"http://127.0.0.1:{server.server_port}{PREFIX}")
        finally:
            browser.close()
            server.shutdown()
