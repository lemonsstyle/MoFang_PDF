import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument, StandardFonts, rgb, degrees } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = resolve(ROOT, "tests/fixtures");
mkdirSync(OUT, { recursive: true });

const sansBytes = new Uint8Array(readFileSync(resolve(ROOT, "public/fonts/NotoSansSC-Regular.ttf")));
const sansBoldBytes = new Uint8Array(readFileSync(resolve(ROOT, "public/fonts/NotoSansSC-Bold.ttf")));

function write(name: string, bytes: Uint8Array) {
  writeFileSync(resolve(OUT, name), bytes);
  console.log(`${name}: ${(bytes.length / 1024).toFixed(1)} KB`);
}

async function simplePdfs() {
  for (const [name, pages] of [
    ["simple-a.pdf", ["Simple A — Page 1", "Simple A — Page 2"]],
    ["simple-b.pdf", ["Simple B — Only Page"]],
  ] as const) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    pages.forEach((text, i) => {
      const page = doc.addPage([420, 320]);
      page.drawRectangle({ x: 0, y: 260, width: 420, height: 60, color: rgb(0.76, 0.29, 0.17) });
      page.drawText("MOFANG", { x: 24, y: 278, size: 16, font: bold, color: rgb(1, 0.97, 0.95) });
      page.drawText(text, { x: 32, y: 150, size: 20, font });
      page.drawText(`Document ${name} · page ${i + 1}`, { x: 32, y: 60, size: 10, font, color: rgb(0.4, 0.38, 0.34) });
    });
    write(name, await doc.save());
  }
}

