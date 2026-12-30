import type { PageTextData, PageTextItem, TextBounds } from "../lib/types";
import { buildLineSegments, orderSegments } from "./textLayout";

export interface ExtractedTable {
  page: number;
  rows: string[][];
  columns: number;
  hasHeader: boolean;
  bbox: TextBounds;
}

interface Cell {
  text: string;
  x0: number;
  x1: number;
  y: number;
  baseline: number;
  fontSize: number;
  bold: boolean;
}

interface TableRow {
  baseline: number;
  fontSize: number;
  cells: Cell[];
}

function isBoldFont(page: PageTextData, fontName: string): boolean {
  const family = page.styles[fontName]?.fontFamily || "";
  const name = `${fontName} ${family}`;
  return /bold|black|heavy|semibold|demi/i.test(name) && !/regular/i.test(name);
}

function itemRowTolerance(items: PageTextItem[]): number {
  const sizes = items.map((i) => i.fontSize).filter((s) => s > 0).sort((a, b) => a - b);
  if (sizes.length === 0) return 2;
  return Math.max(1.5, Math.min(3.5, sizes[Math.floor(sizes.length / 2)] * 0.28));
}

function buildCells(page: PageTextData, items: PageTextItem[]): Cell[] {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  const cells: Cell[] = [];
  let group: PageTextItem[] = [];
  const flush = () => {
    if (group.length === 0) return;
    const text = group
      .map((g) => g.str.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (text) {
      const first = group[0];
      cells.push({
        text,
        x0: Math.min(...group.map((g) => g.x)),
        x1: Math.max(...group.map((g) => g.x + g.width)),
        y: first.y - first.fontSize * 0.85,
        baseline: first.y,
        fontSize: first.fontSize,
        bold: isBoldFont(page, first.fontName),
      });
    }
    group = [];
  };
  for (const item of sorted) {
    if (group.length === 0) {
      group.push(item);
      continue;
    }
    const prev = group[group.length - 1];
    const gap = item.x - (prev.x + prev.width);
    const threshold = Math.max(Math.min(prev.fontSize, item.fontSize) * 0.85, 7);
    if (gap > threshold) {
      flush();
      group.push(item);
    } else {
      group.push(item);
    }
  }
  flush();
  return cells;
}

function buildRows(page: PageTextData): TableRow[] {
  const items = page.items.filter((i) => i.str && i.str.trim());
  if (items.length === 0) return [];
  const tol = itemRowTolerance(items);
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: PageTextItem[][] = [];
  let currentY = sorted[0].y;
  let bucket: PageTextItem[] = [];
  for (const item of sorted) {
    if (Math.abs(item.y - currentY) <= tol) {
      bucket.push(item);
    } else {
      if (bucket.length) rows.push(bucket);
      bucket = [item];
      currentY = item.y;
    }
  }
  if (bucket.length) rows.push(bucket);

  const result: TableRow[] = [];
  for (const rowItems of rows) {
    const cells = buildCells(page, rowItems);
    if (cells.length < 2) continue;
    const sizes = cells.map((c) => c.fontSize).sort((a, b) => a - b);
    const median = sizes[Math.floor(sizes.length / 2)];
    result.push({ baseline: cells[0].baseline, fontSize: median, cells });
  }
  return result;
}

function cellsAlign(a: TableRow, b: TableRow): number {
  let matches = 0;
  const used = new Set<number>();
  for (const ca of a.cells) {
    let bestIndex = -1;
    let bestScore = 0;
    for (let i = 0; i < b.cells.length; i++) {
      if (used.has(i)) continue;
      const cb = b.cells[i];
      const overlap = Math.min(ca.x1, cb.x1) - Math.max(ca.x0, cb.x0);
      const minWidth = Math.max(1, Math.min(ca.x1 - ca.x0, cb.x1 - cb.x0));
      const ratio = overlap / minWidth;
      const edge = Math.abs(ca.x0 - cb.x0) <= 9 ? 0.6 : 0;
      const score = Math.max(ratio, edge);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = i;
      }
    }
    if (bestIndex >= 0 && bestScore >= 0.4) {
      matches += 1;
      used.add(bestIndex);
    }
  }
  return matches;
}

interface ColumnCluster {
  x0: number;
  x1: number;
}

