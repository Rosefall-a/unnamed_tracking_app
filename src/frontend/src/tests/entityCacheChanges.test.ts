import { describe, expect, it } from "vitest";
import { createEntityCache } from "../utils/entityCache";

describe("titles changed while a library was away", () => {
  it("lists only the titles saved after the stamp, once each", () => {
    const cache = createEntityCache<{ id: string }>();
    cache.noteChange("a");
    const left = cache.stamp();
    cache.noteChange("b");
    cache.noteChange("b");
    cache.noteChange("c");
    expect(cache.changedSince(left).sort()).toEqual(["b", "c"]);
    expect(cache.changedSince(cache.stamp())).toEqual([]);
  });

  it("does not count reads as changes", () => {
    const cache = createEntityCache<{ id: string }>();
    const left = cache.stamp();
    cache.put({ id: "a" });
    expect(cache.changedSince(left)).toEqual([]);
  });
});
