# 墨方 PDF · Mofang PDF

> 运行在浏览器里的本地 PDF 工作台。整理、转换、压缩、OCR、直接改字与签名——全部由本机 CPU 与 WebAssembly 完成，文件不上传，断网也能用。

![墨方 PDF 首页](docs/screenshots/home-hero.png)

这是 `chatgpt-export_分析本地PDF转换原理.md` 所剖析的 LumosPDF 路线的完整竞品实现：**零后端、静态部署、Web Worker + WebAssembly 引擎、文档数据不进入网络层**，并在「可验证的隐私」「对象级文本编辑」「逐项处理报告」上做了更彻底的工程化。

---

## 1. 交付内容

- 完整源码：React 19 + TypeScript + Vite 8 + Tailwind CSS 4，纯静态 SPA。
- 15 个工具（整理 3、转换 6、增强 4、编辑 2，见下表）。
- 可直接部署的静态产物 `dist/`（含 Service Worker 预缓存清单与严格 CSP）。
- 自动化验证：**39 个单元测试**（Vitest）+ **29 个 Playwright E2E 测试**（真实浏览器、真实下载、离线与网络审计）+ **浏览器插件版端到端验证**（加载解压扩展并跑通 4 条工具管线），全部通过。
- 浏览器插件版：`extension/` 薄壳 + `pnpm run build:extension`，产出 `extension/dist/` 与可上传商店的 zip（零权限、安装即离线）。
- 文档与截图：`README.md`、`extension/README.md`、`docs/screenshots/`。
- 许可：项目代码以 MIT 许可发布（`LICENSE`）；第三方组件许可见 `THIRD_PARTY_NOTICES.md` 与本文第 11 节。

### 15 个工具

| 分类 | 工具 | 核心实现 | 亮点 |
|---|---|---|---|
| 整理 | 合并 PDF | pdf-lib | 多文件拖拽排序、逐文件页数报告 |
| 整理 | 拆分 PDF | pdf-lib | 逐页 / 每 N 页 / 按组 / 提取，一键 ZIP |
| 整理 | 整理页面 | PDFium WASM 缩略图 + pdf-lib | 缩略图网格拖拽重排、旋转/复制/删除、插入其他 PDF |
| 转换 | PDF 转图片 | PDFium WASM + OffscreenCanvas | 72–600 DPI、PNG/JPG、页码选择、命名模板、缩略图预览 |
| 转换 | 图片转 PDF | pdf-lib + OffscreenCanvas | JPG/PNG 直嵌、WebP/GIF 重编码、EXIF 方向校正、纸张/边距/缩放 |
| 转换 | PDF 转文本 | PDF.js 坐标 + 自研版面模型 | 行/段落合并、双栏阅读顺序、页码标记、扫描页提示 |
| 转换 | PDF 转 Word | `pdf-to-docx-browser`（MIT） | 段落/标题/表格/图片/页眉页脚/分栏重建，完整转换报告，扫描页可接本机 OCR |
| 转换 | PDF 转 Excel | 自研表格启发式 + 自研 OOXML 写入器 | 按基线与列对齐重建表格、表格预览、无表格回退文本行、数字/前导零保真 |
| 转换 | OCR 识别 | PDFium 渲染 + Tesseract.js 逐行坐标 | 中英/英文/中文，200 DPI 默认；保留原文件并直接进入 PDF 编辑，或导出 TXT/Word；置信度报告 |
| 增强 | 压缩 PDF | 自研三档压缩 | 无损重打包 / 图片 XObject 重编码 / 极限栅格化；与原文件比对，不变小则保留原文件 |
| 增强 | 添加水印 | pdf-lib + 内嵌 CJK 字体子集 | 文字/图片、居中/平铺、透明度、角度、颜色、实时近似预览 |
| 增强 | 添加页码 | pdf-lib | 六种位置、格式预设与占位符 `{n}` `{total}`、起始编号、跳过首页、旋转页适配 |
| 增强 | 元数据 | pdf-lib | 读取/编辑标题作者等，清除全部 Info 与 XMP |
| 编辑 | 编辑文本 | PDF.js 定位 + 自研内容流原位算子编辑 + PDF 字体编码器 + PDFium 真实预览 | 在原内容流位置替换字符串算子，复用原字体资源与原 `Tm/CTM/Tc/Tw/Tz/颜色`；局部字级切片不误删同行未选字符；按词/字簇做原字体与回退字体混排；Form XObject 隔离改写；插入文字与图片 |
| 编辑 | 填写与签名 | pdf-lib AcroForm + Canvas 签名板 | 文本/复选/单选/下拉/列表；手写裁边与本地签名库；拖拽/缩放签名与文字；压平导出 |

其他产品能力：全局任务队列（2 并发、进度/阶段/取消）、批量 ZIP（fflate）、IndexedDB 任务历史（刷新后仍可离线下载）、命令面板（⌘/Ctrl+K）、深浅主题、移动端适配、严格 CSP、Service Worker 离线预缓存、应用内实时网络监测面板。

