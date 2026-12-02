import { describe, expect, it } from "vitest";
import { ref } from "vue";
import { useTicks } from "../utils/ticks";

describe("ticking several", () => {
  it("takes a run with Shift, all of them, and only what can be ticked", () => {
    const allowed = ref(["a", "b", "c", "d"]);
    const t = useTicks(allowed);
    t.toggle("a");
    t.toggle("c", true);
    expect(t.ticked.value).toEqual(["a", "b", "c"]);
    allowed.value = ["a", "c", "d"];
    expect(t.ticked.value).toEqual(["a", "c"]);
    t.toggleAll();
    expect(t.allTicked.value).toBe(true);
    t.toggleAll();
    expect(t.ticked.value).toEqual([]);
  });
});
