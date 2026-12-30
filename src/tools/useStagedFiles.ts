import { useCallback, useEffect, useState } from "react";
import { acceptsFile, kindLabel, type FileKind } from "../lib/fileKinds";
import { usePendingStore } from "../store/pending";
import { toast } from "../store/toasts";

function fileKey(file: File): string {
  return `${file.name}:${file.size}:${file.lastModified}`;
}

export interface StagedFilesOptions {
  multiple?: boolean;
  /** Consume files handed over from the home dropzone. */
  takePending?: boolean;
}

export function useStagedFiles(kind: FileKind, options: StagedFilesOptions = {}) {
  const multiple = options.multiple ?? false;
  const [files, setFiles] = useState<File[]>([]);

  const addFiles = useCallback(
    (incoming: File[]) => {
      if (incoming.length === 0) return;
      const accepted = incoming.filter((f) => acceptsFile(f, kind));
      const rejected = incoming.length - accepted.length;
      if (rejected > 0) {
        toast({ kind: "info", title: `已忽略 ${rejected} 个不支持的文件`, message: `此工具需要${kindLabel(kind)}` });
      }
      if (accepted.length === 0) return;
      setFiles((prev) => {
        if (!multiple) return [accepted[accepted.length - 1]];
        const seen = new Set(prev.map(fileKey));
        const next = [...prev];
        for (const file of accepted) {
          const key = fileKey(file);
          if (!seen.has(key)) {
            seen.add(key);
            next.push(file);
          }
        }
        return next;
      });
    },
    [kind, multiple],
  );

  const removeFile = useCallback((index: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const moveFile = useCallback((from: number, to: number) => {
    setFiles((prev) => {
      if (from < 0 || to < 0 || from >= prev.length || to >= prev.length || from === to) return prev;
      const next = [...prev];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
  }, []);

  const clearFiles = useCallback(() => setFiles([]), []);
  const replaceFiles = useCallback((next: File[]) => setFiles(next), []);

  useEffect(() => {
    if (options.takePending === false) return;
    const pending = usePendingStore.getState().files;
    if (pending.length === 0) return;
    usePendingStore.getState().clear();
    addFiles(pending);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { files, addFiles, removeFile, moveFile, clearFiles, replaceFiles, setFiles };
}
