// Moving games into one of your tabs, or out of every tab. A game sits in one
// tab at a time: moving it takes it out of the tab it was in. Only the tab
// markers change; every other collection a game is in stays.
import { setGameCollections } from "../services/games";
import { holdingTabs, type CustomGameTab } from "../state/gameTabs";
import type { Game } from "../types/game";

const lower = (s: string) => s.trim().toLowerCase();

// the collections a game ends up with once it is moved to `tab` (null: no tab)
export function collectionsAfterMove(
  game: Pick<Game, "collections">,
  tab: Pick<CustomGameTab, "holds"> | null,
  tabs: Pick<CustomGameTab, "holds">[],
): string[] {
  const markers = new Set(tabs.map((t) => lower(t.holds ?? "")));
  const kept = game.collections.filter((c) => !markers.has(lower(c)));
  return tab?.holds ? [...kept, tab.holds] : kept;
}

// a few at a time, so a big selection does not flood the server
const AT_ONCE = 4;

export async function moveGamesToTab(
  games: Game[],
  tab: CustomGameTab | null,
): Promise<{ moved: Game[]; failed: number }> {
  const tabs = holdingTabs.value;
  const todo = games
    .map((g) => ({ g, next: collectionsAfterMove(g, tab, tabs) }))
    .filter(
      ({ g, next }) =>
        next.length !== g.collections.length ||
        next.some((c, i) => c !== g.collections[i]),
    );
  const moved: Game[] = [];
  let failed = 0;
  for (let i = 0; i < todo.length; i += AT_ONCE) {
    const results = await Promise.allSettled(
      todo
        .slice(i, i + AT_ONCE)
        .map(({ g, next }) => setGameCollections(g.id, next)),
    );
    for (const r of results) {
      if (r.status === "fulfilled") moved.push(r.value);
      else failed++;
    }
  }
  return { moved, failed };
}
