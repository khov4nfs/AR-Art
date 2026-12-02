import type { FileHandle } from "node:fs/promises";

/** Called under the per-session lock. A lost response must not duplicate bytes. */
export async function writeVideoChunk(source: FileHandle, offset: number, data: Buffer): Promise<"written" | "replayed" | "conflict"> {
  const current = (await source.stat()).size;
  const end = offset + data.length;
  if (current < offset) return "conflict";
  if (current >= end) {
    const existing = Buffer.alloc(data.length);
    let read = 0;
    while (read < existing.length) {
      const result = await source.read(existing, read, existing.length - read, offset + read);
      if (!result.bytesRead) return "conflict";
      read += result.bytesRead;
    }
    return existing.equals(data) ? "replayed" : "conflict";
  }
  // A crashed process may have left a partial chunk; verify its prefix before
  // truncating. No later chunk could have been committed at this offset.
  if (current > offset) {
    const prefix = Buffer.alloc(current - offset);
    let read = 0;
    while (read < prefix.length) {
      const result = await source.read(prefix, read, prefix.length - read, offset + read);
      if (!result.bytesRead) return "conflict";
      read += result.bytesRead;
    }
    if (!prefix.equals(data.subarray(0, prefix.length))) return "conflict";
    await source.truncate(offset);
  }
  try {
    let written = 0;
    while (written < data.length) {
      const result = await source.write(data, written, data.length - written, offset + written);
      if (!result.bytesWritten) throw new Error("Unable to save this video chunk.");
      written += result.bytesWritten;
    }
    return "written";
  } catch (error) {
    await source.truncate(offset);
    throw error;
  }
}
