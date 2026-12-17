// Minimal GitHub REST client. Every call is one subrequest, so callers keep count.

export class GitHubError extends Error {
  constructor(public status: number, message: string, public retryAfter?: number) {
    super(message);
  }
}

export class GitHub {
  calls = 0;
  constructor(private token?: string, private api = "https://api.github.com", private rawBase = "https://raw.githubusercontent.com") {}

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "skillproof",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (this.token) h.Authorization = `Bearer ${this.token}`;
    return h;
  }

  async raw(path: string): Promise<Response> {
    this.calls++;
    const res = await fetch(path.startsWith("http") ? path : this.api + path, { headers: this.headers() });
    if (res.status === 403 || res.status === 429) {
      const remaining = res.headers.get("x-ratelimit-remaining");
      const reset = Number(res.headers.get("x-ratelimit-reset") || 0);
      const after = Number(res.headers.get("retry-after") || 0);
      if (remaining === "0" || after) {
        const wait = after || Math.max(1, reset - Math.floor(Date.now() / 1000));
        throw new GitHubError(res.status, "GitHub rate limit reached", wait);
      }
    }
    return res;
  }

  async json<T>(path: string): Promise<T> {
    const res = await this.raw(path);
    if (!res.ok) throw new GitHubError(res.status, `GitHub ${res.status} for ${path}`);
    return (await res.json()) as T;
  }

  /** Like json() but returns null on 404/409 (empty repo) instead of throwing. */
  async maybe<T>(path: string): Promise<T | null> {
    const res = await this.raw(path);
    if (res.status === 404 || res.status === 409 || res.status === 422 || res.status === 451) return null;
    if (!res.ok) throw new GitHubError(res.status, `GitHub ${res.status} for ${path}`);
    return (await res.json()) as T;
  }

  /** Fetch a file's text at a fixed commit from raw.githubusercontent.com (no API quota). */
  async file(fullName: string, sha: string, path: string): Promise<string | null> {
    this.calls++;
    const url = `${this.rawBase}/${fullName}/${sha}/${path.split("/").map(encodeURIComponent).join("/")}`;
    const res = await fetch(url, { headers: { "User-Agent": "skillproof" } });
    if (!res.ok) return null;
    return await res.text();
  }

  /** Returns the page number of rel="last" in a Link header, or null. */
  static lastPage(res: Response): number | null {
    const link = res.headers.get("link");
    if (!link) return null;
    const m = link.match(/[?&]page=(\d+)[^>]*>;\s*rel="last"/);
    return m ? Number(m[1]) : null;
  }
}

export const permalink = (fullName: string, sha: string, path: string, start?: number, end?: number) =>
  `https://github.com/${fullName}/blob/${sha}/${path.split("/").map(encodeURIComponent).join("/")}` +
  (start ? `#L${start}${end && end !== start ? `-L${end}` : ""}` : "");
