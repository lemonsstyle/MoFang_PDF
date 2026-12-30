import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { Job } from "./types";

export interface StoredSignature {
  id: string;
  name: string;
  blob: Blob;
  width: number;
  height: number;
  createdAt: number;
}

interface MofangDB extends DBSchema {
  history: {
    key: string;
    value: Job;
    indexes: { "by-created": number };
  };
  signatures: {
    key: string;
    value: StoredSignature;
  };
  settings: {
    key: string;
    value: unknown;
  };
}

let dbPromise: Promise<IDBPDatabase<MofangDB>> | null = null;

function getDb(): Promise<IDBPDatabase<MofangDB>> | null {
  if (typeof indexedDB === "undefined") return null;
  if (!dbPromise) {
    dbPromise = openDB<MofangDB>("mofang-pdf", 1, {
      upgrade(db) {
        const history = db.createObjectStore("history", { keyPath: "id" });
        history.createIndex("by-created", "createdAt");
        db.createObjectStore("signatures", { keyPath: "id" });
        db.createObjectStore("settings");
      },
    });
  }
  return dbPromise;
}

const HISTORY_MAX_ENTRIES = 40;
const HISTORY_MAX_BYTES = 300 * 1024 * 1024;

function jobSize(job: Job): number {
  return job.outputs.reduce((sum, item) => sum + (item.blob?.size || 0), 0);
}

/** Persist a completed job locally (outputs included) with an LRU size cap. */
export async function saveHistoryJob(job: Job): Promise<void> {
  const db = getDb();
  if (!db || job.status !== "done" || job.outputs.length === 0) return;
  try {
    const database = await db;
    const stored: Job = {
      ...job,
      fromHistory: true,
      outputs: job.outputs.map((output) => ({ ...output, previewUrl: undefined })),
    };
    await database.put("history", stored);
    const all = await database.getAllFromIndex("history", "by-created");
    let total = all.reduce((sum, item) => sum + jobSize(item), 0);
    let count = all.length;
    for (const item of all) {
      if (count <= HISTORY_MAX_ENTRIES && total <= HISTORY_MAX_BYTES) break;
      await database.delete("history", item.id);
      total -= jobSize(item);
      count -= 1;
    }
  } catch {
    // Quota or privacy mode: history is best-effort.
  }
}

export async function loadHistoryJobs(): Promise<Job[]> {
  const db = getDb();
  if (!db) return [];
  try {
    const database = await db;
    const jobs = await database.getAllFromIndex("history", "by-created");
    return jobs.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

export async function deleteHistoryJob(id: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  try {
    await (await db).delete("history", id);
  } catch {
    // ignore
  }
}

export async function clearHistory(): Promise<void> {
  const db = getDb();
  if (!db) return;
  try {
    await (await db).clear("history");
  } catch {
    // ignore
  }
}

export async function listSignatures(): Promise<StoredSignature[]> {
  const db = getDb();
  if (!db) return [];
  try {
    const items = await (await db).getAll("signatures");
    return items.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

export async function saveSignature(signature: StoredSignature): Promise<void> {
  const db = getDb();
  if (!db) return;
  try {
    await (await db).put("signatures", signature);
  } catch {
    // ignore
  }
}

export async function deleteSignature(id: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  try {
    await (await db).delete("signatures", id);
  } catch {
    // ignore
  }
}

export async function getSetting<T>(key: string): Promise<T | undefined> {
  const db = getDb();
  if (!db) return undefined;
  try {
    return (await (await db).get("settings", key)) as T | undefined;
  } catch {
    return undefined;
  }
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  const db = getDb();
  if (!db) return;
  try {
    await (await db).put("settings", value, key);
  } catch {
    // ignore
  }
}
