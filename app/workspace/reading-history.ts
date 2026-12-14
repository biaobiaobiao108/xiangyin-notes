import { useEffect } from "react";
import { NOTE_ID_PATTERN } from "../../shared/note-id";

type Visit = { id: string; at: number };
function key(user: string) {
  return "xiangying_reading:" + user;
}
export function readVisits(user: string): Visit[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key(user)) ?? "[]");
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
          JSON.stringify(recordVisit(readVisits(user), id, Math.floor(Date.now() / 1000))),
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
