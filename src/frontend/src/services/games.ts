import { mockGames } from "../data/mockGames";
import { failedRequest } from "./apiError";
import { normalizeKind } from "../utils/achievements";
import { createEntityCache } from "../utils/entityCache";
import { POSTER_WIDTH, sizedAssetUrl } from "../utils/gameImages";
import { bumpArt, withArtVersion } from "../utils/artVersion";
import type { ContentCounts, PageOverrides } from "../utils/gamePage";
import type {
  Achievement,
  AchievementsProvider,
  Game,
  GameStatus,
  GameLink,
  GameOwnership,
  GameRelationshipType,
} from "../types/game";

// The exact shape FastAPI sends, snake_case, matching the Python model
// field-for-field. This is deliberately a separate type from `Game`:
// nothing outside this file should ever see raw backend data directly.
export interface BackendGame {
  id: string;
  external_id?: string | null;
  title: string;
  sort_title: string;
  description: string | null;
  release_date: string | null;
  developer: string | null;
  publisher: string | null;
  series: string | null;
  tags: string[];
  features: string[];
  source: string | null;
  platform: string | null;
  region: string | null;
  language: string | null;
  age_rating: string | null;
  parent_game_id: string | null;
  relationship_type: GameRelationshipType | null;
  time_to_beat_hours: number | string | null;
  time_to_beat_extras_hours?: number | string | null;
  time_to_beat_completionist_hours?: number | string | null;
  time_to_beat_all_hours?: number | string | null;
  status: string;
  priority: string | null;
  favorite: boolean;
  notes: string | null;
  resume_note: string | null;
  playtime_seconds: number;
  purchase_date: number | null;
  completion_date: number | null;
  purchase_price: number | string | null;
  purchase_price_currency_code: string | null;
  physical_condition: string | null;
  rating_story: number | string | null;
  rating_gameplay: number | string | null;
  rating_soundtrack: number | string | null;
  rating_overall: number | string | null;
  personal_rank: number | null;
  // unix timestamps in seconds, not ISO strings
  created_at: number;
  updated_at: number;
  folder_location: string;
  last_played_at: number | null;
  stale_since: number | null;
  profiles_enabled: boolean;
  page_settings?: PageOverrides | null;
  collections: string[];
  links: GameLink[];
}

// Pydantic can serialize a Decimal as either a JSON number or a string
// depending on config, handle both rather than assume one
function toNumberOrNull(value: number | string | null): number | null {
  return value === null ? null : Number(value);
}

function unixSecondsToIso(seconds: number | null): string | null {
  return seconds === null ? null : new Date(seconds * 1000).toISOString();
}

function unixSecondsToDateInput(seconds: number | null): string | null {
  return seconds === null
    ? null
    : new Date(seconds * 1000).toISOString().slice(0, 10);
}

function dateInputToUnixSeconds(dateStr: string | null): number | null {
  if (!dateStr) return null;
  return Math.floor(new Date(dateStr).getTime() / 1000);
}

// mirrors the backend's _derive_sort_title ('The Witcher 3' -> 'witcher 3'),
// so a derived sorting name isn't shown back to the user as a custom one
function deriveSortTitle(title: string): string {
  return title
    .replace(/^(the|a|an)\s+/i, "")
    .trim()
    .toLowerCase();
}

// backend sends "ON_HOLD", "WISHLIST", etc., frontend expects
// 'on hold', 'wishlist' (lowercase, spaces not underscores)
function normalizeStatus(raw: string): GameStatus {
  return raw.toLowerCase().replace(/_/g, " ") as GameStatus;
}
// inverse of normalizeStatus, 'on hold' -> 'ON_HOLD'
export function denormalizeStatus(status: GameStatus): string {
  return status.toUpperCase().replace(/ /g, "_");
}

export function mapBackendGame(raw: BackendGame): Game {
  return {
    id: raw.id,
    title: raw.title,
    // placeholders, the backend has no artwork yet
    coverColor: "#2a2a2a",
    // every place a cover is shown is a card or a poster well under 400 px
    // wide, and the stored cover is a PNG of up to a megabyte
    coverImageUrl: sizedAssetUrl(
      withArtVersion(`/api/game/${raw.id}/assets/key_art`, raw.id),
      POSTER_WIDTH,
    ),
    bannerImageUrl: withArtVersion(`/api/game/${raw.id}/assets/banner`, raw.id),
    status: normalizeStatus(raw.status),
    ratingOverall: toNumberOrNull(raw.rating_overall),
    ratingStory: toNumberOrNull(raw.rating_story),
    ratingGameplay: toNumberOrNull(raw.rating_gameplay),
    ratingSound: toNumberOrNull(raw.rating_soundtrack),
    // real per-game counts come from a separate bulk summary call
    // (fetchAchievementsSummary) merged in by GameLibrary.vue, a single
    // game's full achievement list is fetched separately (GameDetail.vue)
    achievementPercent: 0,
    achievementTotal: 0,
    achievements: [],
    description: raw.description,
    developer: raw.developer,
    publisher: raw.publisher,
    series: raw.series,
    parentGameId: raw.parent_game_id,
    relationshipType: raw.relationship_type,
    dateAdded: unixSecondsToIso(raw.created_at),
    updatedAt: raw.updated_at,
    resumeNote: raw.resume_note,
    lastPlayedAt: unixSecondsToIso(raw.last_played_at),
    staleSince: unixSecondsToIso(raw.stale_since),
    profilesEnabled: raw.profiles_enabled,
    pageSettings: raw.page_settings ?? null,
    completionDate: unixSecondsToDateInput(raw.completion_date),
    folderLocation: raw.folder_location,
    releaseDate: raw.release_date,
    source: raw.source,
    externalId: raw.external_id ?? null,
    platform: raw.platform,
    priority: raw.priority,
    // only a sorting name someone chose, not the one derived from the title
    sortTitle:
      raw.sort_title === deriveSortTitle(raw.title) ? null : raw.sort_title,
    ageRating: raw.age_rating,
    timeToBeatHours: toNumberOrNull(raw.time_to_beat_hours),
    timeToBeatExtrasHours: toNumberOrNull(
      raw.time_to_beat_extras_hours ?? null,
    ),
    timeToBeatCompletionistHours: toNumberOrNull(
      raw.time_to_beat_completionist_hours ?? null,
    ),
    timeToBeatAllHours: toNumberOrNull(raw.time_to_beat_all_hours ?? null),
    region: raw.region ?? null,
    language: raw.language ?? null,
    // not stored per game: a RetroAchievements library sync is the one
    // source whose achievements come from somewhere other than the store
    achievementsProvider:
      raw.source?.toLowerCase() === "retroachievements"
        ? "retroachievements"
        : null,
    links: raw.links,
    ownership: {
      // no backend column for digital-vs-physical, inferred from whether
      // a physical condition was recorded, otherwise left unset
      format: raw.physical_condition ? "physical" : null,
      purchaseDate: unixSecondsToDateInput(raw.purchase_date),
      price: toNumberOrNull(raw.purchase_price),
      priceCurrency: raw.purchase_price_currency_code,
      condition: raw.physical_condition,
    },
    tags: raw.tags,
    features: raw.features,
    favorite: raw.favorite,
    collections: raw.collections,
    // the backend only tracks one flat playtime total, not real per-platform
    // data, synthesize a single entry labeled by the platform the game is
    // played on, else where it came from (Steam/GOG/PlayStation/etc.),
    // falling back to "PC" only when neither is known
    platforms: [
      {
        platform: raw.platform || raw.source || "PC",
        playtimeMinutes: Math.round(raw.playtime_seconds / 60),
        completionPercent: null,
        lastPlayedAt: unixSecondsToIso(raw.last_played_at),
      },
    ],
  };
}

