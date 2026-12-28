#!/usr/bin/env python3
"""Mac の台本（みのりペイントの scripts/daily/flyer.py など）の合言葉を、台本用の鍵に置き換える。

使い方: python3 tools/migrate_tool_key.py <みのりペイントのフォルダ>
切り替えの受付中（Apps Script の startMigration の後）に1回だけ実行する。鍵も合言葉も画面に出さない。
台本は secrets/map_tool_passcode.txt をそのまま読むので、台本の直しは要らない。
"""
import json, os, re, secrets, sys, urllib.request
from pathlib import Path


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = Path(sys.argv[1])
    path = root / "secrets" / "map_tool_passcode.txt"
    pending = root / "secrets" / "map_tool_key.pending"
    url = re.search(r'^GAS = "([^"]+)"', (root / "scripts" / "daily" / "flyer.py").read_text(encoding="utf-8"), re.M)
    if not url:
        sys.exit("flyer.py に接続先が見つかりません")
    lines = path.read_text(encoding="utf-8").splitlines()
    at = next((i for i, l in enumerate(lines) if l.strip() and not l.strip().startswith("#")), None)
    if at is None:
        sys.exit("合言葉のファイルが空です")
    old = lines[at].strip()
    if re.fullmatch(r"dk_[0-9a-f]{64}", old):
        sys.exit("すでに台本用の鍵になっています")
    # 返事が届かなくても同じ鍵で送り直せるように、先に保存する
    if not pending.exists():
        write(pending, "dk_" + secrets.token_hex(32))
    key = pending.read_text().strip()
    body = {"action": "enroll", "apiKey": old, "deviceKey": key, "kind": "tool", "name": "Mac の台本", "userAgent": "migrate_tool_key.py"}
    req = urllib.request.Request(url.group(1), data=json.dumps(body).encode(), headers={"User-Agent": "migrate-tool-key"})
    with urllib.request.urlopen(req, timeout=120) as res:
        reply = json.load(res)
    if not reply.get("success"):
        sys.exit(f"登録できませんでした: {reply.get('error')}")
    lines[at] = key
    write(path, "\n".join(lines) + "\n")
    pending.unlink()
    print("台本用の鍵に置き換えました")


def write(path, text):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:  # 通信の文にはURLや鍵が混じることがあるので、種類だけ出す
        sys.exit(f"失敗しました（{type(e).__name__}）。何度でもやり直せます")
