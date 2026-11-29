"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/atoms/button";
import { useLanguage } from "@/context/LanguageContext";
import type { PublishedArtwork } from "@/features/artwork/domain/artwork";

export function PhysicalReferenceEditor({ product, onSaved }: { product: PublishedArtwork; onSaved: (product: PublishedArtwork) => void }) {
  const { language } = useLanguage();
  const vi = language === "vi";
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const count = product.arConfig.referenceImagePaths?.length ?? 0;
  async function save(selected: File[]) {
    if (busy) return;
    setError("");
    if (selected.length > 2 || selected.some(file => file.size > 6 * 1024 * 1024)) {
      setError(vi ? "Tối đa 2 ảnh, mỗi ảnh không quá 6 MB." : "Choose up to 2 photos, 6 MB each.");
      return;
    }
    setBusy(true);
    try {
      const body = new FormData();
      for (const file of selected) body.append("references", file);
      const response = await fetch(`/api/studio/products/${product.id}/references`, { method: "POST", credentials: "same-origin", body });
      const payload = await response.json() as { product?: PublishedArtwork; error?: string };
      if (!response.ok || !payload.product) throw new Error(payload.error ?? "Upload failed.");
      setFiles([]);
      if (input.current) input.current.value = "";
      onSaved(payload.product);
    } catch (cause) {
      setError(vi ? "Không lưu được ảnh. Kiểm tra định dạng, dung lượng và tỷ lệ ảnh." : cause instanceof Error ? cause.message : "Upload failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset className="space-y-3 rounded-lg border border-stone-700 p-3" disabled={busy}>
      <legend className="px-1 text-xs font-medium text-stone-300">{vi ? "Ảnh nhận diện vật thật" : "Physical artwork references"}</legend>
      <p className="text-xs leading-5 text-stone-400">{vi ? "Thêm tối đa 2 ảnh chụp vật thật với nền và ánh sáng khác nhau. Giữ toàn bộ vật thể ở cùng tỷ lệ, vị trí và khung hình như ảnh chính. Ảnh này bổ sung khả năng nhận diện, không thay ảnh chính hoặc video." : "Add up to 2 physical-product photos with different backgrounds and lighting. Match the primary image's framing, position and scale. These supplement recognition without replacing the primary image or video."}</p>
      <p className="text-xs text-stone-300">{vi ? "Ảnh bổ sung hiện có:" : "Current extra photos:"} {count}</p>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" multiple aria-label={vi ? "Chọn ảnh vật thật" : "Choose physical reference photos"} onChange={event => setFiles(Array.from(event.currentTarget.files ?? []))} className="block w-full text-xs text-stone-300" />
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy || !files.length} onClick={() => void save(files)}>{busy ? (vi ? "Đang lưu..." : "Saving...") : count ? (vi ? "Thay ảnh bổ sung" : "Replace extra photos") : (vi ? "Lưu ảnh bổ sung" : "Save extra photos")}</Button>
        {count > 0 && <Button type="button" variant="outline" disabled={busy} onClick={() => void save([])}>{vi ? "Xóa ảnh bổ sung" : "Remove extra photos"}</Button>}
      </div>
      {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
    </fieldset>
  );
}