// Every game this page has seen, so opening one can draw at once from what the
// library already fetched and refresh quietly behind it.
const gameCache = createEntityCache<Game>();
export const peekGame = gameCache.peek;
export const forgetGame = gameCache.remove;
// Every game, if a full list has been fetched this visit, so the library can
// draw at once and refresh behind it.
export const peekAllGames = (): Game[] | null =>
  gameCache.listLoaded() ? gameCache.all() : null;
export function rememberGame(game: Game): Game {
  const before = gameCache.peek(game.id);
  // what a visit to the page loaded for this game (the achievements) is not
  // in the list, so keep it until the next visit replaces it
  if (before && !game.achievements.length && before.achievements.length) {
    game.achievements = before.achievements;
  }
  // likewise the completion numbers the library fills in from its summary
  if (before && !game.achievementTotal && before.achievementTotal) {
    game.achievementTotal = before.achievementTotal;
    game.achievementPercent = before.achievementPercent;
  }
  return gameCache.put(game);
}

// /api/game/list caps a single page at 200, page through until a page
// comes back short, otherwise only the first 50 (the endpoint's default)
// ever reached the library view once a synced library grew past that.
const GAMES_PAGE_SIZE = 200;
// How long a fetched list is trusted by getGames(). Edits made in this tab
// update the cache directly; this only bounds changes made elsewhere (another
// tab, a sync on the server) that nothing here was told about.
const GAMES_LIST_MAX_AGE_MS = 30_000;

let listFetchedAt = 0;
let listInFlight: Promise<Game[]> | null = null;

/** The next getGames() downloads again. Call after anything that changes many
 * games on the server at once (bulk edit, an import, a library sync). */
export function invalidateGameList(): void {
  listFetchedAt = 0;
}

async function fetchGamePage(skip: number): Promise<Response> {
  const response = await fetch(
    `/api/game/list?skip=${skip}&limit=${GAMES_PAGE_SIZE}`,
    { credentials: "include" },
  );
  if (!response.ok) {
    throw new Error(
      `Could not fetch games: ${response.status} ${response.statusText}`,
    );
  }
  return response;
}

async function downloadGames(): Promise<Game[]> {
  const first = await fetchGamePage(0);
  const all: BackendGame[] = await first.json();
  const total = Number(first.headers?.get("X-Total-Count"));
  if (Number.isFinite(total) && total > all.length) {
    // the total is known, so the remaining pages are fetched side by side
    const skips: number[] = [];
    for (let skip = GAMES_PAGE_SIZE; skip < total; skip += GAMES_PAGE_SIZE)
      skips.push(skip);
    const pages = await Promise.all(
      skips.map(async (skip) => (await fetchGamePage(skip)).json()),
    );
    for (const page of pages as BackendGame[][]) all.push(...page);
  } else if (all.length === GAMES_PAGE_SIZE) {
    // an older backend without the header: page through until one is short
    let skip = GAMES_PAGE_SIZE;
    while (true) {
      const page: BackendGame[] = await (await fetchGamePage(skip)).json();
      all.push(...page);
      if (page.length < GAMES_PAGE_SIZE) break;
      skip += GAMES_PAGE_SIZE;
    }
  }
  const games = all.map(mapBackendGame).map(rememberGame);
  // a game deleted or merged away elsewhere must not linger in the cache
  const live = new Set(games.map((g) => g.id));
  for (const cached of gameCache.all())
    if (!live.has(cached.id)) gameCache.remove(cached.id);
  gameCache.markListLoaded();
  listFetchedAt = Date.now();
  return games;
}

/** Always downloads the full list (sharing one download between callers that
 * ask at the same moment). Use getGames() unless it must be fresh. */
export async function fetchGames(): Promise<Game[]> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    return mockGames;
  }
  if (!listInFlight) {
    listInFlight = downloadGames().finally(() => {
      listInFlight = null;
    });
  }
  return listInFlight;
}

/** The full list, reusing one fetched in the last 30 seconds. */
export async function getGames(): Promise<Game[]> {
  const cached = peekAllGames();
  if (cached && Date.now() - listFetchedAt < GAMES_LIST_MAX_AGE_MS)
    return cached;
  return fetchGames();
}

interface BackendAchievement {
  id: string;
  provider: string;
  name: string;
  description: string | null;
  icon_url: string | null;
  unlocked: boolean;
  unlocked_at: number | null;
  // not sent yet; read when the backend starts storing them
  tier?: string | null;
  hidden?: boolean | null;
  global_percent?: number | null;
  progress_current?: number | null;
  progress_target?: number | null;
}

export interface FieldChange {
  id: string;
  fieldName: string;
  oldValue: string | null;
  newValue: string | null;
  changedAt: string;
}
interface BackendFieldChange {
  id: string;
  field_name: string;
  old_value: string | null;
  new_value: string | null;
  changed_at: number;
}
export async function fetchGameFieldChanges(
  id: string,
): Promise<FieldChange[]> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    // a few sample entries so the timeline can be tried without a backend
    const at = (days: number, hour = 12) =>
      new Date(Date.now() - days * 86_400_000 + hour * 3_600_000)
        .toISOString()
        .slice(0, 19);
    const row = (
      n: number,
      fieldName: string,
      oldValue: string | null,
      newValue: string | null,
      days: number,
    ): FieldChange => ({
      id: `mock-${id}-${n}`,
      fieldName,
      oldValue,
      newValue,
      changedAt: at(days),
    });
    return [
      row(1, "status", "BACKLOG", "PLAYING", 40),
      row(2, "purchase_price", "59.99", "39.99", 31),
      row(3, "developer", null, "FromSoftware", 12),
      row(4, "publisher", null, "Bandai Namco", 12),
      row(5, "tags", "Action", "Action, RPG, Open World", 12),
      row(6, "status", "PLAYING", "BEATEN", 3),
    ];
  }
  const response = await fetch(`/api/game/${id}/field-changes`, {
    credentials: "include",
  });
  if (!response.ok) {
    throw new Error(
      `Could not fetch metadata history: ${response.status} ${response.statusText}`,
    );
  }
  const raw: BackendFieldChange[] = await response.json();
  return raw.map((c) => ({
    id: c.id,
    fieldName: c.field_name,
    oldValue: c.old_value,
    newValue: c.new_value,
    changedAt: unixSecondsToIso(c.changed_at) as string,
  }));
}

export async function fetchGameAchievements(
  id: string,
): Promise<Achievement[]> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    return mockGames.find((g) => g.id === id)?.achievements ?? [];
  }
  const response = await fetch(`/api/game/${id}/achievements`, {
    credentials: "include",
  });
  if (!response.ok) {
    throw new Error(
      `Could not fetch achievements: ${response.status} ${response.statusText}`,
    );
  }
  const raw: BackendAchievement[] = await response.json();
  return raw.map((a) => ({
    id: a.id,
    name: a.name,
    description: a.description,
    unlocked: a.unlocked,
    unlockedAt: a.unlocked ? unixSecondsToIso(a.unlocked_at) : null,
    provider: a.provider,
    iconUrl: a.icon_url,
    kind: normalizeKind(a.tier),
    hidden: a.hidden ?? false,
    rarityPercent: a.global_percent ?? null,
    progressCurrent: a.progress_current ?? null,
    progressTarget: a.progress_target ?? null,
  }));
}

export interface AchievementsSummaryEntry {
  total: number;
  unlocked: number;
  // the unlocked one the fewest players have, when there is rarity data
  rarest?: { name: string; icon_url: string | null; percent: number };
}

