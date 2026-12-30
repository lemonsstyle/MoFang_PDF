import { bodySize } from "./net";

/** Report network calls made inside workers to the main-thread privacy monitor. */
export function installWorkerNetMonitor(source: string): void {
  try {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("mofang-net");
    const originalFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      try {
        let rawUrl = "";
        let method = init?.method || "GET";
        if (typeof input === "string") rawUrl = input;
        else if (input instanceof URL) rawUrl = input.href;
        else if (typeof Request !== "undefined" && input instanceof Request) {
          rawUrl = input.url;
          if (!init?.method) method = input.method;
        }
        if (rawUrl && !rawUrl.startsWith("blob:")) {
          channel.postMessage({
            source,
            kind: "worker-fetch",
            method: String(method).toUpperCase(),
            url: rawUrl,
            bytesOut: bodySize(init?.body),
          });
        }
      } catch {
        // ignore
      }
      return originalFetch(input, init);
    }) as typeof globalThis.fetch;
  } catch {
    // ignore
  }
}