![编辑文本工作室](docs/screenshots/edit-text.png)
![填写与签名工作室](docs/screenshots/fill-sign.png)
![整理页面工作室](docs/screenshots/organize.png)
![本机处理面板](docs/screenshots/privacy-drawer.png)
![深色主题](docs/screenshots/home-dark.png)
![浏览器插件版](docs/screenshots/extension-home.png)

---

## 2. 快速开始

环境自带工具链位于 `/root/autodl-tmp/pdf/.toolchain`（Node 22.24 + pnpm 10），也可使用你本机任意 Node ≥ 22.12。

### 两个 `dist` 分别是什么？本地怎么用？

| 目录 | 定位 | 怎么用 |
|---|---|---|
| `dist/` | **网站 / PWA 版**构建产物：`index.html` + `assets/` + `sw.js` + 字体/OCR 资源 | 用任意静态服务器托管（`pnpm run preview` 默认 6006 端口；线上部署到 HTTPS 静态托管）。不能直接双击 `index.html` 用 `file://` 打开（模块 Worker / Service Worker / WebCrypto 受限），也不能作为浏览器插件加载（没有 `manifest.json`） |
| `extension/dist/` | **浏览器插件版**构建产物：`manifest.json` + `background.js` + `icons/` + 同一套界面与引擎 | Chrome/Edge 打开 `chrome://extensions`（或 `edge://extensions`）→ 开启「开发者模式」→「加载已解压的扩展程序」→ 选择 `extension/dist` 文件夹；点击工具栏「墨方 PDF」图标即可使用。也可上传 `extension/releases/mofang-pdf-extension-v*.zip` 到应用商店 |

两个目录来自同一份源码：`pnpm run build` 生成网站版 `dist/`，`pnpm run build:extension` 生成插件版 `extension/dist/` 与商店 zip。**构建产物已加入 `.gitignore`，不随 Git 仓库提交**；克隆仓库后执行上面的命令即可重新生成，或从 GitHub Actions 的构建产物 / 本地已有的两个目录直接使用。

- 只想在本地用**插件版**（最省事）：直接加载 `extension/dist`，无需 Node、无需服务器，安装后即可离线使用。
- 想在本地用**网站版**：已有 `dist/` 时执行 `node scripts/serve.mjs dist 6006`（或 `pnpm run preview`），浏览器打开 `http://localhost:6006`。

```bash
export PATH=/root/autodl-tmp/pdf/.toolchain/bin:$PATH
cd /root/autodl-tmp/pdf/mofang-pdf

pnpm run preview          # 预览已构建的 dist/：http://localhost:6006
# 或
pnpm run dev              # 开发模式：http://localhost:5173
pnpm run build            # 类型检查 + Vite 构建 + 生成离线 Service Worker
pnpm run test             # Vitest 单元测试（39 个）
pnpm run e2e              # Playwright E2E（29 个，自动启动 scripts/serve.mjs）
pnpm run build:extension  # 构建浏览器插件版（extension/dist + 商店 zip）
pnpm run test:extension   # 用 Chromium 加载扩展并验证 4 条真实管线
pnpm run fixtures         # 重新生成 PDF 夹具
python3 scripts/gen-images.py  # 重新生成图片夹具（需要 Pillow）
python3 scripts/subset-fonts.py # 重新生成 CJK 字体子集（需要 fonts-noto-cjk）
```

> 本地预览：`pnpm run preview`（`scripts/serve.mjs dist 6006`），访问 `http://localhost:6006`。
> `dist/` 为纯静态产物，可部署到任意静态托管（需保证 SPA 回退到 `index.html` 与 `.wasm` 的 MIME）。

---

## 3. 如何验证「文件不上传」

这不是一句口号，而是三层可验证的约束：

1. **实时网络监测（应用内）**：`src/lib/privacy.ts` 在启动最早阶段插桩 `fetch`、`XMLHttpRequest`、`WebSocket`、`sendBeacon`，并通过 `PerformanceObserver` 收集静态资源；每个 Worker 也通过 `BroadcastChannel` 上报自己的 `fetch`。点击顶栏「本机处理」可查看：
   - 上传字节与跨域请求数（生产构建下应恒为 0）
   - 离线状态、本机资源加载数与写入请求数
   - 可展开的网络记录明细（脚本、WASM、字体等静态资源）
2. **浏览器级 CSP**：生产构建由 `vite.config.ts` 注入
   `default-src 'self'; connect-src 'self' blob: data:; worker-src 'self' blob:; script-src 'self' 'wasm-unsafe-eval'; object-src 'none' …`
   即使代码存在 bug 尝试向外部 POST，也会被浏览器直接拦截（E2E 中已实测）。
3. **Service Worker 离线证明**：首次加载后 SW 会后台缓存 50 个静态资源（约 32.5 MB，含 PDFium WASM、PDF.js、Tesseract 内核与语言包、CJK 字体）。顶栏「本机处理」显示「离线可用」后：
   - 开发者工具 Network → Offline，刷新页面；
   - 仍可执行 OCR、PDF 转图片、PDF 转 Word 等全部功能并下载结果；
   - E2E 已覆盖：**断网刷新后完成本地 OCR**、**断网导出 PNG 与 DOCX**。

