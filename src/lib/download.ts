import { zipSync, strToU8 } from "fflate";
import { downloadBlob, sanitizeFilename, baseName } from "./format";
import type { Job, OutputFile } from "./types";

export function downloadOutput(output: OutputFile): void {
  downloadBlob(output.blob, sanitizeFilename(output.name));
}

export async function zipOutputs(outputs: OutputFile[], zipName: string): Promise<void> {
  if (outputs.length === 1) {
    downloadOutput(outputs[0]);
    return;
  }
  const entries: Record<string, Uint8Array> = {};
  const used = new Set<string>();
  for (const output of outputs) {
    const bytes = new Uint8Array(await output.blob.arrayBuffer());
    let name = sanitizeFilename(output.name);
    if (used.has(name)) {
      const base = baseName(name);
      const ext = name.slice(base.length);
      let i = 2;
      while (used.has(`${base} (${i})${ext}`)) i++;
      name = `${base} (${i})${ext}`;
    }
    used.add(name);
    entries[name] = bytes;
  }
  const zipped = zipSync(entries, { level: 0 });
  const blob = new Blob([zipped as BlobPart], { type: "application/zip" });
  downloadBlob(blob, sanitizeFilename(zipName));
}

export async function downloadJobAll(job: Job): Promise<void> {
  if (job.outputs.length === 0) return;
  const first = job.outputs[0].name;
  const base = baseName(first);
  const zipName = job.outputs.length === 1 ? first : `${base} 等${job.outputs.length}个文件.zip`;
  await zipOutputs(job.outputs, zipName);
}

export function makeTextBlob(text: string, withBom = false): Blob {
  return new Blob([withBom ? "\uFEFF" : "", text], { type: "text/plain;charset=utf-8" });
}

export function textPreview(text: string, max = 2000): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export { strToU8 };
