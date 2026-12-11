#!/usr/bin/env python3
"""把 web/src 的浅色调色板机械迁移到「Reze Dark」语义。

只改颜色工具类，不碰布局/字号/间距。映射按 (family, utility-kind) 分组，
因为同一个色阶在 bg / text / border 上的角色不同。

运行：python scripts/unify-theme.py [--write]
不加 --write 时只报告会改什么，以及未覆盖的 token。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB_SRC = ROOT / "web" / "src"

# kind: bg | text | border | ring | outline | divide | placeholder | accent | from | to | via | fill | stroke
MAPS: dict[str, dict[str, dict[int, str]]] = {
    "neutral": {
        # 浅色"底"→深色"底"：明度整体反转。50(最浅,页面/内嵌) → 950(页面底),
        # 100/200(浅灰,悬停/选中段) → 800/700(深色里抬起的段), 800/900(深色实心)
        # → 700/800(深色里的抬起层与控制块)。方向对了，选中项在深色里才是"比轨道亮"。
        "bg": {50: "950", 100: "800", 200: "700", 300: "600", 400: "500", 500: "500",
               600: "400", 700: "600", 800: "700", 900: "800", 950: "950"},
        "text": {50: "50", 100: "100", 200: "200", 300: "500", 400: "500", 500: "400",
                 600: "300", 700: "200", 800: "100", 900: "100", 950: "white"},
        "border": {100: "800", 200: "800", 300: "700", 400: "600", 500: "500",
                   600: "400", 700: "300", 800: "200", 900: "600", 950: "500"},
        "ring": {200: "700", 300: "600", 400: "500", 500: "400", 600: "300", 900: "200"},
        "outline": {200: "700", 300: "600", 400: "500", 500: "400", 600: "300", 900: "200"},
        "divide": {100: "800", 200: "800", 300: "700"},
        "placeholder": {400: "500", 500: "400"},
        "accent": {600: "500", 700: "400"},
    },
    "emerald": {
        "bg": {50: "950", 100: "900", 200: "800", 300: "700", 400: "400", 500: "600",
               600: "600", 700: "600", 800: "500", 900: "400", 950: "950"},
        "text": {50: "50", 100: "100", 300: "300", 400: "400", 500: "400", 600: "400", 700: "400",
                 800: "300", 900: "300", 950: "200"},
        "border": {100: "900", 200: "800", 300: "700", 400: "600", 500: "500",
                   600: "600", 700: "600", 800: "800", 900: "900"},
        "ring": {200: "800", 300: "700", 400: "600", 500: "400", 600: "500"},
        "outline": {500: "400", 600: "400", 700: "500"},
        "divide": {200: "800"},
        "placeholder": {},
        "accent": {600: "500", 700: "400"},
    },
    "rose": {
        "bg": {50: "950", 100: "900", 200: "800", 300: "700", 500: "500",
               600: "500", 700: "600", 800: "500", 900: "400", 950: "950"},
        "text": {500: "400", 600: "400", 700: "400", 800: "300", 900: "300", 950: "200"},
        "border": {100: "900", 200: "800", 300: "700", 400: "600", 500: "500",
                   600: "600", 700: "600", 800: "800", 900: "800"},
        "ring": {200: "800", 300: "700", 400: "600", 500: "400"},
        "outline": {500: "400", 600: "400", 700: "500"},
        "divide": {},
        "placeholder": {},
        "accent": {},
    },
    "amber": {
        "bg": {50: "950", 100: "900", 200: "800", 300: "700", 400: "600",
               500: "500", 600: "500", 700: "600", 800: "500", 900: "400", 950: "950"},
        "text": {400: "400", 500: "400", 600: "400", 700: "400", 800: "300",
                 900: "300", 950: "200"},
        "border": {100: "900", 200: "800", 300: "700", 400: "600", 500: "500",
                   600: "600", 700: "600", 800: "800"},
        "ring": {200: "800", 300: "700", 400: "600", 500: "400"},
        "outline": {500: "400", 600: "400", 700: "500"},
        "divide": {},
        "placeholder": {},
        "accent": {},
    },
    "sky": {
        "bg": {50: "950", 100: "900", 200: "800", 300: "700", 400: "600",
               500: "500", 600: "500", 700: "600", 800: "500", 900: "400", 950: "950"},
        "text": {400: "400", 500: "400", 600: "400", 700: "400", 800: "300",
                 900: "300", 950: "200"},
        "border": {100: "900", 200: "800", 300: "700", 400: "600", 500: "500",
                   600: "600", 700: "600", 800: "800", 900: "800"},
        "ring": {200: "800", 300: "700", 400: "600", 500: "400"},
        "outline": {500: "400", 600: "400", 700: "500"},
        "divide": {},
        "placeholder": {},
        "accent": {},
    },
    "indigo": {
        "bg": {50: "950", 100: "900"},
        "text": {700: "300", 800: "200", 900: "200"},
        "border": {100: "800", 200: "800"},
        "ring": {}, "outline": {}, "divide": {}, "placeholder": {}, "accent": {},
    },
    "violet": {
        "bg": {50: "950", 100: "900"},
        "text": {700: "300", 800: "200", 900: "200"},
        "border": {100: "800", 200: "800"},
        "ring": {}, "outline": {}, "divide": {}, "placeholder": {}, "accent": {},
    },
    "orange": {
        "bg": {50: "950", 100: "900"},
        "text": {700: "300", 800: "200", 900: "200"},
        "border": {200: "800", 100: "800"},
        "ring": {}, "outline": {}, "divide": {}, "placeholder": {}, "accent": {},
    },
}

UTILS = "bg|text|border|ring|outline|divide|placeholder|accent|from|to|via|fill|stroke"
TOKEN_RE = re.compile(
    r"(?P<prefix>(?:[a-z0-9-]+:)*)(?P<util>" + UTILS + r")-(?P<family>neutral|emerald|rose|amber|sky|indigo|violet|orange|zinc)-(?P<shade>\d{2,3})(?P<alpha>/\d{1,3})?"
)
WHITE_RE = re.compile(
    r"(?P<prefix>(?:[a-z0-9-]+:)*)(?P<util>bg|text|border|ring|divide|from|to|via|fill|stroke|accent)-white(?P<alpha>/\d{1,3})?"
)

unmapped: dict[str, int] = {}
changed: dict[str, tuple[int, int]] = {}


def fam_norm(family: str) -> str:
    return "neutral" if family == "zinc" else family


def map_token(prefix: str, util: str, family: str, shade: str, alpha: str) -> str | None:
    family = fam_norm(family)
    kind = util
    if kind in ("from", "to", "via", "fill", "stroke"):
        kind = "bg"
    table = MAPS.get(family, {}).get(kind, {})
    new = table.get(int(shade))
    if new is None:
        return None
    if new == "white":
        return f"{prefix}text-white"
    return f"{prefix}{util}-{family}-{new}{alpha}"


def repl(m: re.Match) -> str:
    orig = m.group(0)
    out = map_token(m.group("prefix"), m.group("util"), m.group("family"),
                    m.group("shade"), m.group("alpha") or "")
    if out is None:
        unmapped[orig] = unmapped.get(orig, 0) + 1
        return orig
    return out


def repl_white(m: re.Match) -> str:
    prefix, util, alpha = m.group("prefix"), m.group("util"), m.group("alpha") or ""
    if util == "bg" and alpha == "":
        return f"{prefix}bg-neutral-900"
    if util == "bg" and alpha == "/95":
        return f"{prefix}bg-neutral-900/95"
    if util == "bg" and alpha == "/60":
        return f"{prefix}bg-white/10"
    return m.group(0)


def process(text: str) -> str:
    text = TOKEN_RE.sub(repl, text)
    text = WHITE_RE.sub(repl_white, text)
    return text


def main() -> int:
    write = "--write" in sys.argv
    files = sorted([p for p in WEB_SRC.rglob("*") if p.suffix in (".ts", ".tsx")
                    and not p.name.endswith(".test.ts") and not p.name.endswith(".test.tsx")])
    for p in files:
        src = p.read_text(encoding="utf-8")
        out = process(src)
        if out != src:
            changed[str(p.relative_to(ROOT))] = (len(src), len(out))
            if write:
                p.write_text(out, encoding="utf-8")

    print(f"files changed: {len(changed)}")
    for f, _ in sorted(changed.items()):
        print("  ", f)
    if unmapped:
        print("\nUNMAPPED tokens (left unchanged):")
        for tok, n in sorted(unmapped.items(), key=lambda kv: -kv[1]):
            print(f"  {n:4d}  {tok}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
