import { describe, expect, it } from "vitest";
import { newSeason, newSeasonLabel, stoppedAt } from "../utils/newSeason";

const season = (
  seasonNumber: number,
  episodesWatched: number,
  episodeCount: number | null = 10,
  airDate: string | null = "2020-01-01",
) => ({ seasonNumber, episodesWatched, episodeCount, airDate });
const now = new Date(2026, 11, 7);

describe("newSeason", () => {
  it("finds an unstarted season after the watched ones on a Completed show", () => {
    const show = {
      status: "watched",
      seasons: [season(1, 10), season(2, 10), season(3, 0)],
    };
    expect(newSeason(show, now)).toEqual({
      seasonNumber: 3,
      premieres: null,
      announced: false,
    });
  });

  it("gives the premiere date of a season still to come", () => {
    const show = {
      status: "backlog",
      seasons: [season(1, 10), season(2, 0, null, "2027-03-04")],
    };
    const found = newSeason(show, now);
    expect(found).toEqual({
      seasonNumber: 2,
      premieres: "2027-03-04",
      announced: false,
    });
    expect(newSeasonLabel(found!, now)).toMatch(/^Season 2 on Mar 4, 2027$/);
  });

  it("says nothing for shows being watched, dropped or planned", () => {
    for (const status of ["in progress", "dropped", "wishlist"]) {
      const show = { status, seasons: [season(1, 10), season(2, 0)] };
      expect(newSeason(show, now)).toBeNull();
    }
  });

  it("says nothing when nothing comes after what you watched", () => {
    const show = { status: "watched", seasons: [season(1, 0), season(2, 10)] };
    expect(newSeason(show, now)).toBeNull();
  });

  it("does not count specials as a new season", () => {
    const show = { status: "watched", seasons: [season(0, 0), season(1, 10)] };
    expect(newSeason(show, now)).toBeNull();
  });
});

describe("newSeasonLabel", () => {
  it("says a season with no date yet is announced", () => {
    const show = {
      status: "watched",
      seasons: [season(1, 9), season(2, 10), season(3, 0, null, null)],
    };
    expect(newSeasonLabel(newSeason(show, now)!)).toBe("Season 3 announced");
  });
});

describe("stoppedAt", () => {
  it("names the last episode watched", () => {
    const show = {
      status: "dropped",
      seasons: [season(1, 10), season(2, 5), season(3, 0)],
    };
    expect(stoppedAt(show)).toBe("S2 E5");
  });

  it("is null before anything was watched", () => {
    expect(stoppedAt({ status: "dropped", seasons: [season(1, 0)] })).toBe(
      null,
    );
  });
});

describe("newSeasonLabel countdown", () => {
  const found = (premieres: string | null, announced = false) => ({
    seasonNumber: 3,
    premieres,
    announced,
  });
  it("counts down in plain words", () => {
    expect(newSeasonLabel(found(null), now)).toBe("Season 3 out now");
    expect(newSeasonLabel(found(null, true), now)).toBe("Season 3 announced");
    expect(newSeasonLabel(found("2026-12-08"), now)).toBe("Season 3 tomorrow");
    expect(newSeasonLabel(found("2026-12-12"), now)).toBe("Season 3 in 5 days");
    expect(newSeasonLabel(found("2026-12-21"), now)).toBe(
      "Season 3 in 14 days",
    );
  });
  it("gives the date further out, with the year only when it differs", () => {
    expect(newSeasonLabel(found("2026-12-30"), now)).toMatch(
      /^Season 3 on Dec 30$/,
    );
    expect(newSeasonLabel(found("2027-03-04"), now)).toMatch(
      /^Season 3 on Mar 4, 2027$/,
    );
  });
});