自动化测试同时断言：完整转换流程中所有网络请求均为同源 GET/HEAD，无任何跨域或非 GET 请求。

---

## 4. 架构

```
┌──────────────────────────────────────────────────────────────────┐
│ 产品壳  React 19 + TS + Tailwind 4 + React Router + Zustand      │
│ 首页 / 工具页 / 三个交互工作室 / 命令面板 / 任务与隐私抽屉        │
│ 任务引擎：批量队列(2 并发) · 阶段进度 · 取消 · IndexedDB 历史    │
└───────────────┬──────────────────────────────┬───────────────────┘
                │ 类型化 Worker RPC（串行队列 + 取消 + 零拷贝传输）
   ┌────────────┴─────────┬───────────────┬────┴──────────────────┐
   ▼                      ▼               ▼                       ▼
pdfium.worker         convert.worker   text.worker            ocr.worker
@hyzyla/pdfium WASM   pdf-lib          pdfjs-dist             tesseract.js
渲染/缩略图/位图       fontkit          仅取带坐标文本         本地 eng/chi_sim
图片 XObject 压缩     pdf-to-docx-browser                     traineddata
栅格化 / OCR 位图     自研 OOXML / 版面启发式
                     内容流重写 / 表单压平
```

### 4.1 引擎选型与取舍

| 能力 | 选择 | 许可 | 说明 |
|---|---|---|---|
| PDF 渲染 / 缩略图 / 位图 | `@hyzyla/pdfium` 3.x（PDFium WASM） | MIT（封装） | 与 LumosPDF 同源思路：C++ 引擎编为 WASM；输出 RGBA，由 OffscreenCanvas 编码为 PNG/JPG |
| 结构化编辑 | `pdf-lib` 1.17 + `@pdf-lib/fontkit` | MIT | 合并/拆分/旋转/重排/水印/页码/元数据/表单/签名/内容流写回 |
| 文本坐标 | `pdfjs-dist` 6.x | Apache-2.0 | 只用于 `getTextContent()` 获取文字、基线与字体信息 |
| PDF → DOCX | `pdf-to-docx-browser` 0.2 | MIT | 零依赖、约 690 KB，重建段落/标题/列表/表格/图片/分栏/页眉页脚；支持注入 OCR 文本 |
| OCR | `tesseract.js` 7 + `@tesseract.js-data/*` | Apache-2.0 / MIT | 语言包为 `4.0.0_best_int`（eng 2.9 MB、chi_sim 1.7 MB），随应用本地分发，无 CDN |
| XLSX 生成 | 自研轻量 OOXML 写入器 + `fflate` | MIT | 内联字符串、加粗表头、冻结首行、列宽自适应、前导零/长编号保文本、数值自动转数字 |
| ZIP | `fflate` | MIT | 批量结果打包（存储模式，零额外压缩耗时） |
| 状态 / 存储 / DnD / 图标 | zustand / idb / @dnd-kit / lucide-react | MIT / ISC / MIT / ISC | 轻量、无遥测 |
| 服务器端 | 无 | — | 仅静态文件分发 |

**明确不采用的路线**：MuPDF / PyMuPDF / Pyodide（AGPL、80 MB+、首次转换 3–8 秒）。本项目的依赖全部为 MIT / Apache-2.0 / BSD / ISC / OFL，适合作为商业产品的起点。

### 4.2 文本编辑（核心难点）如何实现

LumosPDF 依赖 PDFium 对象 API + HarfBuzz + 自研排版引擎；本项目在浏览器内做了一条属于 MIT 工具链的可落地实现：

