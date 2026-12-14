import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { NOTE_ID_PATTERN } from "../../shared/note-id";

type Visit = { id: string; at: number };
function key(user: string) {
  return "xiangying_reading:" + user;
}
function snapshot(user: string) {
  try {
    return localStorage.getItem(key(user));
  } catch (error) {
    console.warn("无法读取最近打开记录", error);
    return null;
  }
}
function parseVisits(raw: string | null): Visit[] {
  try {
    const data: unknown = JSON.parse(raw ?? "[]");
    if (Array.isArray(data))
      return data
        .filter(
          (v) =>
            v &&
            typeof v.id === "string" &&
            NOTE_ID_PATTERN.test(v.id) &&
            Number.isSafeInteger(v.at),
        )
        .slice(0, 30);
  } catch (error) {
    console.warn("无法读取最近打开记录", error);
  }
  return [];
}
export function useVisits(user: string, active: boolean) {
  const subscribe = useCallback(
    (refresh: () => void) => {
      if (!active) return () => {};
      const onStorage = (event: StorageEvent) => {
        if (event.key === null || event.key === key(user)) refresh();
      };
      window.addEventListener("storage", onStorage);
      return () => window.removeEventListener("storage", onStorage);
    },
    [user, active],
  );
  const raw = useSyncExternalStore(
    subscribe,
    () => (active ? snapshot(user) : null),
    () => null,
  );
  return useMemo(() => parseVisits(raw), [raw]);
}
export function recordVisit(visits: Visit[], id: string, at: number) {
  return [{ id, at }, ...visits.filter((v) => v.id !== id)].slice(0, 30);
}
export function useReadingHistory(user: string, id: string | null) {
  useEffect(() => {
    if (!id || !user) return;
    const save = () => {
      if (document.hidden) return;
      try {
        localStorage.setItem(
          key(user),
          JSON.stringify(
            recordVisit(parseVisits(snapshot(user)), id, Math.floor(Date.now() / 1000)),
          ),
        );
      } catch (error) {
        console.warn("无法保存最近打开记录", error);
      }
    };
    save();
    document.addEventListener("visibilitychange", save);
    return () => document.removeEventListener("visibilitychange", save);
  }, [user, id]);
}
