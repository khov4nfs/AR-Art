// Production runs a single standalone Node process. Keep locks in that process,
// not on disk: a crash must not leave a lock that blocks future uploads.
export class ConversionLocks {
  private readonly held = new Set<string>();

  tryAcquire(key: string): (() => void) | null {
    if (this.held.has(key)) return null;
    this.held.add(key);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.held.delete(key);
    };
  }
}

export const MAX_PENDING_CONVERSIONS = 3;
export const SESSION_IDLE_MS = 2 * 60 * 1000;
export const SESSION_LIFETIME_MS = 30 * 60 * 1000;

export function sessionExpired(created: number, lastActivity: number, now = Date.now()) {
  return now - created > SESSION_LIFETIME_MS ||
    now - Math.max(created, lastActivity) > SESSION_IDLE_MS;
}

export function remainingUploadBytes(expected: number, received: number) {
  return Math.max(0, expected - received);
}
