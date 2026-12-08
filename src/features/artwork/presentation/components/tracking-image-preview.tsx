"use client";

import { useEffect, useId, useRef } from "react";
import { ImageIcon, LoaderCircle, X, ZoomIn } from "lucide-react";

export function TrackingImagePreview({ file, name, language, processing }: {
  file?: File;
  name: string;
  language: "vi" | "en";
  processing: boolean;
}) {
  const thumbnailRef = useRef<HTMLImageElement>(null);
  const enlargedRef = useRef<HTMLImageElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (!file) return;
    // Blob URLs are browser resources. Synchronize the mounted images directly
    // without a second React render or creating a URL during render.
    const thumbnail = thumbnailRef.current;
    const enlarged = enlargedRef.current;
    const next = URL.createObjectURL(file);
    if (thumbnail) thumbnail.src = next;
    if (enlarged) enlarged.src = next;
    return () => {
      thumbnail?.removeAttribute("src");
      enlarged?.removeAttribute("src");
      URL.revokeObjectURL(next);
    };
  }, [file]);

  const title = language === "vi" ? "Ảnh đã tách nền" : "Processed scan image";
  const closeLabel = language === "vi" ? "Đóng ảnh xem trước" : "Close image preview";
  const checker = "bg-[repeating-conic-gradient(#e4e4e7_0%_25%,#fafafa_0%_50%)] bg-[length:12px_12px]";
  if (!file) return (
    <div className="flex size-14 shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/5 text-white/40" aria-hidden="true">
      {processing ? <LoaderCircle className="size-5 animate-spin" /> : <ImageIcon className="size-5" />}
    </div>
  );
  return (
    <>
      <button type="button" aria-label={title + ": " + name} title={title}
        onClick={() => { if (!dialogRef.current?.open) dialogRef.current?.showModal(); }}
        className={"group relative size-14 shrink-0 cursor-zoom-in overflow-hidden rounded-md border border-white/15 focus-visible:outline-2 focus-visible:outline-amber-200 " + checker}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={thumbnailRef} alt={name} className="size-full object-contain" />
        <span className="absolute bottom-0 right-0 rounded-tl bg-black/60 p-0.5 text-white"><ZoomIn className="size-3" aria-hidden="true" /></span>
      </button>
      <dialog ref={dialogRef} aria-labelledby={titleId}
        onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); event.currentTarget.close(); } }}
        onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
        className="fixed inset-0 m-auto max-h-[72dvh] w-[90vw] max-w-[420px] overflow-auto rounded-xl border border-stone-700 bg-[#17171a] p-0 text-white shadow-2xl backdrop:bg-black/25">
        <div className="space-y-3 p-3 sm:p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 id={titleId} className="text-sm font-medium">{title}</h3>
              <p className="truncate text-xs text-stone-400" title={name}>{name}</p>
            </div>
            <button type="button" aria-label={closeLabel} onClick={() => dialogRef.current?.close()}
              className="flex size-8 shrink-0 items-center justify-center rounded-md bg-white/5 text-stone-300 hover:bg-white/10"><X className="size-4" /></button>
          </div>
          <div className={"flex items-center justify-center overflow-hidden rounded-md " + checker}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img ref={enlargedRef} alt={name} className="max-h-[52dvh] w-full object-contain" />
          </div>
        </div>
      </dialog>
    </>
  );
}
