"""Regenerate every site icon from the single brand source image.

The old favicon.svg pointed at ``app-icon.png`` with ``<image href=...>``.
Browsers render favicons as isolated image documents, so that external
reference never loads and the icon came out blank. Everything below is
self-contained instead: the SVG embeds the raster as a data URI, and the ICO /
PNG files carry the pixels directly.

Run from the repository root:

    python scripts/build_web_icons.py

The source of truth is ``cmd/client/SubmodHub/build/appicon.png``; every size
below is derived from it, so there is only one image to maintain.
"""

import base64
import io
from pathlib import Path

from PIL import Image, ImageDraw

SOURCE = Path('cmd/client/SubmodHub/build/appicon.png')
# Web site and desktop shell ship the same icons; keep both in sync.
TARGETS = (Path('web/public'), Path('clients/desktop/public'))
# The radius the hand-written SVG used: rx=14 of 64 -> 21.875%.
RADIUS_RATIO = 14 / 64


def rounded(image: "Image.Image", radius_ratio: float = RADIUS_RATIO) -> "Image.Image":
    """Square image inside a rounded mask, corners transparent."""
    size = image.size
    mask = Image.new('L', size, 0)
    draw = ImageDraw.Draw(mask)
    inset = max(1, round(size[0] * radius_ratio))
    draw.rounded_rectangle((0, 0, size[0] - 1, size[1] - 1), radius=inset, fill=255)
    out = image.convert('RGBA')
    out.putalpha(mask)
    return out


def png_bytes(image: "Image.Image") -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format='PNG', optimize=True)
    return buffer.getvalue()


def main() -> None:
    source = Image.open(SOURCE).convert('RGB')
    print('source', source.size)

    # ICO: one file, the four sizes Windows and browsers actually ask for.
    ico_sizes = [(16, 16), (32, 32), (48, 48), (64, 64)]
    icon = rounded(source.resize((256, 256), Image.LANCZOS))
    ico = io.BytesIO()
    icon.save(ico, format='ICO', sizes=ico_sizes)
    ico_bytes = ico.getvalue()

    small = png_bytes(rounded(source.resize((32, 32), Image.LANCZOS)))
    # apple-touch-icon must stay opaque: iOS composites it onto white itself.
    touch = png_bytes(source.resize((180, 180), Image.LANCZOS))
    big = png_bytes(rounded(source.resize((512, 512), Image.LANCZOS)))

    # Self-contained SVG: the raster travels inside the file, so no fetch is
    # needed and the favicon cannot come out blank again.
    embedded = base64.b64encode(png_bytes(source.resize((64, 64), Image.LANCZOS))).decode('ascii')
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="RezeHub">\n'
        '  <defs>\n'
        '    <clipPath id="round"><rect width="64" height="64" rx="14"/></clipPath>\n'
        '  </defs>\n'
        f'  <image href="data:image/png;base64,{embedded}" x="0" y="0" width="64" height="64" '
        'preserveAspectRatio="xMidYMid slice" clip-path="url(#round)"/>\n'
        '</svg>\n'
    )

    for target in TARGETS:
        target.mkdir(parents=True, exist_ok=True)
        (target / 'favicon.ico').write_bytes(ico_bytes)
        (target / 'app-icon.png').write_bytes(small)
        (target / 'apple-touch-icon.png').write_bytes(touch)
        (target / 'favicon.svg').write_bytes(svg.encode('utf-8'))
        print(target, 'written')

    # Only the web site hosts the 512px manifest icon.
    web = TARGETS[0]
    (web / 'icon-512.png').write_bytes(big)
    print(web / 'icon-512.png', 'written')


if __name__ == '__main__':
    main()