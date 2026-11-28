import { describe, expect, it } from "vitest";
import { sameTitle } from "../utils/mediaDuplicates";

describe("already in the library", () => {
  it("matches the same name and year, not a remake", () => {
    const have = { title: "Resident Evil", year: "2002" };
    expect(sameTitle(have, { title: "resident evil", year: "2002" })).toBe(
      true,
    );
    expect(sameTitle(have, { title: "Resident Evil", year: "2026" })).toBe(
      false,
    );
    // no year on one side: the name decides
    expect(sameTitle(have, { title: "Resident Evil!", year: null })).toBe(true);
    expect(sameTitle(have, { title: "Resident Evil 2", year: null })).toBe(
      false,
    );
  });
});
