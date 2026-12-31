# Third-Party Notices

Mofang PDF (墨方 PDF) is distributed under the MIT License (see `LICENSE`). It bundles or depends on the following third-party components. Their licenses and copyright notices remain in effect; when redistributing build artifacts, keep the corresponding notices.

| Component | Version | License | Usage | Upstream |
|---|---|---|---|---|
| PDFium (via `@hyzyla/pdfium`) | PDFium + wrapper 3.x | BSD-3-Clause (PDFium) / MIT (wrapper) | PDF rendering, thumbnails, bitmaps | https://pdfium.googlesource.com/pdfium/ · https://github.com/hyzyla/pdfium |
| PDF.js (`pdfjs-dist`) | 6.x | Apache-2.0 | Positioned text extraction | https://mozilla.github.io/pdf.js/ |
| `pdf-lib` | 1.17.x | MIT | PDF structure read/write | https://pdf-lib.js.org/ |
| `@pdf-lib/fontkit` | 1.1.x | MIT | Font embedding / subsetting | https://github.com/Hopding/fontkit |
| `pdf-to-docx-browser` | 0.2.x | MIT | PDF → DOCX layout reconstruction | https://www.npmjs.com/package/pdf-to-docx-browser |
| `tesseract.js` / `tesseract.js-core` | 7.x | Apache-2.0 | Local OCR engine | https://tesseract.projectnaptha.com/ |
| `@tesseract.js-data/eng`, `@tesseract.js-data/chi_sim` | 4.0.0 best_int | MIT | OCR language data | https://github.com/naptha/tessdata |
| `fflate` | 0.8.x | MIT | ZIP packing / Flate helpers | https://github.com/101arrowz/fflate |
| `idb` | 8.x | ISC | IndexedDB wrapper | https://github.com/jakearchibald/idb |
| `zustand` | 5.x | MIT | State management | https://github.com/pmndrs/zustand |
| `@dnd-kit/*` | 6.x / 10.x / 3.x | MIT | Drag-and-drop sorting | https://dndkit.com/ |
| `lucide-react` | 1.x | ISC | Icons | https://lucide.dev/ |
| `react`, `react-dom`, `react-router-dom` | 19.x / 7.x | MIT | UI runtime & routing | https://react.dev/ |
| Noto Sans SC / Noto Serif SC (subsetted) | 2022 | SIL OFL 1.1 | Embedded CJK fonts (`public/fonts/*.ttf`) | https://github.com/notofonts/noto-cjk |
| Newsreader, IBM Plex Mono (`@fontsource/*`) | 5.x | SIL OFL 1.1 | UI Latin fonts | https://fontsource.org/ |

Build/test tooling (not shipped at runtime): Vite, Tailwind CSS, TypeScript, Vitest, Playwright, tsx — MIT / Apache-2.0.

Notes:
- Bundled assets include copies of PDFium, Tesseract.js core, and their language data. See `node_modules/@hyzyla/pdfium/THIRD_PARTY_NOTICES.md` and `node_modules/tesseract.js/LICENSE.md` for full upstream notices.
- The Noto SC fonts in `public/fonts/` cover CJK Unified Ideographs and Extension A plus common punctuation/symbols; LXGW WenKai and Zhuque FangSong cover GB2312. They remain under the SIL Open Font License 1.1.

## Bundled fallback fonts (in `public/fonts/*.ttf`, SIL Open Font License 1.1)

- Noto Sans SC / Noto Serif SC subsets — Google Fonts / Adobe (`@expo-google-fonts/noto-sans-sc`, `@expo-google-fonts/noto-serif-sc`), OFL-1.1.
- LXGW WenKai subset (`LXGWWenKai-Regular.ttf`) — LXGW WenKai Project, based on Klee One by FONTDASU, OFL-1.1.
- Zhuque FangSong subset (`ZhuqueFangSong-Regular.ttf`) — Copyright 2023 JadeFoci (璇玑造字), OFL-1.1.

Full license text and copyright notices ship alongside the fonts in `public/fonts/LICENSE-FONTS.txt`.
