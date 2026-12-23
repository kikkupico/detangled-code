// SQL migrations. A statement is a change to the table it is about, and all the statements
// of a file about one table are one change to it. Other SQL (a query, a dbt model) refers to
// little that changes with it, and stays a plain file.
import type { DeclKind, FileInfo } from '../symbols.js';
import type { Language } from './index.js';

/** The statements of a file: where each starts and ends, with its text less the comments. */
function statements(text: string): { start: number; end: number; sql: string }[] {
  const out: { start: number; end: number; sql: string }[] = [];
  let line = 1;
  let start = 0;
  let sql = '';
  // Strings, `$$` bodies and comments can hold a semicolon that ends nothing.
  for (const [t] of text.matchAll(/--[^\n]*|\/\*[^]*?(?:\*\/|$)|'(?:[^']|'')*(?:'|$)|\$(\w*)\$[^]*?(?:\$\1\$|$)|\n|;|[^\s;'$/-]+|[^]/g)) {
    const comment = t.startsWith('--') || t.startsWith('/*');
    if (!comment && t.trim() && t !== ';' && !start) start = line;
    if (!comment) sql += t;
    line += t.split('\n').length - 1;
    if (t === ';') { if (start) out.push({ start, end: line, sql }); start = 0; sql = ''; }
  }
  if (start) out.push({ start, end: start + sql.trimEnd().split('\n').length - 1, sql });
  return out;
}

const NAME = String.raw`(?:["\`\[]?\w+["\`\]]?\s*\.\s*)*["\`\[]?(\w+)["\`\]]?`;
const OPTIONS = String.raw`(?:(?:concurrently|only|if\s+(?:not\s+)?exists)\s+)*`;
const re = (s: string) => new RegExp(s, 'i');
/** What a statement is about; `defines` when it changes what that is, not only its rows. */
const ABOUT: { is: RegExp; kind: DeclKind; defines: boolean }[] = [
  { is: re(String.raw`^\s*(?:create|alter|drop)\s+(?:(?:or\s+replace|temp|temporary|unlogged|materialized|recursive|virtual|foreign|external)\s+)*(?:table|view)\s+${OPTIONS}${NAME}`), kind: 'table', defines: true },
  { is: re(String.raw`^\s*(?:create|alter|drop)\s+(?:or\s+replace\s+)?(?:function|procedure)\s+${OPTIONS}${NAME}`), kind: 'function', defines: true },
  { is: re(String.raw`^\s*(?:create|alter|drop)\s+(?:type|domain)\s+${OPTIONS}${NAME}`), kind: 'type', defines: true },
  // An index, a trigger or a policy is part of the table it is on.
  { is: re(String.raw`^\s*(?:create|alter|drop)\s+(?:(?:or\s+replace|unique|constraint)\s+)*(?:index|trigger|policy)\b[^;]*?\son\s+(?:only\s+)?${NAME}`), kind: 'table', defines: true },
  { is: re(String.raw`^\s*(?:insert\s+into|update|delete\s+from|truncate(?:\s+table)?)\s+(?:only\s+)?${NAME}`), kind: 'table', defines: false },
];

/** Undoing scripts: `x.down.sql`, `down.sql`. Nothing is written against what they leave. */
const DOWN = /(?:^|[/._-])(?:down|undo|rollback|revert)\.sql$/i;

function analyze(path: string, text: string): FileInfo {
  const info: FileInfo = { decls: [], topNames: new Set(), imports: new Map(), reexports: new Map(), starExports: [], refsByLine: new Map(), tables: new Set() };
  const lines = text.split('\n');
  for (const { start, end, sql } of statements(text)) {
    for (const { is, kind, defines } of ABOUT) {
      const name = is.exec(sql)?.[1];
      if (!name) continue;
      let from = start;
      while (from > 1 && /^\s*--/.test(lines[from - 2])) from--;
      info.decls.push({ name, top: name, kind, start: from, end });
      info.topNames.add(name);
      if (defines && !DOWN.test(path)) info.tables!.add(name);
      break;
    }
  }
  return info;
}

export const migration: Language = {
  name: 'sql',
  ext: /(?:^|\/)[^/]*migrat[^/]*\/(?:.*\/)?[^/]+\.sql$/i,
  analyze,
  moduleResolver: () => ({ resolveModule: () => null }),
  comment: /^\s*(?:--|\/\*|\*\/)/,
  testFile: /(?!)/,
};