async function reportEn() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.setTitle("Quarterly Operations Report");
  doc.setAuthor("Mofang Labs");
  const W = 595.28;
  const H = 841.89;
  const ink = rgb(0.1, 0.1, 0.09);
  const muted = rgb(0.42, 0.4, 0.36);

  // Page 1: title + summary + table
  let page = doc.addPage([W, H]);
  page.drawRectangle({ x: 0, y: H - 14, width: W, height: 14, color: rgb(0.76, 0.29, 0.17) });
  page.drawText("Quarterly Operations Report", { x: 56, y: H - 86, size: 24, font: bold, color: ink });
  page.drawText("Prepared by Mofang Labs · Q4 2026 · Internal", { x: 56, y: H - 110, size: 11, font, color: muted });
  page.drawLine({ start: { x: 56, y: H - 128 }, end: { x: W - 56, y: H - 128 }, thickness: 0.8, color: rgb(0.82, 0.8, 0.75) });
  page.drawText("Executive Summary", { x: 56, y: H - 164, size: 15, font: bold, color: ink });
  const summary = [
    "This report summarizes the operating performance of all regional teams during the fourth",
    "quarter of 2026. Revenue grew steadily across most regions, while the European market",
    "remained under observation because of currency volatility and longer sales cycles.",
    "All figures are unaudited and presented in thousands of US dollars unless stated otherwise.",
  ];
  summary.forEach((line, i) => {
    page.drawText(line, { x: 56, y: H - 188 - i * 17, size: 11, font, color: ink });
  });
  page.drawText("Regional Revenue", { x: 56, y: H - 290, size: 15, font: bold, color: ink });
  const cols = [56, 220, 350, 462];
  const header = ["Region", "Revenue", "Growth", "Status"];
  header.forEach((text, i) => page.drawText(text, { x: cols[i], y: H - 320, size: 11, font: bold, color: ink }));
  page.drawLine({ start: { x: 56, y: H - 330 }, end: { x: W - 56, y: H - 330 }, thickness: 0.8, color: rgb(0.75, 0.72, 0.66) });
  const rows = [
    ["North America", "1,240.50", "12.5%", "On Track"],
    ["Europe", "980.00", "-3.2%", "Watch"],
    ["Asia Pacific", "2,310.75", "8.0%", "On Track"],
    ["Latin America", "640.25", "4.1%", "On Track"],
    ["Middle East", "512.40", "6.7%", "On Track"],
  ];
  rows.forEach((row, r) => {
    const y = H - 354 - r * 22;
    row.forEach((cell, i) => page.drawText(cell, { x: cols[i], y, size: 11, font, color: ink }));
    page.drawLine({ start: { x: 56, y: y - 7 }, end: { x: W - 56, y: y - 7 }, thickness: 0.4, color: rgb(0.88, 0.86, 0.82) });
  });
  page.drawText("The table above lists revenue by region with quarter-over-quarter growth.", { x: 56, y: H - 500, size: 11, font, color: ink });
  page.drawText("Page 1 of 3", { x: W / 2 - 28, y: 36, size: 9, font, color: muted });

  // Page 2: two column overview
  page = doc.addPage([W, H]);
  page.drawText("Chapter 1: Overview", { x: 56, y: H - 80, size: 17, font: bold, color: ink });
  const left = [
    "The operations team continued to invest",
    "in automation and local tooling during",
    "the quarter. Local-first document",
    "workflows reduced processing time by",
    "roughly thirty percent across the",
    "customer success organization. Teams",
    "reported fewer hand-offs and faster",
    "turnaround on contract reviews.",
    "Training sessions were delivered to",
    "every regional office before the end",
    "of November, and adoption remained",
    "consistently high throughout the pilot.",
  ];
  const right = [
    "Looking ahead, the focus shifts toward",
    "measuring accuracy and turnaround time",
    "for document processing pipelines.",
    "A small working group will publish a",
    "shared benchmark in January and review",
    "results with regional leads each month.",
    "Feedback from the pilot will inform the",
    "roadmap for the next two quarters.",
    "Additional details are available in the",
    "appendix and in the online knowledge",
    "base maintained by the operations team.",
    "Questions can be sent to the program office.",
  ];
  left.forEach((line, i) => page.drawText(line, { x: 56, y: H - 126 - i * 17, size: 10.5, font, color: ink }));
  right.forEach((line, i) => page.drawText(line, { x: 320, y: H - 126 - i * 17, size: 10.5, font, color: ink }));
  page.drawText("Page 2 of 3", { x: W / 2 - 28, y: 36, size: 9, font, color: muted });

  // Page 3: milestones list + closing
  page = doc.addPage([W, H]);
  page.drawText("Milestones and Next Steps", { x: 56, y: H - 84, size: 17, font: bold, color: ink });
  const items = [
    "Complete the local OCR evaluation for scanned contracts.",
    "Publish the benchmark for turnaround time and accuracy.",
    "Expand the template library for regional sales teams.",
    "Review data retention settings with the privacy office.",
  ];
  items.forEach((item, i) => {
    page.drawText("•", { x: 58, y: H - 128 - i * 24, size: 12, font, color: rgb(0.76, 0.29, 0.17) });
    page.drawText(item, { x: 76, y: H - 128 - i * 24, size: 11, font, color: ink });
  });
  page.drawText("Closing Notes", { x: 56, y: H - 260, size: 15, font: bold, color: ink });
  page.drawText(
    "The fourth quarter closed with stable demand and a healthy pipeline for the first quarter.",
    { x: 56, y: H - 286, size: 11, font, color: ink },
  );
  page.drawText("Page 3 of 3", { x: W / 2 - 28, y: 36, size: 9, font, color: muted });
  write("report-en.pdf", await doc.save());
}

