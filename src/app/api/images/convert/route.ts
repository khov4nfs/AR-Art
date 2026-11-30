import { NextRequest, NextResponse } from "next/server";
import { convertHeicBufferToJpeg, sniffMedia } from "@/lib/server/media-converter";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_HEIC_SIZE = 25 * 1024 * 1024;

export async function POST(req: NextRequest) {
  try {
    let buffer: Buffer;

    const contentType = req.headers.get("content-type") || "";
    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const file = (formData.get("file") || formData.get("image")) as File | null;
      if (!file) {
        return NextResponse.json({ error: "No image file provided." }, { status: 400 });
      }
      if (file.size > MAX_HEIC_SIZE) {
        return NextResponse.json({ error: "HEIC image exceeds 25 MB limit." }, { status: 413 });
      }
      buffer = Buffer.from(await file.arrayBuffer());
    } else {
      const raw = await req.arrayBuffer();
      if (!raw.byteLength) {
        return NextResponse.json({ error: "Empty request body." }, { status: 400 });
      }
      if (raw.byteLength > MAX_HEIC_SIZE) {
        return NextResponse.json({ error: "HEIC image exceeds 25 MB limit." }, { status: 413 });
      }
      buffer = Buffer.from(raw);
    }

    // Check media format
    const sniffed = sniffMedia(buffer);
    // If already JPEG or PNG, we can either return as-is or convert
    if (sniffed === "jpg") {
      return new Response(new Uint8Array(buffer), {
        status: 200,
        headers: {
          "content-type": "image/jpeg",
          "content-length": String(buffer.length),
          "cache-control": "no-store",
        },
      });
    }

    if (sniffed === "png") {
      return new Response(new Uint8Array(buffer), {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-length": String(buffer.length),
          "cache-control": "no-store",
        },
      });
    }

    // Convert HEIC/HEIF or other ISOBMFF formats to JPEG
    const jpegBuffer = await convertHeicBufferToJpeg(buffer);

    return new Response(new Uint8Array(jpegBuffer), {
      status: 200,
      headers: {
        "content-type": "image/jpeg",
        "content-length": String(jpegBuffer.length),
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    console.error("HEIC conversion failed:", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json(
      { error: "Unable to convert this HEIC image. Please verify the file or use JPG/PNG." },
      { status: 422 },
    );
  }
}