1. **定位**：`text.worker` 用 PDF.js 提取每个文本项的变换矩阵、宽度、字号、字体名与显式换行标记，保留有宽度的空白项并过滤同位置重复字形；主线程用 `buildLineSegments` 聚类基线、按间距切分文本行，叠在 PDFium 渲染的页面上。
2. **取色**：用户点选某行后，从 2× 渲染位图中采样：环带像素的众数作为背景色，原行框内高对比度像素均值作为文字颜色。
3. **内容流原位改写（默认首选）**：`src/engine/pdfTextObjects.ts` 自研流索引器，完整跟踪 `q/Q`、`cm`、Form XObject `Do`（含 `/Matrix` 与资源继承）、`BT/ET`、`Tf/Tm/Td/TD/T*/TL/Tz/Tc/Tw/Ts` 以及非描边填充色（`rg/g/k/scn`），并跳过内联图片 `BI…ID…EI`。在原算子位置直接替换字符串字节：不删除原字体资源、不改基线/旋转/字距/颜色，也未改区域的矢量底纹与文字像素保持原样。
4. **原字体编码与度量（`src/engine/fontCodec.ts`）**：Type0 `Identity-H` 用 `/ToUnicode` CMap 反向映射把 Unicode 编码回该字体自己的字符码（CID），支持 `bfchar`/`bfrange`（数组与区间形式）、`/W`/`/DW` 字宽；简单字体解析 `/Encoding`（WinAnsi/MacRoman/BaseEncoding + `/Differences` 字形名及 `uniXXXX`）与 `/Widths`，并用 `/ToUnicode` 与 WinAnsi 兜底未占用槽位。未改动的前缀/后缀直接保留原始字符串字节，局部选字不会误删同一算子里的其它文字。
5. **子集缺字的诚实处理**：原嵌入子集只含文档已有字形的轮廓。能由原字体编码的字全部留在原字体；仅对缺字的**完整西文词或连续汉字簇**（绝不在一个词中途换字体）切换到相近字体，西文优先用标准 14 字体（零嵌入字节），中文用内置 Noto（保留完整子集不做二次子集化，避免 pdf-lib CFF 二次子集化导致字形轮廓丢失）。若所有可用字体都缺该字形，则跳过并在任务报告与 `uncoveredChars` 中如实列出，绝不静默写成错字或 `.notdef` 方框。
6. **Form XObject 与多行/换行**：跨行换行、对齐或自定义字号在原 `BT…ET` 内按原局部行距与旋转矩阵写入；位于 Form XObject 内的文字若被修改，会克隆该次 `Do` 引用的 XObject 流并只替换对应 `/Xobj Do` 算子，同一 XObject 在别处的复用或其它页面完全不受影响。插入图片继续走 `pdf-lib` 嵌入。
7. **真实 PDF 渲染预览（所见即所得）**：已提交的修改在 Worker 中实时应用后用 **PDFium WASM 重新渲染修改后的 PDF** 作为页面预览（替代原来「背景色矩形盖住原字 + HTML 字体重打」的假预览），上方只叠透明点击热区用于重新选中与拖动插入项。扫描件无文字层的行（`forceCover`）仍在原图上做背景覆盖重写，并在报告中注明。
8. **报告与回退**：报告区分对象原位重写、新增文字、覆盖回退与失败项；仅当目标区域确实找不到可原位替换的文字对象或本身是扫描位图行（`forceCover`）时才使用背景覆盖，并写明原因。

> 字体与质感：默认原位复用原 PDF 字体资源，绝大多数字符字形、字重、字距与原稿一致。唯一无法完全避免差异的是「原嵌入子集不含、且回退字体覆盖的新输入字」：这类字只在其所在词/字簇内用相近字体补全并在报告中说明；若连内置回退字体也缺少某生僻字字形，会明确列出未写入字符。原稿为扫描件时覆盖重写质感取决于原扫描图清晰度。
>
> 边界：这不是 HarfBuzz 级排版引擎。单行/有限换行的替换可以保持后续内容位置不变；长文本跨段落重排、图文环绕、表格内自动撑高等能力不在范围内。遮盖回退不宣称安全级脱敏。

### 4.3 PDF → DOCX / XLSX

- **DOCX**：`convert.worker` 内直接运行 `pdf-to-docx-browser`，并把它的 `report` 转成中文统计与提示（表格数、图片数、扫描页、丢失字形、被裁剪隐藏字等）。若检测到无文字层的扫描页且用户勾选「扫描页自动 OCR」，则用 PDFium 渲染这些页 → 本机 OCR（中英）→ 带 `ocr` 映射二次转换。
- **XLSX**：`src/engine/tableExtract.ts` 基于视觉行分组与单元格间距切分，逐行检查列区间重叠来判定同一表格块，再聚类列并分配单元格；结果在任务卡片中提供表格预览。无表格时按选项回退为文本行。XLSX 由自研 OOXML 写入器生成（无额外大依赖、Worker 内无 DOM 依赖）。

### 4.4 压缩三档

- **无损**：移除页面 `/Thumb`、可选清除元数据、以对象流重新保存。
- **智能（图片重编码）**：遍历间接对象中的 Image XObject；DCTDecode 直接解码，FlateDecode 支持 DeviceRGB/DeviceGray 8-bit 与 PNG 预测器反滤波（构造 PNG 后解码）；跳过带 SMask/Mask、Indexed/CMYK、非 8-bit 的图片。等比缩到最大长边后经 OffscreenCanvas 输出优化 JPEG，仅当体积更小时替换流；逐图写报告，跳过原因归类汇总。
- **极限（栅格化）**：PDFium 按 DPI 渲染每页为 JPEG 并重新封装，页面尺寸保持不变；明确警告文字将不可选择/搜索。若压缩后反而更大，保留原文件并说明。

### 4.5 字体管线

- 构建期用 `pyftsubset` 从 Ubuntu `fonts-noto-cjk` 提取 SC 字体，覆盖 ASCII、Latin-1、常用标点/符号与 **GB2312 全集（7445 字符）**，关闭 hinting、CFF 去子程序化：Noto Sans SC Regular/Bold 各约 3.2 MB、Noto Serif SC 各约 4.5 MB；`/fonts/*.otf` 按需懒加载，由 SW 缓存。
- UI 拉丁标题/等宽元信息使用 `@fontsource/newsreader`、`@fontsource/ibm-plex-mono`（仅拉丁子集）；中文 UI 使用系统字体栈并已安装 Noto CJK 便于截图。
- 内置字体已是按需裁剪的 CFF 子集；pdf-lib 对 CFF 字体做 `subset: true` 二次子集化会产生可提取但零像素渲染的损坏字体，fontkit 的 CFF 子集编码也不可用，因此回退时仅在真正需要它的字符上保留该完整子集（不做二次子集化），绝大多数字符因直接复用原字体而不产生额外字体体积。

