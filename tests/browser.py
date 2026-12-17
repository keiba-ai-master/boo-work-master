"""架空データだけで、サブディレクトリ配信と端末内の業務フローを検証する。"""
import base64
import copy
import hashlib
import json
import os
import shutil
import secrets
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from mimetypes import guess_type
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PREFIX = "/boo-work-master/"


class App(BaseHTTPRequestHandler):
    def do_GET(self):
        name = self.path.removeprefix(PREFIX) or "index.html"
        if "/" in name or not name.endswith((".html", ".js", ".json", ".png", ".css")) or not (ROOT / name).is_file():
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", guess_type(name)[0])
        self.end_headers()
        self.wfile.write((ROOT / name).read_bytes())

    def log_message(self, *args):
        pass


CODE = secrets.token_urlsafe(20)
PHRASE = secrets.token_urlsafe(22)


def login(p, create=False, code=CODE):
    p.locator("#access [name=secret]").fill(code)
    if create:
        p.locator("#access [name=repeat]").fill(code)
    p.locator("#access [type=submit]").click()
    expect(p.locator("#access")).to_have_count(0)


def phrase(p, create=False, value=PHRASE):
    p.locator("dialog [name=secret]").fill(value)
    if create:
        p.locator("dialog [name=current]").fill(CODE)
        p.locator("dialog [name=repeat]").fill(value)
    p.locator("dialog [type=submit]").click()


def unpack(p, path):
    text = path.read_text()
    assert "customers" not in text and "image/jpeg" not in text
    return p.evaluate("""async ([input, secret]) => {
      const {decryptBackup} = await import('./crypto.js');
      return decryptBackup(input, secret);
    }""", [json.loads(text), PHRASE])


def fixture(value):
    return {"name": "test.json", "mimeType": "application/json", "buffer": json.dumps(value).encode()}


def stored_photo_type(page, photo_id):
    # アプリの表示状態に頼らず、IndexedDB 内の画像本体の有無を確認する。
    return page.evaluate("""id => new Promise((resolve, reject) => {
        const request = indexedDB.open("boo-work-master");
        request.onerror = reject;
        request.onsuccess = () => {
            const db = request.result;
            const read = db.transaction("images").objectStore("images").get(id);
            read.onsuccess = () => resolve(read.result?.box instanceof ArrayBuffer ? "encrypted" : null);
            read.onerror = reject;
            db.close();
        };
    })""", photo_id)


def startup(browser, url):
    ctx = browser.new_context(viewport={"width": 375, "height": 812}, is_mobile=True)
    p = ctx.new_page()
    p.goto(url)
    login(p, True)
    p.locator(".start a").click()
    p.locator("[name=name]").fill("初回テスト")
    p.locator("footer button").click()
    expect(p.locator("h1")).to_have_text("初回テスト")
    p.reload()
    login(p)
    expect(p.locator("h1")).to_have_text("初回テスト")
    ctx.close()
    ctx = browser.new_context()
    p = ctx.new_page()
    p.add_init_script("if(!sessionStorage.seed){localStorage.setItem('boo-v1','broken');sessionStorage.seed='1'}")
    p.goto(url)
    login(p, True)
    expect(p.locator("h1")).to_have_text("データを開けません")
    assert p.evaluate("localStorage.getItem('boo-v1')") == "broken"
    p.on("dialog", lambda dialog: dialog.accept())
    p.locator("input[type=file]").set_input_files(fixture([{"id": "old", "name": "架空復旧", "stage": "契約"}]))
    login(p, True)
    expect(p.locator("#list strong")).to_have_text("架空復旧")
    p.reload()
    login(p)
    expect(p.locator("#list strong")).to_have_text("架空復旧")
    assert p.evaluate("localStorage.getItem('boo-v1')") is None
    ctx.close()
    print("OK clean startup, broken legacy protection and recovery")


