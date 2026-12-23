// Syntax highlighting for code fences, loaded only when a page has code on it.
//
// Shiki, with its JavaScript regex engine rather than the Oniguruma WASM build: nothing
// to fetch at runtime, and every grammar is a chunk of this app served from the same
// origin as the page. detangled shows private code, so the highlighter must never reach
// for a CDN.
//
// Each grammar is its own lazy chunk, loaded the first time a fence in that language is
// rendered. Until it lands the block shows as plain text (diffs keep their +/− colours
// either way), then repaints itself.
import type { HighlighterCore, LanguageRegistration, ThemedToken } from "shiki/core";

export type Token = Pick<ThemedToken, "content" | "color" | "fontStyle">;

type LangModule = { default: LanguageRegistration[] };

/** The grammars the viewer ships, by Shiki's id. */
const GRAMMARS: Record<string, () => Promise<LangModule>> = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  vue: () => import("shiki/langs/vue.mjs"),
  svelte: () => import("shiki/langs/svelte.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  shellscript: () => import("shiki/langs/shellscript.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  graphql: () => import("shiki/langs/graphql.mjs"),
  haskell: () => import("shiki/langs/haskell.mjs"),
  clojure: () => import("shiki/langs/clojure.mjs"),
};

/** Fence names and file extensions, to grammar ids. */
const ALIASES: Record<string, string> = {
  ts: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", mjs: "javascript", cjs: "javascript",
  md: "markdown", mdx: "markdown",
  yml: "yaml",
  sh: "shellscript", bash: "shellscript", zsh: "shellscript", shell: "shellscript",
  py: "python", rs: "rust", htm: "html", gql: "graphql", hs: "haskell",
  clj: "clojure", cljs: "clojure", cljc: "clojure", bb: "clojure",
  json5: "jsonc",
};

/** The grammar for a fence's language name, or null when the viewer has none. */
export function grammarFor(name: string | undefined): string | null {
  if (!name) return null;
  const n = name.toLowerCase();
  const id = ALIASES[n] ?? n;
  return id in GRAMMARS ? id : null;
}

/** The grammar for a file path, by its extension. */
export function grammarForPath(path: string | undefined): string | null {
  if (!path) return null;
  const base = path.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? grammarFor(base.slice(dot + 1)) : null;
}

const THEME = "github-light";

let highlighter: Promise<HighlighterCore> | null = null;
const grammarsLoaded = new Map<string, Promise<void>>();

function core(): Promise<HighlighterCore> {
  highlighter ??= Promise.all([
    import("shiki/core"),
    import("shiki/engine/javascript"),
    import("shiki/themes/github-light.mjs"),
  ]).then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }, theme]) =>
    createHighlighterCore({
      themes: [theme.default],
      langs: [],
      // Forgiving: a grammar pattern the JS engine can't translate fails that pattern,
      // not the whole block.
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    }),
  );
  return highlighter;
}

/** A highlighter with this grammar loaded. */
async function ready(lang: string): Promise<HighlighterCore> {
  const h = await core();
  let loaded = grammarsLoaded.get(lang);
  if (!loaded) {
    loaded = GRAMMARS[lang]().then((m) => h.loadLanguage(...m.default));
    grammarsLoaded.set(lang, loaded);
  }
  await loaded;
  return h;
}

function tokenize(h: HighlighterCore, code: string, lang: string): Token[][] {
  return h.codeToTokensBase(code, { lang, theme: THEME }).map((line) =>
    line.map(({ content, color, fontStyle }) => ({ content, color, fontStyle })),
  );
}

// ---------------------------------------------------------------------------
// Plain fences
// ---------------------------------------------------------------------------

const codeCache = new Map<string, Token[][]>();

export function cachedCode(code: string, lang: string): Token[][] | null {
  return codeCache.get(`${lang}\0${code}`) ?? null;
}

