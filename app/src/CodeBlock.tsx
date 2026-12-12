// A fenced code block: syntax-highlighted when the viewer has a grammar for it, and a
// diff when the fence says `diff` — with the file path after it (```diff src/a.ts), as
// detangled writes them, picking the grammar for the code inside.
//
// Renders immediately as plain text (a diff with its +/− lines already coloured) and
// repaints once highlight.ts has the grammar, so no code ever waits on a chunk.
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import {
  cachedCode, cachedDiff, grammarFor, grammarForPath, highlightCode, highlightDiff, parseDiff,
  type Token,
} from "./highlight";
import "./CodeBlock.css";

interface Props {
  code: string;
  /** The fence's language, as written. */
  lang?: string;
  /** The rest of the fence's info string. For a diff, the path of the file it changes
   *  (or a language name). */
  meta?: string;
}

// Shiki's FontStyle flags.
const ITALIC = 1;
const BOLD = 2;
const UNDERLINE = 4;

function tokenStyle(t: Token): CSSProperties | undefined {
  const fs = t.fontStyle ?? 0;
  if (!t.color && fs <= 0) return undefined;
  return {
    color: t.color,
    fontStyle: fs & ITALIC ? "italic" : undefined,
    fontWeight: fs & BOLD ? 600 : undefined,
    textDecoration: fs & UNDERLINE ? "underline" : undefined,
  };
}

function renderTokens(tokens: Token[] | undefined, fallback: string): ReactNode {
  if (!tokens) return fallback;
  return tokens.map((t, i) => <span key={i} style={tokenStyle(t)}>{t.content}</span>);
}

/** The highlighted form of a block: from the cache when it is already there, else
 *  loaded and then rendered. Null until it arrives. `key` names the input; the two
 *  functions are read through it, so they needn't be stable. */
function useHighlighted<T>(key: string | null, cached: () => T | null, load: () => Promise<T>): T | null {
  const [done, setDone] = useState<{ key: string; value: T } | null>(null);
  const value = key === null ? null : done?.key === key ? done.value : cached();
  useEffect(() => {
    if (key === null || cached()) return;
    let live = true;
    load().then((v) => { if (live) setDone({ key, value: v }); }, () => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for both inputs
  }, [key]);
  return value;
}

/** A line's leading spaces and tabs, counted apart: CSS sizes a tab (see CodeBlock.css),
 *  and a wrapped line continues a little to the right of this indentation, so it reads as
 *  part of the same line. */
function indentOf(text: string): CSSProperties {
  let sp = 0, tabs = 0;
  for (const c of text) {
    if (c === " ") sp++;
    else if (c === "\t") tabs++;
    else break;
  }
  return { "--sp": sp, "--tabs": tabs } as CSSProperties;
}

function DiffBlock({ code, grammar }: { code: string; grammar: string | null }) {
  const highlighted = useHighlighted(
    grammar && `${grammar}\0${code}`,
    () => (grammar ? cachedDiff(code, grammar) : null),
    () => highlightDiff(code, grammar!),
  );
  const lines = useMemo(() => highlighted ?? parseDiff(code), [highlighted, code]);

  return (
    <pre className="code-block code-block--diff">
      <code>
        {lines.map((l, i) => (
          <span key={i} className={`diff-line diff-line--${l.kind}`} style={indentOf(l.text)}>
            {l.kind === "hunk" || l.kind === "note"
              ? l.text
              : <><span className="diff-sign" aria-hidden="true">{l.sign || " "}</span>{renderTokens(l.tokens, l.text)}</>}
          </span>
        ))}
      </code>
    </pre>
  );
}

function PlainBlock({ code, grammar }: { code: string; grammar: string }) {
  const lines = useHighlighted(
    `${grammar}\0${code}`,
    () => cachedCode(code, grammar),
    () => highlightCode(code, grammar),
  );
  const source = code.endsWith("\n") ? code.slice(0, -1) : code;
  return (
    <pre className="code-block">
      <code>
        {lines
          ? lines.map((line, i) => <span key={i}>{renderTokens(line, "")}{i < lines.length - 1 ? "\n" : null}</span>)
          : source}
      </code>
    </pre>
  );
}

export default function CodeBlock({ code, lang, meta }: Props) {
  if (lang === "diff") {
    const hint = meta?.trim().split(/\s+/)[0];
    return <DiffBlock code={code} grammar={grammarForPath(hint) ?? grammarFor(hint)} />;
  }
  const grammar = grammarFor(lang);
  if (grammar) return <PlainBlock code={code} grammar={grammar} />;
  return (
    <pre className="code-block">
      <code className={lang ? `language-${lang}` : undefined}>{code.endsWith("\n") ? code.slice(0, -1) : code}</code>
    </pre>
  );
}
