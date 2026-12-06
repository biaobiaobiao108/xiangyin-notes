import { useCallback, useRef, useState, type RefObject } from "react";
import type { Note } from "../../../shared/types";
import type { ImageExportSnapshot } from "../../image-export/render";

type WorkspaceExportOptions = {
  selectedRef: RefObject<Note | null>;
  isNoteLoading: boolean;
  flushEditorDraftRef: RefObject<() => void>;
  flushPendingSaves: (mode: "now") => Promise<void>;
  hasUnsavedWork: () => boolean;
  notifyWarning: (message: string) => void;
  notifyError: (message: string) => void;
};

function libraryExportErrorCode(frame: HTMLIFrameElement) {
  try {
    return frame.contentDocument?.documentElement.dataset.exportError;
  } catch {
    return undefined;
  }
}

export function useWorkspaceExport({
  selectedRef,
  isNoteLoading,
  flushEditorDraftRef,
  flushPendingSaves,
  hasUnsavedWork,
  notifyWarning,
  notifyError,
}: WorkspaceExportOptions) {
  const [imageExportSnapshot, setImageExportSnapshot] = useState<ImageExportSnapshot | null>(null);
  const libraryExportInFlight = useRef(false);

  const handleExportNote = useCallback(async () => {
    const note = selectedRef.current;
    if (!note || isNoteLoading) return;

    try {
      flushEditorDraftRef.current();
      await flushPendingSaves("now");
      if (hasUnsavedWork()) {
        notifyWarning("仍有内容未保存，请保存成功后再导出");
        return;
      }
      const a = document.createElement("a");
      a.href = `/api/notes/${encodeURIComponent(note.id)}/export`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch {
      notifyError("导出失败，请检查网络后重试");
    }
  }, [
    flushEditorDraftRef,
    flushPendingSaves,
    hasUnsavedWork,
    isNoteLoading,
    notifyError,
    notifyWarning,
    selectedRef,
  ]);

  const handleExportLibrary = useCallback(async () => {
    if (libraryExportInFlight.current) return;
    libraryExportInFlight.current = true;
    try {
      flushEditorDraftRef.current();
      await flushPendingSaves("now");
      if (hasUnsavedWork()) {
        notifyWarning("仍有内容未保存，请保存成功后再导出");
        return;
      }
      const params = new URLSearchParams({
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      const exportUrl = `/api/export/library?${params}`;
      const response = await fetch(exportUrl, { method: "HEAD" });
      if (response.status === 413) {
        notifyError("整库内容超过 ZIP 导出大小限制，请使用数据库备份");
        return;
      }
      if (response.status === 429) {
        notifyWarning("已有整库导出正在进行，请稍后重试");
        return;
      }
      if (!response.ok) throw new Error(`Export check failed: ${response.status}`);
      const downloadUrl = new URL(exportUrl, window.location.origin);
      downloadUrl.searchParams.set("browser", "1");
      const frame = document.createElement("iframe");
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.style.position = "fixed";
      frame.style.left = "-10000px";
      frame.style.top = "-10000px";
      frame.style.width = "1px";
      frame.style.height = "1px";
      frame.style.border = "0";
      frame.onload = () => {
        const code = libraryExportErrorCode(frame);
        if (!code) return;
        if (code === "EXPORT_IN_PROGRESS") notifyWarning("已有整库导出正在进行，请稍后重试");
        else if (code === "EXPORT_TOO_LARGE")
          notifyError("整库内容超过 ZIP 导出大小限制，请使用数据库备份");
        else notifyError("整库导出失败，请检查网络、附件和服务端日志后重试");
        frame.remove();
      };
      document.body.appendChild(frame);
      frame.src = downloadUrl.toString();
      window.setTimeout(() => frame.remove(), 60_000);
    } catch {
      notifyError("整库导出失败，请检查网络、附件和服务端日志后重试");
    } finally {
      libraryExportInFlight.current = false;
    }
  }, [flushEditorDraftRef, flushPendingSaves, hasUnsavedWork, notifyError, notifyWarning]);

  const handleExportImage = useCallback(() => {
    flushEditorDraftRef.current();
    const note = selectedRef.current;
    if (!note || isNoteLoading) return;
    setImageExportSnapshot({ title: note.title, contentMarkdown: note.contentMarkdown });
  }, [flushEditorDraftRef, isNoteLoading, selectedRef]);
  const closeImageExport = useCallback(() => setImageExportSnapshot(null), []);

  return {
    imageExportSnapshot,
    handleExportNote,
    handleExportLibrary,
    handleExportImage,
    closeImageExport,
  };
}