// one grouped query for every game's {total, unlocked} counts, used to
// show a completion badge on library/card views without an N+1 request
// per game (fetchGameAchievements above is for the single-game detail page)
export async function fetchAchievementsSummary(): Promise<
  Record<string, AchievementsSummaryEntry>
> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    return mockAchievementsSummary();
  }
  const response = await fetch("/api/game/achievements-summary", {
    credentials: "include",
  });
  if (!response.ok) {
    throw new Error(
      `Could not fetch achievements summary: ${response.status} ${response.statusText}`,
    );
  }
  return await response.json();
}

// the sample games' own achievements, counted the way the server counts them
function mockAchievementsSummary(): Record<string, AchievementsSummaryEntry> {
  const out: Record<string, AchievementsSummaryEntry> = {};
  for (const g of mockGames) {
    if (!g.achievements.length) continue;
    const got = g.achievements.filter(
      (a) => a.unlocked ?? a.unlockedAt !== null,
    );
    const rarest = got
      .filter((a) => typeof a.rarityPercent === "number")
      .sort((a, b) => (a.rarityPercent ?? 0) - (b.rarityPercent ?? 0))[0];
    out[g.id] = {
      total: g.achievements.length,
      unlocked: got.length,
      ...(rarest
        ? {
            rarest: {
              name: rarest.name,
              icon_url: rarest.iconUrl ?? null,
              percent: rarest.rarityPercent as number,
            },
          }
        : {}),
    };
  }
  return out;
}

// Puts each game's achievement counts on it. 199 of 200 is not 100%: only a
// game with every one unlocked shows that.
export function applyAchievementSummary(
  list: Game[],
  summary: Record<string, AchievementsSummaryEntry>,
): void {
  for (const game of list) {
    const entry = summary[game.id];
    if (!entry) continue;
    game.achievementTotal = entry.total;
    game.achievementUnlocked = entry.unlocked;
    game.achievementPercent = !entry.total
      ? 0
      : entry.unlocked === entry.total
        ? 100
        : Math.min(99, Math.round((entry.unlocked / entry.total) * 100));
  }
}

// the library with achievement counts, for pages whose rules look at them
export async function getGamesWithAchievementCounts(): Promise<Game[]> {
  const [list, summary] = await Promise.all([
    getGames(),
    fetchAchievementsSummary().catch(() => null),
  ]);
  if (summary) applyAchievementSummary(list, summary);
  return list;
}

// Re-reads one game's achievements from the service it came from (Steam,
// PlayStation or RetroAchievements): what each is, whether it's hidden, what
// you've unlocked and when, and how many players have it. The backend does that
// for just this game, with no library sync.
export interface AchievementsRefresh {
  provider: string;
  achievements: number;
  unlocked: number;
  hidden: number;
}
export async function refreshGameAchievements(
  gameId: string,
): Promise<AchievementsRefresh> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    return { provider: "Mock", achievements: 0, unlocked: 0, hidden: 0 };
  }
  const response = await fetch(
    `/api/library-sync/games/${gameId}/achievements`,
    { method: "POST", credentials: "include" },
  );
  if (!response.ok) throw await failedRequest(response);
  return await response.json();
}

export async function fetchGame(id: string): Promise<Game | null> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    return mockGames.find((g) => g.id === id) ?? null;
  }
  const response = await fetch(`/api/game/get/${id}`, {
    credentials: "include",
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(
      `Could not fetch game ${id}: ${response.status} ${response.statusText}`,
    );
  }
  const raw: BackendGame = await response.json();
  return rememberGame(mapBackendGame(raw));
}

// every game whose parentGameId points at this one, e.g. Minecraft's
// variants list showing GTNH, Vanilla, Create Pack, etc.
export async function fetchGameVariants(id: string): Promise<Game[]> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    return mockGames.filter((g) => g.parentGameId === id);
  }
  const response = await fetch(`/api/game/${id}/variants`, {
    credentials: "include",
  });
  if (!response.ok) {
    throw new Error(
      `Could not fetch variants for game ${id}: ${response.status} ${response.statusText}`,
    );
  }
  const raw: BackendGame[] = await response.json();
  return raw.map(mapBackendGame);
}

export interface MetadataSearchResult {
  provider: string;
  provider_id: string;
  title: string;
  description: string | null;
  release_date: string | null;
  developer: string | null;
  publisher: string | null;
  series: string | null;
  age_rating: string | null;
  time_to_beat_hours: number | string | null;
  time_to_beat_extras_hours?: number | string | null;
  time_to_beat_completionist_hours?: number | string | null;
  time_to_beat_all_hours?: number | string | null;
  tags: string[];
  features: string[];
  links: GameLink[];
  key_art_url: string | null;
  key_art_urls: string[];
  banner_url: string | null;
  banner_urls: string[];
  logo_url: string | null;
  logo_urls: string[];
  icon_url: string | null;
  icon_urls: string[];
}

export interface MetadataSearchResponse {
  results: MetadataSearchResult[];
  steamgriddb_configured: boolean;
  provider_errors: string[];
}

export async function searchGameMetadata(
  query: string,
  options: { includeImages?: boolean; light?: boolean; limit?: number } = {},
): Promise<MetadataSearchResponse> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    return { results: [], steamgriddb_configured: false, provider_errors: [] };
  }
  const response = await fetch(
    `/api/game/metadata/search?query=${encodeURIComponent(query)}&include_images=${options.includeImages !== false}&light=${options.light === true}&limit=${options.limit ?? 8}`,
    {
      credentials: "include",
    },
  );
  if (!response.ok) throw await failedRequest(response);
  return await response.json();
}

// Providers return results grouped by provider, not by how well they match,
// so an exact title match could sit below a dozen loose ones. Exact matches
// first, then titles starting with the query, then containing it, keeping
// the providers' own order within each group.
function normalizeTitleForMatch(title: string): string {
  return title.replace(/[™®©]/g, "").trim().toLowerCase();
}

export function rankMetadataResults<T extends { title: string }>(
  results: T[],
  query: string,
): T[] {
  const q = normalizeTitleForMatch(query);
  const rank = (title: string): number => {
    const t = normalizeTitleForMatch(title);
    if (!q) return 0;
    if (t === q) return 0;
    if (t.startsWith(q)) return 1;
    if (t.includes(q)) return 2;
    return 3;
  };
  return results
    .map((result, index) => ({ result, index, rank: rank(result.title) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ result }) => result);
}

export type RefreshMetadataResult =
  "updated" | "preview" | "no-match" | "error";

export interface RefreshMetadataOutcome {
  status: RefreshMetadataResult;
  provider: string | null;
  providerErrors: string[];
  changedFields: string[];
  skippedLockedFields: string[];
  keyArtAdded: boolean;
  bannerAdded: boolean;
  gameUpdatedAt: number;
}

export interface RefreshMetadataOptions {
  updateText: boolean;
  fillMissingArt: boolean;
  overwriteExistingArt: boolean;
}

export const DEFAULT_REFRESH_OPTIONS: RefreshMetadataOptions = {
  updateText: true,
  fillMissingArt: true,
  overwriteExistingArt: false,
};

export interface RefreshMetadataPreview {
  status: RefreshMetadataResult;
  provider: string | null;
  providerErrors: string[];
  changedFields: string[];
  skippedLockedFields: string[];
  wouldAddKeyArt: boolean;
  wouldAddBanner: boolean;
  gameUpdatedAt: number;
}

interface BackendMetadataRefreshResponse {
  status: RefreshMetadataResult;
  provider: string | null;
  provider_errors: string[];
  changed_fields: string[];
  skipped_locked_fields: string[];
  would_add_key_art: boolean;
  would_add_banner: boolean;
  game_updated_at: number;
}

