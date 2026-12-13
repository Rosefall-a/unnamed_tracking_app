<script setup lang="ts">
// One button for the Started and Finished pair: for a title you started and
// finished today. A single date already has Today in the browser's own
// calendar, so this only covers the pair.
import { computed } from "vue";
import { toLocalDateInput } from "../utils/dates";

const start = defineModel<string | null | undefined>("start");
const end = defineModel<string | null | undefined>("end");

const today = () => toLocalDateInput(new Date());
const alreadyToday = computed(
  () => start.value === today() && end.value === today(),
);

function setBoth() {
  start.value = today();
  end.value = today();
}
</script>

<template>
  <button
    type="button"
    class="ui-btn ui-btn-ghost ui-btn-sm today-dates"
    :disabled="alreadyToday"
    @click="setBoth"
  >
    Started and finished today
  </button>
</template>

<style scoped>
.today-dates {
  grid-column: 1 / -1;
  justify-self: start;
}
</style>
