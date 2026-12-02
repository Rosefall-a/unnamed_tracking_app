// The calls every kind of media library makes the same way: one page of the
// list, the whole list, one title, create, update, delete, and the trash (see
// it, restore from it, empty it for good). Movies, TV shows and anime each
// plug in where their URLs live, how a raw backend record becomes theirs, and
// how their form values become a request body. Everything specific to one
// kind (seasons, episodes, metadata search, relations) stays in its service.
import { failedRequest } from "./apiError";
import type { EntityCache } from "../utils/entityCache";
import type { PaginatedResponse } from "../types/pagination";
import type { LibraryFilters } from "../utils/libraryFilters";
import type { OwnedTitle } from "../utils/ownedTitles";
import { statusBucketLabel } from "../utils/mediaStatus";

export async function handle<T>(
  response: Response,
  action: string,
): Promise<T> {
  if (!response.ok) {
    console.warn(`Could not ${action}: ${response.status}`);
    throw await failedRequest(response);
  }
  return response.json();
}

// Pydantic can serialize a Decimal as either a JSON number or a string
// depending on config, handle both rather than assume one
export function toNumberOrNull(value: number | string | null): number | null {
  return value === null ? null : Number(value);
}

export function unixSecondsToIso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

export interface TrashedMedia {
  id: string;
  title: string;
  deleted_at: number;
}

export interface MediaPage<T> {
  items: T[];
  total: number;
  offset: number;
  limit: number;
  statusCounts: Record<string, number>;
  scoreRanks: Record<string, number>;
}

export function createMediaApi<
  Raw,
  Entity extends { id: string },
  Input,
