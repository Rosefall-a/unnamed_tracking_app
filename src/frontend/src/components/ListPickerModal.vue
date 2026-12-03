<script setup lang="ts">
// Which list the selected titles go in: one you have, or a new one.
import { computed, onMounted, ref } from "vue";
import {
  createMediaList,
  fetchMediaLists,
  type MediaListSummary,
} from "../services/mediaExtras";

defineProps<{ count: number }>();
const emit = defineEmits<{
  close: [];
  picked: [list: { id: string; name: string }];
}>();

const query = ref("");
const saving = ref(false);
const error = ref<string | null>(null);
const loading = ref(true);
const lists = ref<MediaListSummary[]>([]);
// without them, a new list could take the name of one you have
const loaded = ref(false);

async function load() {
  loading.value = true;
  error.value = null;
  try {
    // smart lists fill themselves from a rule, so they are never an add target
    lists.value = (await fetchMediaLists()).filter(
      (l) => !l.isSmart && !l.isSystem,
    );
    loaded.value = true;
  } catch (e) {
    error.value = e instanceof Error ? e.message : "Could not load your lists.";
  } finally {
    loading.value = false;
  }
}
onMounted(load);

const typed = computed(() => query.value.trim().toLowerCase());
const shown = computed(() =>
  lists.value.filter((l) => l.name.toLowerCase().includes(typed.value)),
);
const exact = computed(
  () => lists.value.find((l) => l.name.toLowerCase() === typed.value) ?? null,
);
async function create() {
  if (!typed.value || saving.value || !loaded.value) return;
  saving.value = true;
  try {
    emit("picked", await createMediaList(query.value.trim()));
  } catch (e) {
    error.value = e instanceof Error ? e.message : "Could not create the list.";
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div
    class="picker-backdrop"
    @click.self="emit('close')"
    @keydown.esc="emit('close')"
  >
    <div class="picker-modal" role="dialog" aria-modal="true">
      <h3>Add {{ count }} title{{ count === 1 ? "" : "s" }} to a list</h3>
      <input
        v-model="query"
        type="text"
        class="picker-input"
        placeholder="Search or create a list…"
        aria-label="Search or create a list"
        autofocus
        @keyup.enter="exact ? emit('picked', exact) : create()"
      />

      <div v-if="error" class="picker-error">
        {{ error }}
        <button
          v-if="!loaded"
          type="button"
          class="secondary-button"
          @click="load"
        >
          Try again
        </button>
      </div>

      <div class="picker-list">
        <p v-if="loading" class="picker-empty">Loading…</p>
        <template v-else>
          <button
            v-if="typed && !exact && loaded"
            type="button"
            class="picker-item picker-create"
            :disabled="saving"
            @click="create"
          >
            + Create "{{ query.trim() }}"
          </button>
          <button
            v-for="l in shown"
            :key="l.id"
            type="button"
            class="picker-item"
            :disabled="saving"
            @click="emit('picked', l)"
          >
            {{ l.name }}
          </button>
          <p v-if="!shown.length && !typed && loaded" class="picker-empty">
            No lists yet: type a name to create one.
          </p>
        </template>
      </div>

      <div class="picker-actions">
        <button type="button" class="secondary-button" @click="emit('close')">
          Cancel
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.picker-backdrop {
  position: fixed;
  inset: 0;
  background: color-mix(in srgb, var(--ui-scrim-base) 65%, transparent);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 70;
}
.picker-modal {
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: 12px;
  padding: 22px;
  width: 100%;
  max-width: 380px;
  color: var(--ui-heading);
  font-family: system-ui, sans-serif;
  box-shadow: 0 24px 64px
    color-mix(in srgb, var(--ui-scrim-base) 60%, transparent);
}
.picker-modal h3 {
  margin: 0 0 14px;
  font-size: 1.05rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.picker-input {
  width: 100%;
  box-sizing: border-box;
  background: var(--ui-bg-2);
  border: 1px solid var(--ui-border-strong);
  border-radius: 8px;
  color: var(--ui-heading);
  padding: 10px 12px;
  font: inherit;
  font-size: 14px;
  margin-bottom: 12px;
}
.picker-input:focus {
  outline: none;
  border-color: var(--ui-accent);
}
.picker-error {
  color: var(--ui-error-text);
  font-size: 13px;
  margin-bottom: 10px;
}
.picker-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 260px;
  overflow-y: auto;
  margin-bottom: 16px;
}
.picker-item {
  background: none;
  border: none;
  color: var(--ui-text-soft);
  text-align: left;
  padding: 10px 12px;
  border-radius: 8px;
  cursor: pointer;
  font-size: 14px;
  transition: background 0.15s ease;
}
.picker-item:hover:not(:disabled) {
  background: color-mix(in srgb, var(--ui-wash-base) 8%, transparent);
}
.picker-item:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.picker-create {
  color: var(--ui-accent);
  font-weight: 600;
}
.picker-empty {
  color: var(--ui-faint-2);
  font-size: 13px;
  margin: 0;
  padding: 6px 12px;
}
.picker-actions {
  display: flex;
  justify-content: flex-end;
}
.secondary-button {
  background: color-mix(in srgb, var(--ui-wash-base) 8%, transparent);
  color: var(--ui-heading);
  border: none;
  border-radius: 8px;
  padding: 9px 18px;
  font-weight: 600;
  cursor: pointer;
}
</style>
