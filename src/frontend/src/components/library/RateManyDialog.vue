<script lang="ts">
export interface RateItem {
  id: string;
  title: string;
  year: string | null;
  poster: string | null;
  score: number | null;
}
</script>

<script setup lang="ts">
// Ratings for the selected titles: one box each, or one score put in every box.
// Nothing is saved until Save, and only the scores that changed are sent.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { activeDialog, useConfirm } from "../../state/dialog";
import { readScore } from "../../state/bulkAdd";

const props = defineProps<{
  items: RateItem[];
  save: (id: string, score: number | null) => Promise<void>;
}>();
const emit = defineEmits<{ close: []; done: [count: number] }>();

interface Row extends RateItem {
  text: string;
  state: "idle" | "saving" | "saved" | "failed";
  error: string;
}
const rows = ref<Row[]>(
  props.items.map((i) => ({
    ...i,
    text: i.score === null ? "" : String(i.score),
    state: "idle",
    error: "",
  })),
);
const touched = (r: Row) =>
  r.text !== (r.score === null ? "" : String(r.score));
const isBad = (r: Row) => touched(r) && readScore(r.text) === undefined;
const isChanged = (r: Row) => touched(r) && readScore(r.text) !== r.score;
const changed = computed(() => rows.value.filter(isChanged));
const bad = computed(() => rows.value.some(isBad));
const replaced = computed(
  () => changed.value.filter((r) => r.score !== null).length,
);
const unrated = computed(() => rows.value.filter((r) => r.score === null));
const failed = computed(
  () => rows.value.filter((r) => r.state === "failed").length,
);

const allText = ref("");
const allBad = computed(() => readScore(allText.value) === undefined);
function fill(list: Row[]) {
  for (const r of list) r.text = allText.value.trim();
}

const busy = ref(false);
async function saveAll() {
  if (busy.value || bad.value || !changed.value.length) return;
  busy.value = true;
  const queue = [...changed.value];
  const sent = queue.length;
  const work = async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      const score = readScore(r.text) ?? null;
      r.state = "saving";
      r.error = "";
      try {
        await props.save(r.id, score);
        r.score = score;
        r.state = "saved";
      } catch (e) {
        r.state = "failed";
        r.error = e instanceof Error ? e.message : "Could not save it.";
      }
    }
  };
  await Promise.all([work(), work()]);
  busy.value = false;
  if (!failed.value) emit("done", sent);
}

const confirm = useConfirm();
async function close() {
  if (busy.value) return;
  if (changed.value.length) {
    const n = changed.value.length;
    const ok = await confirm({
      title: "Close without saving?",
      message: `${n} changed rating${n === 1 ? " has" : "s have"} not been saved.`,
      confirmLabel: "Close without saving",
      danger: true,
    });
    if (!ok) return;
  }
  emit("close");
}

const list = ref<HTMLElement | null>(null);
// Enter goes down the list, so you can type one score after another
function nextBox(index: number) {
  const boxes = list.value?.querySelectorAll<HTMLInputElement>("input") ?? [];
  boxes[index + 1]?.focus();
  boxes[index + 1]?.select();
}

function onEscape(e: KeyboardEvent) {
  if (e.key !== "Escape" || activeDialog.value) return;
  e.stopPropagation();
  void close();
}
function onLeave(e: BeforeUnloadEvent) {
  if (busy.value || changed.value.length) e.preventDefault();
}
onMounted(() => {
  window.addEventListener("keydown", onEscape, true);
  window.addEventListener("beforeunload", onLeave);
  void nextTick(() => nextBox(-1));
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onEscape, true);
  window.removeEventListener("beforeunload", onLeave);
});
</script>

