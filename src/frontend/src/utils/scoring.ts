import type { Game } from "../types/game";

export interface GameScore {
  sum: number;
  max: number;
}

type Rated = Pick<
  Game,
  "ratingOverall" | "ratingStory" | "ratingGameplay" | "ratingSound"
>;

export function computeScore(game: Rated): GameScore | null {
  const values = [
    game.ratingOverall,
    game.ratingStory,
    game.ratingGameplay,
    game.ratingSound,
  ].filter((v): v is number => v !== null);
  if (values.length === 0) return null;
  return { sum: values.reduce((a, b) => a + b, 0), max: values.length * 10 };
}

// rank the rated games among `games`, highest score first, ties by title
export function rankRatedGames(
  games: (Rated & Pick<Game, "id" | "title">)[],
): Map<string, number> {
  const rated = games
    .map((g) => ({
      id: g.id,
      title: g.title,
      sum: computeScore(g)?.sum ?? null,
    }))
    .filter(
      (g): g is { id: string; title: string; sum: number } => g.sum !== null,
    )
    .sort(
      (a, b) =>
        b.sum - a.sum ||
        a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) ||
        a.id.localeCompare(b.id),
    );
  return new Map(rated.map((g, i) => [g.id, i + 1]));
}
