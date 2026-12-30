#!/usr/bin/env python3
"""Generate deterministic image fixtures for tests (Pillow)."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "tests" / "fixtures"
OUT.mkdir(parents=True, exist_ok=True)

SANS_BOLD = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
SANS_REG = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
SERIF_BOLD = "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc"


def font(path, size, index=2):
    return ImageFont.truetype(path, size, index=index)


def gradient(w, h, c1, c2):
    img = Image.new("RGB", (w, h), c1)
    top = Image.new("RGB", (w, h), c2)
    mask = Image.new("L", (w, h))
    md = ImageDraw.Draw(mask)
    for y in range(h):
        md.line([(0, y), (w, y)], fill=int(255 * y / max(1, h - 1)))
    img.paste(top, (0, 0), mask)
    return img


# 1. landscape photo-like image
img = gradient(1600, 1067, (34, 58, 74), (232, 166, 110))
d = ImageDraw.Draw(img)
d.ellipse([980, 120, 1400, 540], fill=(255, 214, 153))
d.rectangle([0, 760, 1600, 1067], fill=(26, 36, 46))
d.polygon([(0, 760), (380, 520), (760, 760)], fill=(52, 78, 92))
d.polygon([(620, 760), (1040, 470), (1500, 760)], fill=(40, 62, 76))
for i in range(18):
    x = 60 + i * 86
    d.rectangle([x, 820, x + 38, 1000], fill=(240, 232, 214) if i % 2 == 0 else (78, 102, 114))
img.save(OUT / "photo-1.jpg", quality=88)

# 2. portrait PNG with alpha
img2 = Image.new("RGBA", (900, 1200), (0, 0, 0, 0))
d2 = ImageDraw.Draw(img2)
d2.rounded_rectangle([40, 40, 860, 1160], radius=48, fill=(244, 236, 220, 255))
d2.ellipse([220, 150, 680, 610], fill=(195, 74, 44, 255))
d2.ellipse([300, 230, 600, 530], fill=(255, 248, 242, 255))
d2.rectangle([140, 700, 760, 760], fill=(26, 24, 21, 255))
d2.rectangle([140, 800, 620, 836], fill=(140, 132, 118, 255))
d2.rectangle([140, 870, 680, 906], fill=(140, 132, 118, 255))
d2.text((60, 980), "MOFANG PDF 2026", font=font(SANS_BOLD, 56), fill=(26, 24, 21, 255))
img2.save(OUT / "photo-2.png")

# 3. high-detail JPEG for compression tests
noise = Image.effect_noise((2400, 1600), 48).convert("L")
colored = Image.merge(
    "RGB",
    (
        noise.point(lambda v: min(255, int(v * 0.82 + 60))),
        noise.point(lambda v: min(255, int(v * 0.95 + 20))),
        noise.point(lambda v: min(255, int(v * 0.6 + 110))),
    ),
)
cd = ImageDraw.Draw(colored)
for i in range(0, 2400, 120):
    cd.line([(i, 0), (i, 1600)], fill=(20, 30, 40), width=3)
for i in range(0, 1600, 120):
    cd.line([(0, i), (2400, i)], fill=(250, 240, 220), width=2)
colored.save(OUT / "noise-large.jpg", quality=94)

# 4. clean scanned English page (A4 @ 150 dpi)
scan = Image.new("RGB", (1240, 1754), (255, 255, 255))
sd = ImageDraw.Draw(scan)
sd.rectangle([90, 90, 1150, 1664], outline=(205, 200, 190), width=6)
sd.text((140, 150), "INVOICE", font=font(SANS_BOLD, 86), fill=(20, 20, 20))
sd.line([(140, 280), (1100, 280)], fill=(40, 40, 40), width=4)
lines = [
    ("Invoice No: 2026-0042", 440),
    ("Date: 2026-12-30", 530),
    ("Customer: ACME Corporation", 620),
    ("Total Amount: 1280.50 USD", 740),
    ("Paid in Full", 880),
]
for text, y in lines:
    sd.text((140, y), text, font=font(SANS_REG, 54), fill=(15, 15, 15))
scan.save(OUT / "scan-en.png")

# 5. clean scanned Chinese page
zh = Image.new("RGB", (1240, 1754), (255, 255, 255))
zd = ImageDraw.Draw(zh)
zd.text((140, 170), "发票", font=font(SERIF_BOLD, 110), fill=(20, 20, 20))
zd.line([(140, 330), (1100, 330)], fill=(40, 40, 40), width=4)
zd.text((140, 440), "发票号码：20261230", font=font(SANS_REG, 64, 2), fill=(15, 15, 15))
zd.text((140, 560), "合计金额：1280.50 元", font=font(SANS_REG, 64, 2), fill=(15, 15, 15))
zd.text((140, 680), "已付款", font=font(SANS_BOLD, 72, 2), fill=(15, 15, 15))
zh.save(OUT / "scan-zh.png")

print("images written to", OUT)
