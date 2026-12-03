<script setup lang="ts" generic="T extends BulkResult">
// Bulk add: for adding a lot of titles in one go. One status (and score, if you
// want) for everything, a search that stays open, and a list of what was added.
// Saving happens behind it (state/bulkAdd.ts). The normal Add window is separate.
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import BrowsePanel from "./BrowsePanel.vue";
import SegmentedControl from "../settings/SegmentedControl.vue";
import { activeDialog, useConfirm } from "../../state/dialog";
import { useTicks } from "../../utils/ticks";
import type { BrowseFilters, BrowsePage } from "../../services/browse";
import SettingsSwitch from "../settings/SettingsSwitch.vue";
import { getUi, setUi } from "../../state/uiState";
import {
  addAnyway,
  bulkRows,
  change,
  clearFinished,
  enqueue,
  enqueueMany,
  readScore,
  retry,
  undo,
  undoMany,
  type BulkKind,
  type BulkResult,
  type BulkRow,
} from "../../state/bulkAdd";
import {
  matchOwned,
  type OwnedMatch,
  type OwnedTitle,
} from "../../utils/ownedTitles";

const props = defineProps<{
  kind: BulkKind;
  // "Movies", "Anime"...
  noun: string;
  statuses: readonly { key: string; label: string }[];
  defaultStatus: string;
  search: (
    query: string,
  ) => Promise<{ results: T[]; providerErrors: string[] }>;
  browse: (filters: BrowseFilters, cursor: number) => Promise<BrowsePage<T>>;
  // more about one result, to be sure it is the right one
  details: (result: T) => Promise<[label: string, value: string][]>;
  owned: () => Promise<OwnedTitle[]>;
  // an edit window is open on top of this one
  paused?: boolean;
}>();
const emit = defineEmits<{ close: []; edit: [id: string] }>();

const LIVE_KEY = "bulkAddLiveSearch";
const live = computed<boolean>({
  get: () => getUi<boolean>(LIVE_KEY, true) !== false,
  set: (v) => setUi(LIVE_KEY, v),
});

const confirm = useConfirm();
const mode = ref<"title" | "browse">("title");
// once opened it stays, so switching back does not load it all again
const browseOpened = ref(false);
watch(mode, (m) => {
  if (m === "browse") browseOpened.value = true;
});
const MODES = [
  { value: "title", label: "Title" },
  { value: "browse", label: "Browse" },
];

const status = ref(props.defaultStatus);
const scoreText = ref("");
const score = computed(() => readScore(scoreText.value));

// ---- what you already have ----
const loadedOwned = shallowRef<OwnedTitle[]>([]);
const ownedError = ref(false);
async function loadOwned() {
  try {
    loadedOwned.value = await props.owned();
    ownedError.value = false;
  } catch {
    ownedError.value = true;
  }
}
const rows = bulkRows(props.kind);
const statusLabel = (key: string) =>
  props.statuses.find((s) => s.key === key)?.label ?? key;
// titles added here count at once; their newest status and score are the rows'
const ownedNow = computed<OwnedTitle[]>(() => {
  const added = rows.value.filter((r) => r.id && r.state === "added");
  const here = new Set(added.map((r) => r.id));
  return [
    ...added.map((r) => ({
      id: r.id as string,
      titles: [r.result.title],
      year: r.result.releaseYear,
      status: statusLabel(r.status),
      score: r.score,
      ids: r.result.ids ?? [],
    })),
    ...loadedOwned.value.filter((o) => !here.has(o.id)),
  ];
});
watch(
  () => props.paused,
  (paused) => {
    if (!paused) void loadOwned();
  },
);

// ---- search ----
const query = ref("");
const searched = ref("");
const results = shallowRef<T[]>([]);
const errors = ref<string[]>([]);
const searching = ref(false);
const highlight = ref(-1);
const box = ref<HTMLInputElement | null>(null);
let request = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

async function runSearch() {
  if (timer) clearTimeout(timer);
  const text = query.value.trim();
  if (text.length < 2) return;
  const mine = ++request;
  searching.value = true;
  errors.value = [];
  openDetails.value = null;
  try {
    const found = await props.search(text);
    if (mine !== request) return;
    results.value = found.results;
    errors.value = found.providerErrors;
  } catch (e) {
    if (mine !== request) return;
    results.value = [];
    errors.value = [e instanceof Error ? e.message : "The search failed."];
  } finally {
    if (mine === request) {
      searched.value = text;
      highlight.value = -1;
      searching.value = false;
    }
  }
}
watch(query, () => {
  if (timer) clearTimeout(timer);
  if (live.value && query.value.trim() !== searched.value)
    timer = setTimeout(() => void runSearch(), 400);
});

