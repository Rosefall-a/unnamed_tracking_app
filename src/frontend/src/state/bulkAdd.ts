// What Bulk add is saving. It lives here, not in the window, so closing the
// window or going to another page never stops a title from being saved. Each
// library hands over how it saves, changes and removes a title.
import { computed, markRaw, ref } from "vue";
import { currentUser } from "./auth";
import { matchOwned, type OwnedTitle } from "../utils/ownedTitles";

export type BulkKind = "game" | "movie" | "tv" | "anime";

export interface BulkResult {
  title: string;
  poster: string | null;
  fallbackPosters?: string[];
  description: string | null;
  releaseYear: string | null;
  // what tells two results apart
  key: string;
  // the same title at the providers, for "already in your library"
  ids?: string[];
}

export interface BulkValues {
  status: string;
  score: number | null;
}

export interface BulkHandlers {
  create: (
    result: BulkResult,
    values: BulkValues,
  ) => Promise<{
    id: string;
    // something worth checking about what was saved
    note?: string | null;
    // details read after the title exists; gives a note when they could not be
    later?: Promise<string | null>;
  }>;
  update: (id: string, change: Partial<BulkValues>) => Promise<void>;
  remove: (id: string) => Promise<void>;
  owned: () => Promise<OwnedTitle[]>;
}

export interface BulkRow extends BulkValues {
  uid: number;
  kind: BulkKind;
  userId: string | null;
  result: BulkResult;
  state: "waiting" | "saving" | "added" | "have" | "failed" | "removing";
  id: string | null;
  // what the server has, so a change made meanwhile is sent afterwards
  sent: BulkValues | null;
  syncing: boolean;
  // the titles added together with it, for Undo all
  batch: number | null;
  // a retry asks again what you have: the lost answer may have been a success
  again: boolean;
  // add it even though it looks like one you have
  force: boolean;
  have: OwnedTitle | null;
  note: string | null;
  error: string | null;
}

const AT_ONCE = 2;
const all = ref<BulkRow[]>([]);
const handlers = new Map<BulkKind, BulkHandlers>();
let active = 0;
let nextUid = 1;
let later = 0;
let nextBatch = 1;

// One list of what you have serves a burst of adds, with the ones this screen
// added since. A retry always gets a fresh one.
const OWNED_FRESH_MS = 20_000;
const ownedLists = new Map<
  BulkKind,
  { at: number; userId: string | null; list: Promise<OwnedTitle[]> }
>();
async function ownedFor(
  row: BulkRow,
  how: BulkHandlers,
): Promise<OwnedTitle[]> {
  const kept = ownedLists.get(row.kind);
  let list = kept?.list;
  if (
    !kept ||
    row.again ||
    kept.userId !== row.userId ||
    Date.now() - kept.at > OWNED_FRESH_MS
  ) {
    list = how.owned();
    ownedLists.set(row.kind, {
      at: Date.now(),
      userId: row.userId,
      list,
    });
    list.catch(() => ownedLists.delete(row.kind));
  }
  const added = all.value
    .filter((r) => r.kind === row.kind && r.userId === row.userId && r.id)
    .map((r) => ({
      id: r.id as string,
      titles: [r.result.title],
      year: r.result.releaseYear,
      status: r.status,
      score: r.score,
      ids: r.result.ids ?? [],
    }));
  return [...added, ...((await list) ?? [])];
}

const me = () => currentUser.value?.id ?? null;

export function registerBulkAdd(kind: BulkKind, how: BulkHandlers) {
  handlers.set(kind, how);
  ownedLists.delete(kind);
}

// newest first; only your own, if another account signs in on this screen
export const bulkRows = (kind: BulkKind) =>
  computed(() =>
    all.value.filter((r) => r.kind === kind && r.userId === me()).reverse(),
  );

const unfinished = (r: BulkRow) =>
  r.state === "waiting" || r.state === "saving" || r.syncing;

export function pendingCount(kind: BulkKind): number {
  return all.value.filter((r) => r.kind === kind && unfinished(r)).length;
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (e) => {
    if (all.value.some(unfinished) || later > 0) e.preventDefault();
  });
}

const message = (e: unknown) =>
  e instanceof Error && e.message ? e.message : "Could not save it.";

export function enqueue(
  kind: BulkKind,
  result: BulkResult,
  values: BulkValues,
  force = false,
  batch: number | null = null,
): BulkRow | null {
  // a second click on the same result is not a second title
  const twin = all.value.some(
    (r) =>
      r.kind === kind &&
      r.userId === me() &&
      r.result.key === result.key &&
      r.state !== "failed" &&
      r.state !== "have",
  );
  if (twin) return null;
  all.value.push({
    ...values,
    uid: nextUid++,
    kind,
    userId: me(),
    result: markRaw(result),
    state: "waiting",
    id: null,
    sent: null,
    syncing: false,
    batch,
    again: false,
    force,
    have: null,
    note: null,
    error: null,
  });
  const row = all.value[all.value.length - 1];
  pump();
  return row;
}

// two results can be one title; the second waits until the first is saved, so
// the check for "already have it" sees it
function twinIsSaving(row: BulkRow): boolean {
  const saving = all.value
    .filter((r) => r.kind === row.kind && r.state === "saving")
    .map((r) => ({
      id: "",
      titles: [r.result.title],
      year: r.result.releaseYear,
      status: "",
      score: null,
      ids: r.result.ids ?? [],
    }));
  return !!matchOwned(saving, {
    title: row.result.title,
    year: row.result.releaseYear,
    ids: row.result.ids,
  })?.sure;
}

