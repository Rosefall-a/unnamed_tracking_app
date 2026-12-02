// Ticking several things in a list: one at a time, a run of them with Shift, or
// all of them. Something that can no longer be ticked drops out by itself.
import { computed, ref, type Ref } from "vue";

export function useTicks(allowed: Ref<string[]>) {
  const chosen = ref<Set<string>>(new Set());
  let last: string | null = null;

  const ticked = computed(() =>
    allowed.value.filter((key) => chosen.value.has(key)),
  );
  const allTicked = computed(
    () =>
      allowed.value.length > 0 && ticked.value.length === allowed.value.length,
  );

  function toggle(key: string, run = false) {
    const next = new Set(chosen.value);
    const from = last === null ? -1 : allowed.value.indexOf(last);
    const to = allowed.value.indexOf(key);
    if (run && from !== -1 && to !== -1) {
      const [a, b] = from < to ? [from, to] : [to, from];
      for (const k of allowed.value.slice(a, b + 1)) next.add(k);
    } else if (!next.delete(key)) next.add(key);
    last = key;
    chosen.value = next;
  }
  function toggleAll() {
    chosen.value = allTicked.value ? new Set() : new Set(allowed.value);
  }
  function clear() {
    chosen.value = new Set();
    last = null;
  }

  return {
    ticked,
    allTicked,
    has: (key: string) => chosen.value.has(key),
    toggle,
    toggleAll,
    clear,
  };
}
