// What a TV show you are done with, or have paused, has waiting for you: a
// season listed after the ones you watched that you have not started. The
// show itself keeps its status; this is only the tag on its card and page.
import { statusBucket } from "./mediaStatus";

interface SeasonLike {
  seasonNumber: number;
  episodeCount: number | null;
  episodesWatched: number;
  airDate: string | null;
}

interface ShowLike {
  status: string;
  seasons: SeasonLike[];
}

export interface NewSeason {
  seasonNumber: number;
  // YYYY-MM-DD when it premieres later, null once it is out or the date is unknown
  premieres: string | null;
  // listed with no date at all yet
  announced: boolean;
}

function localToday(now: Date): string {
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${m}-${d}`;
}

export function newSeason(
  show: ShowLike,
  now: Date = new Date(),
): NewSeason | null {
  const bucket = statusBucket(show.status);
  if (bucket !== "completed" && bucket !== "hold") return null;
  // specials (season 0) are never "the next season"
  const seasons = show.seasons
    .filter((s) => s.seasonNumber > 0)
    .sort((a, b) => a.seasonNumber - b.seasonNumber);
  let lastStarted = -1;
  seasons.forEach((s, i) => {
    if (s.episodesWatched > 0) lastStarted = i;
  });
  if (lastStarted < 0) return null;
  const next = seasons
    .slice(lastStarted + 1)
    .find((s) => s.episodesWatched === 0);
  if (!next) return null;
  const today = localToday(now);
  return {
    seasonNumber: next.seasonNumber,
    premieres: next.airDate && next.airDate > today ? next.airDate : null,
    announced: !next.airDate,
  };
}

// How long until it is out, counted in your own days: "Season 3 out now",
// "Season 3 today", "Season 3 tomorrow", "Season 3 in 5 days" for the next
// two weeks, then "Season 3 on Mar 4" (with the year when it is not this
// one), or "Season 3 announced" before it has a date.
export function newSeasonLabel(
  found: NewSeason,
  now: Date = new Date(),
): string {
  const name = `Season ${found.seasonNumber}`;
  if (found.announced) return `${name} announced`;
  if (!found.premieres) return `${name} out now`;
  const [y, m, d] = found.premieres.split("-").map(Number);
  const premiere = new Date(y, m - 1, d);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((premiere.getTime() - today.getTime()) / 86_400_000);
  if (days <= 0) return `${name} today`;
  if (days === 1) return `${name} tomorrow`;
  if (days <= 14) return `${name} in ${days} days`;
  const when = premiere.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(y !== now.getFullYear() ? { year: "numeric" } : {}),
  });
  return `${name} on ${when}`;
}

// Where you stopped: the last episode watched, "S2 E5", or null before any
export function stoppedAt(show: ShowLike): string | null {
  const seasons = show.seasons
    .filter((s) => s.episodesWatched > 0)
    .sort((a, b) => a.seasonNumber - b.seasonNumber);
  const last = seasons[seasons.length - 1];
  return last ? `S${last.seasonNumber} E${last.episodesWatched}` : null;
}
