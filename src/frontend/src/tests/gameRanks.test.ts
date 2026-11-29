import { describe, expect, it } from "vitest";
import { rankRatedGames } from "../utils/scoring";

const g = (id: string, title: string, overall: number | null) => ({
  id,
  title,
  ratingOverall: overall,
  ratingStory: null,
  ratingGameplay: null,
  ratingSound: null,
});

describe("game ranks", () => {
  it("count only the games given, so a tab runs 1, 2, 3 with no gaps", () => {
    const ranks = rankRatedGames([g("a", "Alpha", 9), g("c", "Charlie", 7)]);
    expect([...ranks.entries()]).toEqual([
      ["a", 1],
      ["c", 2],
    ]);
  });

  it("leave unrated games out and put ties in title order", () => {
    const ranks = rankRatedGames([
      g("z", "Zelda", 8),
      g("u", "Unrated", null),
      g("b", "bravo", 8),
      g("a", "Alpha", 10),
    ]);
    expect(ranks.get("a")).toBe(1);
    expect(ranks.get("b")).toBe(2);
    expect(ranks.get("z")).toBe(3);
    expect(ranks.has("u")).toBe(false);
  });
});
