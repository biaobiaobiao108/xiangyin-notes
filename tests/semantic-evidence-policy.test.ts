import { expect, test } from "bun:test";
import { evidenceConflicts, selectContrastEvidence } from "../server/semantic-evidence-policy";

const heading = JSON.stringify(["Yazi 指南", "2. 启动、退出与导航"]);
const positive = {
  heading,
  ordinal: 8,
  score: 0.42,
  snippet: "退出并同步工作目录 q",
};
const negative = {
  heading,
  ordinal: 9,
  score: 0.91,
  snippet: "退出但不改变原终端目录 Q",
};

test("selects the polarity requested by the query from a same-section pair", () => {
  expect(selectContrastEvidence([positive, negative], "退出时让终端留在最后浏览的目录")).toBe(
    positive,
  );
  expect(
    selectContrastEvidence(
      [positive, negative],
      "终端文件管理器关闭以后，命令行还是原来的目录，怎么让它跟过去？",
    ),
  ).toBe(positive);
  expect(
    selectContrastEvidence(
      [positive, negative],
      "不用鼠标，终端命令行还是原来的目录，怎么让它跟过去？",
    ),
  ).toBe(positive);
  expect(
    selectContrastEvidence(
      [positive, negative],
      "逛完文件夹退出以后，我想接着在刚才那个位置敲命令",
    ),
  ).toBe(positive);
  expect(selectContrastEvidence([positive, negative], "退出时不要改变终端目录")).toBe(negative);
});

test("does not use a contrast pair for an unrelated query or another section", () => {
  expect(selectContrastEvidence([positive, negative], "Yazi 怎么执行 git 命令")).toBeUndefined();
  expect(selectContrastEvidence([positive, negative], "Yazi 怎么进入目录")).toBeUndefined();
  expect(selectContrastEvidence([positive, negative], "Yazi 怎么备份目录")).toBeUndefined();
  expect(
    selectContrastEvidence(
      [positive, { ...negative, heading: JSON.stringify(["其他", "小节"]) }],
      "退出时让终端留在最后浏览的目录",
    ),
  ).toBeUndefined();
});

test("detects the opposite side of a contrast pair for supplementary evidence", () => {
  const query = "退出时让终端留在刚才浏览的目录";
  expect(evidenceConflicts(positive, negative, query)).toBe(true);
  expect(
    evidenceConflicts(positive, { ...negative, heading: JSON.stringify(["其他", "小节"]) }, query),
  ).toBe(true);
  expect(evidenceConflicts(positive, { ...negative, snippet: "退出后不同步目录" }, query)).toBe(
    true,
  );
  expect(evidenceConflicts(positive, { ...positive, snippet: "退出并保留当前目录" }, query)).toBe(
    false,
  );
  expect(evidenceConflicts(positive, { ...positive, snippet: "查看 Git 状态" }, query)).toBe(false);
});
