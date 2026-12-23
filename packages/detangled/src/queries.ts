// The tables that code names in the SQL it holds: what ties a query to the migration that
// changed its table. Only strings are read, and only those that read as SQL, so neither a
// route called `/passkeys` nor `from passkeys import x` counts.

/** How strings and comments are written, by file extension. */
const SYNTAX: [RegExp, { comment: string; strings: string }][] = [
  [/\.[mc]?[jt]sx?$/, { comment: String.raw`\/\/[^\n]*|\/\*[^]*?\*\/`, strings: '`(?:[^`\\\\]|\\\\[^])*`|"(?:[^"\\\\\\n]|\\\\[^])*"|\'(?:[^\'\\\\\\n]|\\\\[^])*\'' }],
  [/\.pyi?$/, { comment: String.raw`#[^\n]*`, strings: String.raw`"""(?:[^\\]|\\[^])*?"""|'''(?:[^\\]|\\[^])*?'''|"(?:[^"\\\n]|\\[^])*"|'(?:[^'\\\n]|\\[^])*'` }],
  [/\.go$/, { comment: String.raw`\/\/[^\n]*|\/\*[^]*?\*\/|'(?:[^'\\\n]|\\.)+'`, strings: '`[^`]*`|"(?:[^"\\\\\\n]|\\\\.)*"' }],
  [/\.rs$/, { comment: String.raw`\/\/[^\n]*|\/\*[^]*?\*\/|'(?:[^'\\\n]|\\.[^']*)'`, strings: String.raw`r"[^"]*"|r#"[^]*?"#|r##"[^]*?"##|"(?:[^"\\]|\\[^])*"` }],
  [/\.java$/, { comment: String.raw`\/\/[^\n]*|\/\*[^]*?\*\/|'(?:[^'\\\n]|\\.[^']*)'`, strings: String.raw`"""(?:[^\\]|\\[^])*?"""|"(?:[^"\\\n]|\\.)*"` }],
  [/\.hs$/, { comment: String.raw`--[^\n]*|\{-[^]*?-\}|'(?:[^'\\\n]|\\.[^']*)'`, strings: String.raw`\[\w*(?:sql|query|statement)\w*\|[^]*?\|\]|"(?:[^"\\]|\\[^])*"` }],
  [/\.(?:clj[cs]?|bb)$/, { comment: String.raw`;[^\n]*|\\.`, strings: String.raw`"(?:[^"\\]|\\[^])*"` }],
];

/** Whole statements in any case; or, in a piece of one, keywords as SQL is usually written. */
const STATEMENT = /^\W*(?:with\b[^]*\bselect\b|select\b[^]*\bfrom\b|insert\s+into\b|update\b[^]*\bset\b|delete\s+from\b|merge\s+into\b|truncate\b|(?:create|alter|drop)\s+(?:table|view|index)\b)/i;
const NAMED = String.raw`\s+(?:only\s+)?(?:["\`\[]?\w+["\`\]]?\s*\.\s*)*["\`\[]?([a-z_]\w*)`;
const WORDS = 'from|join|into|update|truncate|table';

/**
 * Query builders, which take the table as a string of its own: `.from('orders')`. Words that
 * mean other things too (`hash.update('x')`, `url.Join("x")`) count only where they are plainly
 * a builder's: a join with its condition, or Go's exported `Insert("orders")`.
 */
const TABLE = String.raw`\(\s*["'\`](?:\w+\.)?(\w+)(?:\s+(?:[aA][sS]\s+)?\w+)?["'\`]`;
const BUILDER = new RegExp(String.raw`\.\s*(?:(?:[fF]rom|[iI]nto|[iI]nsert_?[iI]nto|[uU]pdate_?[tT]able|[dD]elete_?[fF]rom|[sS]elect_?[fF]rom)${TABLE}|\w*[jJ]oin${TABLE}(?:\s*,\s*['"\`]\w+(?:\.\w+)+["'\`]){2}|\w*[jJ]oin\(\s*['"\`](?:\w+\.)?(\w+)(?:\s+(?:[aA][sS]\s+)?\w+)?\s+[oO][nN]\s|(?:Insert|Update|Delete)${TABLE}\s*\))`, 'g');

/** Line -> the tables named on it, in lower case. */
export function tablesByLine(path: string, text: string): Map<number, Set<string>> {
  const found = new Map<number, Set<string>>();
  const scan = (sql: string, offset: number, words: RegExp) => {
    for (const m of sql.matchAll(words)) {
      // `a IS DISTINCT FROM b`, `extract(day FROM created)`
      if (/\b(?:distinct|day|month|year|hour|minute|epoch|dow)\s+$/i.test(sql.slice(Math.max(0, m.index - 12), m.index + 1).replace(/\S$/, ''))) continue;
      const line = text.slice(0, offset + m.index + m[0].length).split('\n').length;
      const set = found.get(line) ?? new Set();
      found.set(line, set.add(m[1].toLowerCase()));
    }
  };
  if (/\.sql$/i.test(path)) {
    const bare = text.replace(/--[^\n]*/g, (c) => ' '.repeat(c.length));
    scan(bare, 0, new RegExp(`\\b(?:${WORDS}|references|on)${NAMED}`, 'gi'));
    return found;
  }
  const syntax = SYNTAX.find(([ext]) => ext.test(path))?.[1];
  if (!syntax) return found;
  for (const m of text.matchAll(BUILDER)) {
    const line = text.slice(0, m.index + m[0].length).split('\n').length;
    found.set(line, (found.get(line) ?? new Set()).add((m[1] ?? m[2] ?? m[3] ?? m[4]).toLowerCase()));
  }
  for (const m of text.matchAll(new RegExp(`(?:${syntax.comment})|(${syntax.strings})`, 'g'))) {
    const s = m[1];
    if (!s || s.length < 8) continue;
    const body = s.replace(/^(?:\w*#*|\[\w+\|)["'`]*/, '');
    if (STATEMENT.test(body)) scan(s, m.index, new RegExp(`\\b(?:${WORDS})${NAMED}`, 'gi'));
    else scan(s, m.index, new RegExp(`\\b(?:FROM|JOIN|INTO|UPDATE)${NAMED.replace('a-z_', 'A-Za-z_').replace('only', 'ONLY')}`, 'g'));
  }
  return found;
}
