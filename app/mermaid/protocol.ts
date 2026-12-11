export { isMermaidLanguage } from "../../shared/markdown-lexer";

export const MERMAID_SOURCE_LIMIT = 50_000;

export type DiagramLayout = {
  width: number;
  fontFamily: string;
  fontFamilyMono: string;
};

export type DiagramResult = { svg: string; width: number; height: number };
