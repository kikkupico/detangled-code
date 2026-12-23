import { useState } from "react";
import type { ChangeInfo, Outside, OutsideUse } from "./types";
import { sourceUrl } from "./sourceUrl";
import "./OutsideUses.css";

const places = (n: number) => `${n} place${n === 1 ? "" : "s"}`;

/** One place in a list: what it is in, where that is, and the line. */
export function SourceLine({ at, change }: { at: { path: string; line: number; within?: string; code: string }; change?: ChangeInfo }) {
  const url = sourceUrl(change, at);
  const where = `${at.path}:${at.line}`;
  return (
    <li>
      <span className="outside-within">{at.within ?? "top of the file"}</span>{" "}
      {url ? <a className="outside-path" href={url} target="_blank" rel="noopener noreferrer">{where}</a> : <span className="outside-path">{where}</span>}
      <code>{at.code}</code>
    </li>
  );
}

function Uses({ label, count, uses, change }: { label: string; count: number; uses: OutsideUse[]; change?: ChangeInfo }) {
  const [open, setOpen] = useState(false);
  if (!count) return null;
  return (
    <>
      <button type="button" className="outside-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{label}</button>
      {open && (
        <ul className="outside-list">
          {uses.map((u, i) => <SourceLine key={i} at={u} change={change} />)}
          {count > uses.length && <li className="outside-more">and {count - uses.length} more</li>}
        </ul>
      )}
    </>
  );
}

/** What uses a changed declaration from outside the change: the real uses first, then the
 *  code that only names it, then the tests. */
export default function OutsideUses({ outside, change }: { outside: Outside; change?: ChangeInfo }) {
  const { counts, uses, deleted, capped } = outside;
  const total = counts.use + counts.type + counts.test;
  // Reading only some of the files and finding nothing says nothing.
  if (!total && (capped || deleted)) return null;
  const least = capped ? "at least " : "";
  const of = (as: OutsideUse["as"]) => uses.filter((u) => u.as === as);
  return (
    <div className={`outside-uses${deleted ? " outside-uses--deleted" : ""}`}>
      <span className="node-nav-label">Outside this change</span>
      {deleted && <span className="outside-warning">Deleted here, but still named</span>}
      {!total && <span className="outside-none">No uses found</span>}
      <Uses label={`Used in ${least}${places(counts.use)}`} count={counts.use} uses={of("use")} change={change} />
      <Uses label={`Only named in ${least}${places(counts.type)}`} count={counts.type} uses={of("type")} change={change} />
      <Uses label={`${least}${counts.test} test${counts.test === 1 ? "" : "s"}`} count={counts.test} uses={of("test")} change={change} />
    </div>
  );
}
