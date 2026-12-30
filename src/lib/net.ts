export interface NetRecord {
  id: number;
  source: string;
  kind: string;
  method: string;
  url: string;
  host: string;
  sameOrigin: boolean;
  bytesOut: number;
  ts: number;
}

export function bodySize(body: unknown): number {
  if (body == null) return 0;
  if (typeof body === "string") return new TextEncoder().encode(body).byteLength;
  if (body instanceof Blob) return body.size;
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  if (body instanceof URLSearchParams) return new TextEncoder().encode(body.toString()).byteLength;
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    let size = 0;
    body.forEach((value) => {
      if (typeof value === "string") size += new TextEncoder().encode(value).byteLength;
      else if (value instanceof Blob) size += value.size;
    });
    return size;
  }
  return 0;
}

export function inspectUrl(raw: string, base: string): { url: string; host: string; sameOrigin: boolean } {
  try {
    const resolved = new URL(raw, base);
    if (resolved.protocol === "blob:" || resolved.protocol === "data:") {
      return { url: raw, host: "local", sameOrigin: true };
    }
    const baseUrl = new URL(base);
    const baseIsHttp = baseUrl.protocol === "http:" || baseUrl.protocol === "https:";
    const isWs = resolved.protocol === "ws:" || resolved.protocol === "wss:";
    const sameOrigin = isWs && baseIsHttp
      ? resolved.host === baseUrl.host
      : resolved.origin === baseUrl.origin;
    return { url: resolved.href, host: resolved.host, sameOrigin };
  } catch {
    return { url: raw, host: "unknown", sameOrigin: false };
  }
}
