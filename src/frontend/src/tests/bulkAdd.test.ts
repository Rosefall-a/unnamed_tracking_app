import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  addAnyway,
  bulkRows,
  change,
  enqueue,
  enqueueMany,
  readScore,
  registerBulkAdd,
  retry,
  undo,
  undoMany,
  type BulkHandlers,
} from "../state/bulkAdd";

const result = (title: string) => ({
  title,
  poster: null,
  description: null,
  releaseYear: "2000",
  key: title,
});
const plan = { status: "plan", score: null };
const settle = () => new Promise((r) => setTimeout(r, 0));
let how: { [K in keyof BulkHandlers]: ReturnType<typeof vi.fn> };
let n = 0;

beforeEach(async () => {
  for (const row of bulkRows("movie").value) await undo(row);
  how = {
    create: vi.fn(async () => ({ id: `id${++n}` })),
    update: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    owned: vi.fn(async () => []),
  };
  registerBulkAdd("movie", how as unknown as BulkHandlers);
});

describe("bulk add", () => {
  it("saves a title once, however often it is clicked", async () => {
    enqueue("movie", result("Twice"), plan);
    expect(enqueue("movie", result("Twice"), plan)).toBe(null);
    await settle();
    expect(how.create).toHaveBeenCalledTimes(1);
    expect(bulkRows("movie").value[0].state).toBe("added");
  });

  it("does not add one you have, unless you say so", async () => {
    how.owned.mockResolvedValue([
      {
        id: "x",
        titles: ["Have"],
        year: "2000",
        status: "Completed",
        score: 8,
        ids: [],
      },
    ]);
    const row = enqueue("movie", result("Have"), plan);
    await settle();
    expect(row?.state).toBe("have");
    expect(how.create).not.toHaveBeenCalled();
    if (row) addAnyway(row);
    await settle();
    expect(how.create).toHaveBeenCalledTimes(1);
  });

  it("keeps a failed one for a retry", async () => {
    how.create.mockRejectedValueOnce(new Error("offline"));
    const row = enqueue("movie", result("Fails"), plan);
    await settle();
    expect(row?.state).toBe("failed");
    expect(row?.error).toBe("offline");
    if (row) retry(row);
    await settle();
    expect(row?.state).toBe("added");
  });

  it("sends a score typed while the title was still saving", async () => {
    let finish: (made: { id: string }) => void = () => undefined;
    how.create.mockReturnValueOnce(new Promise((r) => (finish = r)));
    const row = enqueue("movie", result("Scored"), plan);
    await settle();
    if (row) change(row, { score: 9 });
    finish({ id: "late" });
    await settle();
    expect(how.create.mock.calls[0][1].score).toBe(null);
    expect(how.update).toHaveBeenCalledWith(row?.id, { score: 9 });
  });

  it("undo removes a saved title and only drops an unsaved one", async () => {
    const row = enqueue("movie", result("Gone"), plan);
    await settle();
    if (row) await undo(row);
    expect(how.remove).toHaveBeenCalledTimes(1);
    expect(bulkRows("movie").value.length).toBe(0);
  });
});

describe("many at once", () => {
  const many = (name: string, n: number) =>
    Array.from({ length: n }, (_, i) => result(`${name} ${i}`));
  const wait = async (f: () => boolean) => {
    for (let i = 0; i < 200 && !f(); i++) await settle();
  };

  it("asks once what you have, and undoes the whole batch", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    const { count, batch } = enqueueMany("movie", many("Batch", 30), plan);
    expect(count).toBe(30);
    const mine = () => bulkRows("movie").value.filter((r) => r.batch === batch);
    await wait(() => mine().every((r) => r.state === "added"));
    expect(how.create).toHaveBeenCalledTimes(30);
    expect(how.owned).toHaveBeenCalledTimes(1);
    expect(await undoMany(mine())).toBe(0);
    expect(how.remove).toHaveBeenCalledTimes(30);
    expect(mine().length).toBe(0);
    vi.useRealTimers();
  });

  it("saves nothing more once undo starts", async () => {
    const { batch } = enqueueMany("movie", many("Stop", 20), plan);
    await undoMany(bulkRows("movie").value.filter((r) => r.batch === batch));
    const made = how.create.mock.calls.length;
    expect(made).toBeLessThan(20);
    expect(how.remove).toHaveBeenCalledTimes(made);
    await settle();
    expect(how.create).toHaveBeenCalledTimes(made);
  });

  it("does not add the same title twice in one batch", async () => {
    enqueueMany(
      "movie",
      [
        { ...result("Same"), key: "one" },
        { ...result("Same"), key: "two" },
      ],
      plan,
    );
    await wait(() =>
      bulkRows("movie").value.every((r) => r.state !== "saving"),
    );
    expect(how.create).toHaveBeenCalledTimes(1);
  });
});

describe("a typed score", () => {
  it("takes 0 to 10 with one decimal", () => {
    expect(readScore("9.2")).toBe(9.2);
    expect(readScore("8,5")).toBe(8.5);
    expect(readScore(" ")).toBe(null);
    for (const bad of ["11", "-1", "abc", "9.25", "1e1"])
      expect(readScore(bad)).toBe(undefined);
  });
});
