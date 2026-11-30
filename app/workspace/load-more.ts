export function canAutoLoadMore({
  hasMore,
  isLoadingMore,
  loadMoreError,
}: {
  hasMore: boolean;
  isLoadingMore: boolean;
  loadMoreError: string | null;
}) {
  return hasMore && !isLoadingMore && !loadMoreError;
}
