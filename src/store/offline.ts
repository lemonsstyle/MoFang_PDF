import { create } from "zustand";
import { IS_EXTENSION } from "../lib/platform";

interface OfflineState {
  ready: boolean;
  online: boolean;
  cachedFiles: number;
  supported: boolean;
  builtIn: boolean;
  setReady: (ready: boolean, cachedFiles?: number) => void;
  setOnline: (online: boolean) => void;
}

export const useOfflineStore = create<OfflineState>()((set) => ({
  ready: IS_EXTENSION,
  online: typeof navigator === "undefined" ? true : navigator.onLine,
  cachedFiles: 0,
  supported: typeof navigator !== "undefined" && "serviceWorker" in navigator,
  builtIn: IS_EXTENSION,
  setReady: (ready, cachedFiles) =>
    set((state) => ({ ready, cachedFiles: cachedFiles ?? state.cachedFiles })),
  setOnline: (online) => set({ online }),
}));

export function initOfflineSupport(): void {
  if (typeof window === "undefined") return;
  const store = useOfflineStore.getState();
  store.setOnline(navigator.onLine);
  window.addEventListener("online", () => useOfflineStore.getState().setOnline(true));
  window.addEventListener("offline", () => useOfflineStore.getState().setOnline(false));
  // Browser extension packages every asset: offline is inherent, no page Service Worker needed.
  if (IS_EXTENSION) return;
  if (!("serviceWorker" in navigator)) return;

  navigator.serviceWorker.addEventListener("message", (event) => {
    const msg = event.data;
    if (msg && msg.type === "OFFLINE_READY") {
      useOfflineStore.getState().setReady(true, typeof msg.count === "number" ? msg.count : undefined);
    }
  });

  if (import.meta.env.PROD) {
    navigator.serviceWorker
      .register("/sw.js")
      .then((registration) => {
        const ask = () => {
          const target = registration.active || navigator.serviceWorker.controller;
          target?.postMessage({ type: "GET_STATUS" });
        };
        if (navigator.serviceWorker.controller) ask();
        navigator.serviceWorker.addEventListener("controllerchange", ask);
        setTimeout(ask, 800);
        setTimeout(ask, 2500);
      })
      .catch(() => {
        // Service worker is an enhancement; the app still works online.
      });
  }
}
