import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { PdfiumSession, type PdfiumOpenResult } from "../lib/backends";
import { cn } from "./ui";

export function usePdfSession(bytes: Uint8Array | null, lazySizes = false) {
  const [session, setSession] = useState<PdfiumSession | null>(null);
  const [info, setInfo] = useState<PdfiumOpenResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeRef = useRef<PdfiumSession | null>(null);

  useEffect(() => {
    if (!bytes) {
      setSession(null);
      setInfo(null);
      setError(null);
      return;
    }
    let cancelled = false;
    const next = new PdfiumSession(bytes, undefined, lazySizes);
    setError(null);
    setInfo(null);
    setSession(null);
    next
      .open()
      .then((opened) => {
        if (cancelled) {
          void next.close();
          return;
        }
        activeRef.current = next;
        setSession(next);
        setInfo(opened);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "无法打开 PDF");
      });
    return () => {
      cancelled = true;
      if (activeRef.current === next) activeRef.current = null;
      void next.close();
    };
  }, [bytes, lazySizes]);

  return { session, info, error };
}

export function useMultiPdfSessions(sources: { bytes: Uint8Array }[] | null) {
  const [list, setList] = useState<{ session: PdfiumSession; info: PdfiumOpenResult }[]>([]);
  useEffect(() => {
    if (!sources || sources.length === 0) {
      setList([]);
      return;
    }
    let cancelled = false;
    const created: PdfiumSession[] = [];
    Promise.all(
      sources.map(async (source) => {
        const session = new PdfiumSession(source.bytes);
        created.push(session);
        const info = await session.open();
        return { session, info };
      }),
    )
      .then((opened) => {
        if (cancelled) {
          opened.forEach((item) => void item.session.close());
          return;
        }
        setList(opened);
      })
      .catch(() => {
        if (!cancelled) setList([]);
      });
    return () => {
      cancelled = true;
      created.forEach((session) => void session.close());
    };
  }, [sources]);
  return list;
}

/** Render one page from an open session to an image URL. */
export function SessionPageImage({
  session,
  pageIndex,
  pageWidth,
  pageHeight,
  width,
  format = "jpeg",
  quality = 0.88,
  className,
  style,
  imgStyle,
  alt,
  spinnerClassName,
  sharp = false,
}: {
  session: PdfiumSession | null;
  pageIndex: number;
  pageWidth: number;
  pageHeight: number;
  /** CSS display width in px; render resolution accounts for DPR (capped at 2). */
  width: number;
  format?: "jpeg" | "png";
  quality?: number;
  className?: string;
  style?: CSSProperties;
  imgStyle?: CSSProperties;
  alt?: string;
  spinnerClassName?: string;
  /** Render at higher pixel density for crisp main-page previews. */
  sharp?: boolean;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    if (!session || pageWidth <= 0) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const baseDpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
        const dpr = sharp ? Math.min(3, Math.max(2, baseDpr)) : Math.min(2, baseDpr);
        const scale = Math.max(0.1, (width * dpr) / pageWidth);
        const rendered = await session.render(pageIndex, { scale, format, quality });
        if (cancelled || !rendered.blob) return;
        const nextUrl = URL.createObjectURL(rendered.blob);
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        urlRef.current = nextUrl;
        setUrl(nextUrl);
      } catch {
        // render errors are surfaced by the session owner
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 60);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [session, pageIndex, width, pageWidth, format, quality, sharp]);

  useEffect(() => {
    return () => {
      if (urlRef.current) {
        URL.revokeObjectURL(urlRef.current);
        urlRef.current = null;
      }
    };
  }, []);

  return (
    <div
      className={cn("relative flex items-center justify-center overflow-hidden bg-panel", className)}
      style={{ width, aspectRatio: `${pageWidth} / ${pageHeight}`, ...style }}
    >
      {url ? (
        <img
          src={url}
          alt={alt || `第 ${pageIndex + 1} 页`}
          draggable={false}
          className="block h-full w-full select-none object-contain"
          style={imgStyle}
        />
      ) : loading ? (
        <LoaderCircle className={cn("h-5 w-5 animate-spin-slow text-muted", spinnerClassName)} />
      ) : (
        <span className="text-[0.7rem] text-faint">等待渲染</span>
      )}
    </div>
  );
}

/** Lazy-loaded page thumbnail for grids and thumbnail strips. */
export function PageThumb({
  session,
  pageIndex,
  pageWidth,
  pageHeight,
  width,
  active,
  onClick,
  overlay,
  className,
  badge,
}: {
  session: PdfiumSession | null;
  pageIndex: number;
  pageWidth: number;
  pageHeight: number;
  width: number;
  active?: boolean;
  onClick?: () => void;
  overlay?: ReactNode;
  className?: string;
  badge?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (visible || !ref.current) return;
    const el = ref.current;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible]);
  return (
    <div ref={ref} className={cn("relative shrink-0", className)}>
      <button
        type="button"
        onClick={onClick}
        className={cn(
          "relative block overflow-hidden rounded-lg border-2 bg-panel text-left transition-all",
          active ? "border-accent shadow-[0_0_0_3px_var(--c-selection)]" : "border-line hover:border-linestrong",
        )}
        style={{ width }}
        aria-label={`第 ${pageIndex + 1} 页`}
      >
        {visible ? (
          <SessionPageImage
            session={session}
            pageIndex={pageIndex}
            pageWidth={pageWidth}
            pageHeight={pageHeight}
            width={width - 4}
            format="jpeg"
            quality={0.8}
            className="!bg-paper2"
          />
        ) : (
          <div className="bg-paper2" style={{ width: width - 4, aspectRatio: `${pageWidth} / ${pageHeight}` }} />
        )}
        {overlay}
      </button>
      {badge ? <div className="pointer-events-none absolute left-1 top-1">{badge}</div> : null}
    </div>
  );
}
