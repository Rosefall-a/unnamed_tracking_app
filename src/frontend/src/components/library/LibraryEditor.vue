<script setup lang="ts">
// Your whole library as one form: every title a row, with its status, scores
// and dates to change. Nothing is saved until Save, and only what changed.
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  shallowRef,
  watch,
} from "vue";
import { activeDialog, useConfirm } from "../../state/dialog";
import { useTicks } from "../../utils/ticks";
import {
  changedKeys,
  problemWith,
  type EditColumn,
  type EditRow,
  type EditValues,
} from "../../utils/libraryEdit";

const props = defineProps<{
  noun: string;
  columns: EditColumn[];
  statuses: readonly { key: string; label: string }[];
  load: () => Promise<EditRow[]>;
  // gets only the values that changed
  save: (id: string, change: EditValues) => Promise<void>;
}>();
const emit = defineEmits<{ close: [] }>();

interface Row extends EditRow {
  // as saved; `values` is what is in the boxes
  before: EditValues;
  // dates typed only halfway, which the browser reports as empty
  half: Record<string, boolean>;
  state: "idle" | "saving" | "failed";
  error: string;
}
const rows = shallowRef<Row[]>([]);
const loading = ref(true);
const loadError = ref("");
async function start() {
  loading.value = true;
  loadError.value = "";
  try {
    rows.value = (await props.load()).map((r) =>
      reactive<Row>({
        ...r,
        values: { ...r.values },
        before: { ...r.values },
        half: {},
        state: "idle",
        error: "",
      }),
    );
  } catch (e) {
    loadError.value =
      e instanceof Error ? e.message : "Your library could not be loaded.";
  } finally {
    loading.value = false;
  }
}

// ---- finding rows ----
// by what is saved, so a row does not jump away while it is being changed
const query = ref("");
const status = ref("");
const unratedOnly = ref(false);
const changedOnly = ref(false);
const sort = ref<"title" | "score" | "status">("title");
const scoreColumns = computed(() =>
  props.columns.filter((c) => c.kind === "score"),
);
const rated = (r: Row) => scoreColumns.value.some((c) => r.before[c.key]);
const points = (r: Row) =>
  rated(r)
    ? scoreColumns.value.reduce((n, c) => n + Number(r.before[c.key]), 0)
    : -1;
const shown = computed(() => {
  const q = query.value.trim().toLowerCase();
  const place = new Map(props.statuses.map((s, i) => [s.key, i]));
  return rows.value
    .filter(
      (r) =>
        (!q || r.title.toLowerCase().includes(q)) &&
        (!status.value || r.before.status === status.value) &&
        (!unratedOnly.value || !rated(r)) &&
        (!changedOnly.value || isChanged(r)),
    )
    .sort((a, b) => {
      const first =
        sort.value === "score"
          ? points(b) - points(a)
          : sort.value === "status"
            ? (place.get(a.before.status) ?? 99) -
              (place.get(b.before.status) ?? 99)
            : 0;
      return first || a.title.localeCompare(b.title);
    });
});
// drawn a piece at a time, so a big library opens quickly
const STEP = 60;
const limit = ref(STEP);
const list = ref<HTMLElement | null>(null);
watch([query, status, unratedOnly, changedOnly, sort], () => {
  limit.value = STEP;
  if (list.value) list.value.scrollTop = 0;
});
function onScroll() {
  const el = list.value;
  if (el && el.scrollTop + el.clientHeight > el.scrollHeight - 900)
    limit.value = Math.min(limit.value + STEP, shown.value.length + STEP);
}

// ---- changes ----
const isChanged = (r: Row) =>
  Object.values(r.half).some(Boolean) ||
  changedKeys(props.columns, r.values, r.before).length > 0;
function problem(r: Row): string | null {
  for (const c of props.columns) {
    if (r.half[c.key]) return `${c.label}: finish the date, or clear it.`;
    const p = problemWith(c, r.values[c.key], r.before[c.key]);
    if (p) return p;
  }
  const { startDate, endDate } = r.values;
  const datesChanged =
    startDate !== r.before.startDate || endDate !== r.before.endDate;
  return datesChanged && startDate && endDate && endDate < startDate
    ? "The finish date is before the start date."
    : null;
}
const changed = computed(() => rows.value.filter(isChanged));
const problems = computed(() => changed.value.filter(problem).length);
const failed = computed(
  () => rows.value.filter((r) => r.state === "failed").length,
);
watch(
  () => changed.value.length,
  (n) => {
    if (!n) changedOnly.value = false;
  },
);
function onDate(r: Row, key: string, e: Event) {
  const input = e.target as HTMLInputElement;
  r.half[key] = input.validity.badInput;
  r.values[key] = input.value;
}
function putBack(r: Row) {
  r.values = { ...r.before };
  r.half = {};
  r.state = "idle";
  r.error = "";
  // a half typed date still shows in its box
  drawn.value++;
}
const drawn = ref(0);

