#!/usr/bin/env python3
"""Generate bundled TrueType CJK font subsets (SIL OFL 1.1) for offline fallback.

Sources (npm registry tarballs, all SIL OFL 1.1):
  - @expo-google-fonts/noto-sans-sc  (400Regular, 700Bold hinted TTF)
  - @expo-google-fonts/noto-serif-sc (400Regular, 700Bold hinted TTF)
  - @expo-google-fonts/lxgw-wenkai-tc (400Regular LXGW WenKai hinted TTF, covers GB2312)
  - @fontpkg/zhuque-fangsong-technical-preview (Zhuque FangSong Regular TTF, SIL OFL 1.1)

Output: public/fonts/*.ttf (TrueType glyf, hinting preserved where present) + LICENSE-FONTS.txt.
Run with fonttools installed, e.g. inside conda env tb:
  python scripts/subset-fonts.py
"""
import io
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path

from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public/fonts"
OUT.mkdir(parents=True, exist_ok=True)

SOURCES = [
    ("@expo-google-fonts/noto-sans-sc", "package/400Regular/NotoSansSC_400Regular.ttf"),
    ("@expo-google-fonts/noto-sans-sc", "package/700Bold/NotoSansSC_700Bold.ttf"),
    ("@expo-google-fonts/noto-serif-sc", "package/400Regular/NotoSerifSC_400Regular.ttf"),
    ("@expo-google-fonts/noto-serif-sc", "package/700Bold/NotoSerifSC_700Bold.ttf"),
    ("@expo-google-fonts/lxgw-wenkai-tc", "package/400Regular/LXGWWenKaiTC_400Regular.ttf"),
    ("@fontpkg/zhuque-fangsong-technical-preview", "package/ZhuqueFangsong-Regular.ttf"),
]


def fetch_tarball(pkg: str) -> bytes:
    import json
    for base in ("https://registry.npmmirror.com", "https://registry.npmjs.org"):
        try:
            meta_url = f"{base}/{pkg}/latest"
            with urllib.request.urlopen(meta_url, timeout=30) as r:
                meta = json.loads(r.read().decode("utf-8"))
            with urllib.request.urlopen(meta["dist"]["tarball"], timeout=120) as r:
                return r.read()
        except Exception:
            continue
    raise SystemExit(f"无法下载字体源包：{pkg}")


chars = set(chr(c) for c in range(0x20, 0x7F))
for hi in range(0xA1, 0xF8):
    for lo in range(0xA1, 0xFF):
        try:
            chars.add(bytes([hi, lo]).decode("gb2312"))
        except Exception:
            pass
chars.update("•…—–‘’“”·×÷±≈≠≤≥∞√∑∏π℃°′″№→←↑↓↔⇒⇔✓✔✕✖■□▲△▼▽◆◇○●★☆※§¶©®™€£¥")


def run_subset(src: Path, dst: Path, char_file: Path, extra_unicodes: str) -> None:
    subprocess.run([
        sys.executable, "-m", "fontTools.subset", str(src),
        f"--text-file={char_file}",
        f"--unicodes={extra_unicodes}",
        "--layout-features=kern,liga,calt,ccmp,locl",
        "--name-IDs=0,1,2,3,4,6,13,14",
        "--name-legacy",
        f"--output-file={dst}",
    ], check=True)


