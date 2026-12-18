import { Capacitor, registerPlugin } from "@capacitor/core";
import axios from "axios";

type ExportFilePlugin = {
  saveBase64File(options: {
    filename: string;
    mimeType: string;
    base64: string;
  }): Promise<{ uri: string; filename: string }>;
};

const ExportFile = registerPlugin<ExportFilePlugin>("ExportFile");

export const XLSX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("读取导出文件失败"));
        return;
      }
      const commaIndex = reader.result.indexOf(",");
      if (commaIndex < 0) {
        reject(new Error("导出文件编码失败"));
        return;
      }
      resolve(reader.result.slice(commaIndex + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取导出文件失败"));
    reader.readAsDataURL(blob);
  });
}

export async function extractBlobErrorMessage(
  error: unknown,
  fallback = "导出失败"
): Promise<string> {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data;
    if (data instanceof Blob) {
      const payload = await data.text();
      try {
        const parsed = JSON.parse(payload) as { message?: unknown };
        if (typeof parsed?.message === "string" && parsed.message) {
          return parsed.message;
        }
      } catch {
        // Ignore invalid JSON payloads and fall back to default error handling.
      }
      return fallback;
    }
    if (typeof (data as { message?: unknown } | undefined)?.message === "string") {
      return (data as { message: string }).message;
    }
  }
  return error instanceof Error && error.message ? error.message : fallback;
}

export async function saveExportedBlob(
  blob: Blob,
  filename: string,
  mimeType = XLSX_MIME_TYPE
): Promise<{ nativeSaved: boolean; filename: string }> {
  if (Capacitor.isNativePlatform()) {
    const base64 = await blobToBase64(blob);
    const result = await ExportFile.saveBase64File({
      filename,
      mimeType,
      base64
    });
    return { nativeSaved: true, filename: result.filename || filename };
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { nativeSaved: false, filename };
}
