import type { TextEditFontKey } from "./textEdit";

export const FONT_FILES: Record<TextEditFontKey, string> = {
  sans: "/fonts/NotoSansSC-Regular.ttf",
  "sans-bold": "/fonts/NotoSansSC-Bold.ttf",
  serif: "/fonts/NotoSerifSC-Regular.ttf",
  "serif-bold": "/fonts/NotoSerifSC-Bold.ttf",
  kai: "/fonts/LXGWWenKai-Regular.ttf",
  fangsong: "/fonts/ZhuqueFangSong-Regular.ttf",
};

export const FONT_LABELS: Record<TextEditFontKey, string> = {
  sans: "黑体 · 常规",
  "sans-bold": "黑体 · 加粗",
  serif: "宋体 · 常规",
  "serif-bold": "宋体 · 加粗",
  kai: "楷体 · 文楷",
  fangsong: "仿宋 · 朱雀",
};

const cache = new Map<TextEditFontKey, Promise<Uint8Array>>();

export function hasNonLatin(text: string | undefined): boolean {
  return !!text && /[^\u0000-\u00ff]/.test(text);
}

/** Fetch a bundled CJK TTF font inside browser/worker contexts (lazy, cached). */
export function loadFont(key: TextEditFontKey): Promise<Uint8Array> {
  if (!cache.has(key)) {
    const url = new URL(`..${FONT_FILES[key]}`, globalThis.location.href).href;
    const promise = fetch(url)
      .then(async (res) => {
        if (!res.ok) throw new Error(`字体加载失败：${url}`);
        return new Uint8Array(await res.arrayBuffer());
      })
      .catch((error) => {
        cache.delete(key);
        throw error;
      });
    cache.set(key, promise);
  }
  return cache.get(key)!;
}

export async function loadFonts(keys: Iterable<TextEditFontKey>): Promise<Partial<Record<TextEditFontKey, Uint8Array>>> {
  const unique = [...new Set(keys)];
  const result: Partial<Record<TextEditFontKey, Uint8Array>> = {};
  await Promise.all(
    unique.map(async (key) => {
      result[key] = await loadFont(key);
    }),
  );
  return result;
}
