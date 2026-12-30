#!/usr/bin/env python3
"""Render the Mofang mark into Chrome extension icon sizes (Pillow, 4x supersampling)."""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "extension" / "icons"
OUT.mkdir(parents=True, exist_ok=True)


def render(size: int) -> Image.Image:
    scale = size / 64.0
    ss = 4
    s = size * ss
    k = s / 64.0
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=14 * k, fill=(20, 18, 15, 255))
    d.rounded_rectangle([12 * k, 12 * k, 52 * k, 52 * k], radius=5 * k, fill=(195, 74, 44, 255))
    white = (255, 248, 242, 255)
    # Typographic bars from public/icon.svg
    d.rounded_rectangle([20 * k, 22 * k, 44 * k, 26 * k], radius=1 * k, fill=white)
    d.rounded_rectangle([20 * k, 31 * k, 37 * k, 35 * k], radius=1 * k, fill=white)
    d.rounded_rectangle([20 * k, 40 * k, 31 * k, 44 * k], radius=1 * k, fill=white)
    # Arrow
    d.rounded_rectangle([34 * k, 33.5 * k, 40 * k, 37.5 * k], radius=0.8 * k, fill=white)
    d.polygon([(40 * k, 31 * k), (45 * k, 35.5 * k), (40 * k, 40 * k)], fill=white)
    return img.resize((size, size), Image.LANCZOS)


for sz in (16, 32, 48, 128):
    render(sz).save(OUT / f"icon-{sz}.png")
    print(f"icon-{sz}.png")
