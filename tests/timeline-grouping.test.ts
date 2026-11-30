import { describe, expect, it } from "bun:test";
import { getTimelineGroupTitle, groupNotes } from "../app/workspace/helpers";
import type { NoteSummary } from "../shared/types";

function createMockSummary(partial: Partial<NoteSummary>): NoteSummary {
  return {
    id: partial.id || "note-1",
    title: partial.title ?? "测试笔记",
    notebookId: partial.notebookId || "nb-1",
    notebookName: partial.notebookName || "默认",
    createdAt: partial.createdAt ?? Math.floor(Date.now() / 1000),
    updatedAt: partial.updatedAt ?? Math.floor(Date.now() / 1000),
    preview: partial.preview ?? "预览正文",
    isFavorite: partial.isFavorite ?? false,
    thumbnail: partial.thumbnail ?? null,
    tags: partial.tags ?? [],
    version: partial.version ?? 1,
    deletedAt: partial.deletedAt ?? null,
  };
}

describe("时间轴分组算法", () => {
  it("正确划分时间段", () => {
    // 使用本地时间构造，分组逻辑按运行设备的本地日历计算。
    const fixedNowMs = new Date(2026, 9, 30, 15).getTime(); // 2026-10-30 15:00（周五）
    const fixedNowSeconds = Math.floor(fixedNowMs / 1000);

    // 刚刚/今天
    expect(getTimelineGroupTitle(fixedNowSeconds, fixedNowMs)).toBe("今天");
    // 昨天 (周四 2026-10-29)
    const yesterdaySeconds = Math.floor(new Date(2026, 9, 29, 10).getTime() / 1000);
    expect(getTimelineGroupTitle(yesterdaySeconds, fixedNowMs)).toBe("昨天");
    // 本周一 (2026-10-26，比昨天更早但在本周内)
    const mondaySeconds = Math.floor(new Date(2026, 9, 26, 10).getTime() / 1000);
    expect(getTimelineGroupTitle(mondaySeconds, fixedNowMs)).toBe("本周内");
    // 本月中旬（早于上周）
    const earlierThisMonthSeconds = Math.floor(new Date(2026, 9, 15, 10).getTime() / 1000);
    expect(getTimelineGroupTitle(earlierThisMonthSeconds, fixedNowMs)).toBe("本月内");
    // 上月 (2026-09-15)
    const lastMonthSeconds = Math.floor(new Date(2026, 8, 15, 10).getTime() / 1000);
    expect(getTimelineGroupTitle(lastMonthSeconds, fixedNowMs)).toBe("上月");
  });

  it("对笔记列表按时间分组并统计数量", () => {
    const fixedNowMs = new Date(2026, 9, 27, 15).getTime();
    const fixedNowSec = Math.floor(fixedNowMs / 1000);
    const yesterdaySec = Math.floor(new Date(2026, 9, 26, 10).getTime() / 1000);

    const notes = [
      createMockSummary({ id: "1", title: "今天写的1", updatedAt: fixedNowSec }),
      createMockSummary({ id: "2", title: "今天写的2", updatedAt: fixedNowSec - 3600 }),
      createMockSummary({ id: "3", title: "昨天写的", updatedAt: yesterdaySec }),
      createMockSummary({
        id: "4",
        title: "更早写的",
        updatedAt: Math.floor(new Date(2026, 7, 1, 12).getTime() / 1000),
      }),
    ];

    const groups = groupNotes(notes, fixedNowMs);
    expect(groups.length).toBe(3);
    expect(groups[0]?.title).toBe("今天");
    expect(groups[0]?.count).toBe(2);
    expect(groups[1]?.title).toBe("昨天");
    expect(groups[1]?.count).toBe(1);
    expect(groups[2]?.title).toBe("今年内");
    expect(groups[2]?.count).toBe(1);
  });

  it("在跨月和跨年时按最近的自然时间段分组", () => {
    const now = new Date(2026, 0, 7, 12).getTime(); // 周三
    const title = (year: number, month: number, day: number) =>
      getTimelineGroupTitle(new Date(year, month - 1, day, 12).getTime() / 1000, now);
    expect(title(2026, 1, 7)).toBe("今天");
    expect(title(2026, 1, 6)).toBe("昨天");
    expect(title(2026, 1, 5)).toBe("本周内");
    expect(title(2026, 1, 4)).toBe("上周");
    expect(title(2025, 12, 29)).toBe("上周");
    expect(title(2025, 12, 28)).toBe("上月");
    expect(title(2025, 11, 30)).toBe("更早");

    const later = new Date(2026, 9, 30, 12).getTime();
    expect(getTimelineGroupTitle(new Date(2026, 9, 19, 12).getTime() / 1000, later)).toBe("上周");
    expect(getTimelineGroupTitle(new Date(2026, 7, 1, 12).getTime() / 1000, later)).toBe("今年内");
  });
});
