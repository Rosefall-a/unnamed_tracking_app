// A game's rank: its place among the rated games in your Library, highest
// first. Games outside it (a wishlist game, or one a tab keeps to itself) have
// none, so Library counts 1, 2, 3 with no gaps, and a game has the same number
// wherever it is shown.
import type { Game } from "../types/game";
import { rankRatedGames } from "../utils/scoring";
import { claimedByTab } from "./gameTabs";
import { preferences } from "./preferences";

export function rankLibraryGames(games: Game[]): Map<string, number> {
  const inLibrary = new Set(preferences.value.library_statuses_game);
  return rankRatedGames(
    games.filter((g) => inLibrary.has(g.status) && !claimedByTab(g)),
  );
}
