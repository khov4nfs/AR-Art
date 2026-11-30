export function isHeicFile(file: File): boolean {
  return (
    file.type === "image/heic" ||
    file.type === "image/heif" ||
    /\.(heic|heif)$/i.test(file.name)
  );
}

/**
 * Converts a HEIC / HEIF image into standard JPEG via the server conversion endpoint.
 * This allows browser canvas, Image() elements, Three.js, and MindAR to decode iPhone photos.
 */
export async function convertHeicToJpeg(file: File): Promise<File> {
  const formData = new FormData();
  formData.append("file", file);

  const response = await fetch("/api/images/convert", {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    let errorMsg = "Unable to convert HEIC image.";
    try {
      const json = (await response.json()) as { error?: string };
      if (json.error) errorMsg = json.error;
    } catch {
      // ignore
    }
    throw new Error(errorMsg);
  }

  const blob = await response.blob();
  const convertedName = file.name.replace(/\.(heic|heif)$/i, "") + ".jpg";
  return new File([blob], convertedName, { type: "image/jpeg" });
}
