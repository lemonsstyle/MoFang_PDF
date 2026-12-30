import { create } from "zustand";
import { bodySize, inspectUrl, type NetRecord } from "./net";

interface PrivacyState {
  records: NetRecord[];
  totalRequests: number;
  localRequests: number;
  externalRequests: number;
  nonGetRequests: number;
  uploadedBytes: number;
  addRecord: (input: Omit<NetRecord, "id" | "ts"> & { ts?: number }) => void;
  clearRecords: () => void;
}

let nextRecordId = 1;

export const usePrivacyStore = create<PrivacyState>()((set) => ({
  records: [],
  totalRequests: 0,
  localRequests: 0,
  externalRequests: 0,
  nonGetRequests: 0,
  uploadedBytes: 0,
  addRecord: (input) => {
    const record: NetRecord = {
      ...input,
      id: nextRecordId++,
      ts: input.ts ?? Date.now(),
    };
    set((state) => {
      const records = [record, ...state.records].slice(0, 300);
      return {
        records,
        totalRequests: state.totalRequests + 1,
        localRequests: state.localRequests + (record.sameOrigin ? 1 : 0),
        externalRequests: state.externalRequests + (record.sameOrigin ? 0 : 1),
        nonGetRequests: state.nonGetRequests + (["GET", "HEAD", "WS"].includes(record.method) ? 0 : 1),
        uploadedBytes: state.uploadedBytes + record.bytesOut,
      };
    });
  },
  clearRecords: () =>
    set({
      records: [],
      totalRequests: 0,
      localRequests: 0,
      externalRequests: 0,
      nonGetRequests: 0,
      uploadedBytes: 0,
    }),
}));

declare global {
  interface Window {
    __mofangPrivacyInstalled?: boolean;
  }
}

function track(
  source: string,
  kind: string,
  method: string,
  rawUrl: string,
  bytesOut = 0,
): void {
  const base = typeof location !== "undefined" ? location.href : "http://localhost/";
  const info = inspectUrl(rawUrl, base);
  usePrivacyStore.getState().addRecord({
    source,
    kind,
    method: method.toUpperCase(),
    url: info.url,
    host: info.host,
    sameOrigin: info.sameOrigin,
    bytesOut,
  });
}

/** Install runtime network instrumentation as early as possible. Idempotent. */
export function installPrivacyMonitor(): void {
  if (typeof window === "undefined" || window.__mofangPrivacyInstalled) return;
  window.__mofangPrivacyInstalled = true;

  // 1. fetch
  const originalFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    try {
      let rawUrl = "";
      let method = init?.method || "GET";
      if (typeof input === "string") rawUrl = input;
      else if (input instanceof URL) rawUrl = input.href;
      else if (input instanceof Request) {
        rawUrl = input.url;
        if (!init?.method) method = input.method;
      }
      if (typeof rawUrl === "string" && !rawUrl.startsWith("blob:")) {
        track("app", "fetch", method, rawUrl, bodySize(init?.body));
      }
    } catch {
      // instrumentation must never break requests
    }
    return originalFetch(input, init);
  }) as typeof window.fetch;

  // 2. XMLHttpRequest
  const XHR = window.XMLHttpRequest;
  if (XHR) {
    const originalOpen = XHR.prototype.open;
    const originalSend = XHR.prototype.send;
    const meta = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
    XHR.prototype.open = function (method: string, url: string | URL, ...rest: any[]) {
      meta.set(this, { method: String(method).toUpperCase(), url: String(url) });
      return (originalOpen as any).call(this, method, url, ...rest);
    };
    XHR.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
      try {
        const info = meta.get(this);
        if (info) track("app", "xhr", info.method, info.url, bodySize(body));
      } catch {
        // ignore
      }
      return originalSend.call(this, body as any);
    };
  }

  // 3. sendBeacon
  if (navigator.sendBeacon) {
    const originalBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = ((url: string | URL, data?: BodyInit | null) => {
      try {
        track("app", "beacon", "BEACON", String(url), bodySize(data));
      } catch {
        // ignore
      }
      return originalBeacon(url, data);
    }) as typeof navigator.sendBeacon;
  }

  // 4. WebSocket
  if (typeof window.WebSocket === "function") {
    const NativeWebSocket = window.WebSocket;
    const NativeSend = NativeWebSocket.prototype.send;
    NativeWebSocket.prototype.send = function (data: string | ArrayBufferLike | Blob | ArrayBufferView) {
      try {
        track("app", "websocket", "WS-SEND", this.url, bodySize(data));
      } catch {
        // ignore
      }
      return NativeSend.call(this, data);
    };
  }

  // 5. Worker network events (BroadcastChannel) + BroadcastChannel from main itself
  try {
    const channel = new BroadcastChannel("mofang-net");
    channel.onmessage = (event) => {
      const msg = event.data as {
        source?: string;
        kind?: string;
        method?: string;
        url?: string;
        bytesOut?: number;
      };
      if (!msg || !msg.url) return;
      track(msg.source || "worker", msg.kind || "fetch", msg.method || "GET", msg.url, msg.bytesOut || 0);
    };
  } catch {
    // BroadcastChannel unavailable: CSP still enforces same-origin
  }

  // 6. Static resource loads (scripts, wasm, fonts, images) via PerformanceObserver
  try {
    const handleEntry = (entry: PerformanceResourceTiming) => {
      const type = entry.initiatorType;
      if (type === "fetch" || type === "xmlhttprequest" || type === "beacon" || type === "other") return;
      if (!entry.name || entry.name.startsWith("blob:") || entry.name.startsWith("data:")) return;
      track("static", type || "resource", "GET", entry.name, 0);
    };
    for (const entry of performance.getEntriesByType("resource")) {
      handleEntry(entry as PerformanceResourceTiming);
    }
    if (typeof PerformanceObserver !== "undefined") {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) handleEntry(entry as PerformanceResourceTiming);
      });
      observer.observe({ type: "resource", buffered: true });
    }
  } catch {
    // ignore
  }
}
