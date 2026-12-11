// The head of a graph made from a change: where it came from (the pull request, linked),
// how big it is, where the lines went, and every file, each opening its part of the graph.
// Drawn from meta.change, which the `detangled` CLI writes; a graph without it has none.
import { useMemo, useState } from "react";
import type { ChangeFile, ChangeInfo } from "./types";
import type { ChangeRow } from "./changeRows";
import { isSha } from "./parseGraph";
import "./ChangeSummary.css";

const ROLE_LABEL: Record<ChangeFile["role"], string> = {
  source: "Source",
  test: "Tests",
  types: "Types",
  other: "Other files",
};
const ROLE_ORDER: ChangeFile["role"][] = ["source", "types", "test", "other"];
const STATUS_MARK: Record<ChangeFile["status"], { mark: string; label: string }> = {
  added: { mark: "A", label: "Added" },
  deleted: { mark: "D", label: "Deleted" },
  modified: { mark: "M", label: "Modified" },
  renamed: { mark: "R", label: "Renamed" },
};
/** Rows shown before "Show all": enough to see where most of a change is. */
const FILES_SHOWN = 6;
/** Changes shown before "Show all": the start of the reading order. */
const CHANGES_SHOWN = 8;


const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
const short = (sha: string) => sha.slice(0, 7);

/** GitHub's five squares: green and red in proportion, grey for the rest of a small change. */
function DiffBlocks({ added, removed }: { added: number; removed: number }) {
  const total = added + removed;
  const filled = total === 0 ? 0 : Math.min(5, Math.max(1, Math.ceil(Math.log10(total + 1) * 1.6)));
  const green = total === 0 ? 0 : Math.round((added / total) * filled);
  return (
    <span className="cs-blocks" aria-hidden="true">
      {Array.from({ length: 5 }, (_, i) => (
        <span key={i} className={`cs-block${i < green ? " cs-block--add" : i < filled ? " cs-block--del" : ""}`} />
      ))}
    </span>
  );
}