<template>
  <div class="rm-overlay" @mousedown.self="close">
    <div class="rm" role="dialog" aria-modal="true" aria-label="Set ratings">
      <header class="rm-head">
        <div class="rm-title">
          <h3>
            Rate {{ rows.length }} title{{ rows.length === 1 ? "" : "s" }}
          </h3>
          <button
            type="button"
            class="rm-x"
            aria-label="Close"
            :disabled="busy"
            @click="close"
          >
            ✕
          </button>
        </div>
        <div class="rm-all">
          <label>
            <span>Same score for all</span>
            <input
              v-model="allText"
              class="rm-num"
              inputmode="decimal"
              placeholder="0 to 10"
              :disabled="busy"
              :aria-invalid="allBad"
              @keydown.enter.prevent="allText.trim() && !allBad && fill(rows)"
            />
          </label>
          <button
            type="button"
            class="rm-btn"
            :disabled="busy || allBad || !allText.trim()"
            @click="fill(rows)"
          >
            Fill all {{ rows.length }}
          </button>
          <button
            v-if="unrated.length && unrated.length < rows.length"
            type="button"
            class="rm-btn"
            :disabled="busy || allBad || !allText.trim()"
            @click="fill(unrated)"
          >
            Fill {{ unrated.length }} without a score
          </button>
        </div>
      </header>

      <ul ref="list" class="rm-list">
        <li v-for="(r, i) in rows" :key="r.id" class="rm-row">
          <div
            class="rm-art"
            :style="
              r.poster
                ? { backgroundImage: `url(&quot;${r.poster}&quot;)` }
                : {}
            "
          ></div>
          <div class="rm-info">
            <b>{{ r.title }}</b>
            <span>{{ r.year ?? "Year unknown" }}</span>
            <span v-if="r.state === 'saving'">Saving…</span>
            <span v-else-if="r.state === 'failed'" class="rm-err"
              >Not saved. {{ r.error }}</span
            >
            <span v-else-if="isBad(r)" class="rm-err"
              >The score has to be a number from 0 to 10.</span
            >
            <span v-else-if="r.score !== null && isChanged(r)" class="rm-was">{{
              r.text.trim()
                ? `Was ${r.score}`
                : `Was ${r.score}, will be cleared`
            }}</span>
          </div>
          <input
            v-model="r.text"
            class="rm-num"
            inputmode="decimal"
            placeholder="None"
            :disabled="busy"
            :aria-label="`Score of ${r.title}, 0 to 10`"
            :aria-invalid="isBad(r)"
            @keydown.enter.prevent="nextBox(i)"
          />
        </li>
      </ul>

      <footer class="rm-foot">
        <span aria-live="polite">
          <em v-if="failed && !busy">{{ failed }} could not be saved.</em>
          <template v-else-if="replaced"
            >Changes {{ replaced }} score{{ replaced === 1 ? "" : "s" }} you
            already gave.</template
          >
        </span>
        <button type="button" class="rm-btn" :disabled="busy" @click="close">
          Cancel
        </button>
        <button
          type="button"
          class="rm-btn go"
          :disabled="busy || bad || !changed.length"
          @click="saveAll"
        >
          {{
            busy
              ? "Saving…"
              : changed.length
                ? `Save ${changed.length} rating${changed.length === 1 ? "" : "s"}`
                : "Save"
          }}
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.rm-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--ui-z-modal);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: color-mix(in srgb, var(--ui-scrim-base) 60%, transparent);
  color: var(--ui-text);
  font-family: system-ui, sans-serif;
}
.rm,
.rm * {
  box-sizing: border-box;
}
.rm {
  display: flex;
  flex-direction: column;
  width: min(680px, 100%);
  max-height: min(820px, 100%);
  overflow: hidden;
  background: var(--ui-popover);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-dialog);
  box-shadow: 0 24px 64px
    color-mix(in srgb, var(--ui-scrim-base) 60%, transparent);
}
.rm-head {
  flex: none;
  padding: 18px 24px;
  border-bottom: 1px solid var(--ui-border-soft);
}
.rm-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
h3 {
  margin: 0;
  color: var(--ui-heading);
  font-size: 1.35rem;
  font-weight: 800;
}
.rm-x {
  width: 36px;
  height: 36px;
  border: none;
  background: none;
  color: var(--ui-dim);
  font-size: 1.1rem;
  cursor: pointer;
}
.rm-all {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 10px;
}
.rm-all label {
  display: flex;
  flex-direction: column;
  gap: 5px;
  color: var(--ui-dim);
  font-size: 0.9rem;
  font-weight: 600;
}
.rm-num {
  width: 120px;
  height: 44px;
  padding: 0 12px;
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  background: var(--ui-surface-2);
  color: var(--ui-text);
  font: inherit;
  font-size: 1.1rem;
  font-weight: 700;
}
.rm-num:focus {
  outline: none;
  border-color: var(--ui-accent-line);
}
.rm-num[aria-invalid="true"] {
  border-color: var(--ui-danger);
}
.rm-list {
  flex: 1;
  min-height: 0;
  margin: 0;
  padding: 0 24px;
  overflow-y: auto;
  list-style: none;
}
.rm-row {
  display: grid;
  grid-template-columns: 60px minmax(0, 1fr) auto;
  align-items: center;
  gap: 16px;
  padding: 12px 0;
  border-bottom: 1px solid var(--ui-border-soft);
}
.rm-art {
  width: 60px;
  height: 90px;
  border-radius: 6px;
  background: var(--ui-surface-2) center / cover no-repeat;
}
.rm-info b {
  display: block;
  color: var(--ui-heading);
  font-size: 1.15rem;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.rm-info span {
  display: block;
  margin-top: 2px;
  color: var(--ui-dim);
  font-size: 0.92rem;
}
.rm-info .rm-was {
  color: var(--ui-accent);
}
.rm-info .rm-err,
.rm-foot em {
  color: var(--ui-error);
  font-style: normal;
}
.rm-foot {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
  padding: 14px 24px;
  border-top: 1px solid var(--ui-border-soft);
  color: var(--ui-dim);
  font-size: 0.92rem;
}
.rm-foot > span {
  flex: 1;
}
.rm-btn {
  height: 44px;
  padding: 0 16px;
  border: 1px solid var(--ui-border-strong);
  border-radius: 8px;
  background: transparent;
  color: var(--ui-text-soft);
  font: inherit;
  font-size: 0.95rem;
  font-weight: 700;
  cursor: pointer;
}
.rm-btn.go {
  border-color: transparent;
  background: var(--ui-accent);
  color: var(--ui-on-accent);
}
.rm-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
@media (max-width: 760px) {
  .rm-overlay {
    padding: 0;
  }
  .rm {
    height: 100dvh;
    border: none;
    border-radius: 0;
  }
  .rm-head,
  .rm-foot {
    padding: 12px 16px;
  }
  .rm-list {
    padding: 0 16px;
  }
  .rm-row {
    gap: 12px;
  }
  .rm-row .rm-num {
    width: 96px;
  }
}
</style>