// ---- several at once ----
const ticks = useTicks(computed(() => shown.value.map((r) => r.id)));
const tickedRows = computed(() => {
  const ids = new Set(ticks.ticked.value);
  return rows.value.filter((r) => ids.has(r.id));
});
const setKey = ref("status");
const setText = ref("");
const setColumn = computed(
  () => props.columns.find((c) => c.key === setKey.value) ?? props.columns[0],
);
// not episodes: how many there are differs from one title to the next
const settable = computed(() =>
  props.columns.filter((c) => c.kind !== "episodes"),
);
watch(setKey, () => (setText.value = ""));
const setProblem = computed(() =>
  problemWith(setColumn.value, setText.value, ""),
);
function setTicked() {
  const c = setColumn.value;
  if (setProblem.value || (c.kind === "status" && !setText.value)) return;
  for (const r of tickedRows.value) {
    r.values[c.key] = setText.value.trim();
    r.half[c.key] = false;
  }
  drawn.value++;
}

// ---- saving ----
const busy = ref("");
const savedNote = ref("");
async function saveAll() {
  if (busy.value || !changed.value.length || problems.value) return;
  savedNote.value = "";
  const todo = [...changed.value];
  const queue = [...todo];
  let done = 0;
  busy.value = `Saving 0 of ${todo.length}…`;
  const work = async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      const change: EditValues = {};
      for (const key of changedKeys(props.columns, r.values, r.before))
        change[key] = r.values[key].trim();
      r.state = "saving";
      r.error = "";
      try {
        await props.save(r.id, change);
        r.before = { ...r.before, ...change };
        r.state = "idle";
      } catch (e) {
        r.state = "failed";
        r.error = e instanceof Error ? e.message : "Could not save it.";
      }
      busy.value = `Saving ${++done} of ${todo.length}…`;
    }
  };
  await Promise.all([work(), work()]);
  busy.value = "";
  const ok = todo.filter((r) => r.state !== "failed").length;
  savedNote.value = ok ? `Saved ${ok} title${ok === 1 ? "" : "s"}.` : "";
}

const confirm = useConfirm();
async function undoAll() {
  const n = changed.value.length;
  const ok = await confirm({
    title: "Undo your changes?",
    message: `${n} title${n === 1 ? " goes" : "s go"} back to how ${n === 1 ? "it was" : "they were"} last saved.`,
    confirmLabel: "Undo changes",
    danger: true,
  });
  if (ok) changed.value.forEach(putBack);
}
async function close() {
  if (busy.value) return;
  const n = changed.value.length;
  if (n) {
    const ok = await confirm({
      title: "Close without saving?",
      message: `Changes to ${n} title${n === 1 ? " have" : "s have"} not been saved.`,
      confirmLabel: "Close without saving",
      danger: true,
    });
    if (!ok) return;
  }
  emit("close");
}

// Enter goes down the column, so you can type one score after another
async function down(index: number, key: string) {
  if (index + 1 >= limit.value) limit.value += STEP;
  await nextTick();
  const next = list.value?.querySelector<HTMLInputElement>(
    `[data-cell="${index + 1}:${key}"]`,
  );
  next?.focus();
  next?.select();
}
const root = ref<HTMLElement | null>(null);
function onEscape(e: KeyboardEvent) {
  if (e.key !== "Escape" || activeDialog.value || !root.value?.isConnected)
    return;
  e.stopPropagation();
  void close();
}
function onLeave(e: BeforeUnloadEvent) {
  if (busy.value || changed.value.length) e.preventDefault();
}
onMounted(() => {
  window.addEventListener("keydown", onEscape, true);
  window.addEventListener("beforeunload", onLeave);
  void start();
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onEscape, true);
  window.removeEventListener("beforeunload", onLeave);
});

const WIDTHS: Record<EditColumn["kind"], string> = {
  status: "150px",
  score: "84px",
  episodes: "116px",
  date: "150px",
  favorite: "64px",
};
const grid = computed(
  () =>
    `22px 44px minmax(160px, 1fr) ${props.columns.map((c) => WIDTHS[c.kind]).join(" ")}`,
);
</script>