def main() -> None:
    tarballs: dict[str, bytes] = {}
    with tempfile.TemporaryDirectory(prefix="mofang-fonts-") as tmp:
        work = Path(tmp)
        members: dict[str, Path] = {}
        for pkg, member in SOURCES:
            if pkg not in tarballs:
                tarballs[pkg] = fetch_tarball(pkg)
            key = member
            if key not in members:
                with tarfile.open(fileobj=io.BytesIO(tarballs[pkg]), mode="r:gz") as tf:
                    data = tf.extractfile(member).read()
                local = work / Path(member).name
                local.write_bytes(data)
                members[key] = local

        char_file = work / "charset.txt"
        char_file.write_text("".join(sorted(chars)), encoding="utf-8")
        full_cjk_chars = set(chars)
        for start, end in ((0x3400, 0x4DBF), (0x4E00, 0x9FFF)):
            full_cjk_chars.update(chr(cp) for cp in range(start, end + 1))
        full_cjk_file = work / "charset-cjk-full.txt"
        full_cjk_file.write_text("".join(sorted(full_cjk_chars)), encoding="utf-8")

        jobs = [
            ("NotoSansSC_400Regular.ttf", "NotoSansSC-Regular.ttf", False, True),
            ("NotoSansSC_700Bold.ttf", "NotoSansSC-Bold.ttf", False, True),
            ("NotoSerifSC_400Regular.ttf", "NotoSerifSC-Regular.ttf", False, True),
            ("NotoSerifSC_700Bold.ttf", "NotoSerifSC-Bold.ttf", False, True),
            ("LXGWWenKaiTC_400Regular.ttf", "LXGWWenKai-Regular.ttf", False, False),
            ("ZhuqueFangsong-Regular.ttf", "ZhuqueFangSong-Regular.ttf", True, False),
        ]
        only = set(sys.argv[1:])
        for src_name, out_name, ascii_cjk_only, full_cjk in jobs:
            if only and out_name not in only:
                continue
            dst = OUT / out_name
            cf = full_cjk_file if full_cjk else char_file
            if ascii_cjk_only:
                cjk = sorted(c for c in chars if "\u4e00" <= c <= "\u9fff")
                cf = work / "fs-charset.txt"
                cf.write_text("".join(chr(c) for c in range(0x20, 0x7F)) + "".join(cjk), encoding="utf-8")
                run_subset(members[[k for k in members if k.endswith(src_name)][0]], dst, cf, "")
            else:
                run_subset(
                    members[[k for k in members if k.endswith(src_name)][0]], dst, cf,
                    "U+00A0-00FF,U+2000-206F,U+2190-21FF,U+2200-22FF,U+2460-24FF,U+25A0-25FF,U+3000-303F,U+FF00-FFEF",
                )
            f = TTFont(str(dst))
            has_hint = any(t in f for t in ("fpgm", "prep", "cvt "))
            print(f"{out_name}: {dst.stat().st_size / 1e6:.2f} MB hinting={has_hint}")

        # License bundle: reuse full OFL 1.1 text from Noto package.
        with tarfile.open(fileobj=io.BytesIO(tarballs["@expo-google-fonts/noto-sans-sc"]), mode="r:gz") as tf:
            ofl_text = tf.extractfile("package/LICENSE_FONT").read().decode("utf-8")
        ofl_text = "\n".join(line.rstrip() for line in ofl_text.splitlines()) + "\n"
        lxgw_font = TTFont(str(members[[k for k in members if k.endswith("LXGWWenKaiTC_400Regular.ttf")][0]]))
        lxgw_copy = lxgw_font["name"].getDebugName(0) or "LXGW WenKai Project"
        header = (
            "Bundled fallback fonts for 墨方 PDF (subset builds, TrueType outlines)\n"
            "====================================================================\n\n"
            "1. Noto Sans SC / Noto Serif SC subsets\n"
            "   Copyright 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'.\n"
            "   Source: Google Fonts Noto Sans SC / Noto Serif SC (@expo-google-fonts packages).\n\n"
            "2. LXGW WenKai subset (LXGWWenKai-Regular.ttf)\n"
            f"   {lxgw_copy}\n"
            "   Based on Klee One by FONTDASU; LXGW WenKai Project (SIL OFL 1.1).\n\n"
            "3. Zhuque FangSong subset (ZhuqueFangSong-Regular.ttf)\n"
            "   Copyright 2023 JadeFoci (璇玑造字), SIL Open Font License 1.1.\n\n"
            "All fonts above are licensed under the SIL Open Font License, Version 1.1:\n\n"
        )
        (OUT / "LICENSE-FONTS.txt").write_text(header + ofl_text, encoding="utf-8")


if __name__ == "__main__":
    main()