### 4.6 隐私、离线与安全

- **CSP** 仅在生产构建注入（开发模式不注入以保留 HMR），`wasm-unsafe-eval` 用于 PDFium / Tesseract WASM；`object-src 'none'`、`form-action 'none'`、`base-uri 'self'`。
- **Service Worker** 自研（无 Workbox 依赖）：`scripts/build-sw.mjs` 在构建后扫描 `dist/` 生成预缓存清单与内容哈希版本号；分批预缓存、`skipWaiting`、激活后清理旧版本并通知页面「离线就绪」；导航请求回退缓存 `/index.html`。
- **IndexedDB**（`idb`）：历史任务最多 40 条 / 300 MB（LRU 淘汰），只保存输出与报告，不保存输入文件；签名库可选保存手写签名；支持单条删除与清空历史。
- **取消**：队列中的任务直接移除；运行中的任务触发 `AbortController`，客户端向 Worker 发送 cancel 并在需要时终止重建 Worker；Worker 内协作式检查点 + `tick()` 让出事件循环。
- **下载**：Blob ObjectURL + `<a download>`；多文件用 fflate 即时打包 ZIP。全程无网络请求。

### 4.7 任务引擎与交互

- 每文件一个 Job；合并与图片转 PDF 作为单 Job 多文件。最多 2 个重任务并发。
- 进度阶段化显示（读取 → 解析 → 渲染/识别 → 写回），完成后展示统计网格与注意事项；失败展示中文原因与可展开技术细节。
- 三个交互工作室共用 `PdfPreview`（PDFium 会话、按 DPR 渲染、IntersectionObserver 懒加载缩略图、对象 URL 回收）。

---

## 5. 界面与设计

设计目标只有两点：**好用**，以及**简洁清晰**。视觉与信息架构按此收敛：

- **中性底色 + 单一强调色**：暖白 `#f4f4f1` / 纯白面板 / 墨色文字，只用一种低饱和松石绿（`#2e6b57`）标记主操作、选中态与进度；深色模式使用对应中性色。去掉了纸张纹理、朱砂红、金色、多色标签与投影堆叠。
- **中文界面，不掺杂装饰性英文**：去掉 `LOCAL STUDIO`、`WORKBENCH`、`TOOLS`、`SEGMENT`、`FIELDS` 等辅助英文与巨大衬线标题；仅在 PDF/PNG/DOCX/OCR 等必要技术名词处保留英文。字体改用系统中文字体栈，不再加载展示型西文字体。
- **入口即全部，一屏完成**：首页只保留三项：标题与一句说明、横向文件入口（拖入即给出下一步操作）、四组工具列表（整理 / 转换 / 增强 / 编辑）。15 个工具只在首页出现一次，全部在 1440×900 的一屏内可见，无需滚动；移除了首页的指标带、架构图、「为什么能不上传」长文与页脚。
- **工作时不保留常驻侧栏**：工具页没有左侧功能栏，顶栏只保留「返回工作台 / 当前工具」与右侧图标；整套界面没有重复的功能入口。
- **所有页面锁在一屏内**：桌面端（≥1024px）根容器固定为视口高度，页面本身不产生纵向滚动；编辑文本 / 填写签名 / 整理页面三个工作室固定高度并扩展至接近全宽，PDF 预览按可用宽高自动适配整页可见。编辑文本与填写签名采用「左工具 / 中预览 / 右列表与签章」三栏布局，把宽屏左右留白用于常驻工具：1440×900 与 1280×720 下左侧编辑工具均完整可见；小高度横屏会收起重复说明并压缩间距，不隐藏任何操作。首页与测试页均验证 `scrollHeight === innerHeight`。
- **编辑文本的字体与清晰度贴合**：加载文档时用自研流索引直接解析原字体字典、`ToUnicode` 反向编码与真实填充色、字号，默认在原位置用原字体原位改写；已提交修改由 PDFium 渲染真实结果 PDF 供预览（透明热区供再次点选），不再用采样色块遮盖原字。
- **精简工具页**：工作室页头在宽屏下使用单行布局，标题居左、说明居右；参数面板只保留核心选项，低频项统一收进「更多选项」；工作室的文本样式、颜色与开关直接呈现，不再折叠隐藏；重复的「本机处理/0 字节上传」说明、页码处重复的文件摘要、锁定提示与空结果说明全部删除；任务卡片去掉多余状态标签与重复下载按钮；工作室导出后自动打开结果抽屉。
- **克制的标记**：顶栏只保留「本机处理」入口（含离线状态小圆点与 `data-offline-ready`）、搜索、任务、主题切换；「本机处理」面板只保留上传字节、跨域请求、离线状态与默认收起的网络记录，删去大段说明与自证清单。
- **可访问性与交互**：skip link、原生控件标签关联、对话框/抽屉语义与 Esc 关闭、键盘可操作命令面板与拖拽、`prefers-reduced-motion` 降级、响应式布局。