async function requestGameMetadataRefresh(
  game: Game,
  options: RefreshMetadataOptions,
  dryRun: boolean,
): Promise<BackendMetadataRefreshResponse> {
  const response = await fetch(`/api/game/${game.id}/metadata/refresh`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      dry_run: dryRun,
      update_text: options.updateText,
      fill_missing_art: options.fillMissingArt,
      overwrite_existing_art: options.overwriteExistingArt,
      ...(dryRun || game.updatedAt === undefined
        ? {}
        : { expected_updated_at: game.updatedAt }),
    }),
  });
  if (!response.ok) {
    const message = await response.text();
    throw new Error(
      `Metadata refresh failed: ${response.status} ${response.statusText} ${message}`,
    );
  }
  return await response.json();
}

export async function applyGameMetadataRefresh(
  game: Game,
  options: RefreshMetadataOptions = DEFAULT_REFRESH_OPTIONS,
): Promise<RefreshMetadataOutcome> {
  const raw = await requestGameMetadataRefresh(game, options, false);
  // a refresh that saved new art replaced the files under the same addresses
  if (raw.would_add_key_art || raw.would_add_banner) bumpArt(game.id);
  return {
    status: raw.status,
    provider: raw.provider,
    providerErrors: raw.provider_errors ?? [],
    changedFields: raw.changed_fields ?? [],
    skippedLockedFields: raw.skipped_locked_fields ?? [],
    keyArtAdded: raw.would_add_key_art,
    bannerAdded: raw.would_add_banner,
    gameUpdatedAt: raw.game_updated_at,
  };
}

export async function refreshGameMetadata(
  game: Game,
  options: RefreshMetadataOptions = DEFAULT_REFRESH_OPTIONS,
): Promise<RefreshMetadataOutcome> {
  try {
    return await applyGameMetadataRefresh(game, options);
  } catch {
    return {
      status: "error",
      provider: null,
      providerErrors: [],
      changedFields: [],
      skippedLockedFields: [],
      keyArtAdded: false,
      bannerAdded: false,
      gameUpdatedAt: game.updatedAt ?? 0,
    };
  }
}

export async function previewGameMetadataRefresh(
  game: Game,
  options: RefreshMetadataOptions = DEFAULT_REFRESH_OPTIONS,
): Promise<RefreshMetadataPreview> {
  try {
    const raw = await requestGameMetadataRefresh(game, options, true);
    return {
      status: raw.status,
      provider: raw.provider,
      providerErrors: raw.provider_errors ?? [],
      changedFields: raw.changed_fields ?? [],
      skippedLockedFields: raw.skipped_locked_fields ?? [],
      wouldAddKeyArt: raw.would_add_key_art,
      wouldAddBanner: raw.would_add_banner,
      gameUpdatedAt: raw.game_updated_at,
    };
  } catch {
    return {
      status: "error",
      provider: null,
      providerErrors: [],
      changedFields: [],
      skippedLockedFields: [],
      wouldAddKeyArt: false,
      wouldAddBanner: false,
      gameUpdatedAt: game.updatedAt ?? 0,
    };
  }
}

export interface NewGameInput {
  title: string;
  // undefined leaves the saved sorting name alone, null resets it to the title
  sortTitle?: string | null;
  // undefined leaves the saved value alone on update
  platform?: string | null;
  priority?: string | null;
  // unix seconds; only sent when set, to back-date when the game was added
  createdAt?: number | null;
  folderLocation: string;
  status: GameStatus;
  description: string | null;
  developer: string | null;
  publisher: string | null;
  series: string | null;
  parentGameId: string | null;
  relationshipType: GameRelationshipType | null;
  releaseDate: string | null;
  dateAdded: string | null;
  completionDate: string | null;
  source: string | null;
  ageRating: string | null;
  timeToBeatHours: number | null;
  timeToBeatExtrasHours?: number | null;
  timeToBeatCompletionistHours?: number | null;
  timeToBeatAllHours?: number | null;
  // "where I left off"; undefined leaves the saved note alone
  resumeNote?: string | null;
  region: string | null;
  language: string | null;
  achievementsProvider: AchievementsProvider;
  ratingOverall: number | null;
  ratingStory: number | null;
  ratingGameplay: number | null;
  ratingSound: number | null;
  tags: string[];
  features: string[];
  links: GameLink[];
  ownership: GameOwnership;
  favorite: boolean;
  collections: string[];
  profilesEnabled: boolean;
  // undefined leaves the saved overrides alone; {} clears them
  pageSettings?: PageOverrides | null;
}

