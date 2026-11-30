import type { Language } from "@/context/LanguageContext";

/** Translate known validation messages without changing domain/API validation contracts. */
const validationKeys: Record<string, string> = {
  "Artwork title is required.": "ar.create.validationTitleRequired",
  "Artwork title must be 120 characters or fewer.": "ar.create.validationTitleLength",
  "Artist / creator is required.": "ar.create.validationCreatorRequired",
  "Artist / creator must be 120 characters or fewer.": "ar.create.validationCreatorLength",
  "Upload the artwork image visitors will scan.": "ar.create.validationImageRequired",
  "Target image must be JPG, PNG, or WebP.": "ar.create.validationImageType",
  "Each uploaded file must be 6 MB or smaller for this MVP.": "ar.create.validationFileSize",
  "Upload the animation video.": "ar.create.validationVideoRequired",
  "The animation must be MP4 or WebM (MOV is converted on Save).": "ar.create.validationVideoType",
  "The converted animation must be between 1 byte and 6 MB.": "ar.create.validationVideoSize",
  "Only one animation video is allowed.": "ar.create.validationVideoCount",
  "This target image is already used by another AR artwork. Each AR product requires a unique scan image.": "ar.create.validationImageDuplicate",
  "Video conversion is unavailable on this server. Please try again later.": "ar.create.converterUnavailable",
};

/** Keep actionable backend detail in English; offer a friendly fallback in Vietnamese. */
export function localizedArFormError(
  message: string | undefined,
  language: Language,
  t: (key: string) => string,
  fallback: string,
): string | undefined {
  if (!message) return undefined;
  if (language === "vi" && /segmentation|central object mask|foreground canvas/i.test(message)) return "Chưa tách được vật thể khỏi nền. Hãy thử lại với vật thể rõ và nằm giữa ảnh. (" + message + ")";
  const workflow = /^AR workflow \[(ar\.create\.workflow[A-Za-z]+)\]: ([\s\S]*)$/.exec(message);
  if (workflow) {
    const detail = workflow[2];
    const known: Record<string, string> = {
      "Authentication required.": "Phiên đăng nhập hoặc domain demo không hợp lệ. Kiểm tra đăng nhập và SITE_URL của máy chủ.",
      "Sign in to EVERIE.": "Phiên đăng nhập hoặc domain demo không hợp lệ. Kiểm tra đăng nhập và SITE_URL của máy chủ.",
      "One or more artwork files did not finish uploading.": "Một hoặc nhiều file chưa tải xong.",
      "Unable to read the AR video.": "Trình duyệt không đọc được video.",
      "Unable to read the AR video\x27s dimensions.": "Trình duyệt không đọc được kích thước video.",
      "The compiled tracking file is larger than the 6 MB MVP limit.": "File nhận diện ảnh vượt quá 6 MB.",
    };
    if (language === "en") return `${t(workflow[1])}: ${detail}`;
    const safeDetail = detail.replace(/\s+\(HTTP \d{3}; [a-z0-9]+\)$/i, "");
    const key = validationKeys[safeDetail];
    const translated = key ? t(key) : known[safeDetail] ?? (/^The current Everie MVP supports up to \d+ published products\.$/.test(safeDetail) ? "Đã đạt giới hạn số sản phẩm được phép đăng." : null);
    return `${t(workflow[1])}: ${translated ?? detail}`;
  }
  const transport = /^Video conversion request failed \((init|chunk|finish), (HTTP \d{3}|network)\)\.$/.exec(message);
  if (transport && language === "vi") {
    const steps = { init: "khởi tạo", chunk: "tải video lên", finish: "chuyển đổi" } as const;
    const step = steps[transport[1] as keyof typeof steps];
    return `Không thể ${step} (${transport[2] === "network" ? "lỗi kết nối" : transport[2]}). Vui lòng thử lại.`;
  }
  if (language === "vi") {
    const conversionDetails: Record<string, string> = {
      "The server could not convert this video. Check the original file.": "Máy chủ không chuyển đổi được video (FFmpeg). Vui lòng thử lại hoặc dùng MP4 alpha đã xử lý.",
      "Video conversion timed out. Try a shorter video.": "Máy chủ chuyển đổi video quá thời gian cho phép. Hãy thử video ngắn hơn.",
      "Video converter is busy. Please try again shortly.": "Máy chủ đang bận xử lý video khác. Vui lòng thử lại sau.",
      "Another video is being converted. Please try again shortly.": "Máy chủ đang chuyển đổi video khác. Vui lòng thử lại sau.",
      "Video conversion is temporarily unavailable due to server storage.": "Máy chủ không đủ dung lượng tạm để chuyển đổi video.",
      "Cannot read this MOV/MP4/WebM video.": "Máy chủ không đọc được định dạng video (FFprobe).",
      "Video conversion session expired or missing.": "Phiên tải video đã hết hạn hoặc bị mất. Vui lòng thử lại.",
      "Original video upload is incomplete.": "Video tải lên chưa đầy đủ. Vui lòng thử lại.",
      "Incomplete video chunk. Try saving again.": "Một phần video tải lên chưa đầy đủ. Vui lòng thử lại.",
    };
    if (conversionDetails[message]) return conversionDetails[message];
  }
  const key = validationKeys[message];
  if (key) return t(key);
  return language === "vi" ? t(fallback) : message;
}
