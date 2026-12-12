import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Network, Maximize, Minimize, X } from "lucide-react";

export interface BacklinksDialogProps {
  onClose: () => void;
  noteId: string;
  onNavigateToNote: (id: string) => void;
  onBacklinkCountChange?: (count: number, incomplete: boolean) => void;
}

export function BacklinksDialog({
  onClose,
  noteId,
  onNavigateToNote,
  onBacklinkCountChange,
}: BacklinksDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [full, setFull] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [count, setCount] = useState(0);
  const [mentions, setMentions] = useState(0);
  const [NoteGraph, setGraph] = useState<typeof import("./note-graph").default | null>(null);
  const [loadError, setLoadError] = useState(false);
  function loadGraph() {
    setLoadError(false);
    void import("./note-graph").then(
      (module) => setGraph(() => module.default),
      () => setLoadError(true),
    );
  }
  useEffect(loadGraph, []);
  function escape() {
    if (selected) {
      setSelected(null);
      dialogRef.current?.querySelector("canvas")?.focus();
    } else if (full) setFull(false);
    else onClose();
  }
  const closeFromEffect = useEffectEvent(onClose);
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const handleNativeClose = () => closeFromEffect();
    // 不使用 closedby="any"：早期 Safari 稳定版不支持，遮罩关闭统一走 handleBackdropClick。
    dialog.addEventListener("close", handleNativeClose);
    if (!dialog.open) {
      dialog.showModal();
    }
    return () => {
      dialog.removeEventListener("close", handleNativeClose);
      if (dialog.open) dialog.close();
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };
  }, []);

  const handleBackdropClick = (event: ReactMouseEvent<HTMLDialogElement>) => {
    if (event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const inside =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    if (!inside) onClose();
  };

  const handleNavigate = (sourceNoteId: string) => {
    onNavigateToNote(sourceNoteId);
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className={`backlinks-dialog${full ? " graph-full" : ""}`}
      aria-labelledby="backlinks-dialog-title"
      onClick={handleBackdropClick}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
            event.preventDefault();
            return;
          }
          event.preventDefault();
          escape();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        escape();
      }}
    >
      <header className="backlinks-dialog-header">
        <div className="backlinks-dialog-header-start">
          <span className="backlinks-dialog-header-icon" aria-hidden="true">
            <Network size={17} />
          </span>
          <h2 id="backlinks-dialog-title" className="backlinks-dialog-title">
            关系图谱
          </h2>
          {count > 0 && (
            <span className="graph-count">
              {count} 篇{mentions > 0 && " · " + mentions + " 处提及"}
            </span>
          )}
        </div>
        <button
          className="icon-button graph-full-toggle"
          aria-label={full ? "退出全屏" : "全屏"}
          onClick={() => setFull((v) => !v)}
        >
          {full ? <Minimize size={17} /> : <Maximize size={17} />}
        </button>
        <button
          className="icon-button backlinks-dialog-close"
          type="button"
          aria-label="关闭关系图谱"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>

      <div className="graph-wrap">
        {NoteGraph ? (
          <NoteGraph
            onBacklinkCountChange={onBacklinkCountChange}
            noteId={noteId}
            selected={selected}
            onSelect={setSelected}
            onCount={(notes, total) => {
              setCount(notes);
              setMentions(total);
            }}
            onOpen={handleNavigate}
          />
        ) : (
          <div className="backlinks-loading-state">
            {loadError ? (
              <button className="secondary-button" onClick={loadGraph}>
                图谱加载失败，重试
              </button>
            ) : (
              "正在加载图谱…"
            )}
          </div>
        )}
      </div>
    </dialog>
  );
}
