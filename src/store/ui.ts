import { create } from "zustand";

export type Theme = "light" | "dark";

function readInitialTheme(): Theme {
  if (typeof document !== "undefined" && document.documentElement.dataset.theme === "dark") return "dark";
  return "light";
}

interface UiState {
  theme: Theme;
  navOpen: boolean;
  commandOpen: boolean;
  jobsOpen: boolean;
  privacyOpen: boolean;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  setNavOpen: (open: boolean) => void;
  setCommandOpen: (open: boolean) => void;
  setJobsOpen: (open: boolean) => void;
  setPrivacyOpen: (open: boolean) => void;
}

export const useUiStore = create<UiState>()((set, get) => ({
  theme: readInitialTheme(),
  navOpen: false,
  commandOpen: false,
  jobsOpen: false,
  privacyOpen: false,
  setTheme: (theme) => {
    if (typeof document !== "undefined") document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("mofang-theme", theme);
    } catch {
      // ignore
    }
    set({ theme });
  },
  toggleTheme: () => {
    const next = get().theme === "dark" ? "light" : "dark";
    get().setTheme(next);
  },
  setNavOpen: (navOpen) => set({ navOpen }),
  setCommandOpen: (commandOpen) => set({ commandOpen }),
  setJobsOpen: (jobsOpen) => set({ jobsOpen }),
  setPrivacyOpen: (privacyOpen) => set({ privacyOpen }),
}));