interface Shown {
  result: T;
  row: BulkRow | null;
  match: OwnedMatch | null;
}
// one added here is had for certain, even when its name alone is not enough
function matchResult(result: T): OwnedMatch | null {
  const row = rows.value.find((r) => r.result.key === result.key);
  const added =
    row?.state === "added" && ownedNow.value.find((o) => o.id === row.id);
  if (added) return { sure: true, item: added };
  return matchOwned(ownedNow.value, {
    title: result.title,
    year: result.releaseYear,
    ids: result.ids,
  });
}
const shown = computed<Shown[]>(() =>
  results.value.map((result) => ({
    result,
    row: rows.value.find((r) => r.result.key === result.key) ?? null,
    match: matchResult(result),
  })),
);
const canAdd = (s: Shown) =>
  !s.match?.sure && (!s.row || s.row.state === "failed");

const rowFor = (result: T): BulkRow | null =>
  rows.value.find((r) => r.result.key === result.key) ?? null;
const ticks = useTicks(
  computed(() => shown.value.filter(canAdd).map((s) => s.result.key)),
);

// ---- adding ----
const lastBatch = ref<number | null>(null);
const batchRows = computed(() =>
  lastBatch.value === null
    ? []
    : rows.value.filter(
        (r) => r.batch === lastBatch.value && r.state !== "have",
      ),
);
const undoing = ref(false);
const undoNote = ref("");
function addMany(list: T[]) {
  if (!list.length || score.value === undefined) return;
  const { batch, count } = enqueueMany(props.kind, list, {
    status: status.value,
    score: score.value,
  });
  if (count) lastBatch.value = batch;
  undoNote.value = "";
}
function addTicked() {
  const keys = new Set(ticks.ticked.value);
  addMany(
    shown.value.filter((s) => keys.has(s.result.key)).map((s) => s.result),
  );
  ticks.clear();
}
async function removeRows(list: BulkRow[]) {
  const what = list.length === 1 ? "1 title" : `${list.length} titles`;
  const ok = await confirm({
    title: `Undo ${what}?`,
    message:
      "The ones already saved go to the trash, where you can restore them.",
    confirmLabel: `Undo ${what}`,
    danger: true,
  });
  if (!ok) return;
  undoing.value = true;
  try {
    const left = await undoMany(list);
    undoNote.value = left
      ? `${left} could not be undone. Try those again.`
      : "";
    picked.value = new Set();
    if (!left) lastBatch.value = null;
  } finally {
    undoing.value = false;
  }
}
// Tab from the search goes to the score of the title just added
const justAdded = ref<number | null>(null);
function add(s: Shown) {
  if (!canAdd(s) || score.value === undefined) return;
  if (s.row?.state === "failed") retry(s.row);
  else {
    const row = enqueue(props.kind, s.result, {
      status: status.value,
      score: score.value,
    });
    if (row) justAdded.value = row.uid;
  }
  // ready for the next name, with the results left up for its sequels
  box.value?.focus();
  box.value?.select();
}
function scoreBox(uid: number): HTMLInputElement | null {
  return document.getElementById(
    `bulk-score-${uid}`,
  ) as HTMLInputElement | null;
}
function onSearchKey(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    if (!shown.value.length) return;
    e.preventDefault();
    const step = e.key === "ArrowDown" ? 1 : -1;
    highlight.value = Math.max(
      0,
      Math.min(shown.value.length - 1, highlight.value + step),
    );
    void nextTick(() =>
      document
        .getElementById(`bulk-result-${highlight.value}`)
        ?.scrollIntoView({ block: "nearest" }),
    );
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (query.value.trim() !== searched.value) void runSearch();
    else if (searching.value || !shown.value.length) return;
    // Enter never adds a result you have not pointed at
    else if (highlight.value === -1) highlight.value = 0;
    else add(shown.value[highlight.value]);
  } else if (e.key === "Tab" && !e.shiftKey && justAdded.value !== null) {
    const target = scoreBox(justAdded.value);
    if (!target) return;
    e.preventDefault();
    target.focus();
    target.select();
  }
}

