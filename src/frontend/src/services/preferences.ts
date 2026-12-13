// Server-side per-user preferences. Defaults live on the server; this only carries the shape.
import { DEFAULT_PAGE_SETTINGS } from "../utils/gamePage";
import type { PageSettings } from "../utils/gamePage";
import type { HomeLayout } from "../home/layout";
import type { CompletionMark } from "../utils/completionMarks";
import type { GameStatus } from "../types/game";
import type { StatusBucketKey } from "../utils/mediaStatus";

export type TimeToBeatStyle = "main" | "extras" | "completionist" | "all";

export interface Preferences {
  calendar_game_releases: boolean;
  calendar_game_history: boolean;
  calendar_default_view: "month" | "week" | "agenda";
  calendar_week_start: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  calendar_hide_games: boolean;
  calendar_show_estimated: boolean;
  notify_episode_aired: boolean;
  notify_season_started: boolean;
  notify_sequel_announced: boolean;
  notify_extras_announced: boolean;
  media_trash_retention_days: number;
  notify_movie_released: boolean;
  notify_achievement_milestone: boolean;
  // a pop-up and a line in the bell when a game reaches 100%
  notify_game_complete: boolean;
  // what the Library tab holds, for games (statuses) and media (groups)
  library_statuses_game: GameStatus[];
  library_statuses_media: StatusBucketKey[];
  // the status a title starts as when you press Add to Library
  add_status_game: GameStatus;
  add_status_movie: StatusBucketKey;
  add_status_tv: StatusBucketKey;
  add_status_anime: StatusBucketKey;
  // how 100% games are marked on covers; null keeps the older badge style
  completion_marks: CompletionMark[] | null;
  notify_statuses: ("watching" | "plan" | "hold")[];
  calendar_airing_statuses: ("watching" | "plan" | "hold")[];
  notify_media_types: ("anime" | "tv" | "movie")[];
  notification_retention_days: 0 | 7 | 14 | 30 | 90;
  library_default_layout: "list" | "shelf" | "board";
  lists_default_sort: "custom" | "name" | "count" | "recent";
  title_language: "english" | "romaji" | "native";
  stats_include_plan: boolean;
  auto_dates: boolean;
  anilist_import_enabled: boolean;
  anilist_import_username: string;
  anilist_import_interval_minutes: number;
  anilist_import_update_existing: boolean;
  anilist_import_last_run_at: number | null;
  // genres from the tags Steam players vote on, not just Steam's broad ones
  steam_user_tags: boolean;
  // also add the Steam wishlist, as Wishlist games, when importing from Steam
  steam_import_wishlist: boolean;
  // what every game page shows; a game can override it
  game_page: PageSettings;
  // the Home page's widgets; null until it is customised
  home_layout: HomeLayout | null;
  // colours changed from the app's own, by name (accent, text, and so on)
  theme_colors: Record<string, string>;
  // franchise and source collections the sync made: their own tab, mixed in, or hidden
  collections_auto: "tab" | "mixed" | "hidden";
  // which HowLongToBeat figure sorting, length limits and totals go by
  time_to_beat_style: TimeToBeatStyle;
}

export const DEFAULT_PREFERENCES: Preferences = {
  calendar_game_releases: true,
  calendar_game_history: true,
  calendar_default_view: "month",
  calendar_week_start: 0,
  calendar_hide_games: false,
  calendar_show_estimated: true,
  calendar_airing_statuses: ["watching", "plan", "hold"],
  notify_episode_aired: true,
  notify_season_started: true,
  notify_sequel_announced: true,
  notify_extras_announced: false,
  media_trash_retention_days: 7,
  notify_movie_released: true,
  notify_achievement_milestone: true,
  notify_game_complete: true,
  library_statuses_game: [
    "backlog",
    "playing",
    "on hold",
    "played",
    "beaten",
    "mastered",
    "dropped",
  ],
  library_statuses_media: ["watching", "completed", "hold", "dropped"],
  add_status_game: "backlog",
  add_status_movie: "plan",
  add_status_tv: "plan",
  add_status_anime: "plan",
  completion_marks: null,
  notify_statuses: ["watching", "plan", "hold"],
  notify_media_types: ["anime", "tv", "movie"],
  notification_retention_days: 30,
  library_default_layout: "list",
  lists_default_sort: "custom",
  title_language: "english",
  stats_include_plan: true,
  auto_dates: false,
  anilist_import_enabled: false,
  anilist_import_username: "",
  anilist_import_interval_minutes: 1440,
  anilist_import_update_existing: false,
  anilist_import_last_run_at: null,
  steam_user_tags: true,
  steam_import_wishlist: false,
  game_page: DEFAULT_PAGE_SETTINGS,
  home_layout: null,
  theme_colors: {},
  collections_auto: "tab",
  time_to_beat_style: "main",
};

export async function fetchPreferences(): Promise<Preferences> {
  const response = await fetch("/api/preferences", { credentials: "include" });
  if (!response.ok)
    throw new Error(`Could not load preferences: ${response.status}`);
  return { ...DEFAULT_PREFERENCES, ...(await response.json()) };
}

export async function updatePreferences(
  changes: Partial<Preferences>,
): Promise<Preferences> {
  const response = await fetch("/api/preferences", {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(changes),
    // lets a save that is made as the page closes still go through
    keepalive: true,
  });
  if (!response.ok) {
    // the server says what it did not like, which is more useful than a number
    let detail = "";
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      // not JSON, the status code will do
    }
    throw new Error(detail || `Could not save preferences: ${response.status}`);
  }
  return { ...DEFAULT_PREFERENCES, ...(await response.json()) };
}

let saveQueue: Promise<unknown> = Promise.resolve();
let saving = 0;
export function queuePreferences(
  changes: Partial<Preferences>,
): Promise<{ prefs: Preferences; latest: boolean }> {
  saving += 1;
  const run = saveQueue.then(() => updatePreferences(changes));
  saveQueue = run.catch(() => undefined);
  return run.then(
    (prefs) => {
      saving -= 1;
      return { prefs, latest: saving === 0 };
    },
    (err) => {
      saving -= 1;
      throw err;
    },
  );
}

export interface HomeLayoutVersion {
  // when this layout stopped being the current one (Unix seconds)
  replaced_at: number;
  layout: unknown;
}

/** Earlier Home layouts, newest first. The server keeps one every time a new
 * layout replaces it. */
export async function fetchHomeLayoutHistory(): Promise<HomeLayoutVersion[]> {
  const response = await fetch("/api/preferences/home-layout-history", {
    credentials: "include",
  });
  if (!response.ok)
    throw new Error(`Could not load earlier layouts: ${response.status}`);
  return (await response.json()) as HomeLayoutVersion[];
}
