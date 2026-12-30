import { useEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { CommandPalette } from "./components/CommandPalette";
import { JobsDrawer } from "./components/Observers";
import { PrivacyDrawer } from "./components/Observers";
import { Sidebar } from "./components/Sidebar";
import { Toaster } from "./components/Toaster";
import { TopBar } from "./components/TopBar";
import HomePage from "./pages/HomePage";
import ToolPage from "./pages/ToolPage";
import { useJobsStore } from "./store/jobs";
import { initOfflineSupport } from "./store/offline";
import { useUiStore } from "./store/ui";

export default function App() {
  const location = useLocation();

  useEffect(() => {
    void useJobsStore.getState().loadHistory();
    initOfflineSupport();
  }, []);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [location.pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        const ui = useUiStore.getState();
        ui.setCommandOpen(!ui.commandOpen);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="min-h-screen">
      <a href="#main-content" className="skip-link">
        跳到主要内容
      </a>
      <Sidebar />
      <div className="flex min-h-screen min-w-0 flex-col lg:ml-[228px]">
        <TopBar />
        <main id="main-content" tabIndex={-1} className="min-w-0 flex-1 outline-none">
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/tool/:slug" element={<ToolPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
      <JobsDrawer />
      <PrivacyDrawer />
      <CommandPalette />
      <Toaster />
    </div>
  );
}