export async function highlightCode(code: string, lang: string): Promise<Token[][]> {
  const key = `${lang}\0${code}`;
  const hit = codeCache.get(key);
  if (hit) return hit;
  const lines = tokenize(await ready(lang), code, lang);
  codeCache.set(key, lines);
  return lines;
}

// ---------------------------------------------------------------------------
// Diffs
// ---------------------------------------------------------------------------

export type DiffKind = "hunk" | "add" | "del" | "ctx" | "note";

export interface DiffLine {
  kind: DiffKind;
  /** The marker column: "+", "-", " ", or "" for hunk headers and notes. */
  sign: string;
  /** The line without its marker. */
  text: string;
  /** Highlighted `text`, once the grammar is in. Hunk headers and notes stay plain. */
  tokens?: Token[];
}

/** A unified diff, line by line. Lenient: anything that isn't a marked line is context,
 *  so a fragment with no hunk header (detangled's -U0 slices often start mid-hunk) still
 *  reads correctly. */
export function parseDiff(text: string): DiffLine[] {
  const raw = text.endsWith("\n") ? text.slice(0, -1) : text;
  return raw.split("\n").map((line): DiffLine => {
    if (line.startsWith("@@")) return { kind: "hunk", sign: "", text: line };
    if (line.startsWith("\\")) return { kind: "note", sign: "", text: line };
    if (line.startsWith("+")) return { kind: "add", sign: "+", text: line.slice(1) };
    if (line.startsWith("-")) return { kind: "del", sign: "-", text: line.slice(1) };
    if (line.startsWith(" ")) return { kind: "ctx", sign: " ", text: line.slice(1) };
    return { kind: "ctx", sign: "", text: line };
  });
}

const diffCache = new Map<string, DiffLine[]>();

export function cachedDiff(text: string, lang: string): DiffLine[] | null {
  return diffCache.get(`${lang}\0${text}`) ?? null;
}

/** A diff with each side highlighted as the code it is.
 *
 *  Highlighting the diff text as one block would read `-` and `+` lines as a single
 *  program, which they never were. So each hunk is split into its two sides: the old
 *  side (context and removed lines) and the new side (context and added lines), each
 *  tokenized on its own, so a string or comment opened on a removed line can't bleed
 *  into the added line under it. The tokens are then dealt back to their lines, and the
 *  +/− backgrounds go on top in CSS. Hunks are tokenized separately too: the gap
 *  between two hunks is unknown code, and carrying grammar state across it would guess. */
export async function highlightDiff(text: string, lang: string): Promise<DiffLine[]> {
  const key = `${lang}\0${text}`;
  const hit = diffCache.get(key);
  if (hit) return hit;
  const h = await ready(lang);
  const lines = parseDiff(text);
  const out: DiffLine[] = lines.map((l) => ({ ...l }));

  let start = 0;
  const flush = (end: number) => {
    const idx = Array.from({ length: end - start }, (_, k) => start + k).filter(
      (i) => out[i].kind === "add" || out[i].kind === "del" || out[i].kind === "ctx",
    );
    if (idx.length === 0) return;
    const oldIdx = idx.filter((i) => out[i].kind !== "add");
    const newIdx = idx.filter((i) => out[i].kind !== "del");
    const oldToks = oldIdx.length ? tokenize(h, oldIdx.map((i) => out[i].text).join("\n"), lang) : [];
    const newToks = newIdx.length ? tokenize(h, newIdx.map((i) => out[i].text).join("\n"), lang) : [];
    // Context lines take the new side's tokens; they're identical text on both sides.
    oldIdx.forEach((i, k) => { if (out[i].kind === "del") out[i].tokens = oldToks[k]; });
    newIdx.forEach((i, k) => { out[i].tokens = newToks[k]; });
  };
  out.forEach((l, i) => {
    if (l.kind === "hunk") { flush(i); start = i + 1; }
  });
  flush(out.length);

  diffCache.set(key, out);
  return out;
}