async function reportZh() {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(sansBytes, { subset: true });
  const bold = await doc.embedFont(sansBoldBytes, { subset: true });
  const W = 595.28;
  const H = 841.89;
  const ink = rgb(0.1, 0.1, 0.09);
  let page = doc.addPage([W, H]);
  page.drawRectangle({ x: 0, y: H - 14, width: W, height: 14, color: rgb(0.76, 0.29, 0.17) });
  page.drawText("项目季度报告", { x: 56, y: H - 90, size: 26, font: bold, color: ink });
  page.drawText("墨方实验室 · 2026 年第四季度 · 内部资料", { x: 56, y: H - 118, size: 11, font, color: rgb(0.42, 0.4, 0.36) });
  page.drawText("执行摘要", { x: 56, y: H - 170, size: 15, font: bold, color: ink });
  const summary = [
    "本季度各区域团队保持稳定增长，文档处理流程的本地化改造显著提升了交付效率。",
    "客户成功团队平均处理时间缩短约三成，合同审阅与回传的等待环节明显减少。",
    "所有数据均来自内部台账，尚未经过审计，金额单位为人民币元。",
  ];
  summary.forEach((line, i) => page.drawText(line, { x: 56, y: H - 198 - i * 22, size: 11, font, color: ink }));
  page.drawText("区域收入", { x: 56, y: H - 300, size: 15, font: bold, color: ink });
  const cols = [56, 220, 350, 462];
  ["区域", "收入", "增长", "状态"].forEach((text, i) =>
    page.drawText(text, { x: cols[i], y: H - 330, size: 11, font: bold, color: ink }),
  );
  page.drawLine({ start: { x: 56, y: H - 340 }, end: { x: W - 56, y: H - 340 }, thickness: 0.8, color: rgb(0.75, 0.72, 0.66) });
  const rows = [
    ["华东", "1,240.50", "12.5%", "达标"],
    ["华北", "980.00", "-3.2%", "关注"],
    ["华南", "2,310.75", "8.0%", "达标"],
    ["西南", "640.25", "4.1%", "达标"],
  ];
  rows.forEach((row, r) => {
    const y = H - 366 - r * 24;
    row.forEach((cell, i) => page.drawText(cell, { x: cols[i], y, size: 11, font, color: ink }));
  });
  page.drawText("第 1 页 / 共 2 页", { x: W / 2 - 42, y: 36, size: 9, font, color: rgb(0.42, 0.4, 0.36) });

  page = doc.addPage([W, H]);
  page.drawText("下季度计划", { x: 56, y: H - 86, size: 17, font: bold, color: ink });
  const plan = [
    "继续完善本地 OCR 对扫描合同与票据的识别质量。",
    "建立处理时长与准确率的共享基准，并在月度例会上复盘。",
    "扩充销售团队的模板库，覆盖更多常见合同类型。",
    "与隐私办公室共同复核数据保留与清理策略。",
  ];
  plan.forEach((line, i) => page.drawText(line, { x: 70, y: H - 128 - i * 24, size: 11, font, color: ink }));
  page.drawText("第 2 页 / 共 2 页", { x: W / 2 - 42, y: 36, size: 9, font, color: rgb(0.42, 0.4, 0.36) });
  write("report-zh.pdf", await doc.save());
}

async function formPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([595.28, 841.89]);
  const ink = rgb(0.1, 0.1, 0.09);
  page.drawText("Service Agreement Form", { x: 56, y: 780, size: 22, font: bold, color: ink });
  page.drawText("Please complete all fields and sign below.", { x: 56, y: 756, size: 11, font, color: rgb(0.42, 0.4, 0.36) });
  const form = doc.getForm();

  const labels: [string, number][] = [
    ["Full name", 706],
    ["Email", 654],
    ["Company", 602],
    ["Additional notes", 536],
    ["I agree to the terms of service", 456],
    ["Plan", 404],
    ["Payment method", 340],
  ];
  labels.forEach(([text, y]) => page.drawText(text, { x: 56, y: y + 32, size: 10, font, color: rgb(0.35, 0.33, 0.3) }));

  const fullName = form.createTextField("full_name");
  fullName.addToPage(page, { x: 56, y: 706, width: 260, height: 26 });
  const email = form.createTextField("email");
  email.addToPage(page, { x: 56, y: 654, width: 260, height: 26 });
  const company = form.createTextField("company");
  company.addToPage(page, { x: 56, y: 602, width: 260, height: 26 });
  const notes = form.createTextField("notes");
  notes.enableMultiline();
  notes.addToPage(page, { x: 56, y: 500, width: 360, height: 44 });
  const agree = form.createCheckBox("agree");
  agree.addToPage(page, { x: 56, y: 440, width: 18, height: 18 });
  const plan = form.createDropdown("plan");
  plan.addOptions(["Basic", "Pro", "Enterprise"]);
  plan.addToPage(page, { x: 56, y: 388, width: 160, height: 24 });
  const payment = form.createRadioGroup("payment");
  payment.addOptionToPage("card", page, { x: 56, y: 318, width: 16, height: 16 });
  payment.addOptionToPage("bank", page, { x: 150, y: 318, width: 16, height: 16 });
  page.drawText("Credit card", { x: 78, y: 321, size: 10, font, color: ink });
  page.drawText("Bank transfer", { x: 172, y: 321, size: 10, font, color: ink });
  page.drawLine({ start: { x: 56, y: 230 }, end: { x: 300, y: 230 }, thickness: 0.8, color: rgb(0.5, 0.48, 0.44) });
  page.drawText("Signature", { x: 56, y: 214, size: 9, font, color: rgb(0.42, 0.4, 0.36) });
  write("form.pdf", await doc.save());
}