export async function createGame(input: NewGameInput): Promise<Game> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const newGame: Game = {
      id: crypto.randomUUID(),
      title: input.title,
      coverColor: "#2a2a2a",
      coverImageUrl: `https://picsum.photos/seed/${input.title}/1200/1800`,
      bannerImageUrl: `https://picsum.photos/seed/${input.title}-banner/1600/500`,
      status: input.status,
      ratingOverall: input.ratingOverall,
      ratingStory: input.ratingStory,
      ratingGameplay: input.ratingGameplay,
      ratingSound: input.ratingSound,
      achievementPercent: 0,
      achievementTotal: 0,
      achievements: [],
      description: input.description,
      developer: input.developer,
      publisher: input.publisher,
      series: input.series,
      parentGameId: input.parentGameId,
      relationshipType: input.relationshipType,
      dateAdded: input.dateAdded,
      resumeNote: null,
      lastPlayedAt: null,
      staleSince: null,
      profilesEnabled: input.profilesEnabled,
      completionDate: input.completionDate,
      tags: input.tags,
      features: input.features,
      folderLocation: input.folderLocation || null,
      releaseDate: input.releaseDate,
      source: input.source,
      ageRating: input.ageRating,
      timeToBeatHours: input.timeToBeatHours,
      region: input.region,
      language: input.language,
      achievementsProvider: input.achievementsProvider,
      links: input.links,
      ownership: input.ownership,
      platforms: [],
      favorite: input.favorite,
      collections: input.collections,
    };
    mockGames.push(newGame);
    return newGame;
  }

  const response = await fetch("/api/game/create", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: input.title,
      sort_title: input.sortTitle,
      folder_location: input.folderLocation,
      status: denormalizeStatus(input.status),
      favorite: input.favorite,
      profiles_enabled: input.profilesEnabled,
      description: input.description,
      developer: input.developer,
      publisher: input.publisher,
      series: input.series,
      parent_game_id: input.parentGameId,
      relationship_type: input.relationshipType,
      release_date: input.releaseDate,
      source: input.source,
      platform: input.platform ?? null,
      priority: input.priority ?? null,
      region: input.region,
      language: input.language,
      age_rating: input.ageRating,
      time_to_beat_hours: input.timeToBeatHours,
      time_to_beat_extras_hours: input.timeToBeatExtrasHours ?? null,
      time_to_beat_completionist_hours:
        input.timeToBeatCompletionistHours ?? null,
      time_to_beat_all_hours: input.timeToBeatAllHours ?? null,
      ...(input.resumeNote !== undefined
        ? { resume_note: input.resumeNote }
        : {}),
      rating_overall: input.ratingOverall,
      rating_story: input.ratingStory,
      rating_gameplay: input.ratingGameplay,
      rating_soundtrack: input.ratingSound,
      tags: input.tags,
      features: input.features,
      links: input.links,
      collections: input.collections,
      purchase_date: dateInputToUnixSeconds(input.ownership.purchaseDate),
      completion_date: dateInputToUnixSeconds(input.completionDate),
      purchase_price: input.ownership.price,
      purchase_price_currency_code: input.ownership.priceCurrency,
      physical_condition: input.ownership.condition,
      ...(input.createdAt != null ? { created_at: input.createdAt } : {}),
    }),
  });

  // 409 (folder name taken) carries its own message, see friendlyError
  if (!response.ok) throw await failedRequest(response);

  const raw: BackendGame = await response.json();
  return rememberGame(mapBackendGame(raw));
}
export async function updateGame(
  id: string,
  input: NewGameInput,
): Promise<Game> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const index = mockGames.findIndex((g) => g.id === id);
    if (index === -1) throw new Error(`Game ${id} not found`);
    const updated: Game = {
      ...mockGames[index],
      title: input.title,
      status: input.status,
      ratingOverall: input.ratingOverall,
      ratingStory: input.ratingStory,
      ratingGameplay: input.ratingGameplay,
      ratingSound: input.ratingSound,
      description: input.description,
      developer: input.developer,
      publisher: input.publisher,
      series: input.series,
      parentGameId: input.parentGameId,
      relationshipType: input.relationshipType,
      dateAdded: input.dateAdded,
      lastPlayedAt: mockGames[index].lastPlayedAt,
      staleSince: mockGames[index].staleSince,
      profilesEnabled: input.profilesEnabled,
      pageSettings:
        input.pageSettings === undefined
          ? mockGames[index].pageSettings
          : input.pageSettings && Object.keys(input.pageSettings).length
            ? input.pageSettings
            : null,
      completionDate: input.completionDate,
      tags: input.tags,
      folderLocation: input.folderLocation || null,
      releaseDate: input.releaseDate,
      source: input.source,
      ageRating: input.ageRating,
      timeToBeatHours: input.timeToBeatHours,
      region: input.region,
      language: input.language,
      achievementsProvider: input.achievementsProvider,
      links: input.links,
      ownership: input.ownership,
      features: input.features,
    };
    mockGames[index] = updated;
    return updated;
  }

  // Every field is sent, including nulls and empty lists, so clearing a
  // field in the form actually clears it (dropping empty values used to make
  // that impossible). Fields the caller leaves undefined are left alone.
  const body: Record<string, unknown> = {
    title: input.title,
    status: denormalizeStatus(input.status),
    favorite: input.favorite,
    profiles_enabled: input.profilesEnabled,
    ...(input.pageSettings !== undefined
      ? { page_settings: input.pageSettings ?? {} }
      : {}),
    description: input.description,
    developer: input.developer,
    publisher: input.publisher,
    series: input.series,
    parent_game_id: input.parentGameId,
    relationship_type: input.relationshipType,
    release_date: input.releaseDate,
    source: input.source,
    region: input.region,
    language: input.language,
    age_rating: input.ageRating,
    time_to_beat_hours: input.timeToBeatHours,
    time_to_beat_extras_hours: input.timeToBeatExtrasHours ?? null,
    time_to_beat_completionist_hours:
      input.timeToBeatCompletionistHours ?? null,
    time_to_beat_all_hours: input.timeToBeatAllHours ?? null,
    ...(input.resumeNote !== undefined
      ? { resume_note: input.resumeNote }
      : {}),
    rating_overall: input.ratingOverall,
    rating_story: input.ratingStory,
    rating_gameplay: input.ratingGameplay,
    rating_soundtrack: input.ratingSound,
    tags: input.tags,
    features: input.features,
    links: input.links,
    collections: input.collections,
    purchase_date: dateInputToUnixSeconds(input.ownership.purchaseDate),
    completion_date: dateInputToUnixSeconds(input.completionDate),
    purchase_price: input.ownership.price,
    purchase_price_currency_code: input.ownership.priceCurrency,
    physical_condition: input.ownership.condition,
  };
  // blank means "keep the current folder" (see the edit form's placeholder)
  if (input.folderLocation) body.folder_location = input.folderLocation;
  if (input.sortTitle !== undefined) body.sort_title = input.sortTitle;
  if (input.platform !== undefined) body.platform = input.platform;
  if (input.priority !== undefined) body.priority = input.priority;
  if (input.createdAt != null) body.created_at = input.createdAt;

  const response = await fetch(`/api/game/update/${id}`, {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) throw await failedRequest(response);

  const raw: BackendGame = await response.json();
  return rememberGame(mapBackendGame(raw));
}

export interface GameNoteListResponse {
  notes: string[];
}

export interface GameNoteWritePayload {
  content: string;
}

export interface GameNoteActionResponse {
  game_id: string;
  note_name: string;
  path?: string;
  status: "saved" | "deleted";
}

// per-game note storage for mock mode, resets on page reload, same as mockGames itself
const mockNotesStore = new Map<string, Map<string, string>>();
function getMockNoteMap(gameId: string): Map<string, string> {
  if (!mockNotesStore.has(gameId)) mockNotesStore.set(gameId, new Map());
  return mockNotesStore.get(gameId)!;
}

// When each mock note was last written, so the mock Notes tab can sort and
// show "edited" times like the real one.
const mockNoteTimes = new Map<string, number>();
function touchMockNote(gameId: string, name: string) {
  mockNoteTimes.set(`${gameId}/${name}`, Math.floor(Date.now() / 1000));
}

// Mock details for notes: when each was created, its pin, tags and link.
interface MockNoteDetails {
  created_at: number;
  pinned: boolean;
  tags: string[];
  linked_achievement_id: string | null;
}
const mockNoteDetails = new Map<string, MockNoteDetails>();
const mockNoteVersions = new Map<
  string,
  { saved_at: number; content: string }[]
>();
function mockDetails(gameId: string, name: string): MockNoteDetails {
  const key = `${gameId}/${name}`;
  let d = mockNoteDetails.get(key);
  if (!d) {
    d = {
      created_at: mockNoteTimes.get(key) ?? Math.floor(Date.now() / 1000),
      pinned: false,
      tags: [],
      linked_achievement_id: null,
    };
    mockNoteDetails.set(key, d);
  }
  return d;
}
function countTasks(text: string): [number, number] {
  const marks = [...text.matchAll(/^\s*[-*+]\s+\[( |x|X)\]\s/gm)];
  return [marks.filter((m) => m[1] !== " ").length, marks.length];
}
function mockSummary(
  gameId: string,
  name: string,
  text: string,
): GameNoteSummary {
  const d = mockDetails(gameId, name);
  const [done, total] = countTasks(text);
  return {
    name,
    created_at: d.created_at,
    updated_at: mockNoteTimes.get(`${gameId}/${name}`) ?? d.created_at,
    pinned: d.pinned,
    tags: [...d.tags],
    linked_achievement_id: d.linked_achievement_id,
    tasks_done: done,
    tasks_total: total,
    size: text.length,
    words: text.split(/\s+/).filter(Boolean).length,
    preview: text.slice(0, 600),
  };
}

// A note as the Notes tab lists it: the name, when it was last edited, how
// long it is, and the start of it for the card preview.
export interface GameNoteSummary {
  name: string;
  created_at: number;
  updated_at: number;
  pinned: boolean;
  tags: string[];
  linked_achievement_id: string | null;
  tasks_done: number;
  tasks_total: number;
  size: number;
  words: number;
  preview: string;
}

export async function listGameNoteSummaries(
  gameId: string,
): Promise<GameNoteSummary[]> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    return [...getMockNoteMap(gameId).entries()].map(([name, text]) =>
      mockSummary(gameId, name, text),
    );
  }
  const response = await fetch(`/api/game/${gameId}/notes-summary`, {
    credentials: "include",
  });
  if (!response.ok) throw new Error("The game notes could not be loaded.");
  return (await response.json()).notes ?? [];
}