---

## 6. 设计规范落地（design-intelligence）

产品优化以 `design-intelligence` skill（已安装到 `~/.kimi-code/skills/design-intelligence/`）为行动准则。以下改动对应到具体规则：

| 规则 | 落地方式 |
|---|---|
| PRN-003 / PRN-004 破坏性操作确认与恢复 | 删除任务记录、清空历史、清空修改、清空文件列表、删除已保存签名均提供 Toast「撤销」；工作室「重新选择」在有未导出修改时弹出确认对话框（说明会丢失什么、原文件不受影响），其余不打断操作 |
| PRN-011 一眼回答「我在哪 / 能做什么 / 能去哪」 | 顶栏「← 工作台 / 当前工具」+ 页面标题两处一致；首页工具即全部入口，工作页无侧栏干扰 |
| PRN-013 渐进式披露 | 12 个标准工具把低频字段（输出文件名、页码范围、密码、元数据开关）统一收进「更多选项」折叠区，主面板只保留影响结果的核心参数 |
| UXW-007 / UXW-010 文案与命名 | 任务完成 Toast 标题直接使用结果摘要（如「已合并 2 份文档，共 3 页」）；同一动作统一用词（移除 / 清空 / 删除 / 还原原文 / 重新选择） |
| INT-005 空结果状态 | 命令面板无结果时回显查询词，提供「清除搜索」与推荐关键词；工具首屏用步骤条说明结果区会产出什么 |
| INT-006 即时反馈与性能感知 | 首屏增加品牌骨架 `#boot`（主题感知，避免白屏）；任务进度使用 `role=progressbar`；按钮/抽屉/Toast 均有明确过渡且遵循 `prefers-reduced-motion` |
| ACC-002 / ACC-005 多通道与可访问性 | 新增「跳到主要内容」skip link；`Field` 自动把标签关联到原生输入控件；Range/Color/Number/Toggle/Select 补齐可访问名称；抽屉、命令面板、签名窗、确认框均带 `role="dialog"` / `aria-modal`；装饰图标 `aria-hidden` |
| VIS-001 / VIS-002 / VIS-011 视觉克制 | 语义色令牌统一深浅两套主题；禁用主按钮改为低对比浅底而非灰块；任务卡片单文件输出不再重复「下载」按钮；清除装饰性字符图标 |
| PLT-001 / 平台惯例 | 快捷键提示按平台显示：macOS 显示 `⌘K`，Windows/Linux 显示 `Ctrl K` |
| 功能细节（非规则） | 编辑文本新增**草稿态**：仅选择文字行不会产生「未修改的空编辑」，只有真正修改内容/样式才进入修改列表；快速切换文字行时丢弃过期取色结果；工作室重置按脏状态确认 |

设计审查未覆盖的验证项：尚未进行真实屏幕阅读器（NVDA / VoiceOver）走查，也未在 Safari / Firefox 真机逐项验证；以上在「已知局限」中保留说明。

## 7. 目录结构

```
mofang-pdf/
├─ index.html                 CSP 占位、主题预加载、manifest
├─ vite.config.ts             React/Tailwind/CSP 注入、Worker ES 格式
├─ public/
│  ├─ fonts/                  pyftsubset 生成的 Noto Sans/Serif SC 子集
│  ├─ tessdata/               eng / chi_sim traineddata.gz（best_int）
│  ├─ tesseract/              worker.min.js + simd-lstm.wasm.js
│  ├─ theme-init.js / icon.svg / icon-*.png / manifest.webmanifest
├─ scripts/
│  ├─ subset-fonts.py         字体子集化
│  ├─ gen-images.py           图片夹具（Pillow）
│  ├─ gen-fixtures.ts         PDF 夹具（pdf-lib）
│  ├─ build-sw.mjs            扫描 dist 生成 sw.js
│  └─ serve.mjs               静态服务器（SPA 回退、WASM MIME、安全响应头）
├─ src/
│  ├─ main.tsx / App.tsx      入口、路由、全局快捷键、抽屉挂载
│  ├─ pages/                  HomePage、ToolPage（懒加载路由）
│  ├─ components/             设计系统、Dropzone、FileList、JobCard/Results、
│  │                          PdfPreview、SignatureModal、抽屉、命令面板、Toast
│  ├─ tools/                  registry + 15 个工具组件 + runs.ts 管线 + useStagedFiles
│  ├─ engine/                 pdfOps、pageGeometry、watermark、pageNumbers、
│  │                          imagesToPdf、contentStream、textEdit、textLayout、
│  │                          tableExtract、xlsxWriter、compress、forms、fonts、pdfText
│  ├─ workers/                pdfium / convert / text / ocr worker
│  ├─ lib/                    rpc、backends（WorkerClient/PdfiumSession）、privacy、
│  │                          workerNet、colorSample、fileKinds、format、download、idb、range
│  ├─ store/                  jobs、ui、toasts、offline、pending
│  └─ styles/index.css        设计令牌、组件类、动画、暗色变量
├─ extension/                 浏览器插件薄壳（不复制产品源码）
│  ├─ manifest.json           MV3、零权限、CSP、图标、background
│  ├─ background.js           点击图标 → 打开扩展内工作台标签页
│  ├─ icons/                  16/32/48/128 图标
│  ├─ releases/               构建 zip（git 忽略）
│  └─ dist/                   vite build --mode extension 产物（git 忽略）
├─ tests/
│  ├─ unit/                   39 个 Vitest 用例（引擎纯逻辑）
│  ├─ e2e/                    29 个 Playwright 用例
│  └─ fixtures/               生成的 PDF / 图片夹具
├─ docs/screenshots/          界面截图（含插件版）
└─ dist/                      网站版构建产物（含 sw.js；离线缓存 50 个文件）
```

