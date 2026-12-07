#!/usr/bin/env python3
"""Back up a SubmodHub tag catalog (main tags + child tags).

The catalog is admin-owned state that lives inside the settings snapshot, so it
is not covered by any file in this repository. This script pulls the live
catalog from the public endpoint (GET /api/v1/tags) and writes a restore-ready
bundle:

  tags-api.json          the raw endpoint response, exactly as served
  tag-catalog.json       catalog-only portable document (format-tagged, so a
                         stray file is rejected instead of being imported as
                         full settings)
  restore-payload.json   the PATCH body for /api/v1/admin/settings
  tree.txt / tree.md     human-readable hierarchy with descriptions
  RESTORE.md             how to put it back
  manifest.json          provenance + sha256 of every file

Usage:
  python scripts/backup_tags.py                       # back up the test server
  python scripts/backup_tags.py --api http://HOST:8082
  python scripts/backup_tags.py --verify             # diff live vs newest backup

Exit code 0 means the bundle was written (or the diff ran); 1 means the fetch
failed or the on-disk bundle did not match what was served.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_API = "http://100.72.137.92:18082"
BACKUP_ROOT = os.path.join("backups", "tags")
PORTABLE_FORMAT = "submodhub-tag-catalog"
PORTABLE_VERSION = 1


def fetch_catalog(api: str, lang: str, timeout: float) -> dict:
    url = api.rstrip("/") + "/api/v1/tags"
    if lang:
        url += "?" + urllib.parse.urlencode({"lang": lang})
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def catalog_only(groups: list) -> list:
    """Strip the resolved label/description_text convenience fields.

    Those are derived per request language; keeping them would make a restored
    document depend on whichever language happened to back it up. name,
    display_name and description are the stored truth.
    """
    out = []
    for group in groups:
        entry = {"name": group["name"]}
        if group.get("display_name"):
            entry["display_name"] = group["display_name"]
        if group.get("description"):
            entry["description"] = group["description"]
        children = []
        for child in group.get("children") or []:
            c = {"name": child["name"]}
            if child.get("display_name"):
                c["display_name"] = child["display_name"]
            if child.get("description"):
                c["description"] = child["description"]
            children.append(c)
        if children:
            entry["children"] = children
        out.append(entry)
    return out


def text_of(localized, lang: str = "zh") -> str:
    if not localized:
        return ""
    return localized.get(lang) or next(iter(localized.values()), "")


def render_tree(groups: list, lang: str) -> tuple[str, str]:
    """Plain-text and markdown rendering of the hierarchy."""
    lines = []
    md = ["# 标签目录（主标签 / 子标签）", ""]
    for group in groups:
        desc = text_of(group.get("description"), lang)
        children = group.get("children") or []
        lines.append("MAIN %s%s" % (group["name"], ("  — " + desc) if desc else ""))
        md.append("## %s" % group["name"])
        if desc:
            md.append("")
            md.append(desc)
        if children:
            md.append("")
            for child in children:
                cdesc = text_of(child.get("description"), lang)
                md.append("- **%s**%s" % (child["name"], ("：" + cdesc) if cdesc else ""))
                lines.append("   CHILD %s%s" % (child["name"], ("  — " + cdesc) if cdesc else ""))
        else:
            md.append("")
            md.append("_（无子标签）_")
        lines.append("")
        md.append("")
    return "\n".join(lines).rstrip() + "\n", "\n".join(md).rstrip() + "\n"


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def write_json(path: str, payload) -> None:
    with io.open(path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2, sort_keys=False)
        fh.write("\n")


def write_text(path: str, text: str) -> None:
    with io.open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)


def newest_bundle(root: str) -> str | None:
    if not os.path.isdir(root):
        return None
    names = sorted(d for d in os.listdir(root) if os.path.isdir(os.path.join(root, d)))
    return os.path.join(root, names[-1]) if names else None


def summarize(groups: list) -> dict:
    return {
        "main_tags": len(groups),
        "child_tags": sum(len(g.get("children") or []) for g in groups),
        "names": [g["name"] for g in groups],
        "children": {g["name"]: [c["name"] for c in (g.get("children") or [])] for g in groups},
        "languages": sorted({lang for g in groups for lang in (g.get("description") or {})}
                            | {lang for g in groups for lang in (g.get("display_name") or {})}
                            | {lang for g in groups for c in (g.get("children") or [])
                               for lang in (c.get("description") or {})}),
    }


def do_backup(api: str, lang: str, out_root: str, timeout: float) -> str:
    live = fetch_catalog(api, lang, timeout)
    groups = live.get("groups") or []
    if not groups:
        raise SystemExit("endpoint returned no groups; refusing to write an empty backup")

    revision = live.get("revision")
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    name = "%s-rev%s" % (stamp, revision if revision is not None else "x")
    out_dir = os.path.join(out_root, name)
    os.makedirs(out_dir, exist_ok=True)

    # 1. raw response, untouched
    write_json(os.path.join(out_dir, "tags-api.json"), live)

    # 2. catalog-only portable document
    catalog = catalog_only(groups)
    write_json(os.path.join(out_dir, "tag-catalog.json"), {
        "format": PORTABLE_FORMAT,
        "version": PORTABLE_VERSION,
        "exported_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": api.rstrip("/"),
        "source_revision": revision,
        "tag_catalog": catalog,
    })

    # 3. PATCH body for the admin settings endpoint. `revision` here is the value
    # the server had when the backup was taken; a restore must refetch the
    # current revision first, which RESTORE.md spells out.
    write_json(os.path.join(out_dir, "restore-payload.json"), {
        "tag_catalog": catalog,
        "revision": revision,
    })

    # 4. human-readable hierarchy
    tree_txt, tree_md = render_tree(groups, lang)
    write_text(os.path.join(out_dir, "tree.txt"), "revision=%s lang=%s\n\n%s" % (revision, live.get("lang", lang), tree_txt))
    write_text(os.path.join(out_dir, "tree.md"), tree_md)

    # 5. restore instructions
    portable = json.dumps(catalog, ensure_ascii=False)
    write_text(os.path.join(out_dir, "RESTORE.md"), RESTORE_TEMPLATE.format(
        source=api.rstrip("/"), revision=revision, name=name,
        main_tags=len(groups), child_tags=sum(len(g.get("children") or []) for g in groups),
    ))

    # 6. manifest with checksums
    files = ["tags-api.json", "tag-catalog.json", "restore-payload.json", "tree.txt", "tree.md", "RESTORE.md"]
    write_json(os.path.join(out_dir, "manifest.json"), {
        "bundle": name,
        "source": api.rstrip("/"),
        "source_revision": revision,
        "resolved_lang": live.get("lang", lang),
        "exported_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "summary": summarize(groups),
        "files": {f: {"sha256": sha256_file(os.path.join(out_dir, f)),
                      "bytes": os.path.getsize(os.path.join(out_dir, f))} for f in files},
    })
    return out_dir


RESTORE_TEMPLATE = """# 恢复这份标签目录

