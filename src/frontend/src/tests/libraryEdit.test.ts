import { describe, expect, it } from "vitest";
import {
  changedKeys,
  problemWith,
  spreadEpisodes,
  type EditColumn,
} from "../utils/libraryEdit";

const score: EditColumn = { key: "score", label: "Score", kind: "score" };
const episodes: EditColumn = {
  key: "watched",
  label: "Episodes",
  kind: "episodes",
};

describe("changedKeys", () => {
  it("sends only what is really different", () => {
    const columns = [score, episodes];
    const before = { score: "8", watched: "3" };
    expect(
      changedKeys(columns, { score: "8.0", watched: "03" }, before),
    ).toEqual([]);
    expect(changedKeys(columns, { score: "", watched: "3" }, before)).toEqual([
      "score",
    ]);
    expect(changedKeys(columns, { score: "9", watched: "4" }, before)).toEqual([
      "score",
      "watched",
    ]);
  });
});

describe("problemWith", () => {
  it("leaves an untouched box alone, also one with an odd stored value", () => {
    expect(problemWith(score, "8.55", "8.55")).toBeNull();
    expect(problemWith(score, "8.56", "8.55")).not.toBeNull();
    expect(problemWith(score, "", "8")).toBeNull();
    expect(problemWith(episodes, "", "8")).not.toBeNull();
    expect(problemWith(episodes, "-1", "8")).not.toBeNull();
  });
});

describe("spreadEpisodes", () => {
  const seasons = [
    { id: "s0", seasonNumber: 0, episodeCount: 2, episodesWatched: 0 },
    { id: "s1", seasonNumber: 1, episodeCount: 12, episodesWatched: 10 },
    { id: "s2", seasonNumber: 2, episodeCount: 12, episodesWatched: 0 },
  ];
  it("fills seasons in order", () => {
    expect(spreadEpisodes(seasons, 15)).toEqual([
      { id: "s1", episodesWatched: 12 },
      { id: "s2", episodesWatched: 3 },
    ]);
  });
  it("puts specials last, and what is over on the last season", () => {
    expect(spreadEpisodes(seasons, 30)).toEqual([
      { id: "s1", episodesWatched: 12 },
      { id: "s2", episodesWatched: 16 },
      { id: "s0", episodesWatched: 2 },
    ]);
  });
  it("takes off from the end", () => {
    const seen = seasons.map((s) => ({ ...s, episodesWatched: 2 }));
    expect(spreadEpisodes(seen, 3)).toEqual([
      { id: "s2", episodesWatched: 1 },
      { id: "s0", episodesWatched: 0 },
    ]);
    expect(spreadEpisodes(seen, 6)).toEqual([]);
  });
  it("gives a season of unknown length all of it", () => {
    expect(
      spreadEpisodes(
        [{ id: "a", seasonNumber: 1, episodeCount: null, episodesWatched: 1 }],
        7,
      ),
    ).toEqual([{ id: "a", episodesWatched: 7 }]);
  });
});
