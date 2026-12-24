import { ChevronLeft } from "lucide-react";
import { EmptyTrashButton } from "./empty-state-buttons";
import { searchResultLabel, type SemanticSearchNotice } from "../helpers";

type MobileCollectionHeaderProps = {
  heading: string;
  total: number;
  shown: number;
  showCount?: boolean;
  query: string;
  semanticSearch?: boolean;
  semanticNotice?: SemanticSearchNotice | null;
  onBack: () => void;
  onRetrySearch?: () => void;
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
  semanticNotice = null,
  onBack,
  onRetrySearch,
  onEmptyTrash,
  trashBusy = false,
}: MobileCollectionHeaderProps) {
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
      </div>
      {(showCount || onEmptyTrash) && (
        <div className="list-header-controls">
          {showCount && (
            <p
              className={
                semanticNotice ? "list-header-count semantic-search-status" : "list-header-count"
              }
              role={semanticNotice ? "status" : undefined}
            >
              {query
                ? semanticSearch
                  ? `语义搜索 · ${total} 篇${semanticNotice ? ` · ${semanticNotice.text}` : ""}`
                  : searchResultLabel(query, total)
                : `${total} 篇笔记`}
              {shown < total && <> · 已显示 {shown} 篇</>}
            </p>
          )}
          {showCount && onRetrySearch && (
            <button className="secondary-button" type="button" onClick={onRetrySearch}>
              重试搜索
            </button>
          )}
          {onEmptyTrash && (
            <EmptyTrashButton
              onClick={onEmptyTrash}
              disabled={trashBusy || total === 0}
              iconSize={20}
            />
          )}
        </div>
      )}
    </header>
  );
}