---

## 8. 测试与验证

```bash
pnpm run test            # 39 passed
pnpm run e2e             # 29 passed（生产构建 + CSP + Service Worker）
pnpm run build:extension # extension/dist（56 文件 / 32.5 MB）+ 商店 zip（20.9 MB）
pnpm run test:extension  # 扩展内 PDF→PNG / OCR / PDF→Word / 编辑文本 全部通过
```

**单元测试（Vitest）**
- 页码范围解析、合并/拆分/重排/旋转与页数尺寸
- 元数据读写与清除
- 内容流文字移除：英文/中文对象级重写、标准字体与完整内嵌字体复用、缺字回退、默认保持原字号、可选字号压缩、换行、插入保留原内容、遮盖回退；PDFium 二次提取验证
- 水印（中英文平铺）、页码（中文格式/跳过首页/旋转页）
- 表单检查、中文填写、压平、签名与文字盖印
- 文本行聚类、分栏顺序、段落合并、表格提取、XLSX 包结构与 XML 内容
- 页面几何四向旋转坐标往返、颜色采样、无损压缩

**E2E（Playwright，生产预览）**
- 15 个工具逐一真实上传、处理、下载并解析产物（PDF 用 pdf-lib + PDFium 校验文本/页数/旋转；DOCX/XLSX 解压校验 XML；PNG 校验尺寸；TXT 校验内容与分栏顺序）
- 整理页面：旋转、拖拽重排（真实鼠标拖拽）、复制、导出顺序与旋转角校验
- 编辑文本：点击英文与中文文字行改写，断言对象级重写且旧文本消失、其余内容保留；复用标准原字体；点击插入、拖动与键盘微调后导出，断言新旧文字共存；1280×720 下页面与编辑面板无滚动溢出
- 填写与签名：7 字段填写（含中文）、手写画布签名、放置文字、压平后表单字段为 0 且文本可提取
- OCR：英文扫描件、中英双语中文扫描件；PDF→Word 的「扫描页自动 OCR」桥接
- 历史记录：刷新后从 IndexedDB 恢复并重新下载；删除任务后 Toast「撤销」恢复
- 隐私/离线：首页与命令面板（含无结果回显与清除搜索）、网络面板；断言转换全程仅同源 GET；主动尝试跨域 POST 被 CSP 拦截并被监测面板记录；断网刷新后完成 OCR；断网导出 PNG 与 DOCX
- 交互细节：编辑文本草稿态不产生空编辑、清空撤销、重置确认框；整理页面重置确认框
- **浏览器插件验证**（`scripts/verify-extension.mjs`）：加载 `extension/dist`，断言 MV3 清单无权限、无网页版 `sw.js` 注册、`chrome-extension://` 页面显示「离线可用 · 资源随扩展内置」；在扩展 CSP 下跑通 PDF→PNG、本地 OCR（Tesseract Worker + WASM + 语言包）、PDF→Word、文字替换与插入，并重新解析导出 PDF 验证新旧文字，且无 console / CSP 报错

**构建产物参考**（以最终构建为准）
- 首屏主包约 131 kB gzip，CSS 约 13 kB gzip；各工具按路由懒加载。
- 离线预缓存 50 个文件 / 约 32.5 MB（其中 CJK 字体 15 MB、Tesseract 3.9 MB、语言包 4.6 MB、PDFium WASM 5.3 MB、PDF.js worker 1.3 MB、转换 Worker 1.9 MB）。
- 浏览器插件版：56 个文件 / 32.5 MB 解压态，zip 约 20.9 MB；无后台服务器依赖。

---

## 9. 浏览器插件版（Chrome / Edge）

**是否要把「产品代码」与「插件代码」分成两套？** 不需要复制两套产品代码。推荐并已采用**单一源码 + 薄壳**结构：

- 产品本体仍然只有一份：`src/`、`public/`、`scripts/`。
- `extension/` 只保留插件特有资产：`manifest.json`、`background.js`、图标、`README.md`。构建时通过 `vite build --mode extension` 使用同一份源码生成 `extension/dist`，再由 `scripts/build-extension.mjs` 注入清单/图标/后台脚本并打包 zip。
- 差异全部收敛在构建配置与一个环境变量（`VITE_TARGET=extension`）：Hash 路由、跳过页面 Service Worker 注册、跳过 `<meta>` CSP（改由 manifest CSP 约束）、相对 `base`。避免两套代码在后续迭代中漂移。

