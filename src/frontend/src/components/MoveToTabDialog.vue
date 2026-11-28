<script setup lang="ts">
// Move games into one of your tabs (or a new one), or take them out of every
// tab: one game from its card menu, or every game picked with Select.
import { computed, nextTick, onMounted, ref, watch } from "vue";
import {
  addCustomTab,
  allTabs,
  holdingTabs,
  tabHolding,
  type CustomGameTab,
} from "../state/gameTabs";
import type { Game } from "../types/game";
import { moveGamesToTab } from "../utils/tabMove";

const props = defineProps<{ games: Game[] }>();
const emit = defineEmits<{
  close: [];
  // the games whose tab changed, how many are now where you asked, and where
  moved: [changed: Game[], count: number, tabName: string | null];
}>();

const what = computed(() =>
  props.games.length === 1
    ? `"${props.games[0].title}"`
    : `${props.games.length} games`,
);
// the tab every one of these games is in now, if they share one
const current = computed(() => {
  const ids = new Set(props.games.map((g) => tabHolding(g)?.id ?? ""));
  return ids.size === 1 ? [...ids][0] : null;
});
const anyInATab = computed(() => props.games.some((g) => !!tabHolding(g)));

// a tab's id, "new" for a tab made here, or "none" to take them out of tabs
const pick = ref<string>(
  holdingTabs.value.find((t) => t.id !== current.value)?.id ?? "new",
);
const newName = ref("");
// picking "New tab" puts you straight in its name box
const nameBox = ref<HTMLInputElement | null>(null);
function focusName() {
  if (pick.value === "new") void nextTick(() => nameBox.value?.focus());
}
watch(pick, focusName);
onMounted(focusName);
const saving = ref(false);
const error = ref<string | null>(null);

const LABEL: Record<string, string> = {
  playing: "Playing",
  beaten: "Beaten",
  mastered: "Mastered",
  played: "Played",
  "on hold": "On hold",
  dropped: "Dropped",
  backlog: "Backlog",
  wishlist: "Wishlist",
};
// a tab can leave some statuses out; games with those stay where they were
const leftOut = computed(() => {
  const tab = holdingTabs.value.find((t) => t.id === pick.value);
  const shows = tab?.statuses;
  if (!tab || !shows) return null;
  const out = props.games.filter((g) => !shows.includes(g.status));
  if (!out.length) return null;
  const names = [...new Set(out.map((g) => LABEL[g.status] ?? g.status))];
  const many = props.games.length > 1;
  const who = !many
    ? "it stays"
    : out.length === props.games.length
      ? "they stay"
      : `${out.length} of these ${out.length === 1 ? "stays" : "stay"}`;
  const whose = !many || out.length === 1 ? "its" : "their";
  const list = names.join(" and ");
  return `${tab.name} hides ${list} games, so ${who} in All until ${whose} status changes or you turn ${list} on for ${tab.name}.`;
});

function nameProblem(name: string): string | null {
  if (!name) return "Give the new tab a name.";
  const clash = allTabs.value.find(
    (t) => t.label.toLowerCase() === name.toLowerCase(),
  );
  return clash ? `There is already a "${clash.label}" tab.` : null;
}

