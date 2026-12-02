<script setup lang="ts">
// Bulk add for games: the shared window, with how a game is searched and shown.
import BulkAddDialog from "./library/BulkAddDialog.vue";
import { preferences } from "../state/preferences";
import type { BulkResult } from "../state/bulkAdd";
import {
  searchGamesToAdd,
  steamIds,
  type GameResult,
} from "../utils/gameQuickCreate";
import {
  browseTitles,
  type BrowseFilters,
  type BrowsePage,
} from "../services/browse";
import type { OwnedTitle } from "../utils/ownedTitles";
import type { GameStatus } from "../types/game";

defineProps<{ owned: () => Promise<OwnedTitle[]>; paused?: boolean }>();
const emit = defineEmits<{ close: []; edit: [id: string] }>();

type GameBulkResult = GameResult & BulkResult;

const STATUSES: { key: GameStatus; label: string }[] = [
  { key: "backlog", label: "Backlog" },
  { key: "playing", label: "Playing" },
  { key: "on hold", label: "On hold" },
  { key: "beaten", label: "Beaten" },
  { key: "played", label: "Played" },
  { key: "dropped", label: "Dropped" },
  { key: "mastered", label: "Mastered" },
  { key: "wishlist", label: "Wishlist" },
];

async function search(query: string) {
  const { results, providerErrors } = await searchGamesToAdd(query);
  return {
    results: results.map((r): GameBulkResult => ({
      ...r,
      key: `${r.provider}:${r.providerId}`,
      ids: r.provider === "Steam" ? [`steam:${r.providerId}`] : steamIds(r),
    })),
    providerErrors,
  };
}
interface SteamTitle {
  provider_id: string;
  title: string;
  release_date: string | null;
  year: string | null;
  poster_url: string;
  header_url: string;
  tags: string[];
  url: string;
}
async function browse(
  filters: BrowseFilters,
  cursor: number,
): Promise<BrowsePage<GameBulkResult>> {
  const page = await browseTitles<SteamTitle>("game", filters, cursor);
  return {
    ...page,
    results: page.results.map((r) => ({
      title: r.title,
      poster: r.poster_url,
      fallbackPosters: [r.header_url],
      description: null,
      releaseYear: r.year,
      provider: "Steam",
      providerId: r.provider_id,
      releaseDate: r.release_date,
      developer: null,
      publisher: null,
      series: null,
      tags: r.tags,
      links: [{ label: "Steam", url: r.url }],
      key: `Steam:${r.provider_id}`,
      ids: [`steam:${r.provider_id}`],
    })),
  };
}
async function details(r: GameBulkResult): Promise<[string, string][]> {
  return (
    [
      ["Released", r.releaseDate],
      ["Developer", r.developer],
      ["Publisher", r.publisher],
      ["Series", r.series],
      ["Genres", r.tags.join(", ")],
      ["Found on", r.provider],
    ] as [string, string | null][]
  ).filter((d): d is [string, string] => !!d[1]);
}
</script>

<template>
  <BulkAddDialog
    kind="game"
    noun="games"
    :statuses="STATUSES"
    :default-status="preferences.add_status_game ?? 'backlog'"
    :search="search"
    :browse="browse"
    :details="details"
    :owned="owned"
    :paused="paused"
    @close="emit('close')"
    @edit="emit('edit', $event)"
  >
    <template #meta="{ result }">
      <span>{{ result.provider }}</span>
      <span v-if="result.developer">{{ result.developer }}</span>
    </template>
  </BulkAddDialog>
</template>
