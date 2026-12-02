// Browsing a provider's catalogue (Bulk add): about 100 titles at a time.
import { failedRequest } from "./apiError";

export interface BrowseFilters {
  sort: "popular" | "rated" | "newest";
  studio?: string;
  person?: string;
  series?: string;
  genre?: string;
  year?: string;
  season?: string;
  format?: string;
  developer?: string;
  publisher?: string;
}

export interface BrowsePage<T> {
  results: T[];
  next: number | null;
  total: number | null;
}

export interface BrowseOption {
  id: string;
  name: string;
}

type Kind = "anime" | "movie" | "tv" | "game";

async function read<T>(path: string): Promise<T> {
  const response = await fetch(`/api/browse/${path}`, {
    credentials: "include",
  });
  if (response.status === 502) {
    // a provider's trouble, put into words by the server, says more than
    // "the server had a problem"
    const body = (await response.json().catch(() => null)) as {
      detail?: unknown;
    } | null;
    if (typeof body?.detail === "string") throw new Error(body.detail);
  }
  if (!response.ok) throw await failedRequest(response);
  return (await response.json()) as T;
}

export function browseTitles<Raw>(
  kind: Kind,
  filters: BrowseFilters,
  cursor: number,
): Promise<BrowsePage<Raw>> {
  const params = new URLSearchParams({ cursor: String(cursor) });
  for (const [name, value] of Object.entries(filters))
    if (value) params.set(name, value);
  return read(`${kind}?${params}`);
}

export function browseOptions(
  kind: Kind,
  field: "studio" | "person" | "series" | "genre",
  query = "",
): Promise<BrowseOption[]> {
  return read(`${kind}/options?${new URLSearchParams({ field, query })}`);
}

// false when the server has no key for what this kind needs
export async function browseReady(kind: Kind): Promise<boolean> {
  return (await read<{ ready: boolean }>(`${kind}/setup`)).ready;
}

export function browseDetails<Raw>(
  kind: "movie" | "tv",
  tmdbId: string,
): Promise<Raw> {
  return read(`${kind}/details/${tmdbId}`);
}
