import { ChevronLeft } from "lucide-react";
import { EmptyTrashButton } from "./empty-trash-button";
import { searchResultLabel, semanticSearchNotice } from "../helpers";

type MobileCollectionHeaderProps = {
  heading: string;
  total: number;
  shown: number;
  showCount?: boolean;
  query: string;
  semanticSearch?: boolean;
  semanticPending?: number;
  semanticFailed?: number;
  semanticIncomplete?: boolean;
  semanticTruncated?: boolean;
  onBack: () => void;
  onEmptyTrash?: () => void;
  trashBusy?: boolean;
  active?: boolean;
};

export function MobileCollectionHeader({
  heading,
  total,
  shown,
  showCount = true,
  query,
  semanticSearch = false,
  semanticPending = 0,
  semanticFailed = 0,
  semanticIncomplete = false,
  semanticTruncated = false,
  onBack,
  onEmptyTrash,
  trashBusy = false,
}: MobileCollectionHeaderProps) {
  const semanticNotice = semanticSearchNotice(
    semanticPending,
    semanticFailed,
    semanticIncomplete,
    semanticTruncated,
  );
  return (
    <header className="list-header mobile-collection-header">
      <button
        className="mobile-list-back"
        type="button"
        aria-label="返回笔记本首页"
        onClick={onBack}
      >
        <ChevronLeft size={22} aria-hidden="true" />
        <span>笔记本</span>
      </button>
      <div className="list-header-main">
        <h2 tabIndex={-1}>{heading}</h2>
        {showCount && (
          <p>
            {query
              ? semanticSearch
                ? `语义搜索 · ${total} 篇${semanticNotice ? ` · ${semanticNotice}` : ""}`
                : searchResultLabel(query, total)
              : `${total} 篇笔记`}
            {shown < total && <> · 已显示 {shown} 篇</>}
          </p>
        )}
      </div>
      {onEmptyTrash && (
        <div className="list-header-controls">
          <EmptyTrashButton
            onClick={onEmptyTrash}
            disabled={trashBusy || total === 0}
            iconSize={20}
          />
        </div>
      )}
    </header>
  );
}
