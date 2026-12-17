"""コミット予定の内容だけを検査し、指定時は公開用14ファイルを新規フォルダに書き出す。"""
import argparse
import hashlib
import re
import subprocess
import sys
from pathlib import Path

PUBLIC = set("""
index.html icon.png manifest.json style.css sw.js app.js model.js forms.js photos.js
storage.js ui.js security.js crypto.js passkey.js
""".split())
ALLOWED = PUBLIC | set("""
.gitignore .githooks/pre-commit _config.yml README.md docs/design.md docs/roadmap.md
docs/review-pr1.md docs/security.md tests/browser.py tests/model.test.mjs tests/pages.py
tests/webkitgtk.py tests/security.py tests/recovery.py tests/passkey.py tests/crypto.test.mjs tools/check_public.py
""".split())
ICON = "e72f6b2331d9266788e1f68c70bd56730a46d085c70ebb138d36ddebf0df30cb"
PATTERNS = {
    "秘密鍵・認証情報": r"-----BEGIN [\w ]*PRIVATE KEY|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|AKIA[A-Z0-9]{16}|AIza[\w-]{30,}|sk-[\w-]{20,}|Bearer\s+[\w.-]{12,}",
    "固定の資格情報": r'''(?:pass(?:word|code)|token|api[_-]?key|secret|authorization)["']?\s*[:=]\s*["'][^"'\n]{5,}["']''',
    "メールアドレス": r"[\w.+-]+@[\w.-]+\.\w{2,}",
    "電話番号": r"(?<!\d)(?:0\d{1,4}[-ー ]?\d{1,4}[-ー ]?\d{3,4}|\+81[0-9 -]{8,})(?!\d)",
    "住所": r"〒\s*\d|(?:東京都|北海道|[一-龠]{2,3}[府県])[一-龠ぁ-んァ-ヶ]{1,12}[区市町村郡]",
    "価格": r"[¥￥]\s*\d|\d[\d,]*\s*円|(?:仕入|原価|cost|price|単価)[^\n]{0,9}\d{2,}",
    "埋め込みデータ": r"[A-Za-z0-9+/]{100,}",
}


def findings(path, data):
    if path not in ALLOWED:
        return ["許可リスト外のパス"]
    if path == "icon.png":
        return [] if hashlib.sha256(data).hexdigest() == ICON else ["未確認のアイコン"]
    try:
        text = data.decode("utf-8")
    except UnicodeError:
        return ["バイナリ"]
    if path in {"tests/pages.py", "tests/security.py"}:
        text = text.replace("-".join("0" * n for n in (3, 4, 4)), "")
    hits = [name for name, pattern in PATTERNS.items() if re.search(pattern, text, re.I)]
    if path in PUBLIC and re.search(r"https?://|\b(?:XMLHttpRequest|sendBeacon|WebSocket)\b", text):
        hits.append("通信先を要確認")
    return hits


def git(*args):
    return subprocess.check_output(["git", *args])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    staged = {}
    errors = []
    for record in git("ls-files", "-s", "-z").split(b"\0"):
        if not record:
            continue
        attributes, raw_path = record.split(b"\t", 1)
        path = raw_path.decode()
        mode, oid, stage = attributes.decode().split()
        if stage != "0" or mode not in {"100644", "100755"}:
            errors.append(f"{path} 未解決または通常ファイル以外")
            continue
        data = git("cat-file", "blob", oid)
        staged[path] = data
        errors.extend(f"{path} {label}" for label in findings(path, data))
    for missing in PUBLIC - staged.keys():
        errors.append(f"{missing} 配信用ファイル不足")
    if errors:
        print("要確認。内容を確認し機密情報を除いてください。", *errors, sep="\n", file=sys.stderr)
        return 1
    print(f"対象 {len(staged)} ファイル、公開候補 {len(PUBLIC)} ファイル。既知パターンの検出なし。")
    if args.output:
        args.output.mkdir(exist_ok=False)
        for name in sorted(PUBLIC):
            (args.output / name).write_bytes(staged[name])
    return 0


if __name__ == "__main__":
    sys.exit(main())
