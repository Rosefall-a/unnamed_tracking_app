// The whole-library editor: what can be changed on a title, and which of it was.
import { readScore } from "../state/bulkAdd";

export interface EditColumn {
  key: string;
  label: string;
  kind: "status" | "score" | "episodes" | "date" | "favorite";
}

// every value as it stands in its box; a favorite is "yes" or ""
export type EditValues = Record<string, string>;

export interface EditRow {
  id: string;
  title: string;
  year: string | null;
  poster: string | null;
  values: EditValues;
  // how many episodes there are, next to how many were watched
  episodeTotal?: number | null;
}

export const numberText = (n: number | null) => (n === null ? "" : String(n));

// why a box cannot be saved, or null; one nobody touched is never a problem
export function problemWith(
  column: EditColumn,
  text: string,
  before: string,
): string | null {
  if (text === before) return null;
  if (column.kind === "score" && readScore(text) === undefined)
    return `${column.label}: a number from 0 to 10.`;
  if (column.kind === "episodes" && !/^\d{1,5}$/.test(text.trim()))
    return "Episodes: a whole number.";
  return null;
}

// "8" and "8.0" are the same score
export function sameValue(column: EditColumn, a: string, b: string): boolean {
  if (a === b) return true;
  if (column.kind === "score") {
    const x = readScore(a);
    return x !== undefined && x === readScore(b);
  }
  if (column.kind === "episodes")
    return !!a.trim() && !!b.trim() && Number(a) === Number(b);
  return false;
}

export function changedKeys(
  columns: EditColumn[],
  now: EditValues,
  before: EditValues,
): string[] {
  return columns
    .filter((c) => !sameValue(c, now[c.key], before[c.key]))
    .map((c) => c.key);
}

interface SeasonCount {
  id: string;
  seasonNumber: number;
  episodeCount: number | null;
  episodesWatched: number;
}

// Which seasons change for the title to have this many episodes watched. More:
// seasons with room fill up in order, the last takes what is over (an episode
// count is often out of date). Fewer: taken off from the end. Specials go last.
export function spreadEpisodes(
  seasons: SeasonCount[],
  watched: number,
): { id: string; episodesWatched: number }[] {
  const order = [...seasons].sort(
    (a, b) => (a.seasonNumber || 9999) - (b.seasonNumber || 9999),
  );
  const counts = new Map(order.map((s) => [s.id, s.episodesWatched]));
  let left = watched - order.reduce((sum, s) => sum + s.episodesWatched, 0);
  if (left > 0) {
    for (const s of order) {
      const room =
        s.episodeCount === null
          ? left
          : Math.max(0, s.episodeCount - s.episodesWatched);
      const add = Math.min(room, left);
      counts.set(s.id, s.episodesWatched + add);
      left -= add;
    }
    const regular = order.filter((s) => s.seasonNumber > 0);
    const last = regular[regular.length - 1] ?? order[order.length - 1];
    if (left > 0 && last)
      counts.set(last.id, (counts.get(last.id) ?? 0) + left);
  } else {
    for (const s of [...order].reverse()) {
      const take = Math.min(s.episodesWatched, -left);
      counts.set(s.id, s.episodesWatched - take);
      left += take;
    }
  }
  return order
    .filter((s) => counts.get(s.id) !== s.episodesWatched)
    .map((s) => ({ id: s.id, episodesWatched: counts.get(s.id) as number }));
}