// ---- details of one result ----
const openDetails = ref<string | null>(null);
const facts = ref<[string, string][]>([]);
const detailsState = ref<"loading" | "ready" | "failed">("loading");
async function toggleDetails(result: T) {
  if (openDetails.value === result.key) {
    openDetails.value = null;
    return;
  }
  openDetails.value = result.key;
  detailsState.value = "loading";
  facts.value = [];
  try {
    const found = await props.details(result);
    if (openDetails.value !== result.key) return;
    facts.value = found;
    detailsState.value = "ready";
  } catch {
    if (openDetails.value === result.key) detailsState.value = "failed";
  }
}

// ---- the list of added titles ----
const picked = ref<Set<number>>(new Set());
const changeable = (r: BulkRow) => r.state !== "have" && r.state !== "removing";
const pickedRows = computed(() =>
  rows.value.filter((r) => picked.value.has(r.uid) && changeable(r)),
);
const allPicked = computed(
  () => rows.value.length > 0 && pickedRows.value.length === rows.value.length,
);
function togglePick(uid: number) {
  const next = new Set(picked.value);
  if (!next.delete(uid)) next.add(uid);
  picked.value = next;
}
function toggleAll() {
  picked.value = allPicked.value
    ? new Set()
    : new Set(rows.value.filter(changeable).map((r) => r.uid));
}
function setPickedStatus(e: Event) {
  const select = e.target as HTMLSelectElement;
  if (select.value)
    for (const r of pickedRows.value) change(r, { status: select.value });
  select.value = "";
}
const badScore = ref<number | null>(null);
function commitScore(row: BulkRow, text: string): boolean {
  const value = readScore(text);
  badScore.value = value === undefined ? row.uid : null;
  if (value === undefined) return false;
  if (value !== row.score) change(row, { score: value });
  return true;
}
function onScoreEnter(row: BulkRow, e: KeyboardEvent) {
  if (!commitScore(row, (e.target as HTMLInputElement).value)) return;
  // right after adding: back to the search. Otherwise down the list.
  if (justAdded.value === row.uid) {
    justAdded.value = null;
    box.value?.focus();
    box.value?.select();
    return;
  }
  const at = rows.value.findIndex((r) => r.uid === row.uid);
  const next = rows.value.slice(at + 1).find(changeable);
  if (next) {
    scoreBox(next.uid)?.focus();
    scoreBox(next.uid)?.select();
  } else box.value?.focus();
}
// the wrong one was picked: take it out and look again
async function pickAnother(row: BulkRow) {
  const title = row.result.title;
  if (!(await undo(row))) return;
  query.value = title;
  box.value?.focus();
  void runSearch();
}

const counts = computed(() => ({
  added: rows.value.filter((r) => r.state === "added").length,
  saving: rows.value.filter(
    (r) => r.state === "waiting" || r.state === "saving",
  ).length,
  failed: rows.value.filter((r) => r.state === "failed" || r.error).length,
}));

function art(r: BulkResult) {
  const urls = [r.poster, ...(r.fallbackPosters ?? [])].filter(Boolean);
  return urls.length
    ? { backgroundImage: urls.map((u) => `url("${u}")`).join(", ") }
    : {};
}
const hasArt = (r: BulkResult) => !!r.poster || !!r.fallbackPosters?.length;

function onEscape(e: KeyboardEvent) {
  // a confirm box or an open list on top takes its own Escape. Read before they
  // see it (capture), as they are gone by the time it reaches the window.
  if (
    e.key === "Escape" &&
    !props.paused &&
    !activeDialog.value &&
    !document.querySelector(".pf-list")
  )
    emit("close");
}
onMounted(() => {
  window.addEventListener("keydown", onEscape, true);
  void loadOwned();
  box.value?.focus();
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onEscape, true);
  if (timer) clearTimeout(timer);
});
</script>

