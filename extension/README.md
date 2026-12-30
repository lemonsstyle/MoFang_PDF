# 墨方 PDF — 浏览器插件版（Chrome / Edge）

这个目录只放**插件壳**：`manifest.json`、`background.js`、图标和提交说明。产品的全部界面、引擎与资源都来自仓库根目录的同一份源码，通过 `vite build --mode extension` 重新构建，避免复制代码造成两套实现漂移。

```
extension/
├── manifest.json        Manifest V3（零权限；仅 background 用于打开工作台标签页）
├── background.js        点击工具栏图标 → 打开扩展内 index.html
├── icons/               16 / 32 / 48 / 128 图标（由 scripts/make-extension-icons.py 生成）
├── releases/            构建产物 zip（git 忽略）
└── dist/                构建产物（git 忽略），也是「加载已解压的扩展程序」的目录
```

## 与网站版的差异（仅构建层）

- 路由切换为 `HashRouter`（`VITE_TARGET=extension`），扩展页刷新不会出现 404。
- 不注册页面 Service Worker：所有资源（WASM、字体、OCR 语言包）随扩展包内置，**安装即离线可用**。
- 不注入 `<meta>` CSP，改由 `manifest.json` 的 `extension_pages` CSP 约束；允许 `'wasm-unsafe-eval'`，仍禁止远程代码与外域连接。
- `base` 为相对路径，适配 `chrome-extension://<id>/index.html`。
- 零权限：不申请 `tabs`、`storage`、`host_permissions`，不读取浏览记录或页面内容；用户点击图标后在新标签页打开本地工作台，自行选择/拖入文件。

## 构建

```bash
export PATH=/root/autodl-tmp/pdf/.toolchain/bin:$PATH
cd /root/autodl-tmp/pdf/mofang-pdf
pnpm run build:extension
```

产物：
- `extension/dist/` — 解压加载目录
- `extension/releases/mofang-pdf-extension-v1.0.0.zip` — 可上传商店的压缩包

## 本地验证

```bash
pnpm run test:extension
```

脚本会用 Chromium 持久化上下文加载 `extension/dist`，验证：
- 扩展无报错加载、service worker 正常注册；
- `chrome-extension://<id>/index.html` 可打开，离线状态为「资源随扩展内置」；
- Hash 路由导航正常（如 `#/tool/pdf-to-images`）；
- 页面内渲染 PDF→PNG、离线 OCR（Tesseract Worker + WASM + 语言包）与 PDF→DOCX 均在扩展 CSP 下工作。

手动验证：Chrome 打开 `chrome://extensions` → 开发者模式 → 「加载已解压的扩展程序」→ 选择 `extension/dist`；点击工具栏「墨方 PDF」图标即可打开完整工作台。Edge 使用 `edge://extensions` 同理。

## 上架清单（Chrome Web Store / Microsoft Edge 加载项）

1. 注册开发者账号（Chrome Web Store 一次性注册费，通常约 5 美元；Microsoft Partner Center 免费，均以官方当前页面为准）。
2. 上传 `extension/releases/mofang-pdf-extension-v1.0.0.zip`。
3. 商店资料：
   - 单一用途说明：本地 PDF 工具箱（整理、转换、压缩、OCR、编辑、填写签名）；
   - 权限说明：**不需要任何权限**；点击图标打开扩展内置工作台标签页；
   - 数据使用声明：不收集、不传输用户数据；任务历史仅保存在本机浏览器 IndexedDB；
   - 隐私政策链接（如需要）：可指向仓库 README 的「隐私与离线」章节或单独页面；
   - 截图：`docs/screenshots/` 中的界面截图（按商店要求的尺寸补充）。
4. 提交审核。所有代码与资源随包分发，无远程脚本，符合 MV3 政策。
5. 更新版本时修改 `manifest.json` 的 `version`，重新执行 `pnpm run build:extension` 并上传新 zip。

## 注意

- 扩展无法在 `chrome://`、`edge://` 等受保护页面中自动读取文件；用户通过扩展标签页内的文件选择/拖拽处理本机 PDF。
- 包体约 30 MB（内置 PDFium WASM、PDF.js、Tesseract、中文字体与语言包），换取安装后完全离线可用。