来源：`{source}`（备份时 revision = {revision}）
内容：{main_tags} 个主标签、{child_tags} 个子标签。

目录本身由管理员设置持有，没有独立的数据表，所以恢复就是一次设置 PATCH。
`tag_catalog` 是**整表替换**语义：提交的数组就是之后的完整目录，不在数组里的
标签名会同时从所有 mod 上被剪掉（`pruneModTagsForCatalogLocked`）。恢复旧目录
不会把已经被剪掉的 mod 标签找回来，只会还原目录本身。

## 1. 先读当前 revision

`revision` 是乐观锁，必须用服务器**当前**的值，不能用 `restore-payload.json`
里备份时的值，否则 PATCH 会因冲突被拒。

```bash
curl -sS '{source}/api/v1/tags' | python -c "import sys,json;print(json.load(sys.stdin)['revision'])"
```

## 2. 构造请求体

```bash
python - <<'PY'
import json
cat = json.load(open('tag-catalog.json', encoding='utf-8'))['tag_catalog']
json.dump({{"tag_catalog": cat, "revision": CURRENT_REVISION}},
          open('payload.json', 'w', encoding='utf-8'), ensure_ascii=False)
PY
```

## 3. 提交（需要管理员会话 cookie 与 CSRF）

```bash
curl -sS -X PATCH '{source}/api/v1/admin/settings' \\
  -H 'Content-Type: application/json' \\
  -H 'X-CSRF-Token: $CSRF' \\
  -b "session=$COOKIE" \\
  --data-binary @payload.json
```

乐观锁只在请求体的 `revision` 字段生效（`settings.go:134` 冲突时回 409
`settings_conflict`），没有 `If-Match` 头这一说。cookie 名与 CSRF 取值以
`GET /api/v1/auth/me` 的响应为准。

## 4. 复核

```bash
curl -sS '{source}/api/v1/tags' | python -c "import sys,json;d=json.load(sys.stdin);print(d['revision'], len(d['groups']))"
python scripts/backup_tags.py --verify
```

预期：`python scripts/backup_tags.py --verify` 报告与 `tag-catalog.json` 无差异。
"""


def do_verify(api: str, lang: str, out_root: str, timeout: float) -> int:
    bundle = newest_bundle(out_root)
    if not bundle:
        print("no backup bundle under %s" % out_root)
        return 1
    saved_path = os.path.join(bundle, "tag-catalog.json")
    saved = json.load(open(saved_path, encoding="utf-8"))["tag_catalog"]
    live = catalog_only(fetch_catalog(api, lang, timeout).get("groups") or [])
    if saved == live:
        print("OK: live catalog matches %s" % bundle)
        return 0
    print("MISMATCH: live catalog differs from %s" % bundle)
    saved_names = {g["name"]: [c["name"] for c in (g.get("children") or [])] for g in saved}
    live_names = {g["name"]: [c["name"] for c in (g.get("children") or [])] for g in live}
    for name in sorted(set(saved_names) | set(live_names)):
        if saved_names.get(name) != live_names.get(name):
            print("  %s: backup=%s live=%s" % (name, saved_names.get(name), live_names.get(name)))
    return 1


def main(argv: list) -> int:
    ap = argparse.ArgumentParser(description="Back up the SubmodHub tag catalog")
    ap.add_argument("--api", default=DEFAULT_API, help="API base URL (default %(default)s)")
    ap.add_argument("--lang", default="zh", help="language used for resolved labels (default %(default)s)")
    ap.add_argument("--out", default=BACKUP_ROOT, help="backup root (default %(default)s)")
    ap.add_argument("--timeout", type=float, default=20.0)
    ap.add_argument("--verify", action="store_true", help="diff the live catalog against the newest bundle")
    args = ap.parse_args(argv)

    try:
        if args.verify:
            return do_verify(args.api, args.lang, args.out, args.timeout)
        out_dir = do_backup(args.api, args.lang, args.out, args.timeout)
    except urllib.error.URLError as err:
        print("fetch failed: %s" % err)
        return 1
    print("wrote %s" % out_dir.replace(os.sep, "/"))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
