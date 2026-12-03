<script setup lang="ts">
// Edit all for games: the shared form, with a game's statuses and four scores.
import LibraryEditor from "./library/LibraryEditor.vue";
import { GAME_STATUSES } from "../utils/gameStatuses";
import { fetchGames, patchGame } from "../services/games";
import { readScore } from "../state/bulkAdd";
import type { GameStatus } from "../types/game";
import {
  numberText,
  type EditColumn,
  type EditRow,
  type EditValues,
} from "../utils/libraryEdit";

const emit = defineEmits<{ close: []; saved: [] }>();

const COLUMNS: EditColumn[] = [
  { key: "status", label: "Status", kind: "status" },
  { key: "ratingOverall", label: "Atmosphere", kind: "score" },
  { key: "ratingStory", label: "Story", kind: "score" },
  { key: "ratingGameplay", label: "Gameplay", kind: "score" },
  { key: "ratingSound", label: "Sound", kind: "score" },
  { key: "favorite", label: "Favorite", kind: "favorite" },
];
async function load(): Promise<EditRow[]> {
  return (await fetchGames()).map((g) => ({
    id: g.id,
    title: g.title,
    year: g.releaseDate ? g.releaseDate.slice(0, 4) : null,
    poster: g.coverImageUrl || null,
    values: {
      status: g.status,
      ratingOverall: numberText(g.ratingOverall),
      ratingStory: numberText(g.ratingStory),
      ratingGameplay: numberText(g.ratingGameplay),
      ratingSound: numberText(g.ratingSound),
      favorite: g.favorite ? "yes" : "",
    },
  }));
}
async function save(id: string, v: EditValues) {
  const score = (key: string) =>
    key in v ? { [key]: readScore(v[key]) ?? null } : {};
  await patchGame(id, {
    ...("status" in v && { status: v.status as GameStatus }),
    ...("favorite" in v && { favorite: v.favorite === "yes" }),
    ...score("ratingOverall"),
    ...score("ratingStory"),
    ...score("ratingGameplay"),
    ...score("ratingSound"),
  });
  emit("saved");
}
</script>

<template>
  <LibraryEditor
    noun="games"
    :columns="COLUMNS"
    :statuses="GAME_STATUSES"
    :load="load"
    :save="save"
    @close="emit('close')"
  />
</template>
