import fontkit from "@pdf-lib/fontkit";

/**
 * Clean TrueType (.ttf / glyf) subsetter.
 * Fontkit 1.1.1's built-in TTFSubset encoder corrupts glyf/loca for many CJK fonts,
 * and pdf-lib's subset:true wraps it directly. We copy raw glyf records verbatim
 * (preserving hinting instructions), remap composite component GIDs, write 32-bit
 * loca offsets and fresh cmap format 4/12 tables, and embed the resulting small TTF
 * with pdf-lib subset:false.
 */

function u16(b: Uint8Array, o: number): number {
  return (b[o] << 8) | b[o + 1];
}
function i16(b: Uint8Array, o: number): number {
  const v = u16(b, o);
  return v & 0x8000 ? v - 0x10000 : v;
}
function u32(b: Uint8Array, o: number): number {
  return ((b[o] * 0x1000000) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]) >>> 0;
}
function w16(b: Uint8Array, o: number, v: number): void {
  b[o] = (v >>> 8) & 0xff;
  b[o + 1] = v & 0xff;
}
function w32(b: Uint8Array, o: number, v: number): void {
  b[o] = (v >>> 24) & 0xff;
  b[o + 1] = (v >>> 16) & 0xff;
  b[o + 2] = (v >>> 8) & 0xff;
  b[o + 3] = v & 0xff;
}
function slicePadded(src: Uint8Array, start: number, length: number): Uint8Array {
  const len = Math.max(0, Math.min(src.length - start, length));
  const out = new Uint8Array((len + 3) & ~3);
  out.set(src.subarray(start, start + len), 0);
  return out;
}
function concatParts(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += (p.length + 3) & ~3;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += (p.length + 3) & ~3;
  }
  return out;
}
function checksum(padded: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i + 3 < padded.length; i += 4) {
    sum = (sum + u32(padded, i)) >>> 0;
  }
  return sum >>> 0;
}
function tagStr(tag: string): number[] {
  return [tag.charCodeAt(0), tag.charCodeAt(1), tag.charCodeAt(2), tag.charCodeAt(3)];
}

interface SubsetTable {
  tag: string;
  data: Uint8Array;
}

function buildCmap(mappings: { cp: number; gid: number }[]): Uint8Array {
  const sorted = mappings.filter((m) => m.cp > 0 && m.cp <= 0x10ffff).sort((a, b) => a.cp - b.cp);

  // Format 4 (BMP only, excluding 0xFFFF)
  const bmp = sorted.filter((m) => m.cp < 0xffff);
  const segs: { start: number; end: number; firstGid: number }[] = [];
  for (const m of bmp) {
    const prev = segs[segs.length - 1];
    if (prev && m.cp === prev.end + 1 && m.gid === prev.firstGid + (m.cp - prev.start)) {
      prev.end = m.cp;
      continue;
    }
    segs.push({ start: m.cp, end: m.cp, firstGid: m.gid });
  }
  segs.push({ start: 0xffff, end: 0xffff, firstGid: 0 });
  const segCount = segs.length;
  const segCountX2 = segCount * 2;
  let searchRange = 2;
  let entrySelector = 0;
  while (searchRange * 2 <= segCountX2) {
    searchRange *= 2;
    entrySelector++;
  }
  const rangeShift = segCountX2 - searchRange;
  const f4 = new Uint8Array(16 + segCount * 8);
  w16(f4, 0, 4);
  w16(f4, 2, f4.length);
  w16(f4, 4, 0);
  w16(f4, 6, segCountX2);
  w16(f4, 8, searchRange);
  w16(f4, 10, entrySelector);
  w16(f4, 12, rangeShift);
  let p = 14;
  for (const s of segs) w16(f4, (p += 2) - 2, s.end);
  w16(f4, p, 0);
  p += 2;
  for (const s of segs) w16(f4, (p += 2) - 2, s.start);
  for (const s of segs) w16(f4, (p += 2) - 2, (s.firstGid - s.start) & 0xffff);
  for (let i = 0; i < segCount; i++) {
    w16(f4, p, 0);
    p += 2;
  }

  // Format 12 (full code point range)
  const groups: { start: number; end: number; gid: number }[] = [];
  for (const m of sorted) {
    const prev = groups[groups.length - 1];
    if (prev && m.cp === prev.end + 1 && m.gid === prev.gid + (m.cp - prev.start)) {
      prev.end = m.cp;
    } else {
      groups.push({ start: m.cp, end: m.cp, gid: m.gid });
    }
  }
  const f12 = new Uint8Array(16 + groups.length * 12);
  w16(f12, 0, 12);
  w16(f12, 2, 0);
  w32(f12, 4, f12.length);
  w32(f12, 8, 0);
  w32(f12, 12, groups.length);
  groups.forEach((g, i) => {
    const off = 16 + i * 12;
    w32(f12, off, g.start);
    w32(f12, off + 4, g.end);
    w32(f12, off + 8, g.gid);
  });

  const out = new Uint8Array(20 + f4.length + f12.length);
  w16(out, 0, 0);
  w16(out, 2, 2);
  // Platform 0 (Unicode) encoding 3 + Platform 3 encoding 10 -> format 12; plus Platform 3 encoding 1 -> format 4.
  const platformRecs = [
    [3, 1, 20],
    [3, 10, 20 + f4.length],
  ];
  platformRecs.forEach(([pid, eid, off], i) => {
    const base = 4 + i * 8;
    w16(out, base, pid);
    w16(out, base + 2, eid);
    w32(out, base + 4, off);
  });
  out.set(f4, 20);
  out.set(f12, 20 + f4.length);
  return out;
}

