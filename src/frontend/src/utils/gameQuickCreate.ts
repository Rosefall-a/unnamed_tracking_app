// Searching for a game to add, and adding what the search showed. The Add
// window and Bulk add both use this, so a game is saved the same way by either.
import {
  attachGameAssetFromUrl,
  createGame,
  rankMetadataResults,
  searchGameMetadata,
} from "../services/games";
import type { QuickAddResult } from "../components/library/QuickAddDialog.vue";
import type { Game, GameLink, GameStatus } from "../types/game";

export interface GameResult extends QuickAddResult {
  provider: string;
  providerId: string;
  releaseDate: string | null;
  developer: string | null;
  publisher: string | null;
  series: string | null;
  tags: string[];
  links: GameLink[];
}

const steamImages = "https://cdn.akamai.steamstatic.com/steam/apps";

// the list is a quick search: names, years and (for Steam) the cover Steam shows
export async function searchGamesToAdd(query: string) {
  const response = await searchGameMetadata(query, {
    includeImages: false,
    light: true,
  });
  const ranked = rankMetadataResults(
    response.results.filter((r) => r.provider !== "SteamGridDB"),
    query,
  );
  return {
    results: ranked.map((r): GameResult => ({
      title: r.title,
      // Steam has no tall cover for some games, so its wide header sits behind it
      poster:
        r.provider === "Steam"
          ? `${steamImages}/${r.provider_id}/library_600x900.jpg`
          : r.key_art_url,
      fallbackPosters: [
        ...(r.provider === "Steam" && r.key_art_url ? [r.key_art_url] : []),
        ...(r.provider === "Steam"
          ? [`${steamImages}/${r.provider_id}/header.jpg`]
          : []),
      ],
      description: r.description,
      releaseYear: r.release_date?.slice(0, 4) ?? null,
      provider: r.provider,
      providerId: r.provider_id,
      releaseDate: r.release_date,
      developer: r.developer,
      publisher: r.publisher,
      series: r.series,
      tags: r.tags,
      links: r.links,
    })),
    providerErrors: response.provider_errors ?? [],
  };
}

// The cover the list showed is saved at once, so the game has one the moment it
// appears; the full lookup afterwards adds the banner and the rest. The first
// address that works is kept (Steam has no tall cover for some games).
export async function saveListedCover(
  gameId: string,
  result: GameResult,
  pickedCover: string | null = null,
) {
  const urls = [pickedCover, result.poster, ...(result.fallbackPosters ?? [])];
  for (const url of urls) {
    if (!url) continue;
    try {
      await attachGameAssetFromUrl(gameId, "key_art", url);
      return;
    } catch {
      // try the next one
    }
  }
}

// "steam:504230", from a synced game's own id or the Steam link an added one keeps
export function steamIds(game: {
  source?: string | null;
  externalId?: string | null;
  links?: GameLink[];
}): string[] {
  const ids = new Set<string>();
  if (game.source === "Steam" && game.externalId) ids.add(game.externalId);
  for (const link of game.links ?? []) {
    const id = /steampowered\.com\/app\/(\d+)/.exec(link.url)?.[1];
    if (id) ids.add(id);
  }
  return [...ids].map((id) => `steam:${id}`);
}

export function createGameFromResult(
  result: GameResult,
  values: { status: GameStatus; platform: string; rating: number | null },
): Promise<Game> {
  return createGame({
    title: result.title,
    folderLocation:
      result.title
        .trim()
        .replace(/[^A-Za-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "") || "game",
    status: values.status,
    // what the list already showed, so the game is not bare while the
    // artwork and the rest are read
    description: result.description,
    developer: result.developer,
    publisher: result.publisher,
    series: result.series,
    parentGameId: null,
    relationshipType: null,
    releaseDate: result.releaseDate,
    dateAdded: null,
    completionDate: null,
    source: result.provider,
    platform: values.platform.trim() || null,
    ageRating: null,
    timeToBeatHours: null,
    region: null,
    language: null,
    achievementsProvider: null,
    ratingOverall: values.rating,
    ratingStory: null,
    ratingGameplay: null,
    ratingSound: null,
    tags: result.tags,
    features: [],
    links: result.links,
    ownership: {
      format: null,
      purchaseDate: null,
      price: null,
      priceCurrency: null,
      condition: null,
    },
    favorite: false,
    collections: [],
    profilesEnabled: false,
  });
}
