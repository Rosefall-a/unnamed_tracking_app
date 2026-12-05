<script setup lang="ts">
// The Add button with a small arrow: the button adds one title as always, the
// arrow holds Bulk add and Edit all, so the page needs no more buttons for them.
import { onBeforeUnmount, onMounted, ref } from "vue";

defineProps<{ label: string; disabled?: boolean; pending?: number }>();
const emit = defineEmits<{ add: []; bulk: []; edit: [] }>();

const open = ref(false);
const root = ref<HTMLElement | null>(null);
function onDocumentClick(e: MouseEvent) {
  if (!root.value?.contains(e.target as Node)) open.value = false;
}
onMounted(() => document.addEventListener("click", onDocumentClick));
onBeforeUnmount(() => document.removeEventListener("click", onDocumentClick));
function pickBulk() {
  open.value = false;
  emit("bulk");
}
function pickEdit() {
  open.value = false;
  emit("edit");
}
</script>

<template>
  <div ref="root" class="add-split" @keydown.esc.stop="open = false">
    <button
      type="button"
      class="main"
      :disabled="disabled"
      @click="emit('add')"
    >
      {{ label }}
    </button>
    <button
      type="button"
      class="arrow"
      :disabled="disabled"
      aria-label="More ways to add"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click="open = !open"
    >
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <path
          d="M6 9l6 6 6-6"
          fill="none"
          stroke="currentColor"
          stroke-width="2.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </button>
    <div v-if="open" class="menu" role="menu">
      <button type="button" role="menuitem" @click="pickBulk">
        <b>Bulk add</b>
        <small>{{
          pending ? `Saving ${pending} now` : "Add many titles quickly"
        }}</small>
      </button>
      <button type="button" role="menuitem" @click="pickEdit">
        <b>Edit all</b>
        <small>Your whole library in one form</small>
      </button>
    </div>
  </div>
</template>

<style scoped>
.add-split {
  position: relative;
  display: inline-flex;
  flex: none;
}
.main,
.arrow {
  height: 38px;
  border: none;
  background: var(--ui-accent);
  color: var(--ui-on-accent);
  font-family: inherit;
  font-size: 0.85rem;
  font-weight: 700;
  cursor: pointer;
}
.main {
  padding: 0 16px 0 18px;
  border-radius: 8px 0 0 8px;
  white-space: nowrap;
}
.arrow {
  display: grid;
  place-items: center;
  width: 32px;
  padding: 0;
  border-left: 1px solid
    color-mix(in srgb, var(--ui-on-accent) 22%, transparent);
  border-radius: 0 8px 8px 0;
}
.main:hover:not(:disabled),
.arrow:hover:not(:disabled) {
  filter: brightness(1.08);
}
.main:disabled,
.arrow:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 40;
  min-width: 190px;
  padding: 6px;
  background: var(--ui-popover);
  border: 1px solid var(--ui-border-strong);
  border-radius: 10px;
  box-shadow: 0 12px 32px
    color-mix(in srgb, var(--ui-scrim-base) 50%, transparent);
}
.menu button {
  display: block;
  width: 100%;
  padding: 8px 10px;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--ui-heading);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.menu button:hover {
  background: color-mix(in srgb, var(--ui-wash-base) 8%, transparent);
}
.menu small {
  display: block;
  margin-top: 2px;
  color: var(--ui-dim-2);
  font-size: 12px;
}
</style>