export async function listGameNotes(gameId: string): Promise<string[]> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    return Array.from(getMockNoteMap(gameId).keys());
  }

  const response = await fetch(`/api/game/${gameId}/notes`, {
    credentials: "include",
  });
  if (!response.ok) {
    throw new Error("The game notes could not be loaded.");
  }

  const data: GameNoteListResponse = await response.json();
  return data.notes ?? [];
}

async function noteErrorMessage(
  response: Response,
  action: "create" | "save" | "rename" | "load" | "delete",
  noteName: string,
): Promise<string> {
  if (response.status === 409) {
    return `A note titled "${noteName}" already exists. Choose a different title or cancel the operation.`;
  }
  if (response.status === 400) {
    return `The note title "${noteName}" is not valid. Use a normal title without path separators or control characters.`;
  }
  if (response.status === 404) {
    return action === "load"
      ? `The note "${noteName}" could not be found.`
      : `The note "${noteName}" no longer exists.`;
  }
  if (action === "rename")
    return `The note "${noteName}" could not be renamed.`;
  if (action === "delete")
    return `The note "${noteName}" could not be deleted.`;
  if (action === "load") return `The note "${noteName}" could not be loaded.`;
  return `The note "${noteName}" could not be saved.`;
}

export async function fetchGameNote(
  gameId: string,
  noteName: string,
): Promise<string> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    return getMockNoteMap(gameId).get(noteName) ?? "";
  }
  const response = await fetch(
    `/api/game/${gameId}/notes/${encodeURIComponent(noteName)}`,
    {
      credentials: "include",
    },
  );
  if (!response.ok)
    throw new Error(await noteErrorMessage(response, "load", noteName));
  return await response.text();
}

export async function createGameNote(
  gameId: string,
  noteName: string,
  content: string,
): Promise<GameNoteActionResponse> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const notes = getMockNoteMap(gameId);
    if (notes.has(noteName))
      throw new Error(
        `A note titled "${noteName}" already exists. Choose a different title or cancel the operation.`,
      );
    notes.set(noteName, content);
    touchMockNote(gameId, noteName);
    mockDetails(gameId, noteName);
    return { game_id: gameId, note_name: noteName, status: "saved" };
  }
  const response = await fetch(
    `/api/game/${gameId}/notes/${encodeURIComponent(noteName)}`,
    {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    },
  );
  if (!response.ok)
    throw new Error(await noteErrorMessage(response, "create", noteName));
  return await response.json();
}

export async function saveGameNote(
  gameId: string,
  noteName: string,
  content: string,
): Promise<GameNoteActionResponse> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const notes = getMockNoteMap(gameId);
    if (!notes.has(noteName))
      throw new Error(`The note "${noteName}" no longer exists.`);
    const before = notes.get(noteName) ?? "";
    if (before !== content) {
      const key = `${gameId}/${noteName}`;
      const list = mockNoteVersions.get(key) ?? [];
      if (list[0]?.content !== before)
        list.unshift({
          saved_at: Math.floor(Date.now() / 1000),
          content: before,
        });
      mockNoteVersions.set(key, list.slice(0, 30));
    }
    notes.set(noteName, content);
    touchMockNote(gameId, noteName);
    return { game_id: gameId, note_name: noteName, status: "saved" };
  }
  const response = await fetch(
    `/api/game/${gameId}/notes/${encodeURIComponent(noteName)}`,
    {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    },
  );
  if (!response.ok)
    throw new Error(await noteErrorMessage(response, "save", noteName));
  return await response.json();
}

export async function renameGameNote(
  gameId: string,
  noteName: string,
  newName: string,
): Promise<GameNoteActionResponse> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const notes = getMockNoteMap(gameId);
    if (!notes.has(noteName))
      throw new Error(`The note "${noteName}" no longer exists.`);
    if (noteName !== newName && notes.has(newName)) {
      throw new Error(
        `A note titled "${newName}" already exists. Choose a different title or cancel the operation.`,
      );
    }
    const content = notes.get(noteName) ?? "";
    if (noteName !== newName) {
      notes.delete(noteName);
      notes.set(newName, content);
      touchMockNote(gameId, newName);
      const from = `${gameId}/${noteName}`;
      const to = `${gameId}/${newName}`;
      const d = mockNoteDetails.get(from);
      if (d) mockNoteDetails.set(to, d);
      mockNoteDetails.delete(from);
      const v = mockNoteVersions.get(from);
      if (v) mockNoteVersions.set(to, v);
      mockNoteVersions.delete(from);
    }
    return { game_id: gameId, note_name: newName, status: "saved" };
  }
  const response = await fetch(
    `/api/game/${gameId}/notes/${encodeURIComponent(noteName)}/rename`,
    {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ new_name: newName }),
    },
  );
  if (!response.ok)
    throw new Error(await noteErrorMessage(response, "rename", newName));
  return await response.json();
}

export async function deleteGameNote(
  gameId: string,
  noteName: string,
): Promise<GameNoteActionResponse> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    getMockNoteMap(gameId).delete(noteName);
    mockNoteDetails.delete(`${gameId}/${noteName}`);
    mockNoteVersions.delete(`${gameId}/${noteName}`);
    return { game_id: gameId, note_name: noteName, status: "deleted" };
  }

  const response = await fetch(
    `/api/game/${gameId}/notes/${encodeURIComponent(noteName)}`,
    {
      method: "DELETE",
      credentials: "include",
    },
  );

  if (!response.ok) {
    throw new Error(await noteErrorMessage(response, "delete", noteName));
  }

  return await response.json();
}

async function noteJson<T>(response: Response, fallback: string): Promise<T> {
  if (!response.ok) {
    let detail = "";
    try {
      const body = await response.json();
      detail =
        typeof body.detail === "string"
          ? body.detail
          : (body.detail?.message ?? "");
    } catch {
      // keep the fallback
    }
    throw new Error(detail || fallback);
  }
  return (await response.json()) as T;
}

export interface NoteDetailsUpdate {
  pinned?: boolean;
  tags?: string[];
  linked_achievement_id?: string | null;
}

// pin, tags and the achievement a note is about
export async function updateNoteDetails(
  gameId: string,
  noteName: string,
  patch: NoteDetailsUpdate,
): Promise<GameNoteSummary> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const d = mockDetails(gameId, noteName);
    if (patch.pinned !== undefined) d.pinned = patch.pinned;
    if (patch.tags)
      d.tags = [...new Set(patch.tags.map((t) => t.trim()))].filter(Boolean);
    if ("linked_achievement_id" in patch)
      d.linked_achievement_id = patch.linked_achievement_id ?? null;
    return mockSummary(
      gameId,
      noteName,
      getMockNoteMap(gameId).get(noteName) ?? "",
    );
  }
  const response = await fetch(
    `/api/game/${gameId}/notes/${encodeURIComponent(noteName)}/details`,
    {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    },
  );
  return noteJson(response, "The note could not be updated.");
}

export async function duplicateNote(
  gameId: string,
  noteName: string,
): Promise<GameNoteSummary> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const notes = getMockNoteMap(gameId);
    let copy = `${noteName} copy`;
    for (let n = 2; notes.has(copy); n++) copy = `${noteName} copy ${n}`;
    notes.set(copy, notes.get(noteName) ?? "");
    touchMockNote(gameId, copy);
    const source = mockDetails(gameId, noteName);
    const d = mockDetails(gameId, copy);
    d.tags = [...source.tags];
    d.linked_achievement_id = source.linked_achievement_id;
    return mockSummary(gameId, copy, notes.get(copy) ?? "");
  }
  const response = await fetch(
    `/api/game/${gameId}/notes/${encodeURIComponent(noteName)}/duplicate`,
    { method: "POST", credentials: "include" },
  );
  return noteJson(response, "The note could not be duplicated.");
}