async function imagePdfs() {
  // scanned-en.pdf / scanned-zh.pdf
  for (const [name, imgName] of [
    ["scanned-en.pdf", "scan-en.png"],
    ["scanned-zh.pdf", "scan-zh.png"],
  ] as const) {
    const doc = await PDFDocument.create();
    const png = await doc.embedPng(new Uint8Array(readFileSync(resolve(OUT, imgName))));
    const page = doc.addPage([595.28, 841.89]);
    page.drawImage(png, { x: 0, y: 0, width: 595.28, height: 841.89 });
    write(name, await doc.save());
  }

  // image-heavy.pdf with one large JPEG XObject shared by two pages
  {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const jpg = await doc.embedJpg(new Uint8Array(readFileSync(resolve(OUT, "noise-large.jpg"))));
    const page1 = doc.addPage([595.28, 841.89]);
    page1.drawText("Image Heavy Report", { x: 56, y: 790, size: 18, font });
    page1.drawImage(jpg, { x: 56, y: 380, width: 483, height: 322 });
    page1.drawText("Scanned appendix — page 1", { x: 56, y: 350, size: 11 });
    const page2 = doc.addPage([595.28, 841.89]);
    page2.drawImage(jpg, { x: 56, y: 420, width: 360, height: 240 });
    page2.drawText("Scanned appendix — page 2", { x: 56, y: 380, size: 11 });
    write("image-heavy.pdf", await doc.save());
  }
}

async function textEditPdf() {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const cjk = await doc.embedFont(sansBytes, { subset: true });
  const page = doc.addPage([595.28, 841.89]);
  page.drawRectangle({ x: 0, y: 0, width: 595.28, height: 841.89, color: rgb(0.97, 0.94, 0.88) });
  page.drawRectangle({ x: 0, y: 760, width: 595.28, height: 81.89, color: rgb(0.76, 0.29, 0.17) });
  page.drawText("INVOICE", { x: 56, y: 786, size: 32, font: bold, color: rgb(1, 0.97, 0.95) });
  page.drawText("Invoice Number: INV-2026-001", { x: 56, y: 700, size: 18, font: regular, color: rgb(0.1, 0.1, 0.1) });
  page.drawText("Bill To: ACME Corporation", { x: 56, y: 660, size: 14, font: regular, color: rgb(0.25, 0.24, 0.22) });
  page.drawText("Total Due: $1,280.50", { x: 56, y: 600, size: 20, font: bold, color: rgb(0.75, 0.29, 0.17) });
  page.drawText("客户：墨方科技有限公司", { x: 56, y: 560, size: 14, font: cjk, color: rgb(0.1, 0.1, 0.1) });
  page.drawText("Payment due within 30 days.", { x: 56, y: 500, size: 12, font: regular, color: rgb(0.4, 0.38, 0.34) });
  write("text-edit.pdf", await doc.save());
}

async function colorFieldsPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([420, 320]);
  const size = 18;
  page.drawText("Field A", { x: 56, y: 180, size, font, color: rgb(0.9, 0.05, 0.05) });
  page.drawText("Field B", { x: 56 + font.widthOfTextAtSize("Field A", size) + 1, y: 180, size, font, color: rgb(0.05, 0.15, 0.85) });
  write("color-fields.pdf", await doc.save());
}

async function miscPdfs() {
  // rotated.pdf
  {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595.28, 841.89]);
    page.setRotation(degrees(90));
    page.drawText("Rotated Page Text", { x: 80, y: 420, size: 24, font });
    write("rotated.pdf", await doc.save());
  }
  // metadata-rich.pdf
  {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([420, 320]);
    page.drawText("Metadata Sample Document", { x: 40, y: 220, size: 16, font });
    doc.setTitle("年度归档文件");
    doc.setAuthor("墨方测试");
    doc.setSubject("Metadata fixture");
    doc.setKeywords(["archive", "2026", "fixture"]);
    doc.setCreator("gen-fixtures");
    doc.setProducer("pdf-lib");
    write("metadata-rich.pdf", await doc.save());
  }
}

await simplePdfs();
await reportEn();
await reportZh();
await formPdf();
await imagePdfs();
await textEditPdf();
await colorFieldsPdf();
await miscPdfs();
console.log("fixtures done");