<template>
  <div class="ba-overlay" @mousedown.self="emit('close')">
    <div
      class="ba"
      role="dialog"
      aria-modal="true"
      :aria-label="`Bulk add ${noun}`"
    >
      <header class="ba-head">
        <div class="ba-title">
          <h3>Bulk add {{ noun }}</h3>
          <button
            type="button"
            class="ba-x"
            aria-label="Close"
            @click="emit('close')"
          >
            ✕
          </button>
        </div>
        <div class="ba-set">
          <label>
            <span>Add everything as</span>
            <select v-model="status">
              <option v-for="s in statuses" :key="s.key" :value="s.key">
                {{ s.label }}
              </option>
            </select>
          </label>
          <label>
            <span>Score for everything</span>
            <input
              v-model="scoreText"
              class="ba-num"
              inputmode="decimal"
              placeholder="None"
              :aria-invalid="score === undefined"
            />
          </label>
          <span class="ba-live">
            <span>Search as I type</span>
            <SettingsSwitch v-model="live" label="Search as I type" />
          </span>
        </div>
        <p v-if="score === undefined" class="ba-err">
          The score has to be a number from 0 to 10.
        </p>
      </header>

      <div class="ba-body">
        <section class="ba-left" aria-label="Search">
          <SegmentedControl
            class="ba-mode"
            :model-value="mode"
            :options="MODES"
            @update:model-value="mode = $event as 'title' | 'browse'"
          />
          <BrowsePanel
            v-if="browseOpened"
            v-show="mode === 'browse'"
            :kind="kind"
            :browse="browse"
            :match="matchResult"
            :row-for="rowFor"
            :details="details"
            :live="live"
            :status-label="statusLabel(status)"
            :blocked="score === undefined"
            @add="addMany"
            @edit="emit('edit', $event)"
          />
          <template v-if="mode === 'title'">
            <div class="ba-search">
              <input
                ref="box"
                v-model="query"
                placeholder="Type a title..."
                aria-label="Title to search for"
                autocomplete="off"
                @keydown="onSearchKey"
              />
              <button
                type="button"
                class="ba-go"
                :disabled="query.trim().length < 2"
                @click="runSearch"
              >
                Search
              </button>
            </div>
            <p v-if="ownedError" class="ba-err">
              Could not check which titles you already have.
              <button type="button" class="ba-link" @click="loadOwned">
                Try again
              </button>
            </p>
            <p v-for="e in errors" :key="e" class="ba-err">{{ e }}</p>
            <div v-if="ticks.ticked.value.length" class="ba-ticked">
              <span>{{ ticks.ticked.value.length }} ticked</span>
              <button type="button" class="ba-link" @click="ticks.clear">
                Clear
              </button>
              <button
                type="button"
                class="ba-go"
                :disabled="score === undefined"
                @click="addTicked"
              >
                Add {{ ticks.ticked.value.length }} as {{ statusLabel(status) }}
              </button>
            </div>
            <p v-if="searching && !shown.length" class="ba-none">Searching…</p>
            <p v-else-if="!shown.length" class="ba-none">
              {{
                searched
                  ? `Nothing found for "${searched}".`
                  : "Arrow keys choose a result, Enter adds it, Tab jumps to its score."
              }}
            </p>
            <ul class="ba-results" :class="{ dim: searching }">
              <li
                v-for="(s, i) in shown"
                :id="`bulk-result-${i}`"
                :key="s.result.key"
                class="ba-result"
                :class="{ on: i === highlight, have: s.match?.sure }"
              >
                <button
                  type="button"
                  class="ba-art"
                  :style="art(s.result)"
                  :aria-label="`More about ${s.result.title}`"
                  :aria-expanded="openDetails === s.result.key"
                  title="More details"
                  @click="toggleDetails(s.result)"
                >
                  <span v-if="!hasArt(s.result)">{{
                    s.result.title.charAt(0)
                  }}</span>
                </button>
                <div class="ba-info">
                  <b>{{ s.result.title }}</b>
                  <div class="ba-meta">
                    <span>{{ s.result.releaseYear ?? "Year unknown" }}</span>
                    <slot name="meta" :result="s.result" />
                  </div>
                  <span v-if="s.match?.sure" class="ba-have"
                    >✓ {{ s.match.item.status
                    }}<template v-if="s.match.item.score !== null">
                      ★ {{ s.match.item.score }}</template
                    ></span
                  >
                  <span v-else-if="s.match" class="ba-have maybe"
                    >Might be in your library: {{ s.match.item.titles[0] }} ({{
                      s.match.item.year ?? "no year"
                    }})</span
                  >
                  <p
                    v-if="s.result.description && openDetails !== s.result.key"
                    class="ba-desc"
                  >
                    {{ s.result.description }}
                  </p>
                  <div v-if="openDetails === s.result.key" class="ba-details">
                    <p v-if="s.result.description">
                      {{ s.result.description }}
                    </p>
                    <p v-if="detailsState === 'loading'">Loading details…</p>
                    <p v-else-if="detailsState === 'failed'">
                      The details could not be loaded.
                    </p>
                    <p v-else-if="!facts.length">No more details found.</p>
                    <dl v-else>
                      <template v-for="[label, value] in facts" :key="label">
                        <dt>{{ label }}</dt>
                        <dd>{{ value }}</dd>
                      </template>
                    </dl>
                  </div>
                </div>
                <div class="ba-act">
                  <button
                    v-if="s.match?.sure"
                    type="button"
                    class="ba-btn"
                    @click="emit('edit', s.match.item.id)"
                  >
                    Edit
                  </button>
                  <template v-else-if="canAdd(s)">
                    <button
                      type="button"
                      class="ba-go"
                      :disabled="score === undefined"
                      @click="add(s)"
                    >
                      + Add
                    </button>
                    <label class="ba-tick">
                      <input
                        type="checkbox"
                        :checked="ticks.has(s.result.key)"
                        @click="
                          ticks.toggle(
                            s.result.key,
                            ($event as MouseEvent).shiftKey,
                          )
                        "
                      />
                      Select
                    </label>
                  </template>
                  <span v-else class="ba-wait">{{
                    s.row?.state === "have" ? "You have it" : "Adding…"
                  }}</span>
                </div>
              </li>
            </ul>
          </template>
        </section>

        <section class="ba-right" aria-label="Added titles">
          <div class="ba-list-head">
            <label v-if="rows.length" class="ba-all">
              <input
                type="checkbox"
                :checked="allPicked"
                aria-label="Select all"
                @change="toggleAll"
              />
            </label>
            <span aria-live="polite"
              ><b>{{ counts.added }}</b> added<template v-if="counts.saving"
                >, {{ counts.saving }} saving</template
              ><template v-if="counts.failed"
                >, <em>{{ counts.failed }} need attention</em></template
              ></span
            >
            <select
              v-if="pickedRows.length"
              aria-label="Set the status of the selected titles"
              @change="setPickedStatus"
            >
              <option value="">Set {{ pickedRows.length }} to...</option>
              <option v-for="s in statuses" :key="s.key" :value="s.key">
                {{ s.label }}
              </option>
            </select>
            <button
              v-if="pickedRows.length"
              type="button"
              class="ba-link"
              :disabled="undoing"
              @click="removeRows(pickedRows)"
            >
              Undo
            </button>
            <button
              v-else-if="rows.length"
              type="button"
              class="ba-link"
              title="Clears this list. The titles stay in your library."
              @click="clearFinished(kind)"
            >
              Clear list
            </button>
          </div>
          <div v-if="batchRows.length > 1 || undoNote" class="ba-ticked">
            <span v-if="undoNote" class="ba-err">{{ undoNote }}</span>
            <span v-else>{{ batchRows.length }} added together</span>
            <button
              v-if="batchRows.length"
              type="button"
              class="ba-link"
              :disabled="undoing"
              @click="removeRows(batchRows)"
            >
              {{ undoing ? "Undoing…" : `Undo all ${batchRows.length}` }}
            </button>
          </div>
          <p v-if="!rows.length" class="ba-none">
            Titles you add show up here, with their score and Undo.
          </p>
          <ul class="ba-rows">
            <li
              v-for="r in rows"
              :key="r.uid"
              class="ba-row"
              :class="{ bad: r.state === 'failed' || r.error }"
            >
              <input
                type="checkbox"
                :checked="picked.has(r.uid)"
                :disabled="!changeable(r)"
                :aria-label="`Select ${r.result.title}`"
                @change="togglePick(r.uid)"
              />
              <div class="ba-thumb" :style="art(r.result)"></div>
              <div class="ba-row-main">
                <b>{{ r.result.title }}</b>
                <small>
                  {{ r.result.releaseYear ?? "Year unknown" }} ·
                  <template v-if="r.state === 'waiting'">Waiting</template>
                  <template v-else-if="r.state === 'saving'">Saving…</template>
                  <template v-else-if="r.state === 'removing'"
                    >Removing…</template
                  >
                  <template v-else-if="r.state === 'have'"
                    >Already in your library ({{ r.have?.status }})</template
                  >
                  <template v-else-if="r.state === 'failed'"
                    >Not added</template
                  >
                  <template v-else>Added</template>
                </small>
                <small v-if="r.error" class="ba-err">{{ r.error }}</small>
                <small v-else-if="r.note" class="ba-note">{{ r.note }}</small>
                <div class="ba-row-acts">
                  <button
                    v-if="r.state === 'failed' || r.error"
                    type="button"
                    class="ba-link"
                    @click="retry(r)"
                  >
                    Retry
                  </button>
                  <button
                    v-if="r.state === 'have'"
                    type="button"
                    class="ba-link"
                    @click="addAnyway(r)"
                  >
                    Add anyway
                  </button>
                  <button
                    v-if="r.id && r.state === 'added'"
                    type="button"
                    class="ba-link"
                    @click="emit('edit', r.id)"
                  >
                    Edit
                  </button>
                  <button
                    v-if="r.state === 'added'"
                    type="button"
                    class="ba-link"
                    title="Takes this one out and searches again"
                    @click="pickAnother(r)"
                  >
                    Wrong one
                  </button>
                  <button
                    type="button"
                    class="ba-link"
                    :disabled="
                      r.state === 'saving' ||
                      r.state === 'removing' ||
                      r.syncing
                    "
                    :title="r.id ? 'Moves it to the trash' : undefined"
                    @click="undo(r)"
                  >
                    {{ r.id ? "Undo" : "Remove" }}
                  </button>
                </div>
              </div>
              <div v-if="changeable(r)" class="ba-row-set">
                <select
                  :value="r.status"
                  :aria-label="`Status of ${r.result.title}`"
                  @change="
                    change(r, {
                      status: ($event.target as HTMLSelectElement).value,
                    })
                  "
                >
                  <option v-for="s in statuses" :key="s.key" :value="s.key">
                    {{ s.label }}
                  </option>
                </select>
                <input
                  :id="`bulk-score-${r.uid}`"
                  class="ba-num"
                  inputmode="decimal"
                  placeholder="Score"
                  :value="r.score ?? ''"
                  :aria-label="`Score of ${r.result.title}, 0 to 10`"
                  :aria-invalid="badScore === r.uid"
                  @change="
                    commitScore(r, ($event.target as HTMLInputElement).value)
                  "
                  @keydown.enter.prevent="onScoreEnter(r, $event)"
                />
              </div>
            </li>
          </ul>
        </section>
      </div>
      <footer class="ba-foot">
        <span>Closing this does not stop titles that are still saving.</span>
        <button type="button" class="ba-go" @click="emit('close')">Done</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.ba-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--ui-z-modal);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: color-mix(in srgb, var(--ui-scrim-base) 60%, transparent);
  color: var(--ui-text);
  font-family: system-ui, sans-serif;
}
.ba,
.ba * {
  box-sizing: border-box;
}
.ba {
  display: flex;
  flex-direction: column;
  width: min(1560px, 100%);
  height: min(960px, 100%);
  overflow: hidden;
  background: var(--ui-popover);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-dialog);
  box-shadow: 0 24px 64px
    color-mix(in srgb, var(--ui-scrim-base) 60%, transparent);
}
.ba-head {
  flex: none;
  padding: 18px 22px 14px;
  border-bottom: 1px solid var(--ui-border-soft);
}
.ba-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
h3 {
  margin: 0;
  font-size: 1.15rem;
  font-weight: 800;
  color: var(--ui-heading);
}
.ba-x {
  width: 32px;
  height: 32px;
  border: none;
  background: none;
  color: var(--ui-dim);
  font-size: 0.95rem;
  cursor: pointer;
}
.ba-set {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 10px 18px;
}
.ba-set label,
.ba-live {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 0.74rem;
  font-weight: 600;
  color: var(--ui-dim);
}
.ba-live {
  flex-direction: row;
  align-items: center;
  gap: 10px;
  height: 36px;
  margin-left: auto;
}
.ba select,
.ba input:not([type="checkbox"]) {
  height: 36px;
  min-width: 0;
  padding: 0 10px;
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  background: var(--ui-surface-2);
  color: var(--ui-text);
  font: inherit;
  font-size: 0.86rem;
}
.ba select:focus,
.ba input:focus {
  outline: none;
  border-color: var(--ui-accent-line);
}
.ba input[aria-invalid="true"] {
  border-color: var(--ui-danger);
}
.ba input[type="checkbox"] {
  width: 16px;
  height: 16px;
  accent-color: var(--ui-accent);
}
.ba .ba-num {
  width: 84px;
}
.ba-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 450px;
  flex: 1;
  min-height: 0;
}
.ba-left,
.ba-right {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 16px 22px;
}
.ba-right {
  border-left: 1px solid var(--ui-border-soft);
}
.ba-mode {
  align-self: flex-start;
  margin-bottom: 12px;
}
.ba-ticked {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 8px;
  padding: 6px 10px;
  border-radius: 9px;
  background: var(--ui-accent-soft);
  color: var(--ui-text);
  font-size: 0.82rem;
}
.ba-ticked > span {
  flex: 1;
}
.ba-act {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
}
.ba-tick {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--ui-dim);
  font-size: 0.78rem;
  cursor: pointer;
}
.ba-search {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}
.ba-left .ba-search input {
  flex: 1;
  height: 42px;
  font-size: 0.95rem;
}
.ba-go,
.ba-btn {
  flex: none;
  height: 36px;
  padding: 0 14px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: var(--ui-accent);
  color: var(--ui-on-accent);
  font: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
}
.ba-search .ba-go {
  height: 42px;
}
.ba-btn {
  border-color: var(--ui-border-strong);
  background: transparent;
  color: var(--ui-text-soft);
}
.ba-go:hover:not(:disabled) {
  filter: brightness(1.08);
}
.ba-go:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.ba-results,
.ba-rows {
  flex: 1;
  min-height: 0;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}
