export type Overview = {
  notes: number;
  counted: number;
  words: number;
  isolated: number;
  tasks: number;
  done: number;
  memos: number;
  streak: number;
  longest: number;
  started: string;
  days: { date: string; notes: number; memos: number; delta: number | null }[];
};
