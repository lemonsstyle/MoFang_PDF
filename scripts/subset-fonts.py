#!/usr/bin/env python3
"""Create compact CJK font subsets for PDF embedding.

Sources: Ubuntu package fonts-noto-cjk (Noto Sans/Serif CJK, face index 2 = SC).
Coverage: ASCII, Latin-1, common punctuation/symbols, CJK punctuation, full GB2312.
Output: public/fonts/*.otf (lazy-loaded by the app, embedded with pdf-lib/fontkit).
"""
import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "fonts"
OUT.mkdir(parents=True, exist_ok=True)

FACES = [
    ("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", 2, "NotoSansSC-Regular.otf"),
    ("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 2, "NotoSansSC-Bold.otf"),
    ("/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc", 2, "NotoSerifSC-Regular.otf"),
    ("/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc", 2, "NotoSerifSC-Bold.otf"),
]

chars = set(chr(c) for c in range(0x20, 0x7F))
for hi in range(0xA1, 0xF8):
    for lo in range(0xA1, 0xFF):
        try:
            chars.add(bytes([hi, lo]).decode("gb2312"))
        except Exception:
            pass
# Extra symbols frequently used in documents and UI copy.
chars.update("•…—–‘’“”·×÷±≈≠≤≥∞√∑∏π℃°′″№→←↑↓↔⇒⇔✓✔✕✖■□▲△▼▽◆◇○●★☆※§¶©®™€£¥←→")
char_file = ROOT / ".font-charset.txt"
char_file.write_text("".join(sorted(chars)), encoding="utf-8")

unicodes = (
    "U+0020-007E,U+00A0-00FF,U+2000-206F,U+2190-21FF,U+2200-22FF,"
    "U+2460-24FF,U+25A0-25FF,U+3000-303F,U+FF00-FFEF,U+00D7,U+00F7"
)

for src, index, name in FACES:
    if not os.path.exists(src):
        raise SystemExit(f"missing source font: {src} (apt-get install fonts-noto-cjk)")
    out = OUT / name
    cmd = [
        "pyftsubset", src,
        f"--font-number={index}",
        f"--text-file={char_file}",
        f"--unicodes={unicodes}",
        "--layout-features=*",
        "--no-hinting",
        "--desubroutinize",
        "--name-IDs=1,2,3,4,6",
        f"--output-file={out}",
    ]
    subprocess.run(cmd, check=True)
    print(f"{name}: {out.stat().st_size / 1e6:.2f} MB")

char_file.unlink(missing_ok=True)