function clusterColumns(rows: TableRow[]): ColumnCluster[] {
  const cells = rows.flatMap((row) => row.cells);
  const sorted = cells
    .map((c) => ({ x0: c.x0, x1: c.x1 }))
    .sort((a, b) => a.x0 - b.x0 || a.x1 - b.x1);
  const clusters: ColumnCluster[] = [];
  for (const cell of sorted) {
    let placed = false;
    for (const cluster of clusters) {
      const overlap = Math.min(cluster.x1, cell.x1) - Math.max(cluster.x0, cell.x0);
      const minWidth = Math.max(1, Math.min(cluster.x1 - cluster.x0, cell.x1 - cell.x0));
      if (overlap / minWidth >= 0.35 || Math.abs(cluster.x0 - cell.x0) <= 8) {
        cluster.x0 = Math.min(cluster.x0, cell.x0);
        cluster.x1 = Math.max(cluster.x1, cell.x1);
        placed = true;
        break;
      }
    }
    if (!placed) clusters.push({ x0: cell.x0, x1: cell.x1 });
  }
  return clusters.sort((a, b) => a.x0 - b.x0);
}

function assignCellToColumn(cell: Cell, columns: ColumnCluster[]): number {
  let best = 0;
  let bestOverlap = -Infinity;
  for (let i = 0; i < columns.length; i++) {
    const overlap = Math.min(cell.x1, columns[i].x1) - Math.max(cell.x0, columns[i].x0);
    const centerDist = Math.abs((cell.x0 + cell.x1) / 2 - (columns[i].x0 + columns[i].x1) / 2);
    const score = overlap * 2 - centerDist * 0.05;
    if (score > bestOverlap) {
      bestOverlap = score;
      best = i;
    }
  }
  return best;
}

function finalizeBlock(page: PageTextData, blockRows: TableRow[]): ExtractedTable | null {
  if (blockRows.length < 2) return null;
  const columns = clusterColumns(blockRows);
  if (columns.length < 2) return null;
  // Row of a 2-row, 2-col layout is often a key-value block; require either ≥3 rows or ≥3 columns.
  if (blockRows.length < 3 && columns.length < 3) return null;

  const rows: string[][] = [];
  for (const row of blockRows) {
    const out = new Array<string>(columns.length).fill("");
    for (const cell of row.cells) {
      const col = assignCellToColumn(cell, columns);
      out[col] = out[col] ? `${out[col]} ${cell.text}` : cell.text;
    }
    rows.push(out);
  }
  const filled = rows.flat().filter((v) => v.trim().length > 0).length;
  const total = rows.length * columns.length;
  if (filled / total < 0.45) return null;

  // The first row is always styled as a header; previews let users see the reconstruction.
  const hasHeader = true;

  const bbox: TextBounds = {
    x0: Math.min(...blockRows.flatMap((r) => r.cells.map((c) => c.x0))),
    y0: Math.min(...blockRows.flatMap((r) => r.cells.map((c) => c.y))),
    x1: Math.max(...blockRows.flatMap((r) => r.cells.map((c) => c.x1))),
    y1: Math.max(...blockRows.flatMap((r) => r.cells.map((c) => c.baseline + c.fontSize * 0.3))),
  };
  return { page: page.pageNumber, rows, columns: columns.length, hasHeader, bbox };
}

/** Heuristic table extraction from positioned PDF text. */
export function extractTablesFromPage(page: PageTextData): ExtractedTable[] {
  const rows = buildRows(page);
  if (rows.length < 2) return [];
  const tables: ExtractedTable[] = [];
  let block: TableRow[] = [];

  const flush = () => {
    if (block.length === 0) return;
    const table = finalizeBlock(page, block);
    if (table) tables.push(table);
    block = [];
  };

  for (const row of rows) {
    if (block.length === 0) {
      block.push(row);
      continue;
    }
    const prev = block[block.length - 1];
    const verticalGap = row.baseline - prev.baseline;
    const maxGap = Math.max(prev.fontSize, row.fontSize) * 3.4;
    const matches = cellsAlign(prev, row);
    const sameTable =
      verticalGap > 0 &&
      verticalGap <= maxGap &&
      matches >= 2 &&
      matches >= Math.min(prev.cells.length, row.cells.length) * 0.5;
    if (sameTable) {
      block.push(row);
    } else {
      flush();
      block.push(row);
    }
  }
  flush();
  return tables;
}

export function extractTablesFromPages(pages: PageTextData[]): ExtractedTable[] {
  return pages.flatMap((page) => extractTablesFromPage(page));
}

/** Text rows used when no table was detected (one visual line per row). */
export function textRowsFromPages(pages: PageTextData[]): string[][] {
  const rows: string[][] = [];
  for (const page of pages) {
    rows.push([`—— 第 ${page.pageNumber} 页 ——`]);
    const segments = buildLineSegments(page);
    const { ordered } = orderSegments(segments, page.width);
    for (const seg of ordered) rows.push([seg.text]);
  }
  return rows;
}