.ba-results.dim {
  opacity: 0.55;
}
.ba-result {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr) auto;
  gap: 18px;
  padding: 10px;
  border: 1px solid transparent;
  border-radius: 10px;
}
.ba-result + .ba-result {
  margin-top: 4px;
}
.ba-result:hover {
  background: var(--ui-surface-2);
}
.ba-result.on {
  border-color: var(--ui-accent);
  background: color-mix(in srgb, var(--ui-accent) 10%, transparent);
}
.ba-art {
  width: 120px;
  height: 180px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: var(--ui-surface-2) center / cover no-repeat;
  color: var(--ui-faint);
  font-size: 1.6rem;
  font-weight: 800;
  cursor: pointer;
}
.ba-info {
  min-width: 0;
}
.ba-info b,
.ba-row-main b {
  display: block;
  color: var(--ui-heading);
  font-size: 0.92rem;
  overflow-wrap: anywhere;
}
.ba-result .ba-info b {
  font-size: 1.3rem;
  line-height: 1.25;
}
.ba-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  margin: 2px 0 4px;
  color: var(--ui-dim);
  font-size: 0.92rem;
}
.ba-have {
  display: inline-block;
  margin-bottom: 4px;
  padding: 2px 8px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--ui-good) 16%, transparent);
  color: var(--ui-good-text);
  font-size: 0.76rem;
  font-weight: 700;
}
.ba-have.maybe {
  background: var(--ui-accent-soft);
  color: var(--ui-accent);
}
.ba-desc {
  display: -webkit-box;
  margin: 0;
  overflow: hidden;
  max-width: 90ch;
  color: var(--ui-dim);
  font-size: 0.92rem;
  line-height: 1.45;
  -webkit-line-clamp: 5;
  -webkit-box-orient: vertical;
}
.ba-details {
  color: var(--ui-text-soft);
  font-size: 0.92rem;
  line-height: 1.5;
}
.ba-details p {
  margin: 0 0 6px;
}
.ba-details dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 2px 12px;
  margin: 0;
}
.ba-details dt {
  color: var(--ui-dim-2);
}
.ba-details dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.ba-wait {
  color: var(--ui-dim);
  font-size: 0.8rem;
}
.ba-none {
  margin: 0;
  padding: 26px 8px;
  color: var(--ui-dim-2);
  font-size: 0.86rem;
  text-align: center;
}
.ba-err {
  margin: 6px 0;
  color: var(--ui-error);
  font-size: 0.78rem;
}
.ba-note {
  color: var(--ui-accent);
}
.ba-list-head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
  margin-bottom: 8px;
  color: var(--ui-dim);
  font-size: 0.84rem;
}
.ba-list-head > span {
  flex: 1;
}
.ba-list-head b {
  color: var(--ui-heading);
}
.ba-list-head em {
  color: var(--ui-error);
  font-style: normal;
}
.ba-all {
  display: flex;
}
.ba-row {
  content-visibility: auto;
  contain-intrinsic-size: auto 92px;
  display: grid;
  grid-template-columns: auto 40px minmax(0, 1fr) auto;
  align-items: start;
  gap: 10px;
  padding: 10px 4px;
  border-bottom: 1px solid var(--ui-border-soft);
}
.ba-row > input {
  margin: 4px 0 0;
}
.ba-thumb {
  width: 40px;
  height: 60px;
  border-radius: 4px;
  background: var(--ui-surface-2) center / cover no-repeat;
}
.ba-row-main {
  min-width: 0;
}
.ba-row-main small {
  display: block;
  color: var(--ui-dim);
  font-size: 0.75rem;
}
.ba-row-main small.ba-err {
  margin: 2px 0;
  color: var(--ui-error);
}
.ba-row-main small.ba-note {
  color: var(--ui-accent);
}
.ba-row-acts {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
  margin-top: 4px;
}
.ba-link {
  padding: 2px 0;
  border: none;
  background: none;
  color: var(--ui-accent);
  font: inherit;
  font-size: 0.78rem;
  cursor: pointer;
}
.ba-link:hover:not(:disabled) {
  text-decoration: underline;
}
.ba-link:disabled {
  opacity: 0.4;
  cursor: default;
}
.ba-row-set {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ba .ba-row-set select,
.ba .ba-row-set input {
  width: 128px;
  height: 32px;
  font-size: 0.8rem;
}
.ba-foot {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 22px;
  border-top: 1px solid var(--ui-border-soft);
  color: var(--ui-dim-2);
  font-size: 0.78rem;
}
/* a smaller screen: status and score go under the name, so it keeps its room */
@media (max-width: 1250px) {
  .ba-body {
    grid-template-columns: minmax(0, 1fr) 300px;
  }
  .ba-row {
    grid-template-columns: auto 40px minmax(0, 1fr);
  }
  .ba-row-set {
    grid-column: 2 / -1;
    flex-direction: row;
  }
  .ba .ba-row-set select,
  .ba .ba-row-set input {
    flex: 1;
    width: auto;
  }
  .ba .ba-row-set input {
    flex: 0 0 72px;
  }
}
@media (max-width: 950px) {
  .ba-result {
    grid-template-columns: 84px minmax(0, 1fr) auto;
    gap: 12px;
  }
  .ba-art {
    width: 84px;
    height: 126px;
  }
  .ba-result .ba-info b {
    font-size: 1.1rem;
  }
}
/* one column: search on top, what was added under it */
@media (max-width: 760px) {
  .ba-overlay {
    padding: 0;
  }
  .ba {
    width: 100%;
    height: 100vh;
    height: 100dvh;
    border: none;
    border-radius: 0;
  }
  .ba-head {
    padding: 12px 16px;
  }
  .ba-set label {
    flex: 1;
  }
  .ba .ba-set .ba-num {
    width: 100%;
  }
  .ba-live {
    width: 100%;
    justify-content: space-between;
  }
  .ba-body {
    display: block;
    overflow-y: auto;
  }
  .ba-left,
  .ba-right {
    padding: 12px 16px;
  }
  .ba-right {
    border-top: 1px solid var(--ui-border-soft);
    border-left: none;
  }
  .ba-results {
    max-height: 46vh;
  }
  .ba-result {
    grid-template-columns: 58px minmax(0, 1fr) auto;
    gap: 10px;
    padding: 8px 4px;
  }
  .ba-result .ba-info b {
    font-size: 1.05rem;
  }
  .ba-art {
    width: 58px;
    height: 87px;
  }
  .ba-row {
    grid-template-columns: auto 40px minmax(0, 1fr);
  }
  .ba-row-set {
    grid-column: 2 / -1;
    flex-direction: row;
  }
  .ba .ba-row-set select,
  .ba .ba-row-set input {
    flex: 1;
    width: auto;
    height: 38px;
  }
  .ba-link {
    padding: 6px 0;
  }
  .ba-foot {
    padding: 10px 16px;
  }
}
</style>
