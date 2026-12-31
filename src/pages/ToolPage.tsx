import { Suspense, useEffect } from "react";
import { Navigate, useParams } from "react-router-dom";
import { getTool } from "../tools/registry";

function ToolSkeleton() {
  return (
    <div className="animate-pulse">
      <div className="h-4 w-28 rounded bg-paper2" />
      <div className="mt-5 h-10 w-64 rounded-lg bg-paper2" />
      <div className="mt-3 h-4 w-96 max-w-full rounded bg-paper2" />
      <div className="mt-10 grid gap-6 lg:grid-cols-[310px_minmax(0,1fr)]">
        <div className="h-80 rounded-2xl border border-line bg-panel" />
        <div className="h-80 rounded-2xl border border-line bg-panel" />
      </div>
    </div>
  );
}

export default function ToolPage() {
  const { slug } = useParams();
  const tool = slug ? getTool(slug) : undefined;

  useEffect(() => {
    document.title = tool ? `${tool.name} · 墨方 PDF` : "墨方 PDF";
    return () => {
      document.title = "墨方 PDF — 本地 PDF 工作台";
    };
  }, [tool]);

  if (!tool) return <Navigate to="/" replace />;
  const Component = tool.component;
  const studio = tool.id === "edit-text" || tool.id === "fill-sign" || tool.id === "organize";

  return (
    <div className={`mx-auto flex min-h-full w-full flex-col px-5 py-4 sm:px-8 lg:h-full lg:min-h-0 ${studio ? "max-w-[1600px] lg:px-6" : "max-w-[1280px] lg:px-10"}`}>
      <Suspense fallback={<ToolSkeleton />}>
        <Component />
      </Suspense>
    </div>
  );
}