export interface MovedNote {
  game_id: string;
  game_title: string;
  note: GameNoteSummary;
}

export async function moveNote(
  gameId: string,
  noteName: string,
  targetGameId: string,
): Promise<MovedNote> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const from = getMockNoteMap(gameId);
    const to = getMockNoteMap(targetGameId);
    let name = noteName;
    for (let n = 2; to.has(name); n++) name = `${noteName} ${n}`;
    to.set(name, from.get(noteName) ?? "");
    touchMockNote(targetGameId, name);
    const d = mockDetails(gameId, noteName);
    mockNoteDetails.set(`${targetGameId}/${name}`, {
      ...d,
      linked_achievement_id: null,
    });
    from.delete(noteName);
    mockNoteDetails.delete(`${gameId}/${noteName}`);
    const target = mockGames.find((g) => g.id === targetGameId);
    return {
      game_id: targetGameId,
      game_title: target?.title ?? "",
      note: mockSummary(targetGameId, name, to.get(name) ?? ""),
    };
  }
  const response = await fetch(
    `/api/game/${gameId}/notes/${encodeURIComponent(noteName)}/move`,
    {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target_game_id: targetGameId }),
    },
  );
  return noteJson(response, "The note could not be moved.");
}

export interface NoteVersion {
  id: string;
  saved_at: number;
  words: number;
  preview: string;
}

export async function listNoteVersions(
  gameId: string,
  noteName: string,
): Promise<NoteVersion[]> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    return (mockNoteVersions.get(`${gameId}/${noteName}`) ?? []).map(
      (v, i) => ({
        id: String(i),
        saved_at: v.saved_at,
        words: v.content.split(/\s+/).filter(Boolean).length,
        preview: v.content.slice(0, 200),
      }),
    );
  }
  const response = await fetch(
    `/api/game/${gameId}/notes/${encodeURIComponent(noteName)}/versions`,
    { credentials: "include" },
  );
  return (
    await noteJson<{ versions: NoteVersion[] }>(
      response,
      "History could not be loaded.",
    )
  ).versions;
}

export async function fetchNoteVersion(
  gameId: string,
  noteName: string,
  versionId: string,
): Promise<string> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    return (
      mockNoteVersions.get(`${gameId}/${noteName}`)?.[Number(versionId)]
        ?.content ?? ""
    );
  }
  const response = await fetch(
    `/api/game/${gameId}/notes/${encodeURIComponent(noteName)}/versions/${versionId}`,
    { credentials: "include" },
  );
  return (
    await noteJson<{ content: string }>(
      response,
      "That version could not be loaded.",
    )
  ).content;
}

export async function restoreNoteVersion(
  gameId: string,
  noteName: string,
  versionId: string,
): Promise<void> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const key = `${gameId}/${noteName}`;
    const list = mockNoteVersions.get(key) ?? [];
    const chosen = list[Number(versionId)];
    if (!chosen) return;
    const notes = getMockNoteMap(gameId);
    list.unshift({
      saved_at: Math.floor(Date.now() / 1000),
      content: notes.get(noteName) ?? "",
    });
    notes.set(noteName, chosen.content);
    touchMockNote(gameId, noteName);
    mockNoteVersions.set(key, list.slice(0, 30));
    return;
  }
  const response = await fetch(
    `/api/game/${gameId}/notes/${encodeURIComponent(noteName)}/versions/${versionId}/restore`,
    { method: "POST", credentials: "include" },
  );
  await noteJson(response, "That version could not be restored.");
}

export interface NoteSearchHit {
  game_id: string;
  game_title: string;
  name: string;
  snippet: string;
  updated_at: number;
  pinned: boolean;
}

// notes from every game whose name or text contains the query
export async function searchNotes(query: string): Promise<NoteSearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const hits: NoteSearchHit[] = [];
    for (const [gameId, notes] of mockNotesStore) {
      for (const [name, text] of notes) {
        const at = text.toLowerCase().indexOf(q.toLowerCase());
        if (at === -1 && !name.toLowerCase().includes(q.toLowerCase()))
          continue;
        hits.push({
          game_id: gameId,
          game_title: mockGames.find((g) => g.id === gameId)?.title ?? "",
          name,
          snippet: text
            .slice(Math.max(0, at - 40), at + 100)
            .replace(/\n/g, " "),
          updated_at: mockNoteTimes.get(`${gameId}/${name}`) ?? 0,
          pinned: mockDetails(gameId, name).pinned,
        });
      }
    }
    return hits;
  }
  const response = await fetch(
    `/api/game/notes/search?q=${encodeURIComponent(q)}`,
    { credentials: "include" },
  );
  return (
    await noteJson<{ notes: NoteSearchHit[] }>(response, "Search failed.")
  ).notes;
}

// How much is in a game, which is what a tab set to Auto looks at.
export async function fetchContentCounts(
  gameId: string,
): Promise<ContentCounts> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const game = mockGames.find((g) => g.id === gameId);
    return {
      achievements: game?.achievements.length ?? 0,
      screenshots: 0,
      clips: 0,
      soundtrack: 0,
      saves: 0,
      worlds: 0,
      docs: 0,
      notes: getMockNoteMap(gameId).size,
    };
  }
  const response = await fetch(`/api/game/${gameId}/content-counts`, {
    credentials: "include",
  });
  return noteJson(response, "The game could not be read.");
}

export interface GameAssetUploadResponse {
  game_id: string;
  asset_kind: string;
  path: string;
  status: string;
}

export async function uploadGameAsset(
  gameId: string,
  assetKind: "key_art" | "banner" | "logo" | "icon",
  file: File,
): Promise<GameAssetUploadResponse> {
  const formData = new FormData();
  formData.append("file", file);

  const response = await fetch(`/api/game/${gameId}/assets/${assetKind}`, {
    method: "POST",
    credentials: "include",
    body: formData,
  });

  if (!response.ok) {
    const message = await response.text();
    throw new Error(
      `Could not upload ${assetKind}: ${response.status} ${response.statusText} ${message}`,
    );
  }

  bumpArt(gameId);
  return await response.json();
}

export interface ArtOptions {
  configured: boolean;
  covers: string[];
  banners: string[];
}

// The covers and banners SteamGridDB has for a game that is about to be added
export async function fetchArtOptions(
  title: string,
  provider: string,
  providerId: string,
): Promise<ArtOptions> {
  const params = new URLSearchParams({
    title,
    provider,
    provider_id: providerId,
  });
  const response = await fetch(`/api/game/art-options?${params}`, {
    credentials: "include",
  });
  if (!response.ok) throw new Error("Could not load artwork options.");
  return await response.json();
}