def photo_privacy(browser, url):
    ctx = browser.new_context(viewport={"width": 375, "height": 812}, is_mobile=True, has_touch=True)
    ctx.set_default_timeout(5000)
    requests, dialogs = [], []
    ctx.on("request", lambda r: requests.append((r.method, r.url)))
    p = ctx.new_page()

    def cancel(dialog):
        dialogs.append(dialog.message)
        dialog.dismiss()

    p.on("dialog", cancel)
    p.goto(url + "#new")
    login(p, True)
    loc = p.locator
    marker = "FICTIONAL-TEST-ONLY"
    loc("[name=name]").fill("<em>" + marker + "</em>")
    loc("[name=site]").fill("架空現場" * 16)
    loc("footer button").tap()
    expect(loc("h1")).to_have_text("<em>" + marker + "</em>")
    assert not loc("main em").count()
    loc("[data-action=removeJob]").tap()
    assert "削除" in dialogs[-1]
    loc('a[href^="#photos/"]').tap()
    # 縦長の合成JPEG。APP1 に実在しない識別文字列を足し、保存後に残らないことを検証。
    encoded = p.evaluate("""() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 2400;
      return canvas.toDataURL('image/jpeg').split(',')[1];
    }""")
    jpg = base64.b64decode(encoded)
    comment = b"Exif\0\0" + marker.encode()
    raw = jpg[:2] + b"\xff\xe1" + (len(comment) + 2).to_bytes(2, 'big') + comment + jpg[2:]
    picker = loc('input[type=file]:not([capture])')
    picker.set_input_files({"name": "invalid.jpg", "mimeType": "image/jpeg", "buffer": b"invalid"})
    expect(loc("main")).to_have_js_property("inert", False)
    assert "画像を読み込めません" in dialogs[-1]
    for i in range(3):
        loc("[name=category]").select_option(index=i)
        loc("[name=note]").fill("架空画像" + str(i))
        picker.set_input_files({"name": "test.jpg", "mimeType": "image/jpeg", "buffer": raw})
        expect(loc(".gallery img")).to_have_count(i + 1)
    loc(".gallery a").first.tap()
    expect(loc(".preview")).to_have_js_property("naturalHeight", 1920)
    expect(loc(".preview")).to_have_js_property("naturalWidth", 960)
    loc("[name=note]").fill("メモ変更")
    loc("footer button").tap()
    expect(loc(".gallery")).to_have_count(3)
    loc('nav [href="#settings"]').tap()
    with p.expect_download() as download:
        loc("[data-action=backup]").tap()
        phrase(p, True)
    backup = unpack(p, download.value.path())
    assert len(backup["photos"]) == 3
    assert "メモ変更" in {photo["note"] for photo in backup["photos"]}
    for photo in backup["photos"]:
        output = base64.b64decode(photo["image"].split(",")[1])
        assert marker.encode() not in output and b"Exif\0\0" not in output
    loc("input[data-legacy]").set_input_files(fixture([{"id": "sample", "stage": "発注", "name": "架空"}]))
    expect(loc("main")).to_have_js_property("inert", False)
    assert "置き換えますか" in dialogs[-1]
    p.reload()
    login(p)
    expect(loc("main")).to_contain_text("写真 3枚")
    assert all(method == "GET" and marker not in target and "?" not in target and
               target.startswith((url, "blob:", "data:")) for method, target in requests)
    print("OK synthetic portrait photos, size, metadata, escaping, canceled deletion and canceled restore")
    ctx.close()


