import { isHeicFile, convertHeicToJpeg } from "./heic-converter";

export async function readImageAspectRatio(file: File) {
  const sourceFile = isHeicFile(file) ? await convertHeicToJpeg(file) : file;
  const imageUrl = URL.createObjectURL(sourceFile);

  try {
    return await new Promise<number>((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        if (!image.naturalWidth || !image.naturalHeight) {
          reject(new Error("Unable to read the image dimensions."));
          return;
        }
        resolve(image.naturalWidth / image.naturalHeight);
      };
      image.onerror = () => reject(new Error("Unable to read the image."));
      image.src = imageUrl;
    });
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
}
