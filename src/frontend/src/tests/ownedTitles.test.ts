import { describe, expect, it } from "vitest";
import { matchOwned, type OwnedTitle } from "../utils/ownedTitles";

const have = (over: Partial<OwnedTitle>): OwnedTitle => ({
  id: "1",
  titles: ["Extinction"],
  year: "2015",
  status: "Completed",
  score: 7,
  ids: [],
  ...over,
});

describe("already in your library", () => {
  it("matches a provider's id even when the name is written differently", () => {
    const owned = [
      have({ titles: ["Shingeki no Kyojin"], ids: ["mal:16498"] }),
    ];
    expect(
      matchOwned(owned, {
        title: "Attack on Titan",
        year: "2013",
        ids: ["mal:16498"],
      })?.sure,
    ).toBe(true);
  });

  it("keeps two titles with one name apart when the ids differ", () => {
    const owned = [have({ ids: ["mal:1"] })];
    expect(
      matchOwned(owned, { title: "Extinction", year: "2015", ids: ["mal:2"] }),
    ).toBe(null);
  });

  it("needs the same year when both have one", () => {
    const owned = [have({})];
    const match = (year: string | null) =>
      matchOwned(owned, { title: "extinction!", year });
    expect(match("2015")?.sure).toBe(true);
    expect(match("2016")?.sure).toBe(false);
    expect(match("2018")).toBe(null);
    expect(match(null)?.sure).toBe(false);
  });
});