// Changes only the fields given, for the light edit: the server leaves everything
// else on the game as it is.
export async function patchGame(
  id: string,
  fields: {
    status?: GameStatus;
    platform?: string | null;
    ratingOverall?: number | null;
  },
): Promise<Game> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const index = mockGames.findIndex((g) => g.id === id);
    if (index === -1) throw new Error(`Game ${id} not found`);
    mockGames[index] = {
      ...mockGames[index],
      ...(fields.status !== undefined && { status: fields.status }),
      ...(fields.platform !== undefined && { platform: fields.platform }),
      ...(fields.ratingOverall !== undefined && {
        ratingOverall: fields.ratingOverall,
      }),
    };
    return mockGames[index];
  }
  const body: Record<string, unknown> = {};
  if (fields.status !== undefined)
    body.status = denormalizeStatus(fields.status);
  if (fields.platform !== undefined) body.platform = fields.platform;
  if (fields.ratingOverall !== undefined)
    body.rating_overall = fields.ratingOverall;
  const response = await fetch(`/api/game/update/${id}`, {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await failedRequest(response);
  return rememberGame(mapBackendGame((await response.json()) as BackendGame));
}

export async function attachGameAssetFromUrl(
  gameId: string,
  assetKind: "key_art" | "banner" | "logo" | "icon",
  url: string,
): Promise<GameAssetUploadResponse> {
  const response = await fetch(
    `/api/game/${gameId}/assets/${assetKind}/from-url`,
    {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    },
  );

  if (!response.ok) {
    const message = await response.text();
    throw new Error(
      `Could not fetch ${assetKind} from URL: ${response.status} ${response.statusText} ${message}`,
    );
  }

  bumpArt(gameId);
  return await response.json();
}

export interface GameRatings {
  ratingOverall: number | null;
  ratingStory: number | null;
  ratingGameplay: number | null;
  ratingSound: number | null;
}

export async function setRatings(
  gameId: string,
  ratings: GameRatings,
): Promise<Game> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const index = mockGames.findIndex((g) => g.id === gameId);
    if (index === -1) throw new Error(`Game ${gameId} not found`);
    mockGames[index] = { ...mockGames[index], ...ratings };
    return mockGames[index];
  }

  const response = await fetch(`/api/game/update/${gameId}`, {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      rating_overall: ratings.ratingOverall,
      rating_story: ratings.ratingStory,
      rating_gameplay: ratings.ratingGameplay,
      rating_soundtrack: ratings.ratingSound,
    }),
  });
  if (!response.ok) throw await failedRequest(response);
  const raw: BackendGame = await response.json();
  return rememberGame(mapBackendGame(raw));
}

export async function setFavorite(
  gameId: string,
  favorite: boolean,
): Promise<Game> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const index = mockGames.findIndex((g) => g.id === gameId);
    if (index === -1) throw new Error(`Game ${gameId} not found`);
    mockGames[index] = { ...mockGames[index], favorite };
    return mockGames[index];
  }

  const response = await fetch(`/api/game/update/${gameId}`, {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ favorite }),
  });

  if (!response.ok) {
    const message = await response.text();
    throw new Error(
      `Could not update favorite: ${response.status} ${response.statusText} ${message}`,
    );
  }

  const raw: BackendGame = await response.json();
  return rememberGame(mapBackendGame(raw));
}

export async function setResumeNote(
  gameId: string,
  resumeNote: string | null,
): Promise<Game> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const index = mockGames.findIndex((g) => g.id === gameId);
    if (index === -1) throw new Error(`Game ${gameId} not found`);
    mockGames[index] = { ...mockGames[index], resumeNote };
    return mockGames[index];
  }

  const response = await fetch(`/api/game/update/${gameId}`, {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ resume_note: resumeNote }),
  });

  if (!response.ok) {
    const message = await response.text();
    throw new Error(
      `Could not save resume note: ${response.status} ${response.statusText} ${message}`,
    );
  }

  const raw: BackendGame = await response.json();
  return rememberGame(mapBackendGame(raw));
}

export async function setPlaytimeSeconds(
  gameId: string,
  playtimeSeconds: number,
): Promise<Game> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const index = mockGames.findIndex((g) => g.id === gameId);
    if (index === -1) throw new Error(`Game ${gameId} not found`);
    mockGames[index] = {
      ...mockGames[index],
      platforms: mockGames[index].platforms.map((p, i) =>
        i === 0
          ? { ...p, playtimeMinutes: Math.round(playtimeSeconds / 60) }
          : p,
      ),
    };
    return mockGames[index];
  }

  const response = await fetch(`/api/game/update/${gameId}`, {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ playtime_seconds: playtimeSeconds }),
  });

  if (!response.ok) {
    const message = await response.text();
    throw new Error(
      `Could not update playtime: ${response.status} ${response.statusText} ${message}`,
    );
  }

  const raw: BackendGame = await response.json();
  return rememberGame(mapBackendGame(raw));
}

export async function setStatus(
  gameId: string,
  status: GameStatus,
): Promise<Game> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const index = mockGames.findIndex((g) => g.id === gameId);
    if (index === -1) throw new Error(`Game ${gameId} not found`);
    mockGames[index] = { ...mockGames[index], status };
    return mockGames[index];
  }

  const response = await fetch(`/api/game/update/${gameId}`, {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: denormalizeStatus(status) }),
  });

  if (!response.ok) {
    const message = await response.text();
    throw new Error(
      `Could not update status: ${response.status} ${response.statusText} ${message}`,
    );
  }

  const raw: BackendGame = await response.json();
  return rememberGame(mapBackendGame(raw));
}

// Deliberately narrower than NewGameInput/GameUpdate, title, folder,
// notes, playtime, purchase info, and ratings are per-game by nature and
// excluded so a bulk edit can't stamp one game's specifics onto many others.
// PATCHes `collections` alone rather than the whole game through updateGame,
// so adding/removing a collection can't overwrite an edit made elsewhere in
// the meantime.
// replaces a game's whole collection list (moving it between tabs)
export async function setGameCollections(
  gameId: string,
  collections: string[],
): Promise<Game> {
  return patchCollections(gameId, collections);
}

async function patchCollections(
  gameId: string,
  collections: string[],
): Promise<Game> {
  const response = await fetch(`/api/game/update/${gameId}`, {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ collections }),
  });
  if (!response.ok) throw await failedRequest(response);
  const raw: BackendGame = await response.json();
  return rememberGame(mapBackendGame(raw));
}

export async function addGameToCollection(
  gameId: string,
  collectionName: string,
): Promise<Game> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const index = mockGames.findIndex((g) => g.id === gameId);
    if (index === -1) throw new Error(`Game ${gameId} not found`);
    const existing = mockGames[index].collections;
    const collections = existing.includes(collectionName)
      ? existing
      : [...existing, collectionName];
    mockGames[index] = { ...mockGames[index], collections };
    return mockGames[index];
  }

  const game = await fetchGame(gameId);
  if (!game) throw new Error(`Game ${gameId} not found`);
  if (game.collections.includes(collectionName)) return game;
  return patchCollections(gameId, [...game.collections, collectionName]);
}

export async function removeGameFromCollection(
  gameId: string,
  collectionName: string,
): Promise<Game> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const index = mockGames.findIndex((g) => g.id === gameId);
    if (index === -1) throw new Error(`Game ${gameId} not found`);
    const collections = mockGames[index].collections.filter(
      (c) => c !== collectionName,
    );
    mockGames[index] = { ...mockGames[index], collections };
    return mockGames[index];
  }

  const game = await fetchGame(gameId);
  if (!game) throw new Error(`Game ${gameId} not found`);
  return patchCollections(
    gameId,
    game.collections.filter((c) => c !== collectionName),
  );
}

export async function deleteGame(gameId: string): Promise<void> {
  if (import.meta.env.VITE_USE_MOCK_DATA === "true") {
    const index = mockGames.findIndex((g) => g.id === gameId);
    if (index !== -1) mockGames.splice(index, 1);
    return;
  }

  const response = await fetch(`/api/game/delete/${gameId}`, {
    method: "DELETE",
    credentials: "include",
  });
  if (!response.ok && response.status !== 204) {
    const message = await response.text();
    throw new Error(
      `Could not delete game ${gameId}: ${response.status} ${response.statusText} ${message}`,
    );
  }
  gameCache.remove(gameId);
}