详细清单、上架步骤与手动验证方式见 [`extension/README.md`](extension/README.md)。

**为什么插件版更「离线」**
- 所有资源（PDFium WASM、字体、Tesseract 内核与语言包）随扩展包内置，安装后无需首次联网下载 32.5 MB。
- 清单**零权限**：无 `tabs`、`host_permissions`、`storage`；点击工具栏图标仅打开扩展内标签页，用户在页面内自行选择文件。
- MV3 CSP 限制：`worker-src` 不允许 `blob:`（Chrome 报 *Insecure CSP value*），因此扩展版 CSP 为 `worker-src 'self'`，其余方向仍由 `default-src 'self'` / `connect-src 'self'` 约束；已实测所有 Worker 使用随包 URL 正常创建。
- 发布产物：`extension/dist/`（加载已解压的扩展程序）与 `extension/releases/mofang-pdf-extension-v1.0.0.zip`。
- 在无显示器的 Linux 上运行验证脚本会自动通过 `xvfb-run` 启动有头 Chromium（Playwright 的无头模式不加载扩展）。

## 10. 已知局限与诚实边界

- **DOCX / XLSX 为启发式重建**：合并单元格、多级表头、复杂公式、扫描件、多栏图中的文字不能保证完美；UI 与报告会明确标注风险，XLSX 提供识别前预览。复杂文档导出后请人工核对。
- **文本编辑**：对象级移除覆盖常见内容流（未处理 Form XObject 内文字、内联图片页面会回退）；不支持真正的跨段落重排；完整 TrueType/OpenType 与标准 14 字体可直接复用，stripped subset、不支持的格式或缺字场景使用内置 Noto 黑/宋体近似匹配；`'`/`"` 算子与 TJ 已解析，但复杂 Type3/CID 字体可能触发回退。「遮盖」不是安全级脱敏。
- **加密 PDF**：PDF→Word 支持输入密码；其余基于 pdf-lib 的工具无法修改加密文档，会给出明确提示。
- **OCR**：识别质量取决于扫描清晰度与分辨率；中文标题等易有误差（测试夹具中数字与金额稳定识别）；默认 200 DPI，可调 120–400。
- **压缩**：智能模式跳过带透明蒙版、CMYK、非 8-bit 等图片；极限模式会丢失文字层。
- **离线缓存**：首次访问后需要后台下载约 33 MB；移动端首次加载流量较大。
- **浏览器兼容**：依赖 OffscreenCanvas、模块 Worker、CompressionStream（deflate-raw）、WebCrypto；仅在 Chromium 161 上完成自动化验证，未对 Safari / Firefox 真机逐项验证；插件版在 Linux Chromium（xvfb）中验证，尚未实际提交 Chrome Web Store / Edge 审核。
- **无障碍**：已补齐标签关联、skip link、对话框语义与键盘可达，但未使用真实屏幕阅读器逐流程走查。
- **字体子集**：PDF 内嵌 CJK 字体覆盖 GB2312 + 常用符号；极少数生僻字可能缺字，可重新运行 `scripts/subset-fonts.py` 扩大字符集（体积随之增大）。
- **无账号/云盘/支付**：与 LumosPDF 的 SaaS 外壳不同，本项目定位为本地优先工具；商业化为静态分发或 PWA 安装。

---

## 11. 第三方组件与许可

| 组件 | 许可 | 用途 |
|---|---|---|
| PDFium（经 `@hyzyla/pdfium`） | BSD-3-Clause（PDFium） / MIT（封装） | 渲染、缩略图、位图 |
| `PDF.js`（pdfjs-dist） | Apache-2.0 | 文字坐标与字体信息 |
| `pdf-lib` / `@pdf-lib/fontkit` | MIT | PDF 结构读写与字体嵌入 |
| `pdf-to-docx-browser` | MIT | PDF → DOCX 版面重建 |
| `tesseract.js` / `tesseract.js-core` | Apache-2.0 | 本地 OCR 引擎 |
| `@tesseract.js-data/eng`、`chi_sim` | MIT | 语言训练数据（best_int 4.0.0） |
| `fflate` | MIT | ZIP 打包与 Flate 辅助 |
| `idb` / `zustand` / `clsx` | ISC / MIT / MIT | 存储与状态 |
| `@dnd-kit/*` | MIT | 拖拽排序 |
| `lucide-react` | ISC | 图标 |
| `React` / `React Router` | MIT | UI |
| `Vite` / `Tailwind CSS` / `Vitest` / `Playwright` | MIT / Apache-2.0 | 构建与测试 |
| Noto Sans/Serif CJK | OFL-1.1 | 内置字体子集 |

构建产物中已包含 PDFium、Tesseract 等第三方代码，分发时请遵循各自许可与 NOTICE 要求（见 `node_modules/@hyzyla/pdfium/THIRD_PARTY_NOTICES.md`、`node_modules/tesseract.js/LICENSE.md` 等）。
