/** Opt-in local diagnostics. No camera pixels, image URLs or user data are recorded. */
export class PhysicalDebug {
  private panel: HTMLElement | null = null;
  private output: HTMLPreElement | null = null;
  private readonly entries: Record<string, string> = {};

  constructor() {
    if (new URLSearchParams(window.location.search).get("debug") !== "1") return;
    const panel = document.createElement("details");
    panel.open = true;
    panel.className = "fixed left-2 top-[max(4.5rem,calc(env(safe-area-inset-top)+3.5rem))] z-[60] max-h-[38dvh] max-w-[calc(100vw-1rem)] overflow-auto rounded bg-black/90 p-2 text-xs text-green-200 pointer-events-auto";
    const summary = document.createElement("summary");
    summary.textContent = "AR Debug · Physical";
    const pre = document.createElement("pre");
    pre.className = "mt-1 whitespace-pre-wrap break-all text-[10px] leading-tight";
    panel.append(summary, pre);
    document.body.append(panel);
    this.panel = panel;
    this.output = pre;
    this.set("state", "waiting");
  }

  set(key: string, value: unknown) {
    if (!this.output) return;
    this.entries[key] = typeof value === "string" ? value : JSON.stringify(value) ?? "-";
    this.output.textContent = Object.entries(this.entries).map(([k,v]) => k + ": " + v).join("\n");
  }

  dispose() {
    this.panel?.remove();
    this.panel = null;
    this.output = null;
  }
}