<template>
  <div ref="root" class="le-overlay" @mousedown.self="close">
    <div
      class="le"
      role="dialog"
      aria-modal="true"
      :aria-label="`Edit all your ${noun}`"
    >
      <header class="le-head">
        <div class="le-title">
          <h3>Edit all your {{ noun }}</h3>
          <button
            type="button"
            class="le-x"
            aria-label="Close"
            :disabled="!!busy"
            @click="close"
          >
            ✕
          </button>
        </div>
        <div class="le-tools">
          <input
            v-model="query"
            class="le-search"
            placeholder="Find a title..."
            aria-label="Find a title"
          />
          <select v-model="status" aria-label="Show status">
            <option value="">Every status</option>
            <option v-for="s in statuses" :key="s.key" :value="s.key">
              {{ s.label }}
            </option>
          </select>
          <select v-model="sort" aria-label="Sort by">
            <option value="title">Sort: Title</option>
            <option value="score">Sort: Score</option>
            <option value="status">Sort: Status</option>
          </select>
          <label class="le-check">
            <input v-model="unratedOnly" type="checkbox" /> Not rated
          </label>
          <label class="le-check">
            <input
              v-model="changedOnly"
              type="checkbox"
              :disabled="!changed.length"
            />
            Changed ({{ changed.length }})
          </label>
          <span class="le-count"
            >{{ shown.length }} title{{ shown.length === 1 ? "" : "s" }}</span
          >
        </div>
        <div v-if="tickedRows.length" class="le-set">
          <b>{{ tickedRows.length }} ticked</b>
          <span>Set</span>
          <select v-model="setKey" aria-label="What to set">
            <option v-for="c in settable" :key="c.key" :value="c.key">
              {{ c.label }}
            </option>
          </select>
          <span>to</span>
          <select
            v-if="setColumn.kind === 'status'"
            v-model="setText"
            aria-label="Status for the ticked titles"
          >
            <option value="">Choose...</option>
            <option v-for="s in statuses" :key="s.key" :value="s.key">
              {{ s.label }}
            </option>
          </select>
          <select
            v-else-if="setColumn.kind === 'favorite'"
            v-model="setText"
            aria-label="Favorite for the ticked titles"
          >
            <option value="yes">Yes</option>
            <option value="">No</option>
          </select>
          <input
            v-else
            v-model="setText"
            :type="setColumn.kind === 'date' ? 'date' : 'text'"
            :inputmode="setColumn.kind === 'score' ? 'decimal' : undefined"
            placeholder="Empty clears it"
            :aria-label="`${setColumn.label} for the ticked titles`"
            :aria-invalid="!!setProblem"
            @keydown.enter.prevent="setTicked"
          />
          <button
            type="button"
            class="le-btn"
            :disabled="
              !!busy ||
              !!setProblem ||
              (setColumn.kind === 'status' && !setText)
            "
            @click="setTicked"
          >
            Set {{ tickedRows.length }}
          </button>
          <button type="button" class="le-link" @click="ticks.clear">
            Clear ticks
          </button>
        </div>
      </header>

      <p v-if="loading" class="le-none">Loading your library…</p>
      <p v-else-if="loadError" class="le-none le-err">
        {{ loadError }}
        <button type="button" class="le-link" @click="start">Try again</button>
      </p>
      <p v-else-if="!rows.length" class="le-none">Your library is empty.</p>
      <div v-else ref="list" class="le-scroll" @scroll.passive="onScroll">
        <div class="le-cols" :style="{ gridTemplateColumns: grid }">
          <input
            type="checkbox"
            aria-label="Tick every title shown"
            :checked="ticks.allTicked.value"
            :disabled="!shown.length"
            @change="ticks.toggleAll"
          />
          <span></span>
          <span>Title</span>
          <span v-for="c in columns" :key="c.key">{{ c.label }}</span>
        </div>
        <p v-if="!shown.length" class="le-none">Nothing fits these filters.</p>
        <div
          v-for="(r, i) in shown.slice(0, limit)"
          :key="r.id"
          class="le-row"
          :class="{ changed: isChanged(r), bad: r.state === 'failed' }"
          :style="{ gridTemplateColumns: grid }"
        >
          <input
            type="checkbox"
            class="le-tick"
            :checked="ticks.has(r.id)"
            :aria-label="`Tick ${r.title}`"
            @click="ticks.toggle(r.id, ($event as MouseEvent).shiftKey)"
          />
          <div class="le-art">
            <img
              v-if="r.poster"
              :src="r.poster"
              alt=""
              loading="lazy"
              decoding="async"
            />
          </div>
          <div class="le-name">
            <b>{{ r.title }}</b>
            <small>
              {{ r.year ?? "Year unknown" }}
              <button
                v-if="isChanged(r) && !busy"
                type="button"
                class="le-link"
                @click="putBack(r)"
              >
                Undo
              </button>
            </small>
            <small v-if="problem(r)" class="le-err">{{ problem(r) }}</small>
            <small v-else-if="r.state === 'saving'">Saving…</small>
            <small v-else-if="r.state === 'failed'" class="le-err"
              >Not saved. {{ r.error }}</small
            >
          </div>
          <label v-for="c in columns" :key="c.key" class="le-cell">
            <span class="le-label">{{ c.label }}</span>
            <select
              v-if="c.kind === 'status'"
              v-model="r.values[c.key]"
              :disabled="!!busy"
              :aria-label="`Status of ${r.title}`"
            >
              <option v-for="s in statuses" :key="s.key" :value="s.key">
                {{ s.label }}
              </option>
            </select>
            <input
              v-else-if="c.kind === 'favorite'"
              v-model="r.values[c.key]"
              type="checkbox"
              true-value="yes"
              false-value=""
              :disabled="!!busy"
              :aria-label="`${r.title} is a favorite`"
            />
            <input
              v-else-if="c.kind === 'date'"
              :key="drawn"
              type="date"
              :value="r.values[c.key]"
              :disabled="!!busy"
              :aria-label="`${c.label} of ${r.title}`"
              :aria-invalid="!!r.half[c.key]"
              @input="onDate(r, c.key, $event)"
              @blur="onDate(r, c.key, $event)"
            />
            <span v-else class="le-number">
              <input
                v-model="r.values[c.key]"
                :data-cell="`${i}:${c.key}`"
                :inputmode="c.kind === 'score' ? 'decimal' : 'numeric'"
                :placeholder="c.kind === 'score' ? 'None' : undefined"
                autocomplete="off"
                :disabled="!!busy"
                :aria-label="`${c.label} of ${r.title}`"
                :aria-invalid="
                  !!problemWith(c, r.values[c.key], r.before[c.key])
                "
                @keydown.enter.prevent="down(i, c.key)"
              />
              <span v-if="c.kind === 'episodes'"
                >/ {{ r.episodeTotal ?? "?" }}</span
              >
            </span>
          </label>
        </div>
      </div>

      <footer class="le-foot">
        <span role="status">
          <template v-if="busy">{{ busy }}</template>
          <span v-else-if="failed" class="le-err"
            >{{ savedNote }} {{ failed }} could not be saved.</span
          >
          <span v-else-if="problems" class="le-err"
            >{{ problems }} title{{ problems === 1 ? " needs" : "s need" }} a
            look before you can save.</span
          >
          <template v-else-if="changed.length"
            >{{ changed.length }} title{{
              changed.length === 1 ? "" : "s"
            }}
            changed, not saved yet.</template
          >
          <template v-else>{{ savedNote }}</template>
        </span>
        <button
          v-if="changed.length"
          type="button"
          class="le-btn"
          :disabled="!!busy"
          @click="undoAll"
        >
          Undo changes
        </button>
        <button type="button" class="le-btn" :disabled="!!busy" @click="close">
          Close
        </button>
        <button
          type="button"
          class="le-btn go"
          :disabled="!!busy || !changed.length || !!problems"
          @click="saveAll"
        >
          {{
            changed.length
              ? `Save ${changed.length} title${changed.length === 1 ? "" : "s"}`
              : "Save"
          }}
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.le-overlay {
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
.le,
.le * {
  box-sizing: border-box;
}
.le {
  display: flex;
  flex-direction: column;
  width: min(1400px, 100%);
  height: min(960px, 100%);
  overflow: hidden;
  background: var(--ui-popover);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-dialog);
  box-shadow: 0 24px 64px
    color-mix(in srgb, var(--ui-scrim-base) 60%, transparent);
}
.le-head {
  flex: none;
  padding: 18px 22px 14px;
  border-bottom: 1px solid var(--ui-border-soft);
}
.le-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
h3 {
  margin: 0;
  color: var(--ui-heading);
  font-size: 1.15rem;
  font-weight: 800;
}
.le-x {
  width: 32px;
  height: 32px;
  border: none;
  background: none;
  color: var(--ui-dim);
  font-size: 0.95rem;
  cursor: pointer;
}
.le-tools,
.le-set {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  color: var(--ui-dim);
  font-size: 0.84rem;
}
.le-set {
  gap: 8px 10px;
  margin-top: 12px;
  padding: 8px 12px;
  border-radius: 9px;
  background: var(--ui-accent-soft);
  color: var(--ui-text);
}
.le-search {
  flex: 1 1 200px;
  max-width: 340px;
}
.le-check {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
}
.le-count {
  margin-left: auto;
}
.le select,
.le input:not([type="checkbox"]) {
  height: 36px;
  min-width: 0;
  padding: 0 10px;
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  background: var(--ui-surface-2);
  color: var(--ui-text);
  font: inherit;
  font-size: 0.88rem;
}
.le select:focus,
.le input:focus {
  outline: none;
  border-color: var(--ui-accent-line);
}
.le input[aria-invalid="true"] {
  border-color: var(--ui-danger);
}
.le input[type="checkbox"] {
  width: 17px;
  height: 17px;
  margin: 0;
  accent-color: var(--ui-accent);
}
.le input:disabled,
.le select:disabled {
  opacity: 0.6;
}
.le-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.le-cols,
.le-row {
  display: grid;
  align-items: center;
  gap: 12px;
  padding: 8px 22px;
}
.le-cols {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--ui-popover);
  border-bottom: 1px solid var(--ui-border-soft);
  color: var(--ui-dim);
  font-size: 0.76rem;
  font-weight: 700;
}
.le-row {
  border-bottom: 1px solid var(--ui-border-soft);
  box-shadow: inset 3px 0 0 transparent;
}
.le-row.changed {
  background: color-mix(in srgb, var(--ui-accent) 8%, transparent);
  box-shadow: inset 3px 0 0 var(--ui-accent);
}
.le-row.bad {
  box-shadow: inset 3px 0 0 var(--ui-danger);
}
.le-art {
  width: 44px;
  height: 66px;
  overflow: hidden;
  border-radius: 5px;
  background: var(--ui-surface-2);
}
.le-art img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.le-name b {
  display: block;
  color: var(--ui-heading);
  font-size: 1rem;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.le-name small {
  display: block;
  color: var(--ui-dim);
  font-size: 0.8rem;
}
.le-cell {
  min-width: 0;
}
.le-cell select,
.le-cell input:not([type="checkbox"]) {
  width: 100%;
}
.le-label {
  display: none;
}
.le-number {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--ui-dim);
  font-size: 0.84rem;
  white-space: nowrap;
}
.le .le-err {
  color: var(--ui-error);
}
.le-none {
  flex: 1;
  margin: 0;
  padding: 40px 20px;
  color: var(--ui-dim);
  text-align: center;
}
.le-link {
  padding: 2px 4px;
  border: none;
  background: none;
  color: var(--ui-accent);
  font: inherit;
  font-size: 0.8rem;
  cursor: pointer;
}
.le-foot {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 12px 22px;
  border-top: 1px solid var(--ui-border-soft);
  color: var(--ui-dim);
  font-size: 0.86rem;
}
.le-foot > span {
  flex: 1;
}
.le-btn {
  height: 36px;
  padding: 0 14px;
  border: 1px solid var(--ui-border-strong);
  border-radius: 8px;
  background: transparent;
  color: var(--ui-text-soft);
  font: inherit;
  font-size: 0.84rem;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
}
.le-btn.go {
  border-color: transparent;
  background: var(--ui-accent);
  color: var(--ui-on-accent);
}
.le-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
/* too narrow for a table: each title is a card, its boxes under the name */
@media (max-width: 1080px) {
  .le-cols {
    display: none;
  }
  .le-row {
    display: flex;
    flex-wrap: wrap;
  }
  .le-name {
    flex: 1 1 calc(100% - 100px);
  }
  .le-cell {
    flex: 1 1 145px;
  }
  .le-label {
    display: block;
    margin-bottom: 3px;
    color: var(--ui-dim);
    font-size: 0.74rem;
  }
}
@media (max-width: 760px) {
  .le-overlay {
    padding: 0;
  }
  .le {
    width: 100%;
    height: 100vh;
    height: 100dvh;
    border: none;
    border-radius: 0;
  }
  .le-head,
  .le-foot {
    padding: 12px 16px;
  }
  .le-row {
    padding: 12px 16px;
  }
  .le-search {
    flex-basis: 100%;
    max-width: none;
  }
  .le-foot > span {
    flex-basis: 100%;
  }
}
</style>