function pump() {
  while (active < AT_ONCE) {
    const row = all.value.find(
      (r) => r.state === "waiting" && !twinIsSaving(r),
    );
    if (!row) return;
    active++;
    void save(row).finally(() => {
      active--;
      pump();
    });
  }
}

function drop(row: BulkRow) {
  all.value = all.value.filter((r) => r.uid !== row.uid);
}

async function save(row: BulkRow) {
  row.state = "saving";
  row.error = null;
  const how = handlers.get(row.kind);
  try {
    if (!how || row.userId !== me())
      throw new Error("You are signed in as someone else now.");
    if (!row.force) {
      // asked again right before saving, so a retry never makes a second copy
      const found = matchOwned(await ownedFor(row, how), {
        title: row.result.title,
        year: row.result.releaseYear,
        ids: row.result.ids,
      });
      if (found?.sure) {
        row.have = found.item;
        row.state = "have";
        return;
      }
      if (row.userId !== me())
        throw new Error("You are signed in as someone else now.");
    }
    const values = { status: row.status, score: row.score };
    const made = await how.create(row.result, values);
    row.id = made.id;
    row.note = made.note ?? null;
    row.sent = values;
    row.state = "added";
    if (made.later) {
      later++;
      void made.later
        .then((note) => {
          if (note) row.note = note;
        })
        .catch(() => undefined)
        .finally(() => later--);
    }
  } catch (e) {
    row.state = "failed";
    row.error = message(e);
    return;
  }
  await sync(row);
}

async function sync(row: BulkRow) {
  const how = handlers.get(row.kind);
  if (!how || !row.id || !row.sent || row.syncing || row.state !== "added")
    return;
  row.syncing = true;
  row.error = null;
  try {
    while (row.sent.status !== row.status || row.sent.score !== row.score) {
      if (row.userId !== me()) return;
      const next: BulkValues = { status: row.status, score: row.score };
      await how.update(row.id, {
        ...(next.status !== row.sent.status && { status: next.status }),
        ...(next.score !== row.sent.score && { score: next.score }),
      });
      row.sent = next;
    }
  } catch (e) {
    row.error = message(e);
  } finally {
    row.syncing = false;
  }
}

export function change(row: BulkRow, values: Partial<BulkValues>) {
  Object.assign(row, values);
  void sync(row);
}

export function retry(row: BulkRow) {
  if (row.state === "added") void sync(row);
  else if (row.state === "failed") {
    row.again = true;
    row.state = "waiting";
    pump();
  }
}

// Adds them together, so they can be undone together.
export function enqueueMany(
  kind: BulkKind,
  results: BulkResult[],
  values: BulkValues,
): { batch: number; count: number } {
  const batch = nextBatch++;
  let count = 0;
  for (const result of results) {
    const failed = all.value.find(
      (r) =>
        r.kind === kind &&
        r.userId === me() &&
        r.result.key === result.key &&
        r.state === "failed",
    );
    if (failed) {
      Object.assign(failed, values, { batch });
      retry(failed);
      count++;
    } else if (enqueue(kind, result, values, false, batch)) count++;
  }
  return { batch, count };
}

export function addAnyway(row: BulkRow) {
  if (row.state !== "have") return;
  row.force = true;
  row.state = "waiting";
  pump();
}

// Takes it out again: a saved title goes to the trash, where it can be restored.
export async function undo(row: BulkRow): Promise<boolean> {
  if (row.state === "saving" || row.state === "removing" || row.syncing)
    return false;
  if (!row.id) {
    drop(row);
    return true;
  }
  const how = handlers.get(row.kind);
  if (!how || row.userId !== me()) return false;
  row.state = "removing";
  try {
    await how.remove(row.id);
    drop(row);
    return true;
  } catch (e) {
    row.state = "added";
    row.error = message(e);
    return false;
  }
}

// Undo for many: the ones not started go first, so nothing new is saved, then
// the rest one by one. Gives how many could not be taken out.
export async function undoMany(rows: BulkRow[]): Promise<number> {
  const uids = new Set(rows.map((r) => r.uid));
  const left = () => all.value.filter((r) => uids.has(r.uid));
  for (const row of left()) if (row.state === "waiting") drop(row);
  for (let pass = 0; pass < 60 && left().length; pass++) {
    for (const row of left()) if (!row.error || pass === 0) await undo(row);
    const busy = left().some(
      (r) => r.state === "saving" || r.state === "removing" || r.syncing,
    );
    if (!busy) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  return left().length;
}

// clears what is finished from the list; the titles stay in the library
export function clearFinished(kind: BulkKind) {
  all.value = all.value.filter(
    (r) =>
      r.kind !== kind ||
      r.userId !== me() ||
      r.state === "failed" ||
      !!r.error ||
      unfinished(r),
  );
}

// "" is no score; undefined is not a score at all
export function readScore(text: string): number | null | undefined {
  const t = text.trim().replace(",", ".");
  if (!t) return null;
  if (!/^\d{1,2}(\.\d)?$/.test(t)) return undefined;
  const n = Number(t);
  return n >= 0 && n <= 10 ? n : undefined;
}
