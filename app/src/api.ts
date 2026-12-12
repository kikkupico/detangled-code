// The local server's API. `detangled` writes a token into the page it serves, and every
// /api/ call must carry it back: that is what keeps another site from driving the
// server, which runs git and gh with the user's credentials.

const token = (): string | null =>
  document.querySelector<HTMLMetaElement>('meta[name="detangled-token"]')?.content ?? null;

/** False under the Vite dev server or a page not served by `detangled`. */
export function hasApi(): boolean {
  return token() !== null;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function api<T>(path: string, init: { method?: "GET" | "POST"; body?: unknown } = {}): Promise<T> {
  const t = token();
  if (!t) throw new ApiError("Not served by detangled", 0);
  const resp = await fetch(path, {
    method: init.method ?? "GET",
    cache: "no-store",
    headers: {
      "X-Detangled-Token": t,
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = (await resp.json().catch(() => ({}))) as T & { error?: string; code?: string };
  if (!resp.ok) throw new ApiError(data.error ?? `HTTP ${resp.status}`, resp.status, data.code);
  return data;
}

/** `owner/name#123`, `owner/name/pull/123`, or the URL of any page of a github.com pull
 *  request (its files, one commit, a comment). The same rule as the CLI's:
 *  packages/detangled/src/github.ts. */
export function parsePrRef(text: string): { repo: string; number: number } | null {
  const t = text.trim().replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "");
  const m = /^([A-Za-z0-9-]+\/[A-Za-z0-9_.-]+)(?:#(\d+)|\/pulls?\/(\d+)(?:[/?#].*)?)$/.exec(t);
  return m ? { repo: m[1], number: Number(m[2] ?? m[3]) } : null;
}