async function move() {
  error.value = null;
  let tab: CustomGameTab | null = null;
  if (pick.value === "new") {
    const name = newName.value.trim();
    const problem = nameProblem(name);
    if (problem) {
      error.value = problem;
      return;
    }
    const fields = {
      name,
      holds: name,
      rules: [],
      match: "all" as const,
      hideElsewhere: true,
    };
    tab = { ...fields, id: addCustomTab(fields) };
    // a retry after a failed move goes to this tab, not a second new one
    pick.value = tab.id;
  } else if (pick.value !== "none") {
    tab = holdingTabs.value.find((t) => t.id === pick.value) ?? null;
  }
  saving.value = true;
  try {
    const { moved, failed } = await moveGamesToTab(props.games, tab);
    emit("moved", moved, props.games.length - failed, tab?.name ?? null);
    if (failed) {
      error.value = `${failed} of ${props.games.length} could not be moved. Try those again.`;
      return;
    }
    emit("close");
  } catch (e) {
    error.value = e instanceof Error ? e.message : "Could not move them.";
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="mt-backdrop" @click.self="emit('close')">
    <div
      class="mt-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Move to tab"
      @keydown.esc="emit('close')"
    >
      <h3>Move {{ what }} to a tab</h3>
      <p class="mt-lead">
        A game sits in one of your tabs at a time. Nothing else about it
        changes.
      </p>
      <div class="mt-options" role="radiogroup" aria-label="Tab">
        <label
          v-for="t in holdingTabs"
          :key="t.id"
          class="mt-option"
          :class="{ on: pick === t.id }"
        >
          <input v-model="pick" type="radio" name="tab" :value="t.id" />
          <span class="mt-name">{{ t.name }}</span>
          <small v-if="current === t.id" class="mt-here">In it now</small>
        </label>
        <label class="mt-option" :class="{ on: pick === 'new' }">
          <input v-model="pick" type="radio" name="tab" value="new" />
          <span class="mt-name">New tab</span>
        </label>
        <input
          v-if="pick === 'new'"
          ref="nameBox"
          v-model="newName"
          class="ui-field mt-new"
          maxlength="40"
          placeholder="Name it, e.g. Online, Test servers, Books"
          aria-label="New tab name"
          @keydown.enter.prevent="move"
        />
        <label
          v-if="anyInATab"
          class="mt-option"
          :class="{ on: pick === 'none' }"
        >
          <input v-model="pick" type="radio" name="tab" value="none" />
          <span class="mt-name">Out of my tabs</span>
          <small>Back to All, Library and the status tabs</small>
        </label>
      </div>
      <p v-if="leftOut" class="mt-note">{{ leftOut }}</p>
      <p v-if="error" class="ui-error-box">{{ error }}</p>
      <div class="mt-actions">
        <button
          type="button"
          class="ui-btn ui-btn-secondary"
          @click="emit('close')"
        >
          Cancel
        </button>
        <button
          type="button"
          class="ui-btn ui-btn-primary"
          :disabled="saving || (pick !== 'none' && pick === current)"
          @click="move"
        >
          {{ saving ? "Moving…" : "Move" }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mt-backdrop {
  position: fixed;
  inset: 0;
  z-index: 300;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: color-mix(in srgb, var(--ui-scrim-base) 60%, transparent);
}
.mt-modal {
  width: min(440px, 100%);
  max-height: calc(100vh - 32px);
  overflow-y: auto;
  box-sizing: border-box;
  background: var(--ui-popover);
  border: 1px solid var(--ui-border-strong);
  border-radius: 14px;
  padding: 20px;
  box-shadow: 0 24px 60px
    color-mix(in srgb, var(--ui-scrim-base) 55%, transparent);
}
h3 {
  margin: 0;
  font-size: 1.05rem;
  color: var(--ui-heading);
}
.mt-lead {
  margin: 6px 0 14px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--ui-dim);
}
.mt-options {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.mt-option {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 10px;
  padding: 10px 12px;
  border: 1px solid var(--ui-border);
  border-radius: 10px;
  cursor: pointer;
}
.mt-option:hover {
  border-color: var(--ui-border-strong);
}
.mt-option.on {
  border-color: var(--ui-accent-line);
  background: color-mix(in srgb, var(--ui-accent) 8%, transparent);
}
.mt-option input {
  margin: 0;
  accent-color: var(--ui-accent);
}
.mt-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--ui-heading);
}
.mt-option small {
  flex-basis: 100%;
  padding-left: 23px;
  font-size: 12px;
  color: var(--ui-dim-2);
}
.mt-option small.mt-here {
  flex-basis: auto;
  margin-left: auto;
  padding-left: 0;
  color: var(--ui-accent);
}
.mt-note {
  margin: 12px 0 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--ui-surface-2);
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--ui-dim);
}
.mt-new {
  width: 100%;
  box-sizing: border-box;
}
.mt-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}
</style>