function buildPostTable(): Uint8Array {
  const post = new Uint8Array(32);
  w32(post, 0, 0x00030000); // format 3.0: no glyph names
  return post;
}

export function buildTtfSubset(fontBytes: Uint8Array, text: string): Uint8Array {
  const fk: any = (fontkit as any).create(fontBytes);
  const tables = new Map<string, Uint8Array>();
  const numTables = u16(fontBytes, 4);
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    const tag = String.fromCharCode(fontBytes[rec], fontBytes[rec + 1], fontBytes[rec + 2], fontBytes[rec + 3]);
    const off = u32(fontBytes, rec + 8);
    const len = u32(fontBytes, rec + 12);
    tables.set(tag, fontBytes.subarray(off, off + len));
  }
  const glyf = tables.get("glyf");
  const loca = tables.get("loca");
  const head = tables.get("head");
  const hmtx = tables.get("hmtx");
  const hhea = tables.get("hhea");
  const maxp = tables.get("maxp");
  if (!glyf || !loca || !head || !hmtx || !hhea || !maxp) {
    throw new Error("不是 TrueType glyf 字体文件");
  }
  const indexToLocFormat = u16(head, 50);
  const numGlyphs = u16(maxp, 4);
  const glyphOffset = (gid: number): [number, number] => {
    if (indexToLocFormat === 0) {
      const s = u16(loca, gid * 2) * 2;
      const e = u16(loca, (gid + 1) * 2) * 2;
      return [s, e];
    }
    return [u32(loca, gid * 4), u32(loca, (gid + 1) * 4)];
  };
  const numHMetrics = Math.max(1, u16(hhea, 34));
  const advanceOf = (gid: number) => u16(hmtx, Math.min(gid, numHMetrics - 1) * 4);
  const lsbOf = (gid: number) => {
    if (gid < numHMetrics) return i16(hmtx, gid * 4 + 2);
    const pos = numHMetrics * 4 + (gid - numHMetrics) * 2;
    return pos + 2 <= hmtx.length ? i16(hmtx, pos) : 0;
  };

  // Collect requested code points -> GIDs (include only glyphs that exist in font).
  const requestedGids = new Set<number>([0]);
  const charToOldGid = new Map<number, number>();
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (charToOldGid.has(cp)) continue;
    const g = fk.glyphForCodePoint(cp);
    const oldGid = g?.id ?? 0;
    if (oldGid > 0 && oldGid < numGlyphs) {
      charToOldGid.set(cp, oldGid);
      requestedGids.add(oldGid);
    }
  }

  // BFS closure over composite glyph components.
  const compOffsets = new Map<number, number[]>();
  const allOldGids = new Set<number>(requestedGids);
  const queue = [...requestedGids];
  while (queue.length > 0) {
    const gid = queue.shift()!;
    const [s, e] = glyphOffset(gid);
    const len = e - s;
    if (len < 10) continue;
    const gStart = s;
    const numContours = i16(glyf, gStart);
    if (numContours >= 0) continue;
    const offsets: number[] = [];
    let pos = 10;
    let guard = 0;
    while (pos + 4 <= len && guard++ < 256) {
      const flags = u16(glyf, gStart + pos);
      const compGid = u16(glyf, gStart + pos + 2);
      offsets.push(pos + 2);
      if (compGid > 0 && compGid < numGlyphs && !allOldGids.has(compGid)) {
        allOldGids.add(compGid);
        queue.push(compGid);
      }
      pos += 4 + ((flags & 0x0001) ? 4 : 2);
      if (flags & 0x0008) pos += 2;
      else if (flags & 0x0040) pos += 4;
      else if (flags & 0x0080) pos += 8;
      if (!(flags & 0x0020)) break;
    }
    compOffsets.set(gid, offsets);
  }

  // Order: old GID 0 first at new GID 0, remaining ascending for determinism.
  const orderedOld = [...allOldGids].filter((g) => g !== 0).sort((a, b) => a - b);
  const oldToNew = new Map<number, number>([[0, 0]]);
  orderedOld.forEach((g, i) => oldToNew.set(g, i + 1));
  const newNumGlyphs = orderedOld.length + 1;

  const locaOut = new Uint8Array((newNumGlyphs + 1) * 4);
  const glyfParts: Uint8Array[] = [];
  let glyfOffset = 0;
  const hmtxOut = new Uint8Array(newNumGlyphs * 4);
  const orderedAll = [0, ...orderedOld];

  orderedAll.forEach((oldGid, newGid) => {
    w32(locaOut, newGid * 4, glyfOffset);
    const [s, e] = glyphOffset(oldGid);
    const raw = e > s ? slicePadded(glyf, s, e - s) : new Uint8Array(0);
    const offsets = compOffsets.get(oldGid);
    if (offsets && raw.length > 0) {
      for (const rel of offsets) {
        if (rel + 2 <= raw.length) {
          const oldComp = u16(raw, rel);
          const mapped = oldToNew.get(oldComp);
          if (mapped !== undefined) w16(raw, rel, mapped);
        }
      }
    }
    glyfParts.push(raw);
    glyfOffset += raw.length;
    w16(hmtxOut, newGid * 4, advanceOf(oldGid));
    w16(hmtxOut, newGid * 4 + 2, lsbOf(oldGid) & 0xffff);
  });
  w32(locaOut, newNumGlyphs * 4, glyfOffset);

  const headOut = slicePadded(head, 0, 54);
  w32(headOut, 8, 0);
  w16(headOut, 50, 1); // long format loca

  const hheaOut = slicePadded(hhea, 0, 36);
  w16(hheaOut, 34, newNumGlyphs);

  const maxpOut = slicePadded(maxp, 0, maxp.length);
  w16(maxpOut, 4, newNumGlyphs);

  const cmapMappings: { cp: number; gid: number }[] = [];
  for (const [cp, oldGid] of charToOldGid.entries()) {
    const newGid = oldToNew.get(oldGid);
    if (newGid !== undefined) cmapMappings.push({ cp, gid: newGid });
  }

  const cmapData = buildCmap(cmapMappings);
  const tableList: SubsetTable[] = [
    { tag: "OS/2", data: slicePadded(tables.get("OS/2") || new Uint8Array(96), 0, (tables.get("OS/2") || new Uint8Array(96)).length) },
    { tag: "cmap", data: cmapData },
    { tag: "glyf", data: concatParts(glyfParts) },
    { tag: "head", data: headOut },
    { tag: "hhea", data: hheaOut },
    { tag: "hmtx", data: hmtxOut },
    { tag: "loca", data: locaOut },
    { tag: "maxp", data: maxpOut },
    { tag: "name", data: slicePadded(tables.get("name") || new Uint8Array(0), 0, tables.get("name")?.length || 0) },
    { tag: "post", data: buildPostTable() },
  ];
  for (const hintTag of ["cvt ", "fpgm", "prep", "gasp"]) {
    const t = tables.get(hintTag);
    if (t) tableList.push({ tag: hintTag, data: slicePadded(t, 0, t.length) });
  }
  tableList.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  const n = tableList.length;
  let maxPow2 = 1;
  let entrySelector = 0;
  while (maxPow2 * 2 <= n) {
    maxPow2 *= 2;
    entrySelector++;
  }
  const headerSize = 12 + n * 16;
  let totalSize = (headerSize + 3) & ~3;
  const offsets: number[] = [];
  for (const t of tableList) {
    offsets.push(totalSize);
    totalSize += t.data.length;
  }

  const out = new Uint8Array(totalSize);
  w32(out, 0, 0x00010000);
  w16(out, 4, n);
  w16(out, 6, maxPow2 * 16);
  w16(out, 8, entrySelector);
  w16(out, 10, n * 16 - maxPow2 * 16);

  tableList.forEach((t, i) => {
    const rec = 12 + i * 16;
    const [t0, t1, t2, t3] = tagStr(t.tag);
    out[rec] = t0; out[rec + 1] = t1; out[rec + 2] = t2; out[rec + 3] = t3;
    w32(out, rec + 4, checksum(t.data));
    w32(out, rec + 8, offsets[i]);
    w32(out, rec + 12, t.data.length);
    out.set(t.data, offsets[i]);
  });

  // checkSumAdjustment in head so whole font sums to 0xB1B0AFBA.
  const headEntry = tableList.findIndex((t) => t.tag === "head");
  const headPos = offsets[headEntry];
  let totalSum = 0;
  for (let i = 0; i + 3 < out.length; i += 4) totalSum = (totalSum + u32(out, i)) >>> 0;
  w32(out, headPos + 8, (0xb1b0afba - totalSum) >>> 0);
  return out;
}

export function isTrueTypeFont(bytes: Uint8Array): boolean {
  return (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0) ||
    (bytes[0] === 0x74 && bytes[1] === 0x72 && bytes[2] === 0x75 && bytes[3] === 0x65);
}
