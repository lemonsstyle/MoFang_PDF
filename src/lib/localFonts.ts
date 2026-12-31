export interface LocalFontInfo {
  family: string;
  fullName: string;
  postscriptName: string;
  style: string;
  blob(): Promise<Blob>;
}

declare global {
  interface Window {
    queryLocalFonts?: () => Promise<LocalFontInfo[]>;
  }
}

export interface FontMatchQuery {
  baseFont: string;
  bold: boolean;
  italic: boolean;
}

export interface MatchedLocalFont {
  info: LocalFontInfo;
  bytes: Uint8Array;
  label: string;
  id: string;
  score: number;
}

function cleanBaseName(name: string): string {
  return (name || "").replace(/^[A-Z]{6}\+/, "").replace(/^\//, "").trim();
}

function normAlnum(name: string): string {
  return cleanBaseName(name).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, "");
}

function styleFlagsFromText(s: string): { bold: boolean; italic: boolean; medium: boolean } {
  const t = s.toLowerCase();
  return {
    bold: /bold|black|heavy|demi|semibold/.test(t) && !/demi\s*light/.test(t),
    italic: /italic|oblique|倾斜/.test(t),
    medium: /medium/.test(t) && !/demibold/.test(t),
  };
}

function familyCore(name: string): string {
  let s = cleanBaseName(name);
  s = s.replace(/-(Bold|BoldItalic|BoldOblique|Italic|Oblique|Regular|Roman|Medium|SemiBold|Demi|Light|Black|Heavy)[A-Za-z0-9]*$/i, "");
  s = s.replace(/(Bold|Italic|Oblique|Regular|Roman|MT|PSMT|PS|LTStd|LT)$/gi, "");
  return normAlnum(s);
}

export function scoreLocalFont(query: FontMatchQuery, f: LocalFontInfo): number {
  const cleanB = cleanBaseName(query.baseFont);
  if (!cleanB) return 0;
  const bFull = normAlnum(cleanB);
  const bCore = familyCore(cleanB);
  const psNorm = normAlnum(f.postscriptName);
  const famNorm = normAlnum(f.family);
  const fullNorm = normAlnum(f.fullName);
  if (!psNorm && !famNorm) return 0;

  const qBold = query.bold;
  const qItalic = query.italic;
  const fFlags = styleFlagsFromText(`${f.style} ${f.fullName} ${f.postscriptName}`);
  const styleMatchScore = (boldDiff: number, italicDiff: number) =>
    (boldDiff === 0 ? 120 : -150) + (italicDiff === 0 ? 80 : -90) + (fFlags.medium ? 20 : 0);

  // Exact PostScript name match (normalized separators & subset tags removed).
  if (psNorm === bFull || (f.postscriptName && cleanB.toLowerCase() === f.postscriptName.toLowerCase())) {
    return 2000 + styleMatchScore(
      Math.abs(Number(fFlags.bold) - Number(qBold)),
      Math.abs(Number(fFlags.italic) - Number(qItalic)),
    );
  }

  let score = 0;
  const psCore = familyCore(f.postscriptName);
  const familyCoreMatch = famNorm && (bCore && (famNorm === bCore || famNorm.startsWith(bCore) || bCore.startsWith(famNorm)));
  if (psNorm.startsWith(bCore) && bCore.length >= 3) {
    score = Math.max(score, 900 + (psNorm === `${bCore}${qBold ? "bold" : "regular"}` ? 120 : 0));
  } else if (familyCoreMatch) {
    score = 500;
  } else if (bFull.length >= 4 && (psNorm.startsWith(bFull) || fullNorm.startsWith(bFull))) {
    score = 850;
  } else {
    return 0;
  }

  score += styleMatchScore(Math.abs(Number(fFlags.bold) - Number(qBold)), Math.abs(Number(fFlags.italic) - Number(qItalic)));
  void psCore;
  return score;
}

let cachedListPromise: Promise<LocalFontInfo[]> | null = null;
const blobBytesCache = new Map<string, Promise<Uint8Array>>();

export async function queryLocalFontsCached(forceRefresh = false): Promise<LocalFontInfo[]> {
  if (!cachedListPromise || forceRefresh) {
    cachedListPromise = window.queryLocalFonts!().catch((err) => {
      cachedListPromise = null;
      throw err;
    });
  }
  return cachedListPromise;
}

export async function readLocalFontBytes(f: LocalFontInfo): Promise<Uint8Array> {
  const key = `${f.postscriptName}|${f.fullName}`;
  if (!blobBytesCache.has(key)) {
    blobBytesCache.set(key, f.blob().then(async (blob) => new Uint8Array(await blob.arrayBuffer())).catch((e) => {
      blobBytesCache.delete(key);
      throw e;
    }));
  }
  return blobBytesCache.get(key)!;
}

/** Find the best locally installed font matching a PDF BaseFont name and style. */
export async function matchLocalFont(query: FontMatchQuery): Promise<MatchedLocalFont | null> {
  if (typeof window.queryLocalFonts !== "function") return null;
  const list = await queryLocalFontsCached();
  let best: { info: LocalFontInfo; score: number } | null = null;
  for (const f of list) {
    const score = scoreLocalFont(query, f);
    if (score <= 0) continue;
    if (!best || score > best.score) best = { info: f, score };
  }
  if (!best) return null;
  const bytes = await readLocalFontBytes(best.info);
  return {
    info: best.info,
    bytes,
    label: `${best.info.family} · ${best.info.style}`,
    id: `local:${best.info.postscriptName || best.info.fullName}`,
    score: best.score,
  };
}
