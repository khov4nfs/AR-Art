export type StartupCheckpoint = {
  phase: string;
  state: "pending" | "ready" | "failed" | "stopped";
  at: number;
};
const KEY = "everie-ar-startup-v1";
type Store = Pick<Storage, "getItem" | "setItem">;

export function readStartupCheckpoint(storage: Store): StartupCheckpoint | null {
  try {
    const value: unknown = JSON.parse(storage.getItem(KEY) ?? "null");
    if (!value || typeof value !== "object") return null;
    const v = value as Partial<StartupCheckpoint>;
    if (typeof v.phase !== "string" || !/^[a-z0-9_-]{1,64}$/.test(v.phase) ||
        typeof v.at !== "number" || !Number.isFinite(v.at) ||
        !["pending", "ready", "failed", "stopped"].includes(v.state ?? "")) return null;
    return v as StartupCheckpoint;
  } catch { return null; }
}

export function writeStartupCheckpoint(storage: Store, phase: string, state: StartupCheckpoint["state"], at = Date.now()) {
  if (!/^[a-z0-9_-]{1,64}$/.test(phase)) return;
  try { storage.setItem(KEY, JSON.stringify({ phase, state, at })); }
  catch { /* storage disabled: scanner still works */ }
}
