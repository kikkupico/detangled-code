import type { ChangeInfo } from "./types";
import { isSha } from "./parseGraph";

/** Where a line of the changed repository is on GitHub, for a pull request. */
export function sourceUrl(change: ChangeInfo | undefined, at: { path: string; line: number }): string | null {
  if (!change?.pr || !isSha(change.head)) return null;
  return `https://github.com/${change.pr.repo}/blob/${change.head}/${at.path.split("/").map(encodeURIComponent).join("/")}#L${at.line}`;
}