>(options: {
  // "/api/movie", "/api/tv" or "/api/anime"
  base: string;
  // for error messages: "movie" and "movies"
  noun: string;
  plural: string;
  cache: EntityCache<Entity>;
  // turns a backend record into the entity and remembers it in the cache
  map: (raw: Raw) => Entity;
  toBody: (input: Input) => Record<string, unknown>;
}) {
  const { base, noun, plural, cache, map, toBody } = options;

  async function fetchPage(
    offset = 0,
    limit = 100,
    search: string | LibraryFilters = "",
  ): Promise<MediaPage<Entity>> {
    const params = new URLSearchParams({
      skip: String(offset),
      limit: String(limit),
    });
    const filters = typeof search === "string" ? null : search;
    const searchText = typeof search === "string" ? search : search.search;
    if (searchText.trim()) params.set("search", searchText.trim());
    if (filters?.onlyFavorites) params.set("favorite", "true");
    if (filters?.onlyUnrated) params.set("only_unrated", "true");
    if (filters?.onlyWithNote) params.set("only_with_note", "true");
    if (filters?.missingFinish) params.set("missing_finish", "true");
    if (filters?.minScore !== null && filters?.minScore !== undefined)
      params.set("min_score", String(filters.minScore));
    if (filters?.yearFrom.trim())
      params.set("year_from", filters.yearFrom.trim());
    if (filters?.yearTo.trim()) params.set("year_to", filters.yearTo.trim());
    filters?.genres.forEach((genre) => params.append("genre", genre));
    if (filters?.genreMatchAll) params.set("genre_match_all", "true");
    filters?.formats.forEach((format) => params.append("format", format));
    if (filters?.statusBucket && filters.statusBucket !== "all")
      params.set("status_bucket", filters.statusBucket);
    // Rank is asked for too: left out, the server reads pages in title order,
    // so the top-ranked titles further down the alphabet would not arrive
    // until you scrolled, and their numbers looked skipped
    if (filters?.sort) params.set("sort", filters.sort);
    const response = await fetch(`${base}/list?${params}`, {
      credentials: "include",
    });
    const page = await handle<PaginatedResponse<Raw>>(
      response,
      `fetch ${plural}`,
    );
    return {
      items: page.items.map(map),
      total: page.total,
      offset: page.offset,
      limit: page.limit,
      statusCounts: page.status_counts,
      scoreRanks: page.score_ranks ?? {},
    };
  }

  async function fetchAll(search = ""): Promise<Entity[]> {
    // the most the server sends at once
    const limit = 200;
    const first = await fetchPage(0, limit, search);
    const all: Entity[] = [...first.items];
    if (first.items.length && all.length < first.total) {
      // the total is known, so the remaining pages are fetched side by side
      // instead of one after another
      // (pages the size the server actually gave, so none is skipped)
      const step = first.items.length;
      const offsets: number[] = [];
      for (let at = step; at < first.total; at += step) offsets.push(at);
      const pages = await Promise.all(
        offsets.map((at) => fetchPage(at, step, search)),
      );
      for (const page of pages) all.push(...page.items);
    }
    cache.markListLoaded();
    return all;
  }

  // every title you have, a few fields each, to mark search results with
  async function fetchOwned(): Promise<OwnedTitle[]> {
    const response = await fetch(`${base}/owned`, { credentials: "include" });
    const rows = await handle<OwnedTitle[]>(response, `check your ${plural}`);
    return rows.map((r) => ({
      ...r,
      status: statusBucketLabel(r.status.toLowerCase().replace(/_/g, " ")),
    }));
  }

  async function get(id: string): Promise<Entity> {
    const response = await fetch(`${base}/get/${id}`, {
      credentials: "include",
    });
    return map(await handle<Raw>(response, `fetch ${noun} ${id}`));
  }

  // `quick` (Bulk add): save it without asking the providers anything more
  async function create(input: Input, quick = false): Promise<Entity> {
    const response = await fetch(
      `${base}/create${quick ? "?quick=true" : ""}`,
      {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(toBody(input)),
      },
    );
    const created = map(await handle<Raw>(response, `create ${noun}`));
    cache.noteChange(created.id);
    return created;
  }

  async function update(id: string, input: Input): Promise<Entity> {
    const response = await fetch(`${base}/update/${id}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(toBody(input)),
    });
    const updated = map(await handle<Raw>(response, `update ${noun} ${id}`));
    cache.noteChange(id);
    return updated;
  }

  async function remove(id: string): Promise<void> {
    cache.remove(id);
    const response = await fetch(`${base}/delete/${id}`, {
      method: "DELETE",
      credentials: "include",
    });
    if (!response.ok && response.status !== 204) {
      throw new Error(`Could not delete ${noun} ${id}: ${response.status}`);
    }
    cache.noteChange(id);
  }

  async function fetchTrash(): Promise<TrashedMedia[]> {
    const response = await fetch(`${base}/trash`, { credentials: "include" });
    if (!response.ok) {
      throw new Error(`Could not fetch deleted ${plural}: ${response.status}`);
    }
    return await response.json();
  }

  async function restore(id: string): Promise<Entity> {
    const response = await fetch(`${base}/${id}/restore`, {
      method: "POST",
      credentials: "include",
    });
    if (!response.ok) {
      throw new Error(`Could not restore ${noun} ${id}: ${response.status}`);
    }
    const restored = map(await response.json());
    cache.noteChange(id);
    return restored;
  }

  async function purge(id: string): Promise<void> {
    const response = await fetch(`${base}/${id}/purge`, {
      method: "DELETE",
      credentials: "include",
    });
    if (!response.ok && response.status !== 204) {
      throw new Error(`Could not purge ${noun} ${id}: ${response.status}`);
    }
  }

  async function emptyTrash(): Promise<number> {
    const response = await fetch(`${base}/trash/empty`, {
      method: "POST",
      credentials: "include",
    });
    if (!response.ok) {
      throw new Error(`Could not empty the ${noun} trash: ${response.status}`);
    }
    return ((await response.json()) as { deleted: number }).deleted;
  }

  // for a library coming back to the screen: which titles changed while it
  // was away, and their latest copy (none means it was removed)
  const changes = {
    stamp: () => cache.stamp(),
    since: (stamp: number) => cache.changedSince(stamp),
    latest: (id: string) => cache.peek(id),
  };

  return {
    changes,
    fetchPage,
    fetchAll,
    fetchOwned,
    get,
    create,
    update,
    remove,
    fetchTrash,
    restore,
    purge,
    emptyTrash,
  };
}