function GitHubMark() {
  return (
    <svg className="cs-gh" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

export default function ChangeSummary({ change, onOpenNode, changes }: {
  change: ChangeInfo;
  onOpenNode?: (nodeId: string) => void;
  /** The changes in reading order. When there are any, they are listed instead of the
   *  files: the summary then previews the path the column below takes. */
  changes?: ChangeRow[];
}) {
  const [allFiles, setAllFiles] = useState(false);
  const [allChanges, setAllChanges] = useState(false);
  const listsChanges = changes !== undefined && changes.length > 0;
  const big = useMemo(() => Math.max(1, ...(changes ?? []).map((c) => c.added + c.removed)), [changes]);

  const totals = useMemo(() => {
    let added = 0, removed = 0, decls = 0;
    const byRole = new Map<ChangeFile["role"], number>();
    for (const f of change.files) {
      added += f.added;
      removed += f.removed;
      decls += f.decls;
      byRole.set(f.role, (byRole.get(f.role) ?? 0) + f.added + f.removed);
    }
    return { added, removed, decls, byRole };
  }, [change.files]);

  const files = useMemo(
    () => [...change.files].sort((a, b) => b.added + b.removed - (a.added + a.removed) || a.path.localeCompare(b.path)),
    [change.files],
  );
  const largest = Math.max(1, ...files.map((f) => f.added + f.removed));
  const lines = totals.added + totals.removed;
  const shown = allFiles ? files : files.slice(0, FILES_SHOWN);
  const compare = change.pr && isSha(change.base) && isSha(change.head)
    ? `https://github.com/${change.pr.repo}/compare/${change.base}...${change.head}`
    : null;

  return (
    <section className="cs" aria-label="The change">
      <div className="cs-source">
        {change.pr ? (
          <a className="cs-pr" href={change.pr.url} target="_blank" rel="noopener noreferrer">
            <GitHubMark />
            <span>{change.pr.repo}</span>
            <span className="cs-pr-number">#{change.pr.number}</span>
            <span className="cs-ext" aria-hidden="true">↗</span>
          </a>
        ) : (
          <span className="cs-pr cs-pr--local">{change.label}</span>
        )}
        {isSha(change.base) && (
          compare ? (
            <a className="cs-range" href={compare} target="_blank" rel="noopener noreferrer" title="These commits compared on GitHub">
              {short(change.base)}…{change.head ? short(change.head) : "working tree"}
            </a>
          ) : (
            <span className="cs-range">{short(change.base)}…{isSha(change.head) ? short(change.head) : "working tree"}</span>
          )
        )}
      </div>

      <div className="cs-totals">
        <span className="cs-diffstat">
          <span className="cs-add">+{totals.added.toLocaleString()}</span>
          <span className="cs-del">−{totals.removed.toLocaleString()}</span>
          <DiffBlocks added={totals.added} removed={totals.removed} />
        </span>
        {/* Counted as the list below counts them: changes when it lists changes, and
            files and declarations when it can only list files. */}
        {listsChanges ? (
          <span className="cs-fact">{plural(changes.length, "change")}</span>
        ) : (
          <>
            <span className="cs-fact">{plural(change.files.length, "file")}</span>
            <span className="cs-fact">{plural(totals.decls, "declaration")}</span>
          </>
        )}
        {change.dependencies !== undefined && <span className="cs-fact">{change.dependencies.toLocaleString()} {change.dependencies === 1 ? "dependency" : "dependencies"}</span>}
      </div>

      {lines > 0 && (
        <div className="cs-mix">
          <div className="cs-mix-bar" role="img" aria-label={ROLE_ORDER.filter((r) => totals.byRole.get(r)).map((r) => `${ROLE_LABEL[r]} ${Math.round(((totals.byRole.get(r) ?? 0) / lines) * 100)}%`).join(", ")}>
            {ROLE_ORDER.map((r) => {
              const n = totals.byRole.get(r) ?? 0;
              return n > 0 ? <span key={r} className={`cs-mix-seg cs-role--${r}`} style={{ flexGrow: n }} /> : null;
            })}
          </div>
          <div className="cs-mix-legend">
            {ROLE_ORDER.map((r) => {
              const n = totals.byRole.get(r) ?? 0;
              if (n === 0) return null;
              return (
                <span key={r} className="cs-mix-key">
                  <span className={`cs-swatch cs-role--${r}`} aria-hidden="true" />
                  {ROLE_LABEL[r]} <span className="cs-mix-pct">{Math.max(1, Math.round((n / lines) * 100))}%</span>
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* A graph whose changes don't say where they are (one written before they did)
          has nothing to list here, and keeps the list of files instead. */}
      {listsChanges ? (
        <>
          <ul className="cs-files cs-changes" aria-label="Changes, in reading order">
            {(allChanges ? changes : changes.slice(0, CHANGES_SHOWN)).map((c) => {
              const slash = c.where.lastIndexOf("/");
              // A change that is a whole file (a doc, say) is named by its path already.
              const where = c.where.replace(/:\d.*$/, "") === c.title ? "" : c.where.slice(slash + 1);
              const row = (
                <>
                  <span className="cs-emoji" aria-hidden="true">{c.emoji}</span>
                  <span className="cs-path" title={`${c.title}, ${c.where}`}>
                    <span className="cs-name">{c.title}</span>
                    {where && <span className="cs-dir cs-where">{where}</span>}
                  </span>
                  <span className="cs-bar" aria-hidden="true">
                    <span className="cs-bar-add" style={{ width: `${(c.added / big) * 100}%` }} />
                    <span className="cs-bar-del" style={{ width: `${(c.removed / big) * 100}%` }} />
                  </span>
                  <span className="cs-count">
                    <span className="cs-add">+{c.added}</span>
                    <span className="cs-del">−{c.removed}</span>
                  </span>
                </>
              );
              return (
                <li key={c.id}>
                  {onOpenNode ? (
                    <button type="button" className="cs-file" onClick={() => onOpenNode(c.id)} title={`Open ${c.title}`}>{row}</button>
                  ) : (
                    <div className="cs-file cs-file--static">{row}</div>
                  )}
                </li>
              );
            })}
          </ul>
          {changes.length > CHANGES_SHOWN && (
            <button type="button" className="cs-more" onClick={() => setAllChanges((v) => !v)} aria-expanded={allChanges}>
              {allChanges ? "Show fewer changes" : `Show all ${changes.length} changes`}
            </button>
          )}
        </>
      ) : (
        <>
        <ul className="cs-files">
          {shown.map((f) => {
            const slash = f.path.lastIndexOf("/");
            const dir = slash >= 0 ? f.path.slice(0, slash + 1) : "";
            const name = f.path.slice(slash + 1);
            const status = STATUS_MARK[f.status];
            const row = (
              <>
                <span className={`cs-status cs-status--${f.status}`} title={status.label} aria-label={status.label}>{status.mark}</span>
                <span className="cs-path" title={f.path}>
                  <span className="cs-dir">{dir}</span>
                  <span className="cs-name">{name}</span>
                  {f.role === "test" && <span className="cs-tag">test</span>}
                </span>
                <span className="cs-bar" aria-hidden="true">
                  <span className="cs-bar-add" style={{ width: `${(f.added / largest) * 100}%` }} />
                  <span className="cs-bar-del" style={{ width: `${(f.removed / largest) * 100}%` }} />
                </span>
                <span className="cs-count">
                  {f.binary ? <span className="cs-bin">binary</span> : (
                    <>
                      <span className="cs-add">+{f.added}</span>
                      <span className="cs-del">−{f.removed}</span>
                    </>
                  )}
                </span>
              </>
            );
            return (
              <li key={f.path}>
                {f.node && onOpenNode ? (
                  <button type="button" className="cs-file" onClick={() => onOpenNode(f.node!)} title={`Open ${f.path}`}>{row}</button>
                ) : (
                  <div className="cs-file cs-file--static">{row}</div>
                )}
              </li>
            );
          })}
        </ul>
        {files.length > FILES_SHOWN && (
          <button type="button" className="cs-more" onClick={() => setAllFiles((v) => !v)} aria-expanded={allFiles}>
            {allFiles ? "Show fewer files" : `Show all ${files.length} files`}
          </button>
        )}
        </>
      )}
    </section>
  );
}