def exercise(browser, url):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, locale="ja-JP",
                              has_touch=True, is_mobile=True, timezone_id="Asia/Tokyo")
    ctx.set_default_timeout(4500)
    errors, dialogs, external = [], [], []
    ctx.on("page", lambda page: page.on("pageerror", lambda e: errors.append(str(e))))
    ctx.on("request", lambda r: external.append(r.url) if not r.url.startswith((url, "blob:", "data:")) else None)
    p = ctx.new_page()

    def handle(dialog):
        dialogs.append(dialog.message)
        dialog.accept()

    p.on("dialog", handle)
    loc = p.locator

    def click(selector):
        loc(selector).first.click()

    def fill(key, value):
        loc(f'[name="{key}"]').fill(value)

    def visible(selector):
        expect(loc(selector).first).to_be_visible()

    def fit():
        assert p.evaluate("document.documentElement.scrollWidth <= innerWidth"), p.url

    def upload(value):
        loc('input[data-legacy]').set_input_files(fixture(value))

    old = [dict(id="old-1", name="架空テスト", stage="現調予定", address="テスト住所",
                phone="", model="test-000", notes="\n<b>テスト</b>", survey="2028-02-29")]
    p.add_init_script(f"if (!sessionStorage.seed) {{ localStorage.setItem('boo-v1', JSON.stringify({json.dumps(old)})); sessionStorage.seed='1' }}")
    p.goto(url)
    login(p, True)
    visible("#list .entry")
    click('nav [href="#settings"]')
    expect(loc("#offline")).to_have_text("オフライン利用：準備完了")
    click('nav [href="#home"]')
    assert p.evaluate("localStorage.getItem('boo-v1')") is None
    loc("#q").fill("ＴＥＳＴ-000")
    click("#list a")
    click('a[href$="/survey"]')
    expect(loc('[name=notes]')).to_have_value("\n<b>テスト</b>")
    fill("path", "701")
    click("footer button")
    visible('a[href^="#sheet/"]')
    print("OK 0.1 migration and search")
    click('nav [href="#customers"]')
    loc("#q").fill("該当なし")
    expect(loc("#list .entry")).to_have_count(0)
    loc("#q").fill("テスト住所")
    click("#list a")
    click('a[href^="#new/"]')
    fill("title", "架空の交換案件")
    click('[data-tab=survey]')
    fill("model", "TEST-XYZ")
    fill("power", "確認中")
    click('[data-tab=progress]')
    loc("[name=stage]").select_option(label="工事確定")
    loc("[name=check0]").select_option(label="済")
    fill("action", "再確認")
    fill("follow", "2020-01-01")
    click('[data-tab=dates]')
    fill("work", "2028-02-29")
    fill("workTime", "13:30")
    fill("delivery", "2028-02-28")
    click("footer button")
    visible('a[href^="#sheet/"]')
    expect(loc("main")).to_contain_text("2028-02-29 13:30")
    expect(loc("main")).to_contain_text("済")
    click('a[href^="#sheet/"]')
    expect(loc(".paper")).to_contain_text("TEST-XYZ")
    expect(loc(".paper")).to_contain_text("要確認")
    p.emulate_media(media="print")
    expect(loc("nav")).to_be_hidden()
    if browser.browser_type.name == "chromium":
        pdf = p.pdf(prefer_css_page_size=True)
        assert pdf.startswith(b"%PDF")
        if os.getenv("TEST_OUTPUT"):
            Path(os.environ["TEST_OUTPUT"], "sheet.pdf").write_bytes(pdf)
    p.emulate_media(media="screen")
    click(".back")
    click('a[href^="#customer/"]')
    expect(loc(".entry")).to_have_count(2)
    expect(loc('[data-action="removeCustomer"]')).to_have_count(0)
    click('a[href^="#person/"]')
    fill("name", "架空・更新")
    click("footer button")
    expect(loc(".entry strong")).to_have_text(["架空・更新 · 架空の交換案件", "架空・更新"])
    click("nav [href='#home']")
    visible(".late .entry")
    click(".stats a:nth-child(3)")
    expect(loc("#list .entry")).to_have_count(1)
    click("#list a")
    print("OK shared customer, survey, progress, overdue, print")
    click('a[href^="#photos/"]')
    loc("[name=category]").select_option(label="銘板")
    fill("note", "試験画像")
    loc("[capture]").set_input_files(ROOT / "icon.png")
    visible(".gallery img")
    click(".gallery a")
    # 写真一覧にも同名の分類欄がある。hashchange 後の編集フォームだけを操作する。
    visible(".preview")
    loc("[name=category]").select_option(label="現場全景")
    expect(loc("[name=category]")).to_have_value("現場全景")
    click("footer button")
    expect(loc("h3")).to_have_text("現場全景")
    p.reload()
    login(p)
    expect(loc('.gallery img')).to_have_js_property('naturalWidth', 512)
    click('nav [href="#calendar"]')
    click('[aria-label=翌月]')
    click('[aria-label=前月]')
    click('a[href="#calendar/all"]')
    expect(loc(".event")).to_have_count(4)
    click(".event.work")
    visible('a[href^="#sheet/"]')
    p.goto(url + "#calendar/2028-02-29")
    expect(loc(".event")).to_have_count(2)
    for width in [320, 375, 430, 1024]:
        p.set_viewport_size({"width": width, "height": 844})
        fit()
        click(".event.work")
        visible('a[href^="#sheet/"]')
        fit()
        click('a[href$="/dates"]')
        visible('[name=work]')
        fit()
        click("footer a")
        visible('a[href^="#sheet/"]')
        p.goto(url + "#calendar/2028-02-29")
        visible(".event")
    click('a[href^="#schedule/"]')
    loc("[name=jobId]").select_option(index=1)
    loc("[name=kind]").select_option(label="工事候補")
    expect(loc("[name=day]")).to_have_value("2028-02-29")
    fill("time", "15:30")
    click("footer button")
    expect(loc(".event")).to_have_count(3)
    expect(loc(".available")).to_contain_text("15:30")
    click('a[href^="#schedule/"]')
    loc("[name=jobId]").select_option(index=1)
    loc("[name=kind]").select_option(label="工事候補")
    fill("time", "16:15")
    click("footer button")
    expect(loc(".available")).to_contain_text("16:15")
    assert len(dialogs) == 1 and "15:30" in dialogs.pop()
    print("OK photo, calendar, viewport checks")
    p.set_viewport_size({"width": 390, "height": 844})
    ctx.set_offline(True)
    p.goto(url + "index.html")
    login(p)
    visible("#list a")
    p.goto(url)
    login(p)
    visible("#list a")
    click("#list a")
    click('a[href^="#photos/"]')
    expect(loc('.gallery img')).to_have_js_property('naturalWidth', 512)
    click('nav [href="#settings"]')
    with p.expect_download() as download:
        click("[data-action=backup]")
        phrase(p, True)
    saved = unpack(p, download.value.path())
    assert len(saved["customers"]) == 1 and len(saved["jobs"]) == 2
    assert saved["jobs"][1]["path"] == "701"
    assert saved["jobs"][1]["notes"] == old[0]["notes"]
    assert saved["photos"][0]["image"].startswith("data:image/jpeg;base64,")
    assert saved["jobs"][0]["availableTime"] == "16:15"
    assert saved["jobs"][0]["stage"] == "工事確定"
    assert not dialogs, dialogs
    # 復元途中の書き込み失敗を再現し、画像の消去も含めてロールバックする。
    p.evaluate("""() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(...args) {
        IDBObjectStore.prototype.put = put;
        throw new DOMException("Test failure", "QuotaExceededError");
      };
    }""")
    upload(old)
    expect(loc("main")).to_have_js_property("inert", False)
    assert "失敗" in dialogs[-1], dialogs
    p.reload()
    login(p)
    expect(loc("main")).to_contain_text("写真 1枚")
    image = saved["photos"][0]
    assert stored_photo_type(p, image["id"]) == "encrypted"
    prefix, encoded = image["image"].split(",")
    jpeg = base64.b64decode(encoded)
    assert hashlib.sha256(jpeg).hexdigest() == image["sha256"]
    truncated = dict(image, image=prefix + "," + base64.b64encode(jpeg[:-100]).decode())
    del truncated["sha256"]  # ハッシュのない旧バックアップ
    invalid = [
        [], [{"id": "foreign"}], [{**old[0], "width": "不正"}],
        {**saved, "jobs": [*saved["jobs"], saved["jobs"][0]]},
        {**saved, "photos": [dict(image, image=prefix + ",/9j/")]},
        {**saved, "photos": [dict(image, sha256="0" * 64)]},
        {**saved, "photos": [truncated]},
    ]
    for broken in invalid:
        before = len(dialogs)
        upload(broken)
        expect(loc("main")).to_have_js_property("inert", False)
        assert len(dialogs) == before + 1 and "復元できない" in dialogs[-1], dialogs
        expect(loc("main")).to_contain_text("写真 1枚")
        assert stored_photo_type(p, image["id"]) == "encrypted"
    upload(old)
    expect(loc("#list a")).to_have_count(1)
    click("nav [href='#settings']")
    upload(saved)
    expect(loc("#list a")).to_have_count(2)
    click("#list a")
    click('a[href^="#photos/"]')
    expect(loc('.gallery img')).to_have_js_property('naturalWidth', 512)
    click(".back")
    click("[data-action=removeJob]")
    expect(loc("#list a")).to_have_count(1)
    assert stored_photo_type(p, image["id"]) is None
    # 初期の0.2形式でも正常な JPEG は復元できる。
    previous = copy.deepcopy(saved)
    del previous["photos"][0]["sha256"]
    click("nav [href='#settings']")
    upload(previous)
    expect(loc("#list a")).to_have_count(2)
    click("#list a")
    click('a[href^="#photos/"]')
    expect(loc('.gallery img')).to_have_js_property('naturalWidth', 512)
    click(".gallery a")
    click("[data-action=removePhoto]")
    expect(loc("main")).to_contain_text("保存した写真（0）")
    assert stored_photo_type(p, image["id"]) is None
    click(".back")
    click("[data-action=removeJob]")
    expect(loc("#list a")).to_have_count(1)
    print("OK offline restart, corrupt/old/photo restore, cascade deletion")
    ctx.set_offline(False)
    other = ctx.new_page()
    other.on("dialog", handle)
    other.goto(url + "#new")
    login(other)
    other.locator("[name=name]").fill("古い画面")
    click('nav [href="#customers"]')
    click('a[href="#person"]')
    fill("name", "架空の顧客")
    click("footer button")
    visible("[data-action=removeCustomer]")
    other.locator("footer button").click()
    expect(other.locator('main')).to_have_js_property('inert', False)
    assert "別の画面" in dialogs[-1], dialogs
    expect(other.locator("[name=name]")).to_have_value("古い画面")
    click("[data-action=removeCustomer]")
    visible("#list a")
    expect(loc("#list a")).to_have_count(1)
    click("nav [href='#home']")
    click('a[href="#new"]')
    click("[data-tab=survey]")
    click("footer button")
    expect(loc("[name=name]")).to_be_focused()
    fill("name", "架空テスト")
    click("[data-tab=dates]")
    fill("workTime", "12:34")
    click("[data-tab=progress]")
    click("footer button")
    expect(loc("[name=work]")).to_be_focused()
    click("footer a")
    visible(".stats")
    assert "破棄" in dialogs[-1], dialogs
    # 別タブの復元前後でIDが一致しても、古い画面から別の画像を取得しない。
    assert p.evaluate("""async () => {
      const {getImages, StaleWorkspaceError} = await import('./storage.js');
      try { await getImages({data:{revision:0}}, ['dummy']); } catch (e) { return e instanceof StaleWorkspaceError; }
      return false;
    }""")
    assert not external, external
    assert not errors, errors
    print("OK concurrent update protection, no page errors or third-party requests")
    ctx.close()


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), App) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        engine = os.getenv("ENGINE", "chromium")
        browser = getattr(pw, engine).launch(executable_path=shutil.which(engine))
        try:
            url = f"http://127.0.0.1:{server.server_port}{PREFIX}"
            startup(browser, url)
            photo_privacy(browser, url)
            exercise(browser, url)
        finally:
            browser.close()
            server.shutdown()
