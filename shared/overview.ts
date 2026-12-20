export type WordProgress = {
  notes: number;
  counted: number;
  words: number;
  failed: boolean;
};

export type Overview = WordProgress & {
  tasks: number;
  done: number;
  memos: number;
  streak: number;
  longest: number;
  started: string;
  days: { date: string; notes: number; memos: number; delta: number | null }[];
};
