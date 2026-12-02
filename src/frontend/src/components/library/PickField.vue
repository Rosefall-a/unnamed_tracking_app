<script setup lang="ts">
// A box that finds one thing by name (a studio, a person, a series): type, pick.
import { onBeforeUnmount, ref, watch } from "vue";
import type { BrowseOption } from "../../services/browse";

const props = defineProps<{
  label: string;
  placeholder: string;
  find: (query: string) => Promise<BrowseOption[]>;
}>();
const picked = defineModel<BrowseOption | null>({ required: true });

const text = ref("");
const options = ref<BrowseOption[]>([]);
const open = ref(false);
const note = ref("");
const at = ref(-1);
let timer: ReturnType<typeof setTimeout> | null = null;
let request = 0;

watch(
  picked,
  (value) => {
    text.value = value?.name ?? "";
    open.value = false;
  },
  { immediate: true },
);
async function look() {
  const query = text.value.trim();
  const mine = ++request;
  if (query.length < 2) {
    open.value = false;
    return;
  }
  note.value = "Looking…";
  options.value = [];
  open.value = true;
  try {
    const found = await props.find(query);
    if (mine !== request) return;
    options.value = found;
    note.value = found.length ? "" : "Nothing found.";
  } catch (e) {
    if (mine !== request) return;
    note.value = e instanceof Error ? e.message : "Could not look that up.";
  }
  at.value = -1;
}
function onInput() {
  if (picked.value && text.value !== picked.value.name) picked.value = null;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void look(), 350);
}
function choose(option: BrowseOption) {
  request++;
  picked.value = option;
}
function clear() {
  request++;
  text.value = "";
  picked.value = null;
  open.value = false;
}
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape" && open.value) {
    e.stopPropagation();
    open.value = false;
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const step = e.key === "ArrowDown" ? 1 : -1;
    at.value = Math.max(0, Math.min(options.value.length - 1, at.value + step));
  } else if (e.key === "Enter" && open.value) {
    e.preventDefault();
    const option = options.value[at.value];
    if (option) choose(option);
  }
}
onBeforeUnmount(() => {
  if (timer) clearTimeout(timer);
});
</script>

<template>
  <label class="pf">
    <span>{{ label }}</span>
    <span class="pf-box">
      <input
        v-model="text"
        :placeholder="placeholder"
        autocomplete="off"
        role="combobox"
        :aria-expanded="open"
        @input="onInput"
        @keydown="onKey"
        @blur="open = false"
      />
      <button
        v-if="text"
        type="button"
        class="pf-x"
        :aria-label="`Clear ${label}`"
        @click.prevent="clear"
      >
        ✕
      </button>
      <ul v-if="open" class="pf-list" role="listbox">
        <li v-if="note" class="pf-note">{{ note }}</li>
        <li
          v-for="(o, i) in options"
          :key="o.id"
          role="option"
          :aria-selected="i === at"
          :class="{ on: i === at }"
          @mousedown.prevent="choose(o)"
        >
          {{ o.name }}
        </li>
      </ul>
    </span>
  </label>
</template>

<style scoped>
.pf-box {
  position: relative;
  display: block;
}
.pf-box input {
  width: 100%;
  padding-right: 30px !important;
}
.pf-x {
  position: absolute;
  top: 0;
  right: 0;
  width: 30px;
  height: 36px;
  border: none;
  background: none;
  color: var(--ui-dim);
  cursor: pointer;
}
.pf-list {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 5;
  min-width: 100%;
  width: max-content;
  max-width: min(320px, 80vw);
  max-height: 260px;
  margin: 0;
  padding: 5px;
  overflow-y: auto;
  list-style: none;
  background: var(--ui-popover);
  border: 1px solid var(--ui-border-strong);
  border-radius: 9px;
  box-shadow: 0 12px 32px
    color-mix(in srgb, var(--ui-scrim-base) 50%, transparent);
}
.pf-list li {
  padding: 8px 10px;
  border-radius: 6px;
  color: var(--ui-text);
  font-size: 0.84rem;
  font-weight: 500;
  cursor: pointer;
}
.pf-list li:hover,
.pf-list li.on {
  background: color-mix(in srgb, var(--ui-accent) 16%, transparent);
}
.pf-list li.pf-note {
  background: none;
  color: var(--ui-dim);
  cursor: default;
}
</style>
