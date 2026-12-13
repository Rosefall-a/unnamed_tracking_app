<script setup lang="ts">
import { getUi, removeUi, setUi, uiStateReady } from "../state/uiState";
import { gamesOpeningTab, lastGameTab } from "../state/sidebarPrefs";
import "../styles/shared/sortHead.css";
import { sizedAssetUrl } from "../utils/gameImages";
import HeartIcon from "../components/HeartIcon.vue";
import { ref, computed, onMounted, onUnmounted, watch } from "vue";
import { useTabScroll } from "../utils/tabScroll";
import { useTabTouchDrag } from "../utils/tabTouchDrag";
import { useRoute, useRouter } from "vue-router";
import { useWindowVirtualizer } from "@tanstack/vue-virtual";
import { rememberedRowHeight, rememberRowHeight } from "../utils/gridRowMemory";
import GameCard from "../components/GameCard.vue";
import CheckIcon from "../components/CheckIcon.vue";
import GameFormModal from "../components/GameFormModal.vue";
import GameQuickAdd from "../components/GameQuickAdd.vue";
import GameEditAll from "../components/GameEditAll.vue";
import GameBulkAdd from "../components/GameBulkAdd.vue";
import AddButton from "../components/AddButton.vue";
import { pendingCount, registerBulkAdd } from "../state/bulkAdd";
import {
  createGameFromResult,
  saveListedCover,
  steamIds,
  type GameResult,
} from "../utils/gameQuickCreate";
import type { OwnedTitle } from "../utils/ownedTitles";
import GameQuickEdit from "../components/GameQuickEdit.vue";
import BulkEditModal from "../components/BulkEditModal.vue";
import RandomGamePicker from "../components/RandomGamePicker.vue";
import { activePriority, priorityLabel } from "../utils/priority";
import { formatDisplayDate } from "../utils/dates";
import { chosenHours } from "../utils/timeToBeat";
import FilterCombobox from "../components/FilterCombobox.vue";
import {
  fetchGames,
  peekAllGames,
  deleteGame,
  setFavorite,
  fetchAchievementsSummary,
  applyAchievementSummary,
  refreshGameMetadata,
  setGameCollections,
  patchGame,
  fetchGame,
} from "../services/games";
import { bulkDeleteGames } from "../services/gameBulk";
import {
  addFeedItem,
  completeTask,
  errorTask,
  updateTask,
} from "../state/taskProgress";
import { setLibraryNavOrder } from "../state/libraryNav";
import { isCommandPaletteOpen } from "../state/commandPalette";
import CollectionPickerModal from "../components/CollectionPickerModal.vue";
import MoveToTabDialog from "../components/MoveToTabDialog.vue";
import GameTabsDialog from "../components/GameTabsDialog.vue";
import {
  allTabStatuses,
  claimedByTab,
  customTabs,
  matchesCustomTab,
  placeTab,
  shownTabs,
} from "../state/gameTabs";
import { preferences } from "../state/preferences";
import GameTopBar from "../components/GameTopBar.vue";
import SegmentedTabs from "../components/SegmentedTabs.vue";
import type { SegmentOption } from "../components/SegmentedTabs.vue";
import { computeScore } from "../utils/scoring";
import { rankLibraryGames } from "../state/gameRanks";
import DOMPurify from "dompurify";
import { withLocalPictures } from "../utils/localPictures";
import {
  normalizePlatformFamily,
  PLATFORM_OPTIONS,
  RETRO_PLATFORM_OPTIONS,
} from "../utils/platforms";
import { genreOptionsFor, hasGenre } from "../utils/genres";
import type { Game, GameStatus } from "../types/game";
import { useConfirm, usePrompt } from "../state/dialog";

const prompt = usePrompt();

type ViewMode = "cards" | "list" | "detail";
const SORT_KEYS = [
  "name",
  "name_desc",
  "recent",
  "rating",
  "playtime",
  "last_played",
  "neglected",
  "priority",
  "release",
  "length",
  "closest_100",
  "fewest_left",
] as const;
type SortBy = (typeof SORT_KEYS)[number];
type AchievementsFilter =
  "all" | "has" | "none" | "in_progress" | "not_started" | "perfect";
// "library" is the statuses chosen in Settings › Library (by default every game
// you have, so everything but the wishlist)
// a tab you made is "custom:<id>"; see state/gameTabs.ts
type StatusTab = GameStatus | "all" | "library" | `custom:${string}`;
type MissingFilter = "none" | "playtime" | "rating" | "tags" | "description";
type CardDensity = "compact" | "cozy" | "large";

const ACHIEVEMENT_FILTER_LABELS: Record<AchievementsFilter, string> = {
  all: "Any achievements",
  has: "Has achievements",
  none: "No achievements",
  in_progress: "Achievements in progress",
  not_started: "No achievements unlocked yet",
  perfect: "Every achievement unlocked",
};

function achievementState(
  g: Game,
): "none" | "not_started" | "in_progress" | "perfect" {
  const unlocked = g.achievementUnlocked ?? 0;
  if (!g.achievementTotal) return "none";
  if (unlocked >= g.achievementTotal) return "perfect";
  return unlocked ? "in_progress" : "not_started";
}

// the share unlocked, for games with achievements still to get
function openShare(g: Game): number | null {
  const state = achievementState(g);
  if (state === "none" || state === "perfect") return null;
  return (g.achievementUnlocked ?? 0) / g.achievementTotal;
}

function openLeft(g: Game): number | null {
  if (openShare(g) === null) return null;
  return g.achievementTotal - (g.achievementUnlocked ?? 0);
}

const router = useRouter();
const route = useRoute();

const games = ref<Game[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);

const showFormModal = ref(false);
const showQuickAdd = ref(false);
// the light edit: status, platform, rating and artwork, with a way on to the full form
const quickEditGame = ref<Game | null>(null);
const editingGame = ref<Game | null>(null);

const deletingGame = ref<Game | null>(null);
const deleting = ref(false);
const deleteError = ref<string | null>(null);

const storedView = getUi<unknown>("gameLibraryViewMode", null);
// "shelves" used to be the by-source layout, since removed; "cards" is the
// grid, which is now what's labelled Shelves
const viewMode = ref<ViewMode>(
  storedView === "list" || storedView === "detail" ? storedView : "cards",
);
const selectedGame = ref<Game | null>(null);
// keyboard focus within the Cards grid (arrow keys + Enter), separate from
// selectedGame, which is only for the "List + preview" split view
const gridFocusIndex = ref<number | null>(null);

// bulk-edit selection, separate from `selectedGame` (the detail-view
// preview pick), this tracks a multi-game checkbox selection for the
// bulk-edit toolbar/modal
const selectMode = ref(false);
const selectedIds = ref<Set<string>>(new Set());
const showBulkEditModal = ref(false);
const showEditAll = ref(false);
const showRandomPicker = ref(false);

// one-time nudge toward bulk edit, gone for good the first time it's
// dismissed or the feature is actually used, not re-shown once discovered
const BULK_EDIT_HINT_KEY = "seenBulkEditHint";
const showBulkEditHint = ref(
  String(getUi<unknown>(BULK_EDIT_HINT_KEY, false)) !== "true",
);
function dismissBulkEditHint() {
  showBulkEditHint.value = false;
  setUi(BULK_EDIT_HINT_KEY, true);
}

function toggleSelectMode() {
  selectMode.value = !selectMode.value;
  if (!selectMode.value) selectedIds.value = new Set();
  // otherwise "Updated N games." from a previous bulk edit keeps showing
  // through an unrelated later selection
  bulkEditResultCount.value = null;
}

// shift-click extends from whichever card was last clicked, so selecting a
// long run doesn't mean toggling every card individually
let lastToggledId: string | null = null;
// a status or favorite changed from a card: the library's own copy follows, so the
// filters, counts and preview agree with what the card shows
function onCardChanged(
  id: string,
  fields: { status?: GameStatus; favorite?: boolean },
) {
  const game = games.value.find((g) => g.id === id);
  if (game) Object.assign(game, fields);
}

// ---- moving games into one of your tabs, from a card or every selected one ----
const moving = ref<{
  games: Game[];
  bulk: boolean;
} | null>(null);
function moveSelected() {
  if (!selectedIds.value.size) return;
  moving.value = {
    games: games.value.filter((g) => selectedIds.value.has(g.id)),
    bulk: true,
  };
}
function moveOne(game: Game) {
  moving.value = { games: [game], bulk: false };
}
// what the last move did, with what each game had before so it can be undone
const moveNotice = ref<{
  text: string;
  before: { id: string; collections: string[] }[];
  error?: string;
} | null>(null);
let moveNoticeTimer: ReturnType<typeof setTimeout> | null = null;
function showMoveNotice(next: typeof moveNotice.value) {
  if (moveNoticeTimer) clearTimeout(moveNoticeTimer);
  moveNotice.value = next;
  moveNoticeTimer = setTimeout(() => (moveNotice.value = null), 8000);
}
function onMoved(changed: Game[], count: number, tabName: string | null) {
  const before: { id: string; collections: string[] }[] = [];
  for (const u of changed) {
    const g = games.value.find((x) => x.id === u.id);
    if (!g) continue;
    before.push({ id: g.id, collections: [...g.collections] });
    g.collections = u.collections;
  }
  const what = count === 1 ? "1 game" : `${count} games`;
  showMoveNotice({
    text: tabName
      ? `Moved ${what} to ${tabName}.`
      : `Took ${what} out of your tabs.`,
    before,
  });
  if (moving.value?.bulk) {
    bulkEditResultCount.value = null;
    selectMode.value = false;
    selectedIds.value = new Set();
  }
}
async function undoMove() {
  const notice = moveNotice.value;
  if (!notice) return;
  if (moveNoticeTimer) clearTimeout(moveNoticeTimer);
  let failed = 0;
  for (const { id, collections } of notice.before) {
    try {
      const back = await setGameCollections(id, collections);
      const g = games.value.find((x) => x.id === id);
      if (g) g.collections = back.collections;
    } catch {
      failed++;
    }
  }
  if (failed)
    moveNotice.value = {
      text: notice.text,
      before: [],
      error: `${failed} of ${notice.before.length} could not be put back. Move them by hand.`,
    };
  else
    showMoveNotice({
      text:
        notice.before.length === 1
          ? "Put it back where it was."
          : "Put them back where they were.",
      before: [],
    });
}

function toggleSelect(game: Game, shiftKey = false) {
  const next = new Set(selectedIds.value);
  if (shiftKey && lastToggledId) {
    const ids = filteredGames.value.map((g) => g.id);
    const from = ids.indexOf(lastToggledId);
    const to = ids.indexOf(game.id);
    if (from !== -1 && to !== -1) {
      const [start, end] = from < to ? [from, to] : [to, from];
      for (const id of ids.slice(start, end + 1)) next.add(id);
      selectedIds.value = next;
      lastToggledId = game.id;
      return;
    }
  }
  if (next.has(game.id)) next.delete(game.id);
  else next.add(game.id);
  selectedIds.value = next;
  lastToggledId = game.id;
}

function clearSelection() {
  selectedIds.value = new Set();
}

async function onBulkEditSaved(count: number) {
  showBulkEditModal.value = false;
  selectMode.value = false;
  selectedIds.value = new Set();
  bulkEditResultVerb.value = "Updated";
  bulkEditResultCount.value = count;
  await loadGames();
}
const bulkEditResultCount = ref<number | null>(null);
const bulkEditResultVerb = ref<"Updated" | "Removed">("Updated");

const confirm = useConfirm();
const bulkRemoving = ref(false);
const bulkRemoveError = ref<string | null>(null);
async function bulkRemove() {
  const ids = [...selectedIds.value];
  const plural = ids.length === 1 ? "game" : "games";
  const ok = await confirm({
    title: "Remove from library",
    message: `Remove ${ids.length} ${plural} from your library? They go to the trash and can be restored from Settings for 7 days.`,
    confirmLabel: "Remove",
    danger: true,
  });
  if (!ok) return;
  bulkRemoving.value = true;
  bulkRemoveError.value = null;
  try {
    const count = await bulkDeleteGames(ids);
    selectMode.value = false;
    selectedIds.value = new Set();
    if (selectedGame.value && ids.includes(selectedGame.value.id))
      selectedGame.value = null;
    bulkEditResultVerb.value = "Removed";
    bulkEditResultCount.value = count;
    await loadGames();
  } catch (err) {
    bulkRemoveError.value =
      err instanceof Error ? err.message : "Could not remove the games.";
  } finally {
    bulkRemoving.value = false;
  }
}

// bulk-add selected games to a collection, a keyboard/click alternative to
// dragging cards onto a collection, which this codebase has no drag-and-drop
// library to build (see the arrow-based reorder in CollectionDetail.vue for
// the same tradeoff elsewhere)
// opens the same picker one game's button does, so your collections are listed
const bulkAddingToCollection = ref(false);
const bulkPickerGames = ref<Game[] | null>(null);
function bulkAddToCollection() {
  if (!selectedIds.value.size) return;
  bulkPickerGames.value = games.value.filter((g) =>
    selectedIds.value.has(g.id),
  );
}
async function onBulkCollectionAdded() {
  bulkAddingToCollection.value = true;
  try {
    bulkEditResultCount.value = selectedIds.value.size;
    selectMode.value = false;
    selectedIds.value = new Set();
    await loadGames();
  } finally {
    bulkAddingToCollection.value = false;
  }
}

// Steam's "About This Game" section is rich HTML (headers, screenshots,
// gifs), sanitize it instead of dumping the raw tags as text
const selectedGameDescriptionHtml = computed(() => {
  if (!selectedGame.value?.description) return "";
  return withLocalPictures(
    DOMPurify.sanitize(selectedGame.value.description),
    selectedGame.value.id,
  );
});

// Only the sort order is remembered between visits. Filters start fresh every
// time: refreshing, or going to another page and coming back, gives the plain
// library again instead of whatever was left on.
const FILTERS_KEY = "gameLibraryFilters";
interface PersistedFilters {
  searchQuery: string;
  statusFilter: StatusTab;
  platformFilter: string;
  genreFilter: string;
  sortBy: SortBy;
  showAdvancedFilters: boolean;
  franchiseFilter: string;
  collectionFilter: string;
  companyFilter: string;
  ageRatingFilter: string;
  regionFilter: string;
  languageFilter: string;
  metadataProviderFilter: string;
  favoritesOnly: boolean;
  achievementsFilter: AchievementsFilter;
  retroAchievementsOnly: boolean;
  missingFilter: MissingFilter;
  tagsFilter: string[];
  // games to leave out, the opposite of the filters above
  hideStatuses: GameStatus[];
  hideTags: string[];
  hidePlatforms: string[];
}
function loadPersistedFilters(): Partial<PersistedFilters> {
  const saved = getUi<unknown>(FILTERS_KEY, {});
  return saved && typeof saved === "object"
    ? (saved as Partial<PersistedFilters>)
    : {};
}
const persisted = loadPersistedFilters();

const searchQuery = ref("");
const statusFilter = ref<StatusTab>("all");
const platformFilter = ref<string>("all");
const genreFilter = ref<string>("all");
const sortBy = ref<SortBy>(
  persisted.sortBy ??
    getUi<SortBy | null>("gameLibraryDefaultSort", null) ??
    "name",
);

const showAdvancedFilters = ref(false);
const franchiseFilter = ref<string>("all");
const collectionFilter = ref<string>("all");
const companyFilter = ref<string>("all");
const ageRatingFilter = ref<string>("all");
const regionFilter = ref<string>("all");
const languageFilter = ref<string>("all");
const metadataProviderFilter = ref<string>("all");
const favoritesOnly = ref(false);
const achievementsFilter = ref<AchievementsFilter>("all");
const retroAchievementsOnly = ref(false);
const missingFilter = ref<MissingFilter>("none");
// multi-select, OR'd together, layered on top of the single-pick Genre
// combobox above rather than replacing it, so the common "just one genre"
// case stays a quick single click
const tagsFilter = ref<string[]>([]);
// "not these": a game with any of them is left out
const hideStatuses = ref<GameStatus[]>([]);
const hideTags = ref<string[]>([]);
const hidePlatforms = ref<string[]>([]);
function toggleHiddenStatus(s: GameStatus) {
  toggleIn(hideStatuses, s);
}
function toggleHiddenTag(tag: string) {
  toggleIn(hideTags, tag);
}
function toggleHiddenPlatform(p: string) {
  toggleIn(hidePlatforms, p);
}
function toggleIn<T>(list: { value: T[] }, item: T) {
  list.value = list.value.includes(item)
    ? list.value.filter((x) => x !== item)
    : [...list.value, item];
}
function toggleTagFilter(tag: string) {
  // a genre set from a link (or the Genre box) shows as selected here too, and
  // clicking it takes it off
  if (genreFilter.value === tag) {
    genreFilter.value = "all";
    tagsFilter.value = tagsFilter.value.filter((t) => t !== tag);
    return;
  }
  tagsFilter.value = tagsFilter.value.includes(tag)
    ? tagsFilter.value.filter((t) => t !== tag)
    : [...tagsFilter.value, tag];
}

watch(sortBy, (value) => {
  setUi(FILTERS_KEY, { sortBy: value });
});

// recent searches, shown when the search box gets focus while empty, so
// getting back to a search you ran a minute ago doesn't mean retyping it
const RECENT_SEARCHES_KEY = "gameLibraryRecentSearches";
const MAX_RECENT_SEARCHES = 6;
function loadRecentSearches(): string[] {
  const saved = getUi<unknown>(RECENT_SEARCHES_KEY, []);
  return Array.isArray(saved) ? (saved as string[]) : [];
}
const recentSearches = ref<string[]>(loadRecentSearches());
const showRecentSearches = ref(false);
function commitSearchToRecent() {
  const q = searchQuery.value.trim();
  if (!q) return;
  const next = [
    q,
    ...recentSearches.value.filter((s) => s.toLowerCase() !== q.toLowerCase()),
  ].slice(0, MAX_RECENT_SEARCHES);
  recentSearches.value = next;
  setUi(RECENT_SEARCHES_KEY, next);
}
function pickRecentSearch(q: string) {
  searchQuery.value = q;
  showRecentSearches.value = false;
}
function removeRecentSearch(q: string) {
  recentSearches.value = recentSearches.value.filter((s) => s !== q);
  setUi(RECENT_SEARCHES_KEY, recentSearches.value);
}

const advancedFilterCount = computed(() => {
  let count = 0;
  if (franchiseFilter.value !== "all") count++;
  if (collectionFilter.value !== "all") count++;
  if (companyFilter.value !== "all") count++;
  if (ageRatingFilter.value !== "all") count++;
  if (regionFilter.value !== "all") count++;
  if (languageFilter.value !== "all") count++;
  if (metadataProviderFilter.value !== "all") count++;
  if (favoritesOnly.value) count++;
  if (achievementsFilter.value !== "all") count++;
  if (retroAchievementsOnly.value) count++;
  if (missingFilter.value !== "none") count++;
  if (tagsFilter.value.length) count++;
  if (hideStatuses.value.length) count++;
  if (hideTags.value.length) count++;
  if (hidePlatforms.value.length) count++;
  return count;
});

// every filter that narrows the list except the status tabs, which have
// their own row; platform and genre live in the Filters panel too
const filterCount = computed(
  () =>
    advancedFilterCount.value +
    (platformFilter.value !== "all" ? 1 : 0) +
    (genreFilter.value !== "all" ? 1 : 0),
);

function clearAdvancedFilters() {
  franchiseFilter.value = "all";
  collectionFilter.value = "all";
  companyFilter.value = "all";
  ageRatingFilter.value = "all";
  regionFilter.value = "all";
  languageFilter.value = "all";
  metadataProviderFilter.value = "all";
  favoritesOnly.value = false;
  achievementsFilter.value = "all";
  retroAchievementsOnly.value = false;
  missingFilter.value = "none";
  tagsFilter.value = [];
  hideStatuses.value = [];
  hideTags.value = [];
  hidePlatforms.value = [];
}

function clearAllFilters() {
  searchQuery.value = "";
  statusFilter.value = "all";
  platformFilter.value = "all";
  genreFilter.value = "all";
  clearAdvancedFilters();
}

// saved filter presets, a named snapshot of the filter *values*, not a
// snapshot of which games matched, so reapplying one always re-runs against
// whatever the library looks like right now (the same "Smart Collection"
// effect, with no separate live-updating machinery needed)
interface FilterPreset {
  name: string;
  filters: Omit<PersistedFilters, "searchQuery" | "showAdvancedFilters">;
}
const PRESETS_KEY = "gameLibraryFilterPresets";
function loadPresets(): FilterPreset[] {
  const saved = getUi<unknown>(PRESETS_KEY, []);
  return Array.isArray(saved) ? (saved as FilterPreset[]) : [];
}
const filterPresets = ref<FilterPreset[]>(loadPresets());
const showPresetsMenu = ref(false);
function currentFilterValues(): FilterPreset["filters"] {
  return {
    statusFilter: statusFilter.value,
    platformFilter: platformFilter.value,
    genreFilter: genreFilter.value,
    sortBy: sortBy.value,
    franchiseFilter: franchiseFilter.value,
    collectionFilter: collectionFilter.value,
    companyFilter: companyFilter.value,
    ageRatingFilter: ageRatingFilter.value,
    regionFilter: regionFilter.value,
    languageFilter: languageFilter.value,
    metadataProviderFilter: metadataProviderFilter.value,
    favoritesOnly: favoritesOnly.value,
    achievementsFilter: achievementsFilter.value,
    retroAchievementsOnly: retroAchievementsOnly.value,
    missingFilter: missingFilter.value,
    tagsFilter: [...tagsFilter.value],
    hideStatuses: [...hideStatuses.value],
    hideTags: [...hideTags.value],
    hidePlatforms: [...hidePlatforms.value],
  };
}
async function saveCurrentAsPreset() {
  const name = await prompt({
    title: "Save filters",
    message: "Name this filter combo.",
    confirmLabel: "Save",
  });
  if (!name || !name.trim()) return;
  const trimmed = name.trim();
  const next = [
    ...filterPresets.value.filter((p) => p.name !== trimmed),
    { name: trimmed, filters: currentFilterValues() },
  ];
  filterPresets.value = next;
  setUi(PRESETS_KEY, next);
  showPresetsMenu.value = false;
}
function applyPreset(preset: FilterPreset) {
  statusFilter.value = preset.filters.statusFilter;
  platformFilter.value = preset.filters.platformFilter;
  genreFilter.value = preset.filters.genreFilter;
  sortBy.value = preset.filters.sortBy;
  franchiseFilter.value = preset.filters.franchiseFilter;
  collectionFilter.value = preset.filters.collectionFilter;
  companyFilter.value = preset.filters.companyFilter;
  ageRatingFilter.value = preset.filters.ageRatingFilter;
  regionFilter.value = preset.filters.regionFilter;
  languageFilter.value = preset.filters.languageFilter;
  metadataProviderFilter.value = preset.filters.metadataProviderFilter;
  favoritesOnly.value = preset.filters.favoritesOnly;
  achievementsFilter.value = preset.filters.achievementsFilter;
  retroAchievementsOnly.value = preset.filters.retroAchievementsOnly;
  missingFilter.value = preset.filters.missingFilter;
  tagsFilter.value = [...(preset.filters.tagsFilter ?? [])];
  hideStatuses.value = [...(preset.filters.hideStatuses ?? [])];
  hideTags.value = [...(preset.filters.hideTags ?? [])];
  hidePlatforms.value = [...(preset.filters.hidePlatforms ?? [])];
  showAdvancedFilters.value = true;
  showPresetsMenu.value = false;
}
function deletePreset(name: string) {
  const next = filterPresets.value.filter((p) => p.name !== name);
  filterPresets.value = next;
  setUi(PRESETS_KEY, next);
}

// arriving from a Collections-page card click (?collection=Name),
// pre-apply that filter and surface the panel so it's clear why it's active
const queryCollection = route.query.collection;
if (typeof queryCollection === "string" && queryCollection) {
  collectionFilter.value = queryCollection;
}

const statusOptions: StatusTab[] = [
  "all",
  "library",
  "playing",
  "beaten",
  "mastered",
  "played",
  "on hold",
  "dropped",
  "backlog",
  "wishlist",
];

// a game one of your "only show these here" tabs holds is only shown on that tab
const shownGames = computed(() => games.value.filter((g) => !claimedByTab(g)));
const customById = computed(
  () => new Map(customTabs.value.map((t) => [`custom:${t.id}`, t])),
);
// the games a tab you made holds
function inCustomTab(id: string): Game[] {
  const tab = customById.value.get(id);
  if (!tab) return [];
  return games.value.filter(
    (g) => matchesCustomTab(g, tab) && (tab.hideElsewhere || !claimedByTab(g)),
  );
}
// a tab you made can be picked by its id, like the built-in ones
const isKnownTab = (id: string) =>
  statusOptions.includes(id as StatusTab) || customById.value.has(id);
const showTabsEditor = ref(false);
// a tab that was deleted, or hidden, while it was open falls back to All
watch(
  () =>
    [
      statusFilter.value,
      customById.value,
      shownTabs.value,
      uiStateReady.value,
    ] as const,
  ([current]) => {
    // only once your tabs have loaded, or a reload would always fall back
    if (!uiStateReady.value) return;
    if (current !== "all" && !shownTabs.value.some((t) => t.id === current))
      statusFilter.value = "all";
  },
);
const GAME_STATUSES: GameStatus[] = [
  "playing",
  "beaten",
  "mastered",
  "played",
  "on hold",
  "dropped",
  "backlog",
  "wishlist",
];
// what the tab editor offers when you type a tag, a source or a collection
const sortedUnique = (values: (string | null | undefined)[]) =>
  [...new Set(values.filter((v): v is string => !!v))].sort((a, b) =>
    a.localeCompare(b),
  );
const tabTagOptions = computed(() =>
  sortedUnique(games.value.flatMap((g) => g.tags)),
);
const tabSourceOptions = computed(() =>
  sortedUnique(games.value.map((g) => g.source)),
);
const tabCollectionOptions = computed(() =>
  sortedUnique(games.value.flatMap((g) => g.collections)),
);
const inLibrary = (g: Game) =>
  preferences.value.library_statuses_game.includes(g.status);
// All shows every status unless you picked which ones in Edit tabs
const inAllTab = (g: Game) =>
  !allTabStatuses.value || allTabStatuses.value.includes(g.status);

// the tab row scrolls sideways when the tabs do not fit (utils/tabScroll.ts)
const {
  scroller: tabScroller,
  moreLeft: tabsMoreLeft,
  moreRight: tabsMoreRight,
  measure: measureTabScroll,
} = useTabScroll(statusFilter);

// dragging a tab along the tab bar to move it
const draggingTab = ref<string | null>(null);
const dropMark = ref<{ id: string; after: boolean } | null>(null);
function tabDragStart(e: DragEvent, id: string) {
  draggingTab.value = id;
  e.dataTransfer?.setData("text/plain", id);
  if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
}
function tabDragOver(e: DragEvent, id: string) {
  if (!draggingTab.value) return;
  e.preventDefault();
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
  dropMark.value = { id, after: e.clientX > box.left + box.width / 2 };
}
function tabDrop(id: string) {
  if (draggingTab.value && dropMark.value?.id === id)
    placeTab(draggingTab.value, id, dropMark.value.after);
  tabDragEnd();
}
function tabDragEnd() {
  draggingTab.value = null;
  dropMark.value = null;
}
const tabTouch = useTabTouchDrag({
  scroller: tabScroller,
  dragging: draggingTab,
  dropMark,
  drop: tabDrop,
  end: tabDragEnd,
});

const VIEW_OPTIONS: SegmentOption[] = [
  {
    value: "list",
    label: "List",
    icon: '<line x1="8" y1="6" x2="21" y2="6" /><line x1="8" y1="12" x2="21" y2="12" /><line x1="8" y1="18" x2="21" y2="18" /><line x1="3" y1="6" x2="3.01" y2="6" /><line x1="3" y1="12" x2="3.01" y2="12" /><line x1="3" y1="18" x2="3.01" y2="18" />',
  },
  {
    value: "cards",
    label: "Shelves",
    icon: '<rect x="3" y="3" width="7" height="18" rx="1" /><rect x="14" y="3" width="7" height="10" rx="1" />',
  },
  {
    value: "detail",
    label: "Preview",
    title: "List + preview",
    icon: '<rect x="3" y="3" width="7" height="18" rx="1" /><rect x="13" y="3" width="8" height="18" rx="1" />',
  },
];

const statusCounts = computed(() => {
  const shown = shownGames.value;
  const counts: Record<string, number> = {
    all: shown.filter(inAllTab).length,
  };
  for (const g of shown) counts[g.status] = (counts[g.status] ?? 0) + 1;
  counts.library = shown.filter(inLibrary).length;
  for (const id of customById.value.keys()) counts[id] = inCustomTab(id).length;
  return counts;
});

// arriving from a Home Hub row link (?status=playing, ?sort=recent)
const queryStatus = route.query.status;
if (typeof queryStatus === "string" && isKnownTab(queryStatus)) {
  statusFilter.value = queryStatus as StatusTab;
} else {
  // otherwise the tab picked in Settings, Games opens on. Your own tabs come
  // with your account, so one of those can only be opened once that loads,
  // and not if you already picked another tab meanwhile.
  const opening = gamesOpeningTab();
  if (isKnownTab(opening)) statusFilter.value = opening as StatusTab;
  else if (!uiStateReady.value && opening.startsWith("custom:")) {
    const stop = watch(uiStateReady, (ready) => {
      if (!ready) return;
      stop();
      if (statusFilter.value === "all" && isKnownTab(opening))
        statusFilter.value = opening as StatusTab;
    });
  }
}
// remembered for "Last used"
watch(statusFilter, (tab) => {
  if (uiStateReady.value) lastGameTab.value = tab;
});
const querySort = route.query.sort;
if (
  typeof querySort === "string" &&
  (SORT_KEYS as readonly string[]).includes(querySort)
) {
  sortBy.value = querySort as SortBy;
}
// arriving from a link (Server Stats' tag chart, or a genre, developer,
// publisher, platform or series on a game's page): ?tag= ?company= ?platform=
// ?series=. It shows exactly that, not that on top of whatever filters were
// left on from last time.
function applyLinkedFilter() {
  if (route.path !== "/games") return;
  const pick = (key: string) => {
    const v = route.query[key];
    return typeof v === "string" && v ? v : null;
  };
  const tag = pick("tag");
  const company = pick("company");
  const platform = pick("platform");
  const series = pick("series");
  if (!tag && !company && !platform && !series) return;
  clearAllFilters();
  if (tag) genreFilter.value = tag;
  if (company) companyFilter.value = company;
  if (platform) platformFilter.value = platform;
  if (series) franchiseFilter.value = series;
}
// the link's filter is applied once, then dropped from the address: otherwise a
// refresh would put it back on after it had been taken off
const LINK_KEYS = [
  "tag",
  "company",
  "platform",
  "series",
  "status",
  "sort",
  "collection",
];
function dropLinkQuery() {
  if (route.path !== "/games" || !LINK_KEYS.some((k) => k in route.query))
    return;
  const rest = { ...route.query };
  for (const key of LINK_KEYS) delete rest[key];
  void router.replace({ query: rest });
}
applyLinkedFilter();
dropLinkQuery();
// the library is kept alive, so a link can arrive while it already exists
watch(
  () => route.fullPath,
  () => {
    applyLinkedFilter();
    dropLinkQuery();
  },
);

const platformOptions = computed(() => {
  const set = new Set<string>(PLATFORM_OPTIONS);
  games.value.forEach((g) =>
    g.platforms.forEach((p) => {
      const family = normalizePlatformFamily(p.platform);
      if (PLATFORM_OPTIONS.includes(family)) set.add(family);
    }),
  );
  return Array.from(set).sort();
});

const platformExtraOptions = computed(() => {
  const set = new Set<string>(RETRO_PLATFORM_OPTIONS);
  games.value.forEach((g) =>
    g.platforms.forEach((p) => {
      const family = normalizePlatformFamily(p.platform);
      if (!PLATFORM_OPTIONS.includes(family)) set.add(family);
    }),
  );
  return Array.from(set).sort();
});

const platformsInLibrary = computed(() => {
  const set = new Set<string>();
  games.value.forEach((g) =>
    g.platforms.forEach((p) => set.add(normalizePlatformFamily(p.platform))),
  );
  return Array.from(set).sort();
});

const genreOptions = computed(() =>
  genreOptionsFor(games.value.map((g) => g.tags)),
);

function uniqueValues(pick: (g: Game) => string | null): string[] {
  const set = new Set<string>();
  games.value.forEach((g) => {
    const value = pick(g);
    if (value) set.add(value);
  });
  return Array.from(set).sort();
}

const franchiseOptions = computed(() => uniqueValues((g) => g.series));
const collectionOptions = computed(() => {
  const set = new Set<string>();
  games.value.forEach((g) => g.collections.forEach((c) => set.add(c)));
  return Array.from(set).sort();
});
const companyOptions = computed(() => {
  const set = new Set<string>();
  games.value.forEach((g) => {
    if (g.developer) set.add(g.developer);
    if (g.publisher) set.add(g.publisher);
  });
  return Array.from(set).sort();
});
const ageRatingOptions = computed(() => uniqueValues((g) => g.ageRating));
const regionOptions = computed(() => uniqueValues((g) => g.region));
const languageOptions = computed(() => uniqueValues((g) => g.language));
const metadataProviderOptions = computed(() => uniqueValues((g) => g.source));

function setView(mode: ViewMode) {
  viewMode.value = mode;
  setUi("gameLibraryViewMode", mode);
  if (mode === "detail" && !selectedGame.value && games.value.length) {
    selectedGame.value = games.value[0];
  }
}

// guards against a slower, earlier loadGames() call overwriting a newer
// one's result, loadGames is re-triggered from many places (save, delete,
// collection changes) that can overlap
let loadGamesToken = 0;

function selectFirstForDetailView() {
  if (viewMode.value === "detail" && !selectedGame.value && games.value.length)
    selectedGame.value = games.value[0];
}

async function loadGames() {
  const token = ++loadGamesToken;
  // A library seen earlier in this visit is drawn at once and refreshed
  // behind it, instead of a "Loading…" screen on every return to the page.
  const seen = games.value.length ? null : peekAllGames();
  if (seen) {
    games.value = seen;
    selectFirstForDetailView();
    loading.value = false;
  } else if (!games.value.length) {
    loading.value = true;
  }
  try {
    // the completion numbers are best-effort, a failed summary fetch just
    // means no completion badges, not a broken library page, and it is asked
    // for alongside the games rather than after them
    const [fetched, summary] = await Promise.all([
      fetchGames(),
      fetchAchievementsSummary().catch(() => null),
    ]);
    if (token !== loadGamesToken) return;
    games.value = fetched;
    if (summary) applyAchievementSummary(games.value, summary);
    selectFirstForDetailView();
  } catch (err) {
    if (token !== loadGamesToken) return;
    error.value = err instanceof Error ? err.message : "Could not load games";
  } finally {
    if (token === loadGamesToken) loading.value = false;
  }
}

onMounted(loadGames);

// filters are only remembered while you stay on this page, leaving it
// (any other route) wipes them so the next visit starts from a clean slate
onUnmounted(() => {
  removeUi(FILTERS_KEY);
});

// --- Keyboard shortcuts ------------------------------------------------
// "/" focuses search (common convention, GitHub, Linear, etc.), "n" opens
// Add Game, Escape backs out of whatever's active. All disabled while
// typing in a field or while a modal/dialog is open, so they never hijack
// normal typing or double-fire on top of a dialog's own Escape handling.
const searchInputRef = ref<HTMLInputElement | null>(null);
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}
function anyModalOpen(): boolean {
  return (
    showFormModal.value ||
    showQuickAdd.value ||
    showBulkAdd.value ||
    !!quickEditGame.value ||
    !!deletingGame.value ||
    showBulkEditModal.value ||
    showEditAll.value ||
    !!collectionPickerGame.value ||
    !!bulkPickerGames.value ||
    !!moving.value ||
    isCommandPaletteOpen.value
  );
}
function onGlobalKeydown(e: KeyboardEvent) {
  if (anyModalOpen()) return;
  if (e.key === "Escape") {
    if (
      isTypingTarget(e.target) &&
      (e.target as HTMLElement) === searchInputRef.value
    ) {
      searchQuery.value = "";
      searchInputRef.value?.blur();
    } else if (showAdvancedFilters.value) {
      showAdvancedFilters.value = false;
    } else if (selectMode.value) {
      toggleSelectMode();
    }
    return;
  }
  if (isTypingTarget(e.target)) return;
  if (e.key === "/") {
    e.preventDefault();
    searchInputRef.value?.focus();
  } else if (e.key === "n") {
    e.preventDefault();
    openAddModal();
  } else if (
    (e.key === "j" || e.key === "ArrowDown") &&
    viewMode.value === "detail"
  ) {
    e.preventDefault();
    const idx = selectedGame.value
      ? filteredGames.value.findIndex((g) => g.id === selectedGame.value?.id)
      : -1;
    if (idx < filteredGames.value.length - 1)
      selectedGame.value = filteredGames.value[idx + 1];
  } else if (
    (e.key === "k" || e.key === "ArrowUp") &&
    viewMode.value === "detail"
  ) {
    e.preventDefault();
    const idx = selectedGame.value
      ? filteredGames.value.findIndex((g) => g.id === selectedGame.value?.id)
      : -1;
    if (idx > 0) selectedGame.value = filteredGames.value[idx - 1];
  } else if (/^[a-z]$/i.test(e.key) && viewMode.value === "cards") {
    // 'n' is already claimed by "Add Game" above
    if (e.key.toLowerCase() === "n") return;
    const letter = e.key.toLowerCase();
    const index = filteredGames.value.findIndex(
      (g) => g.title.trim()[0]?.toLowerCase() === letter,
    );
    if (index !== -1) {
      e.preventDefault();
      gridFocusIndex.value = index;
      rowVirtualizer.value.scrollToIndex(
        Math.floor(index / CARD_COLUMNS.value),
        { align: "start" },
      );
    }
  } else if (
    viewMode.value === "cards" &&
    !selectMode.value &&
    ["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"].includes(e.key)
  ) {
    const count = filteredGames.value.length;
    if (!count) return;
    e.preventDefault();
    let idx = gridFocusIndex.value ?? 0;
    if (e.key === "ArrowRight") idx = Math.min(idx + 1, count - 1);
    else if (e.key === "ArrowLeft") idx = Math.max(idx - 1, 0);
    else if (e.key === "ArrowDown")
      idx = Math.min(idx + CARD_COLUMNS.value, count - 1);
    else if (e.key === "ArrowUp") idx = Math.max(idx - CARD_COLUMNS.value, 0);
    gridFocusIndex.value = idx;
    rowVirtualizer.value.scrollToIndex(Math.floor(idx / CARD_COLUMNS.value), {
      align: "auto",
    });
  } else if (
    e.key === "Enter" &&
    viewMode.value === "cards" &&
    gridFocusIndex.value !== null
  ) {
    const game = filteredGames.value[gridFocusIndex.value];
    if (game) {
      e.preventDefault();
      router.push(`/games/${game.id}`);
    }
  }
}
onMounted(() => window.addEventListener("keydown", onGlobalKeydown));
onUnmounted(() => window.removeEventListener("keydown", onGlobalKeydown));

function openAddModal() {
  showQuickAdd.value = true;
}

async function onQuickAdded(game: Game, taskId: string) {
  showQuickAdd.value = false;
  // Started first, so it goes out even if the person opens the game, or leaves,
  // before the list has reloaded. It only has the search result's text so far;
  // the artwork and the rest arrive a moment later.
  const refreshing = refreshGameMetadata(game);
  await loadGames();
  const outcome = await refreshing;
  await loadGames();
  if (outcome.status === "error") {
    errorTask(
      taskId,
      `${game.title} was added, but its details could not be read`,
    );
    return;
  }
  updateTask(taskId, 3);
  addFeedItem(
    taskId,
    outcome.bannerAdded ? "Details and banner saved" : "Details saved",
  );
  completeTask(taskId, `${game.title} is ready`);
}

// ---- bulk add ----
const showBulkAdd = ref(false);
async function ownedGames(): Promise<OwnedTitle[]> {
  return (await fetchGames()).map((g) => ({
    id: g.id,
    titles: [g.title],
    year: g.releaseDate?.slice(0, 4) ?? null,
    status: g.status.charAt(0).toUpperCase() + g.status.slice(1),
    score: g.ratingOverall,
    ids: steamIds(g),
  }));
}
// the whole list is read once after a burst of adds, not after every game
let bulkReload: ReturnType<typeof setTimeout> | null = null;
function reloadSoon() {
  if (bulkReload) clearTimeout(bulkReload);
  bulkReload = setTimeout(() => void loadGames(), 1500);
}
// details and artwork are read one game at a time, behind the adding
let detailsQueue: Promise<unknown> = Promise.resolve();
registerBulkAdd("game", {
  create: async (result, values) => {
    const picked = result as unknown as GameResult;
    const game = await createGameFromResult(picked, {
      status: values.status as GameStatus,
      platform: "",
      rating: values.score,
    });
    await saveListedCover(game.id, picked);
    reloadSoon();
    const later = detailsQueue.then(async () => {
      // read again first: a score or status set meanwhile makes the first copy
      // out of date, and the server turns that down
      let outcome = await refreshGameMetadata(
        (await fetchGame(game.id)) ?? game,
      );
      if (outcome.status === "error")
        outcome = await refreshGameMetadata((await fetchGame(game.id)) ?? game);
      reloadSoon();
      return outcome.status === "error"
        ? "Added, but its details could not be read."
        : null;
    });
    detailsQueue = later.catch(() => undefined);
    return { id: game.id, later };
  },
  update: async (id, change) => {
    await patchGame(id, {
      ...(change.status !== undefined && {
        status: change.status as GameStatus,
      }),
      ...(change.score !== undefined && { ratingOverall: change.score }),
    });
    reloadSoon();
  },
  remove: async (id) => {
    await deleteGame(id);
    games.value = games.value.filter((g) => g.id !== id);
  },
  owned: ownedGames,
});
function editFromBulk(id: string) {
  const game = games.value.find((g) => g.id === id);
  if (game) openEditModal(game);
  else void router.push(`/games/${id}`);
}

// a game no provider knows: the full form
function openManualAdd() {
  showQuickAdd.value = false;
  editingGame.value = null;
  showFormModal.value = true;
}

function openEditModal(game: Game) {
  quickEditGame.value = game;
}

// "Edit more" in the light edit: the full form for the same game
function openFullEdit() {
  editingGame.value = quickEditGame.value;
  quickEditGame.value = null;
  showFormModal.value = true;
}

async function onQuickEdited() {
  quickEditGame.value = null;
  await loadGames();
}

async function onGameSaved() {
  showFormModal.value = false;
  editingGame.value = null;
  await loadGames();
}

function onDeleteFromModal(gameId: string) {
  const game = games.value.find((g) => g.id === gameId);
  showFormModal.value = false;
  editingGame.value = null;
  if (game) requestDelete(game);
}

function requestDelete(game: Game) {
  deletingGame.value = game;
  deleteError.value = null;
}

async function toggleFavorite(game: Game) {
  const next = !game.favorite;
  game.favorite = next;
  try {
    await setFavorite(game.id, next);
  } catch {
    game.favorite = !next;
  }
}

const collectionPickerGame = ref<Game | null>(null);

function handleAddToCollection(game: Game) {
  collectionPickerGame.value = game;
}

async function onCollectionAdded() {
  await loadGames();
}

async function confirmDelete() {
  if (!deletingGame.value) return;
  deleting.value = true;
  deleteError.value = null;
  try {
    await deleteGame(deletingGame.value.id);
    if (selectedGame.value?.id === deletingGame.value.id)
      selectedGame.value = null;
    deletingGame.value = null;
    await loadGames();
  } catch (err) {
    deleteError.value =
      err instanceof Error ? err.message : "Could not delete game";
  } finally {
    deleting.value = false;
  }
}

function gameTotalMinutes(game: Game): number {
  return game.platforms.reduce((sum, p) => sum + p.playtimeMinutes, 0);
}

function totalPlaytime(game: Game): string {
  const minutes = gameTotalMinutes(game);
  if (minutes === 0) return "N/A";
  const hours = Math.floor(minutes / 60);
  return `${hours}h`;
}

function gameLastPlayed(game: Game): string | null {
  const dates = game.platforms
    .map((p) => p.lastPlayedAt)
    .filter((d): d is string => d !== null);
  return dates.length
    ? dates.reduce((latest, d) => (d > latest ? d : latest))
    : null;
}

function openGame(game: Game) {
  router.push(`/games/${game.id}`);
}

// every game in the open tab, before search and filters
const gamesInOpenTab = computed(() => {
  const tab = statusFilter.value;
  if (tab.startsWith("custom:")) return inCustomTab(tab);
  if (tab === "library") return shownGames.value.filter(inLibrary);
  if (tab === "all") return shownGames.value.filter(inAllTab);
  return shownGames.value.filter((g) => g.status === tab);
});

const filteredGames = computed(() => {
  let result = gamesInOpenTab.value;
  if (platformFilter.value !== "all") {
    result = result.filter((g) =>
      g.platforms.some(
        (p) => normalizePlatformFamily(p.platform) === platformFilter.value,
      ),
    );
  }
  if (genreFilter.value !== "all") {
    result = result.filter((g) => hasGenre(g.tags, genreFilter.value));
  }
  if (franchiseFilter.value !== "all") {
    result = result.filter((g) => g.series === franchiseFilter.value);
  }
  if (collectionFilter.value !== "all") {
    result = result.filter((g) =>
      g.collections.includes(collectionFilter.value),
    );
  }
  if (companyFilter.value !== "all") {
    result = result.filter(
      (g) =>
        g.developer === companyFilter.value ||
        g.publisher === companyFilter.value,
    );
  }
  if (ageRatingFilter.value !== "all") {
    result = result.filter((g) => g.ageRating === ageRatingFilter.value);
  }
  if (regionFilter.value !== "all") {
    result = result.filter((g) => g.region === regionFilter.value);
  }
  if (languageFilter.value !== "all") {
    result = result.filter((g) => g.language === languageFilter.value);
  }
  if (metadataProviderFilter.value !== "all") {
    result = result.filter((g) => g.source === metadataProviderFilter.value);
  }
  if (favoritesOnly.value) {
    result = result.filter((g) => g.favorite);
  }
  if (achievementsFilter.value === "has") {
    result = result.filter((g) => g.achievementTotal > 0);
  } else if (achievementsFilter.value === "none") {
    result = result.filter((g) => g.achievementTotal === 0);
  } else if (achievementsFilter.value !== "all") {
    const wanted = achievementsFilter.value;
    result = result.filter((g) => achievementState(g) === wanted);
  }
  if (retroAchievementsOnly.value) {
    result = result.filter(
      (g) => g.achievementsProvider === "retroachievements",
    );
  }
  if (missingFilter.value === "playtime") {
    result = result.filter((g) => gameTotalMinutes(g) === 0);
  } else if (missingFilter.value === "rating") {
    result = result.filter((g) => g.ratingOverall === null);
  } else if (missingFilter.value === "tags") {
    result = result.filter((g) => g.tags.length === 0);
  } else if (missingFilter.value === "description") {
    result = result.filter((g) => !g.description);
  }
  if (tagsFilter.value.length) {
    result = result.filter((g) =>
      tagsFilter.value.some((tag) => hasGenre(g.tags, tag)),
    );
  }
  if (hideStatuses.value.length) {
    result = result.filter((g) => !hideStatuses.value.includes(g.status));
  }
  if (hideTags.value.length) {
    result = result.filter(
      (g) => !hideTags.value.some((tag) => hasGenre(g.tags, tag)),
    );
  }
  if (hidePlatforms.value.length) {
    result = result.filter(
      (g) =>
        !g.platforms.some((p) =>
          hidePlatforms.value.includes(normalizePlatformFamily(p.platform)),
        ),
    );
  }

  const q = searchQuery.value.trim().toLowerCase();
  if (q) {
    result = result.filter((g) => fuzzyTitleMatch(g.title, q));
  }

  // missing values always sort last, whichever way the sort runs
  const lastIfNull = <T,>(
    x: T | null,
    y: T | null,
    compare: (x: T, y: T) => number,
  ): number => {
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return compare(x, y);
  };
  result = [...result].sort((a, b) => {
    if (sortBy.value === "name") return a.title.localeCompare(b.title);
    if (sortBy.value === "name_desc") return b.title.localeCompare(a.title);
    if (sortBy.value === "recent")
      return (b.dateAdded ?? "").localeCompare(a.dateAdded ?? "");
    if (sortBy.value === "rating") {
      const scoreA = computeScore(a)?.sum ?? -1;
      const scoreB = computeScore(b)?.sum ?? -1;
      return scoreB - scoreA;
    }
    if (sortBy.value === "playtime")
      return gameTotalMinutes(b) - gameTotalMinutes(a);
    if (sortBy.value === "last_played")
      return lastIfNull(gameLastPlayed(a), gameLastPlayed(b), (x, y) =>
        y.localeCompare(x),
      );
    // never-played games sort first (most neglected), then oldest-last-played first
    if (sortBy.value === "neglected")
      return (gameLastPlayed(a) ?? "").localeCompare(gameLastPlayed(b) ?? "");
    // 1 (highest) first; finished games have no priority, so they go last
    if (sortBy.value === "priority")
      return (
        lastIfNull(activePriority(a), activePriority(b), (x, y) => x - y) ||
        a.title.localeCompare(b.title)
      );
    if (sortBy.value === "release")
      return lastIfNull(a.releaseDate, b.releaseDate, (x, y) =>
        y.localeCompare(x),
      );
    // shortest first, for "something I can finish this weekend"
    if (sortBy.value === "length")
      return lastIfNull(chosenHours(a), chosenHours(b), (x, y) => x - y);
    // games still to finish, nearest to done first; perfect games and games
    // without achievements go last
    if (sortBy.value === "closest_100")
      return (
        lastIfNull(openShare(a), openShare(b), (x, y) => y - x) ||
        a.title.localeCompare(b.title)
      );
    if (sortBy.value === "fewest_left")
      return (
        lastIfNull(openLeft(a), openLeft(b), (x, y) => x - y) ||
        a.title.localeCompare(b.title)
      );
    return 0;
  });

  return result;
});

// keeps GameDetail.vue's J/K next/prev shortcut in sync with whatever
// order the library is actually showing right now (filters + sort applied)
watch(filteredGames, (list) => setLibraryNavOrder(list.map((g) => g.id)), {
  immediate: true,
});
// stale keyboard focus (pointing at a game that scrolled out of the
// filtered results) is worse than none, drop it whenever the list changes
watch(filteredGames, () => {
  gridFocusIndex.value = null;
});

const hasAnyGames = computed(() => games.value.length > 0);
const isEmpty = computed(
  () => !loading.value && !error.value && filteredGames.value.length === 0,
);
// the open tab is one you move games into, and nothing is in it yet
const emptyHoldingTab = computed(() => {
  const tab = customById.value.get(statusFilter.value);
  return tab?.holds && inCustomTab(statusFilter.value).length === 0
    ? tab
    : null;
});
function startPickingForTab() {
  statusFilter.value = "all";
  selectMode.value = true;
}

// zero-result search suggestions, a cheap edit-distance check against
// every known title, not a real fuzzy-search index, but enough to catch
// the common case of a typo
function levenshtein(a: string, b: string): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [
    i,
    ...Array(b.length).fill(0),
  ]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] =
        a[i - 1] === b[j - 1]
          ? dp[i - 1][j - 1]
          : 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return dp[a.length][b.length];
}

// exact substring always wins first (cheap, predictable); only falls back to
// edit-distance against individual title words for queries long enough that
// a couple of typos won't produce false positives against short titles
function fuzzyTitleMatch(title: string, q: string): boolean {
  const lowerTitle = title.toLowerCase();
  if (lowerTitle.includes(q)) return true;
  if (q.length < 4) return false;
  const threshold = Math.max(1, Math.floor(q.length * 0.34));
  return lowerTitle
    .split(/\s+/)
    .some((word) => levenshtein(q, word) <= threshold);
}

const searchSuggestions = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q || filteredGames.value.length > 0 || games.value.length === 0)
    return [];
  return (
    games.value
      .map((g) => ({
        title: g.title,
        distance: levenshtein(q, g.title.toLowerCase()),
      }))
      // scaled to query length, a short typo-prone query needs a tighter
      // tolerance than a long title, or everything "matches"
      .filter((g) => g.distance <= Math.max(2, Math.ceil(q.length * 0.4)))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 3)
      .map((g) => g.title)
  );
});

// active-filter pills shown above the grid, each entry's clear() resets
// just that one filter, so the whole set doesn't have to be visible only
// inside the dropdowns to know (or undo) what's currently applied. Status
// isn't one: the status tabs already show it, as in Media
const activeFilterPills = computed(() => {
  const pills: { key: string; label: string; clear: () => void }[] = [];
  if (platformFilter.value !== "all")
    pills.push({
      key: "platform",
      label: platformFilter.value,
      clear: () => (platformFilter.value = "all"),
    });
  if (genreFilter.value !== "all")
    pills.push({
      key: "genre",
      label: genreFilter.value,
      clear: () => (genreFilter.value = "all"),
    });
  if (franchiseFilter.value !== "all")
    pills.push({
      key: "franchise",
      label: franchiseFilter.value,
      clear: () => (franchiseFilter.value = "all"),
    });
  if (collectionFilter.value !== "all")
    pills.push({
      key: "collection",
      label: collectionFilter.value,
      clear: () => (collectionFilter.value = "all"),
    });
  if (companyFilter.value !== "all")
    pills.push({
      key: "company",
      label: companyFilter.value,
      clear: () => (companyFilter.value = "all"),
    });
  if (ageRatingFilter.value !== "all")
    pills.push({
      key: "age",
      label: ageRatingFilter.value,
      clear: () => (ageRatingFilter.value = "all"),
    });
  if (regionFilter.value !== "all")
    pills.push({
      key: "region",
      label: regionFilter.value,
      clear: () => (regionFilter.value = "all"),
    });
  if (languageFilter.value !== "all")
    pills.push({
      key: "language",
      label: languageFilter.value,
      clear: () => (languageFilter.value = "all"),
    });
  if (metadataProviderFilter.value !== "all")
    pills.push({
      key: "provider",
      label: metadataProviderFilter.value,
      clear: () => (metadataProviderFilter.value = "all"),
    });
  if (favoritesOnly.value)
    pills.push({
      key: "favorites",
      label: "★ Favorites",
      clear: () => (favoritesOnly.value = false),
    });
  if (achievementsFilter.value !== "all") {
    pills.push({
      key: "achievements",
      label: ACHIEVEMENT_FILTER_LABELS[achievementsFilter.value],
      clear: () => (achievementsFilter.value = "all"),
    });
  }
  if (retroAchievementsOnly.value)
    pills.push({
      key: "retro",
      label: "RetroAchievements tracked",
      clear: () => (retroAchievementsOnly.value = false),
    });
  if (missingFilter.value !== "none") {
    const labels: Record<Exclude<MissingFilter, "none">, string> = {
      playtime: "No playtime logged",
      rating: "No rating",
      tags: "No tags",
      description: "No description",
    };
    pills.push({
      key: "missing",
      label: labels[missingFilter.value],
      clear: () => (missingFilter.value = "none"),
    });
  }
  for (const tag of tagsFilter.value) {
    // the Genre dropdown and the Tags chips pick from the same list, so the
    // same value in both is one filter, not two pills
    if (tag === genreFilter.value) continue;
    pills.push({
      key: "tag:" + tag,
      label: tag,
      clear: () => toggleTagFilter(tag),
    });
  }
  for (const status of hideStatuses.value)
    pills.push({
      key: "hide-status:" + status,
      label: "Not " + status,
      clear: () => toggleIn(hideStatuses, status),
    });
  for (const tag of hideTags.value)
    pills.push({
      key: "hide-tag:" + tag,
      label: "Not " + tag,
      clear: () => toggleIn(hideTags, tag),
    });
  for (const platform of hidePlatforms.value)
    pills.push({
      key: "hide-platform:" + platform,
      label: "Not " + platform,
      clear: () => toggleIn(hidePlatforms, platform),
    });
  return pills;
});

// card density, a coarse 3-step alternative to CARD_COLUMNS' fixed
// viewport breakpoints, layered on top rather than replacing them so the
// grid still adapts sensibly across screen sizes at every density
const cardDensity = ref<CardDensity>(
  getUi<CardDensity>("gameLibraryDensity", "cozy") || "cozy",
);
watch(cardDensity, (d) => setUi("gameLibraryDensity", d));

// virtualized cards grid, with 150+ games each rendering a real <img> plus
// hover/transform effects, mounting every card at once was the actual
// source of the reported lag, so virtualizing by row is exact: each virtual
// "item" is one row of up to CARD_COLUMNS cards, positioned with a single
// translateY rather than scrolling real DOM. estimateSize is a rough guess
// corrected immediately per-row by measureElement (actual row height
// depends on container width via the aspect-ratio cover, so it can't be
// hardcoded). CARD_COLUMNS itself tracks viewport width, a fixed column
// count regardless of screen size used to crush every card into an
// unreadable ~35px sliver on a phone; the grid's inline
// grid-template-columns reads this same computed value, so the JS slicing
// and the CSS layout can never disagree about how many cards are per row.
const viewportWidth = ref(window.innerWidth);
function onResize() {
  viewportWidth.value = window.innerWidth;
}
onMounted(() => window.addEventListener("resize", onResize));
onUnmounted(() => window.removeEventListener("resize", onResize));

// Same card widths as the Media shelf (150 / 200 / 260px, 14px gap): the
// column count is what an auto-fill grid of that minimum width would give
// for the width the page actually has, so a "small" card is the same size
// on both pages.
const MIN_CARD_WIDTH: Record<CardDensity, number> = {
  compact: 150,
  cozy: 200,
  large: 260,
};
const GRID_GAP = 14;
// the "/" shortcut only means something with a keyboard
const searchPlaceholder = window.matchMedia("(pointer: coarse)").matches
  ? "Search your library…"
  : "Search your library… (/)";
const PHONE_MAX_WIDTH = 720;
const PHONE_CARD_WIDTH = 140;
const contentEl = ref<HTMLElement | null>(null);
const gridWidth = ref(document.documentElement.clientWidth - 72);
let contentObserver: ResizeObserver | null = null;
onMounted(() => {
  if (!contentEl.value) return;
  contentObserver = new ResizeObserver((entries) => {
    gridWidth.value = entries[0].contentRect.width;
  });
  contentObserver.observe(contentEl.value);
});
onUnmounted(() => contentObserver?.disconnect());

const CARD_COLUMNS = computed(() => {
  const min = MIN_CARD_WIDTH[cardDensity.value];
  // a phone gets the Media shelf's phone width (140px) whatever the size, so
  // it shows two covers across instead of one that fills the screen
  const width = window.innerWidth <= PHONE_MAX_WIDTH ? PHONE_CARD_WIDTH : min;
  return Math.max(
    1,
    Math.floor((gridWidth.value + GRID_GAP) / (width + GRID_GAP)),
  );
});
const cardRowCount = computed(() =>
  Math.ceil(filteredGames.value.length / CARD_COLUMNS.value),
);
const rankByGameId = computed(() => rankLibraryGames(games.value));
const gridLayoutKey = computed(
  () => `${cardDensity.value}:${CARD_COLUMNS.value}`,
);
const rowVirtualizer = useWindowVirtualizer(
  computed(() => ({
    count: cardRowCount.value,
    estimateSize: () => rememberedRowHeight(gridLayoutKey.value) ?? 330,
    overscan: 3,
    // A row that has just left the page can be measured as 0px tall. Taking
    // that left the rows above with no height, so everything was drawn too
    // high and lurched back when they were drawn again. Keep the real height.
    measureElement: (el: Element) => {
      const height = el.getBoundingClientRect().height;
      if (height > 0) {
        rememberRowHeight(gridLayoutKey.value, height);
        return height;
      }
      return rememberedRowHeight(gridLayoutKey.value) ?? 330;
    },
  })),
);
// The list sits below the header, toolbar and tabs, which the window
// virtualizer doesn't know about. As each row is measured and replaces its
// 330px estimate it "corrects" the page scroll to compensate, which pushed
// the page a third of the way down the moment it loaded. (An instance
// property in this version, not a constructor option.)
rowVirtualizer.value.shouldAdjustScrollPositionOnItemSizeChange = () => false;
function cardsInRow(rowIndex: number): Game[] {
  const start = rowIndex * CARD_COLUMNS.value;
  return filteredGames.value.slice(start, start + CARD_COLUMNS.value);
}
</script>

<template>
  <main class="library" :class="{ locked: viewMode === 'detail' }">
    <GameTopBar active="games">
      <template #actions>
        <SegmentedTabs
          :options="VIEW_OPTIONS"
          :model-value="viewMode"
          aria-label="View"
          @update:model-value="setView($event as ViewMode)"
        />
      </template>
    </GameTopBar>

    <div ref="contentEl" class="content">
      <div class="page-head">
        <div>
          <h1>Games</h1>
          <div class="sub">
            {{ games.length }} {{ games.length === 1 ? "game" : "games" }}
          </div>
        </div>
        <div class="head-actions">
          <div class="select-button-wrap">
            <button
              type="button"
              class="select-btn"
              :class="{ on: selectMode }"
              @click="
                toggleSelectMode();
                dismissBulkEditHint();
              "
            >
              {{ selectMode ? "Done" : "Select" }}
            </button>
            <div v-if="showBulkEditHint" class="first-use-hint">
              <span
                >Select games, then bulk-edit their status, tags, or collections
                all at once.</span
              >
              <button
                type="button"
                class="first-use-hint-dismiss"
                @click="dismissBulkEditHint"
              >
                Got it
              </button>
            </div>
          </div>
          <button
            type="button"
            class="select-btn"
            :disabled="!games.length"
            title="Pick a game to play, filtered by status, platform, genre, length and priority"
            @click="showRandomPicker = true"
          >
            Random
          </button>
          <AddButton
            label="+ Add Game"
            :pending="pendingCount('game')"
            @add="openAddModal"
            @bulk="showBulkAdd = true"
            @edit="showEditAll = true"
          />
        </div>
      </div>

      <div v-if="selectMode" class="bulk-toolbar">
        <span class="count">{{ selectedIds.size }} selected</span>
        <button
          type="button"
          class="btn-outline"
          :disabled="filteredGames.length === 0"
          @click="selectedIds = new Set(filteredGames.map((g) => g.id))"
        >
          Select all ({{ filteredGames.length }})
        </button>
        <button
          type="button"
          class="btn-outline"
          :disabled="!selectedIds.size"
          @click="clearSelection"
        >
          Clear
        </button>
        <button
          type="button"
          class="btn-outline"
          :disabled="!selectedIds.size || bulkAddingToCollection"
          @click="bulkAddToCollection"
        >
          {{ bulkAddingToCollection ? "Adding…" : "Add to Collection" }}
        </button>
        <button
          type="button"
          class="btn-outline"
          :disabled="!selectedIds.size"
          title="Put them in one of your tabs, and only there"
          @click="moveSelected"
        >
          Move to tab
        </button>
        <button
          type="button"
          class="btn-outline"
          :disabled="!selectedIds.size || bulkRemoving"
          @click="bulkRemove"
        >
          {{ bulkRemoving ? "Removing…" : "Remove from library" }}
        </button>
        <button
          type="button"
          class="btn-solid"
          :disabled="!selectedIds.size"
          @click="showBulkEditModal = true"
        >
          Bulk Edit
        </button>
      </div>
      <div v-if="moveNotice" class="form-success bulk-success move-notice">
        <span>{{ moveNotice.error ?? moveNotice.text }}</span>
        <button
          v-if="moveNotice.before.length"
          type="button"
          class="move-undo"
          @click="undoMove"
        >
          Undo
        </button>
      </div>
      <div
        v-if="bulkEditResultCount !== null"
        class="form-success bulk-success"
      >
        {{ bulkEditResultVerb }} {{ bulkEditResultCount }} game{{
          bulkEditResultCount === 1 ? "" : "s"
        }}.
      </div>
      <p v-if="bulkRemoveError" class="ui-error-box">
        {{ bulkRemoveError }}
      </p>

      <div class="toolbar">
        <div class="search-wrap">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
          >
            <circle cx="11" cy="11" r="7" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            ref="searchInputRef"
            v-model="searchQuery"
            type="text"
            class="search-input"
            :placeholder="searchPlaceholder"
            aria-label="Search games"
            @focus="showRecentSearches = true"
            @blur="
              showRecentSearches = false;
              commitSearchToRecent();
            "
            @keydown.enter="commitSearchToRecent"
          />
          <div
            v-if="
              showRecentSearches && !searchQuery.trim() && recentSearches.length
            "
            class="recent-searches-dropdown"
          >
            <div class="recent-searches-label">Recent searches</div>
            <button
              v-for="q in recentSearches"
              :key="q"
              type="button"
              class="recent-search-item"
              @mousedown.prevent="pickRecentSearch(q)"
            >
              <span>{{ q }}</span>
              <span
                class="recent-search-remove"
                @mousedown.prevent.stop="removeRecentSearch(q)"
                >✕</span
              >
            </button>
          </div>
        </div>
        <select v-model="sortBy" class="sort-select" aria-label="Sort by">
          <option value="name">Name (A–Z)</option>
          <option value="name_desc">Name (Z–A)</option>
          <option value="recent">Recently added</option>
          <option value="rating">Rating</option>
          <option value="playtime">Most Played</option>
          <option value="last_played">Recently played</option>
          <option value="neglected">Neglected (least recently played)</option>
          <option value="priority">Priority</option>
          <option value="release">Release date (newest)</option>
          <option value="length">Time to beat (shortest)</option>
          <option value="closest_100">Closest to 100%</option>
          <option value="fewest_left">Fewest achievements left</option>
        </select>
        <button
          type="button"
          class="filter-btn"
          :class="{ 'active-filter': filterCount }"
          @click="showAdvancedFilters = !showAdvancedFilters"
        >
          Filters
          <span v-if="filterCount" class="count">{{ filterCount }}</span>
        </button>
        <div class="presets-wrap">
          <button
            type="button"
            class="filter-btn"
            @click="showPresetsMenu = !showPresetsMenu"
          >
            Presets
          </button>
          <div v-if="showPresetsMenu" class="presets-dropdown">
            <button
              v-for="p in filterPresets"
              :key="p.name"
              type="button"
              class="preset-item"
              @click="applyPreset(p)"
            >
              <span>{{ p.name }}</span>
              <span class="preset-remove" @click.stop="deletePreset(p.name)"
                >✕</span
              >
            </button>
            <p v-if="!filterPresets.length" class="preset-empty">
              No saved presets yet.
            </p>
            <button
              type="button"
              class="preset-save"
              @click="saveCurrentAsPreset"
            >
              + Save current filters
            </button>
          </div>
        </div>
        <div
          v-if="viewMode === 'cards'"
          class="density-toggle"
          title="Card size"
        >
          <button
            v-for="d in ['compact', 'cozy', 'large'] as CardDensity[]"
            :key="d"
            type="button"
            class="density-button"
            :class="{ active: cardDensity === d }"
            :title="d"
            @click="cardDensity = d"
          >
            {{ d === "compact" ? "S" : d === "cozy" ? "M" : "L" }}
          </button>
        </div>
      </div>

      <div v-if="showAdvancedFilters" class="advanced-panel">
        <div class="filter-group platform-genre-group">
          <FilterCombobox
            v-model="platformFilter"
            :options="platformOptions"
            :extra-options="platformExtraOptions"
            extra-label="Retro"
            placeholder="Platform"
            all-label="All platforms"
          />
          <FilterCombobox
            v-model="genreFilter"
            :options="genreOptions"
            placeholder="Genre"
            all-label="All genres"
          />
        </div>
        <div class="advanced-field">
          <label>Franchise</label>
          <FilterCombobox
            v-model="franchiseFilter"
            :options="franchiseOptions"
            placeholder="Franchise"
            all-label="All franchises"
          />
        </div>
        <div class="advanced-field">
          <label>Collection</label>
          <FilterCombobox
            v-model="collectionFilter"
            :options="collectionOptions"
            placeholder="Collection"
            all-label="All collections"
          />
        </div>
        <div class="advanced-field">
          <label>Company</label>
          <FilterCombobox
            v-model="companyFilter"
            :options="companyOptions"
            placeholder="Company"
            all-label="All companies"
          />
        </div>
        <div class="advanced-field">
          <label>Age Rating</label>
          <FilterCombobox
            v-model="ageRatingFilter"
            :options="ageRatingOptions"
            placeholder="Age rating"
            all-label="All ratings"
          />
        </div>
        <div class="advanced-field">
          <label>Region</label>
          <FilterCombobox
            v-model="regionFilter"
            :options="regionOptions"
            placeholder="Region"
            all-label="All regions"
          />
        </div>
        <div class="advanced-field">
          <label>Language</label>
          <FilterCombobox
            v-model="languageFilter"
            :options="languageOptions"
            placeholder="Language"
            all-label="All languages"
          />
        </div>
        <div class="advanced-field">
          <label>Metadata Provider</label>
          <FilterCombobox
            v-model="metadataProviderFilter"
            :options="metadataProviderOptions"
            placeholder="Provider"
            all-label="All providers"
          />
        </div>
        <div class="advanced-field">
          <label>Achievements</label>
          <select
            v-model="achievementsFilter"
            class="filter-select"
            aria-label="Achievements"
          >
            <option
              v-for="(label, value) in ACHIEVEMENT_FILTER_LABELS"
              :key="value"
              :value="value"
            >
              {{ value === "all" ? "All games" : label }}
            </option>
          </select>
        </div>
        <div class="advanced-field">
          <label>What's missing</label>
          <select
            v-model="missingFilter"
            class="filter-select"
            aria-label="What's missing"
          >
            <option value="none">Nothing, show everything</option>
            <option value="playtime">No playtime logged</option>
            <option value="rating">No rating</option>
            <option value="tags">No tags</option>
            <option value="description">No description</option>
          </select>
        </div>
        <div class="advanced-field advanced-field-wide">
          <label>Tags (any of)</label>
          <div class="tags-multiselect">
            <button
              v-for="tag in genreOptions"
              :key="tag"
              type="button"
              class="tag-chip"
              :class="{
                active: tagsFilter.includes(tag) || genreFilter === tag,
              }"
              @click="toggleTagFilter(tag)"
            >
              {{ tag }}
            </button>
          </div>
        </div>
        <div class="advanced-field advanced-field-wide">
          <label>Hide statuses</label>
          <div class="tags-multiselect">
            <button
              v-for="s in GAME_STATUSES"
              :key="s"
              type="button"
              class="tag-chip hide-chip"
              :class="{ active: hideStatuses.includes(s as GameStatus) }"
              @click="toggleHiddenStatus(s as GameStatus)"
            >
              {{ s }}
            </button>
          </div>
        </div>
        <div class="advanced-field advanced-field-wide">
          <label>Hide tags (any of)</label>
          <div class="tags-multiselect">
            <button
              v-for="tag in genreOptions"
              :key="tag"
              type="button"
              class="tag-chip hide-chip"
              :class="{ active: hideTags.includes(tag) }"
              @click="toggleHiddenTag(tag)"
            >
              {{ tag }}
            </button>
          </div>
        </div>
        <div
          v-if="platformsInLibrary.length"
          class="advanced-field advanced-field-wide"
        >
          <label>Hide platforms</label>
          <div class="tags-multiselect">
            <button
              v-for="platform in platformsInLibrary"
              :key="platform"
              type="button"
              class="tag-chip hide-chip"
              :class="{ active: hidePlatforms.includes(platform) }"
              @click="toggleHiddenPlatform(platform)"
            >
              {{ platform }}
            </button>
          </div>
        </div>
        <div class="advanced-toggles">
          <button
            type="button"
            class="toggle-chip"
            :class="{ active: favoritesOnly }"
            @click="favoritesOnly = !favoritesOnly"
          >
            ★ Favorites only
          </button>
          <button
            type="button"
            class="toggle-chip"
            :class="{ active: retroAchievementsOnly }"
            @click="retroAchievementsOnly = !retroAchievementsOnly"
          >
            Has RetroAchievements tracking
          </button>
          <button
            type="button"
            class="clear-advanced"
            :disabled="!advancedFilterCount"
            @click="clearAdvancedFilters"
          >
            Clear advanced filters
          </button>
        </div>
      </div>

      <div class="status-tabs">
        <div
          :ref="(el) => (tabScroller = el as HTMLElement | null)"
          class="status-tabs-scroll"
          :class="{ 'more-left': tabsMoreLeft, 'more-right': tabsMoreRight }"
          @scroll.passive="measureTabScroll"
        >
          <button
            v-for="t in shownTabs"
            :key="t.id"
            type="button"
            class="status-tab"
            :class="{
              active: statusFilter === t.id,
              custom: !!t.custom,
              dragging: draggingTab === t.id,
              'drop-before': dropMark?.id === t.id && !dropMark.after,
              'drop-after': dropMark?.id === t.id && dropMark.after,
            }"
            :data-tab-id="t.id"
            draggable="true"
            title="Drag to move this tab. On a touch screen, hold it first."
            @click="statusFilter = t.id as StatusTab"
            @dragstart="tabDragStart($event, t.id)"
            @dragover="tabDragOver($event, t.id)"
            @dragleave="dropMark?.id === t.id && (dropMark = null)"
            @drop.prevent="tabDrop(t.id)"
            @dragend="tabDragEnd"
            @touchstart.passive="tabTouch.touchStart($event, t.id)"
            @touchmove="tabTouch.touchMove"
            @touchend="tabTouch.touchEnd"
            @touchcancel="tabTouch.touchCancel"
            @contextmenu.prevent
          >
            {{ t.label }}
            <span class="n">{{ statusCounts[t.id] ?? 0 }}</span>
          </button>
        </div>
        <button
          type="button"
          class="tabs-edit"
          title="Make your own tabs, pick what each one shows, hide ones you never use"
          aria-label="Edit tabs"
          @click="showTabsEditor = true"
        >
          <svg
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
          </svg>
          <span class="tabs-edit-label">Edit tabs</span>
        </button>
      </div>
      <Teleport to="body">
        <GameTabsDialog
          v-if="showTabsEditor"
          :tag-options="tabTagOptions"
          :source-options="tabSourceOptions"
          :collection-options="tabCollectionOptions"
          :games="games"
          @close="showTabsEditor = false"
          @games-changed="loadGames"
        />
      </Teleport>

      <div v-if="activeFilterPills.length" class="active-filter-pills">
        <button
          v-for="pill in activeFilterPills"
          :key="pill.key"
          type="button"
          class="filter-pill"
          :title="`Remove ${pill.label} filter`"
          @click="pill.clear()"
        >
          {{ pill.label }} <span class="filter-pill-x">✕</span>
        </button>
        <button
          type="button"
          class="filter-pill-clear-all"
          @click="clearAllFilters"
        >
          Clear all
        </button>
      </div>

      <p v-if="loading" class="empty-state">Loading…</p>
      <p v-else-if="error" class="empty-state error">{{ error }}</p>

      <div v-else-if="isEmpty" class="empty-state rich">
        <svg
          v-if="!hasAnyGames"
          viewBox="0 0 24 24"
          width="48"
          height="48"
          fill="none"
          stroke="currentColor"
          stroke-width="1.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M3 9h18" />
          <path d="M8 13h.01M12 13h.01M16 13h.01" />
        </svg>
        <h3 v-if="!hasAnyGames">Your library is empty</h3>
        <template v-if="hasAnyGames && emptyHoldingTab">
          <h3>Nothing in {{ emptyHoldingTab.name }} yet</h3>
          <p>
            Right-click a game (or swipe left on it on a phone) and pick Move to
            tab, or select several and use Move to tab.
          </p>
          <button type="button" class="btn-outline" @click="startPickingForTab">
            Pick games
          </button>
        </template>
        <p v-else>
          {{
            hasAnyGames
              ? "Nothing matches. Try a different filter or search."
              : "Add your first game to get started."
          }}
        </p>
        <div v-if="searchSuggestions.length" class="search-suggestions">
          <span>Did you mean:</span>
          <button
            v-for="s in searchSuggestions"
            :key="s"
            type="button"
            class="search-suggestion-item"
            @click="searchQuery = s"
          >
            {{ s }}
          </button>
        </div>
        <button
          v-if="hasAnyGames && !emptyHoldingTab"
          type="button"
          class="btn-outline"
          @click="clearAllFilters"
        >
          Clear filters
        </button>
        <template v-else-if="!hasAnyGames">
          <button type="button" class="btn-solid" @click="openAddModal">
            + Add Game
          </button>
          <ul class="empty-hint-list">
            <li>
              Add a game manually, or connect Steam, Epic Games or PlayStation
              in Settings to sync a library
            </li>
            <li>
              Drop screenshots or files into Upload and assign them to a game
              later
            </li>
          </ul>
        </template>
      </div>

      <template v-else>
        <div
          v-if="viewMode === 'cards'"
          class="grid-virtual-container"
          :style="{ height: rowVirtualizer.getTotalSize() + 'px' }"
        >
          <div
            v-for="virtualRow in rowVirtualizer.getVirtualItems()"
            :key="virtualRow.index"
            :ref="(el) => rowVirtualizer.measureElement(el as HTMLElement)"
            :data-index="virtualRow.index"
            class="grid-row"
            :style="{
              transform: `translateY(${virtualRow.start}px)`,
              gridTemplateColumns: `repeat(${CARD_COLUMNS}, 1fr)`,
            }"
          >
            <GameCard
              v-for="(game, colIndex) in cardsInRow(virtualRow.index)"
              :key="game.id"
              :game="game"
              :rank="rankByGameId.get(game.id) ?? null"
              :select-mode="selectMode"
              :selected="selectedIds.has(game.id)"
              :keyboard-focused="
                gridFocusIndex === virtualRow.index * CARD_COLUMNS + colIndex
              "
              @edit="openEditModal"
              @add-to-collection="handleAddToCollection"
              @toggle-select="toggleSelect"
              @changed="onCardChanged"
              @move-to-tab="moveOne"
            />
          </div>
        </div>

        <div v-else-if="viewMode === 'list'" class="list-view">
          <div v-if="filteredGames.length" class="list-header">
            <span></span>
            <button
              type="button"
              class="sort-head left"
              :class="{ active: sortBy === 'name' }"
              @click="sortBy = 'name'"
            >
              Name
            </button>
            <span></span>
            <button
              type="button"
              class="sort-head"
              :class="{ active: sortBy === 'playtime' }"
              @click="sortBy = 'playtime'"
            >
              Playtime
            </button>
            <button
              type="button"
              class="sort-head"
              :class="{ active: sortBy === 'rating' }"
              @click="sortBy = 'rating'"
            >
              Rating
            </button>
            <span>Rank</span>
            <button
              type="button"
              class="sort-head"
              :class="{ active: sortBy === 'neglected' }"
              @click="sortBy = 'neglected'"
            >
              Last played
            </button>
            <span>Released</span>
            <span>Status</span>
          </div>
          <div
            v-for="game in filteredGames"
            :key="game.id"
            class="list-row"
            @click="selectMode ? toggleSelect(game) : openGame(game)"
          >
            <div class="list-thumb-wrap">
              <img
                class="list-cover"
                :src="game.coverImageUrl"
                alt=""
                loading="lazy"
                decoding="async"
              />
              <div
                v-if="selectMode"
                class="select-checkbox"
                :class="{ checked: selectedIds.has(game.id) }"
                @click.stop="toggleSelect(game)"
              >
                <CheckIcon v-if="selectedIds.has(game.id)" />
              </div>
            </div>
            <div class="list-title-col">
              <div class="list-title">{{ game.title }}</div>
              <div class="list-sub">
                {{ game.tags[0] ?? "No genre"
                }}<template v-if="game.platforms[0]">
                  · {{ game.platforms[0].platform }}</template
                >
              </div>
            </div>
            <div class="icon-cluster">
              <button
                type="button"
                class="icon-btn"
                :class="{ active: game.favorite }"
                :title="
                  game.favorite ? 'Remove from favorites' : 'Add to favorites'
                "
                @click.stop="toggleFavorite(game)"
              >
                <HeartIcon :filled="game.favorite" />
              </button>
              <button
                type="button"
                class="icon-btn"
                title="Add to collection"
                @click.stop="handleAddToCollection(game)"
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                </svg>
              </button>
              <button
                type="button"
                class="icon-btn"
                title="Edit"
                @click.stop="openEditModal(game)"
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                </svg>
              </button>
            </div>
            <div class="stat-cell strong">
              {{ totalPlaytime(game) === "N/A" ? "–" : totalPlaytime(game) }}
            </div>
            <div class="score-cell" :class="{ empty: !computeScore(game) }">
              {{
                computeScore(game)
                  ? `★ ${computeScore(game)!.sum.toFixed(1)}`
                  : "–"
              }}
            </div>
            <div class="rank-cell">
              <span v-if="rankByGameId.get(game.id)" class="rank-badge"
                >#{{ rankByGameId.get(game.id) }}</span
              >
              <span v-else class="rank-empty">–</span>
            </div>
            <div class="stat-cell">
              {{
                gameLastPlayed(game)
                  ? new Date(gameLastPlayed(game)!).toLocaleDateString()
                  : "–"
              }}
            </div>
            <div class="stat-cell">
              {{ game.releaseDate ? formatDisplayDate(game.releaseDate) : "–" }}
            </div>
            <div class="status-cell">
              <span
                class="status-pill"
                :class="`st-${game.status.replace(' ', '-')}`"
                >{{ game.status }}</span
              >
            </div>
          </div>
        </div>

        <div v-else class="detail-view">
          <div class="detail-list">
            <button
              v-for="game in filteredGames"
              :key="game.id"
              type="button"
              class="detail-list-item"
              :class="{ active: selectedGame?.id === game.id }"
              @click="selectedGame = game"
            >
              <img
                class="detail-list-thumb"
                :src="game.coverImageUrl"
                alt=""
                loading="lazy"
                decoding="async"
              />
              <span>{{ game.title }}</span>
            </button>
          </div>

          <Transition name="preview-fade" mode="out-in">
            <div
              v-if="selectedGame"
              :key="selectedGame.id"
              class="detail-preview"
            >
              <div
                class="preview-banner"
                :style="{
                  backgroundImage: `url(${sizedAssetUrl(selectedGame.bannerImageUrl, 800)})`,
                }"
              >
                <div class="preview-banner-overlay"></div>
              </div>
              <div class="preview-info">
                <h2>{{ selectedGame.title }}</h2>
                <div class="preview-meta">
                  <span class="preview-badge">{{ selectedGame.status }}</span>
                  <span
                    v-if="computeScore(selectedGame)"
                    class="preview-badge score"
                  >
                    ★ {{ computeScore(selectedGame)!.sum.toFixed(1) }}
                  </span>
                  <span class="preview-badge">{{
                    totalPlaytime(selectedGame)
                  }}</span>
                </div>
                <div class="preview-details">
                  <div v-if="selectedGame.developer" class="preview-detail-row">
                    <span class="preview-detail-label">Developer</span>
                    <span>{{ selectedGame.developer }}</span>
                  </div>
                  <div v-if="selectedGame.publisher" class="preview-detail-row">
                    <span class="preview-detail-label">Publisher</span>
                    <span>{{ selectedGame.publisher }}</span>
                  </div>
                  <div v-if="selectedGame.series" class="preview-detail-row">
                    <span class="preview-detail-label">Series</span>
                    <span>{{ selectedGame.series }}</span>
                  </div>
                  <div v-if="selectedGame.source" class="preview-detail-row">
                    <span class="preview-detail-label">Source</span>
                    <span>{{ selectedGame.source }}</span>
                  </div>
                  <div v-if="selectedGame.ageRating" class="preview-detail-row">
                    <span class="preview-detail-label">Age Rating</span>
                    <span>{{ selectedGame.ageRating }}</span>
                  </div>
                  <div
                    v-if="selectedGame.releaseDate"
                    class="preview-detail-row"
                  >
                    <span class="preview-detail-label">Released</span>
                    <span>{{
                      formatDisplayDate(selectedGame.releaseDate)
                    }}</span>
                  </div>
                  <div
                    v-if="activePriority(selectedGame) !== null"
                    class="preview-detail-row"
                  >
                    <span class="preview-detail-label">Priority</span>
                    <span>{{
                      priorityLabel(activePriority(selectedGame)!)
                    }}</span>
                  </div>
                  <div v-if="selectedGame.dateAdded" class="preview-detail-row">
                    <span class="preview-detail-label">Added</span>
                    <span>{{
                      new Date(selectedGame.dateAdded).toLocaleDateString()
                    }}</span>
                  </div>
                  <div
                    v-if="selectedGame.platforms.length"
                    class="preview-detail-row"
                  >
                    <span class="preview-detail-label">Platforms</span>
                    <div class="preview-platforms">
                      <div
                        v-for="p in selectedGame.platforms"
                        :key="p.platform"
                      >
                        {{ p.platform }}:
                        {{ Math.round(p.playtimeMinutes / 60) }}h
                        <span v-if="p.completionPercent !== null"
                          >· {{ p.completionPercent }}%</span
                        >
                      </div>
                    </div>
                  </div>
                  <div
                    v-if="selectedGame.tags.length"
                    class="preview-detail-row"
                  >
                    <span class="preview-detail-label">Tags</span>
                    <span class="preview-pills">
                      <span
                        v-for="tag in selectedGame.tags"
                        :key="tag"
                        class="preview-pill"
                        >{{ tag }}</span
                      >
                    </span>
                  </div>
                  <div
                    v-if="selectedGame.features.length"
                    class="preview-detail-row"
                  >
                    <span class="preview-detail-label">Features</span>
                    <span class="preview-pills">
                      <span
                        v-for="f in selectedGame.features"
                        :key="f"
                        class="preview-pill"
                        >{{ f }}</span
                      >
                    </span>
                  </div>
                  <div
                    v-if="selectedGame.links.length"
                    class="preview-detail-row"
                  >
                    <span class="preview-detail-label">Links</span>
                    <div class="preview-links">
                      <a
                        v-for="link in selectedGame.links"
                        :key="link.url"
                        :href="link.url"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {{ link.label }}
                      </a>
                    </div>
                  </div>
                  <div
                    v-if="
                      selectedGame.ownership.format ||
                      selectedGame.ownership.price !== null
                    "
                    class="preview-detail-row"
                  >
                    <span class="preview-detail-label">Ownership</span>
                    <span>
                      {{ selectedGame.ownership.format ?? "N/A" }}
                      <span v-if="selectedGame.ownership.price !== null">
                        · {{ selectedGame.ownership.priceCurrency ?? "USD" }}
                        {{ selectedGame.ownership.price.toFixed(2) }}
                      </span>
                    </span>
                  </div>
                  <div
                    v-if="selectedGame.folderLocation"
                    class="preview-detail-row"
                  >
                    <span class="preview-detail-label">Folder</span>
                    <span>{{ selectedGame.folderLocation }}</span>
                  </div>
                </div>
                <div
                  v-if="selectedGameDescriptionHtml"
                  class="preview-description-html"
                  v-html="selectedGameDescriptionHtml"
                ></div>
                <div class="preview-actions">
                  <button
                    type="button"
                    class="primary-button"
                    @click="openGame(selectedGame)"
                  >
                    Open Full Page
                  </button>
                  <button
                    type="button"
                    class="secondary-button"
                    @click="openEditModal(selectedGame)"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    class="icon-button"
                    title="Add to collection"
                    @click="handleAddToCollection(selectedGame)"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      width="16"
                      height="16"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <path
                        d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"
                      />
                    </svg>
                  </button>
                  <button
                    type="button"
                    class="icon-button"
                    :class="{ active: selectedGame.favorite }"
                    :title="
                      selectedGame.favorite
                        ? 'Remove from favorites'
                        : 'Add to favorites'
                    "
                    @click="toggleFavorite(selectedGame)"
                  >
                    <HeartIcon :filled="selectedGame.favorite" />
                  </button>
                </div>
              </div>
            </div>
          </Transition>
          <p v-if="!selectedGame" class="empty-row">
            Select a game to preview it.
          </p>
        </div>
      </template>

      <!-- the page content is its own layer, so its windows go to the top of
           the page or the page's header bar would cover them -->
      <Teleport to="body">
        <GameEditAll
          v-if="showEditAll"
          @close="showEditAll = false"
          @saved="reloadSoon"
        />
        <GameBulkAdd
          v-if="showBulkAdd"
          :owned="ownedGames"
          :paused="!!quickEditGame || showFormModal"
          @close="showBulkAdd = false"
          @edit="editFromBulk"
        />
        <GameQuickAdd
          v-if="showQuickAdd"
          @close="showQuickAdd = false"
          @added="onQuickAdded"
          @manual="openManualAdd"
        />
        <GameQuickEdit
          v-if="quickEditGame"
          :game="quickEditGame"
          @close="quickEditGame = null"
          @saved="onQuickEdited"
          @more="openFullEdit"
        />
        <GameFormModal
          v-if="showFormModal"
          :game="editingGame"
          @close="showFormModal = false"
          @saved="onGameSaved"
          @delete="onDeleteFromModal"
        />

        <CollectionPickerModal
          v-if="collectionPickerGame"
          :game="collectionPickerGame"
          @close="collectionPickerGame = null"
          @added="onCollectionAdded"
        />
        <MoveToTabDialog
          v-if="moving"
          :games="moving.games"
          @close="moving = null"
          @moved="onMoved"
        />
        <CollectionPickerModal
          v-if="bulkPickerGames"
          :games="bulkPickerGames"
          @close="bulkPickerGames = null"
          @added="onBulkCollectionAdded"
        />

        <BulkEditModal
          v-if="showBulkEditModal"
          :game-ids="Array.from(selectedIds)"
          :games="games.filter((g) => selectedIds.has(g.id))"
          @close="showBulkEditModal = false"
          @saved="onBulkEditSaved"
        />

        <RandomGamePicker
          v-if="showRandomPicker"
          :games="games"
          @close="showRandomPicker = false"
        />
      </Teleport>

      <div
        v-if="deletingGame"
        class="confirm-backdrop"
        @click.self="deletingGame = null"
      >
        <div class="confirm-dialog">
          <h3>Delete {{ deletingGame.title }}?</h3>
          <p>
            Moved to trash, recoverable for 7 days from Settings, then purged
            for good.
          </p>
          <div v-if="deleteError" class="confirm-error">{{ deleteError }}</div>
          <div class="confirm-actions">
            <button
              type="button"
              class="secondary-button"
              @click="deletingGame = null"
            >
              Cancel
            </button>
            <button
              type="button"
              class="danger-button"
              :disabled="deleting"
              @click="confirmDelete"
            >
              {{ deleting ? "Deleting…" : "Delete" }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </main>
</template>

<style scoped>
.library {
  position: relative;
  font-family: system-ui, sans-serif;
  background: var(--ui-bg);
  min-height: 100vh;
  color: var(--ui-heading);
  overflow-x: hidden;
}
/* List + preview mode: the page itself doesn't scroll, only the list and
   preview panes do, via their own overflow-y (see .detail-list/.detail-preview) */
.library.locked {
  height: 100vh;
  overflow-y: hidden;
  box-sizing: border-box;
}
/* let the panels stretch to fill whatever room is actually left below the
   header/filters, instead of guessing that height with a fixed calc() */
.library.locked .content {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.library.locked .detail-view {
  flex: 1;
  height: auto;
  min-height: 0;
}
.content {
  position: relative;
  z-index: 1;
  padding: 24px 24px 24px 48px;
  box-sizing: border-box;
}
@media (max-width: 720px) {
  .content {
    padding: 16px 14px 24px;
  }
}
.library {
  --bg: var(--ui-bg);
  --surface: var(--ui-surface);
  --surface-2: var(--ui-surface-2);
  --border: var(--ui-border);
  --border-soft: var(--ui-border-soft);
  --accent: var(--ui-accent);
  --accent-soft: var(--ui-accent-soft);
  --accent-line: var(--ui-accent-line);
  --text: var(--ui-text);
  --text-dim: var(--ui-dim);
  --text-faint: #666;
  --good: var(--ui-good);
  --good-soft: color-mix(in srgb, var(--ui-good) 16%, transparent);
  --hold: var(--ui-info);
  --hold-soft: color-mix(in srgb, var(--ui-info) 16%, transparent);
  --dropped: var(--ui-danger-muted);
  --dropped-soft: color-mix(in srgb, var(--ui-danger-muted) 16%, transparent);
  --plan: #9d8cd9;
  --plan-soft: rgba(157, 140, 217, 0.16);
}
.page-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.page-head h1 {
  font-weight: 800;
  font-size: 1.7rem;
  margin: 0;
}
.page-head .sub {
  color: var(--text-faint);
  font-size: 0.85rem;
  margin-top: 4px;
}
.head-actions {
  display: flex;
  gap: 8px;
}
.select-btn {
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-dim);
  border-radius: 8px;
  padding: 0 16px;
  height: 38px;
  font-family: inherit;
  font-size: 0.85rem;
  font-weight: 700;
  cursor: pointer;
}
.select-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.select-btn.on {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--accent);
}
.toolbar {
  margin-top: 16px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.search-wrap {
  position: relative;
  flex: 1;
  min-width: 140px;
  max-width: 340px;
}
.search-wrap > svg {
  position: absolute;
  left: 11px;
  top: 50%;
  transform: translateY(-50%);
  width: 15px;
  height: 15px;
  color: var(--text-faint);
  pointer-events: none;
}
.search-input {
  box-sizing: border-box;
  height: 38px;
  width: 100%;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: 8px;
  padding: 0 12px 0 34px;
  font-family: inherit;
  font-size: 0.85rem;
}
.search-input:focus {
  outline: none;
  border-color: var(--accent-line);
}
.sort-select,
.filter-select {
  box-sizing: border-box;
  height: 38px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: 8px;
  padding: 0 12px;
  font-family: inherit;
  font-size: 0.85rem;
  cursor: pointer;
}
.sort-select:focus,
.filter-select:focus {
  outline: none;
  border-color: var(--accent-line);
}
.filter-btn {
  box-sizing: border-box;
  height: 38px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-dim);
  border-radius: 8px;
  padding: 0 14px;
  font-family: inherit;
  font-size: 0.85rem;
  font-weight: 700;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 6px;
}
.filter-btn.active-filter {
  border-color: var(--accent-line);
  color: var(--accent);
}
.filter-btn .count {
  background: var(--accent);
  color: var(--ui-on-accent);
  border-radius: 999px;
  font-size: 0.66rem;
  font-weight: 800;
  padding: 1px 6px;
}
.status-tabs {
  margin-top: 14px;
  margin-bottom: 20px;
  display: flex;
  align-items: stretch;
  gap: 8px;
  border-bottom: 1px solid var(--border-soft);
}
.status-tabs-scroll {
  flex: 1;
  min-width: 0;
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  /* the bottom border of the open tab sits on the row's own line */
  margin-bottom: -1px;
}
.status-tabs-scroll::-webkit-scrollbar {
  display: none;
}
.status-tabs-scroll.more-right {
  mask-image: linear-gradient(to right, #000 calc(100% - 40px), transparent);
}
.status-tabs-scroll.more-left {
  mask-image: linear-gradient(to left, #000 calc(100% - 40px), transparent);
}
.status-tabs-scroll.more-left.more-right {
  mask-image: linear-gradient(
    to right,
    transparent,
    #000 40px,
    #000 calc(100% - 40px),
    transparent
  );
}
.tabs-edit {
  flex: 0 0 auto;
  align-self: center;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  margin-bottom: 4px;
  border: 1px solid var(--border-soft);
  border-radius: 8px;
  background: transparent;
  color: var(--text-dim);
  font-family: inherit;
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
}
.tabs-edit:hover {
  color: var(--text);
  border-color: var(--border);
}
@media (max-width: 600px) {
  .tabs-edit {
    padding: 7px;
  }
  .tabs-edit-label {
    display: none;
  }
}
.status-tab {
  flex: 0 0 auto;
  white-space: nowrap;
  background: transparent;
  border: none;
  color: var(--text-dim);
  font-family: inherit;
  font-size: 0.82rem;
  font-weight: 600;
  padding: 10px 14px;
  cursor: pointer;
  border-bottom: 2px solid transparent;
  display: flex;
  align-items: center;
  gap: 7px;
  /* holding a tab to move it should not select its text or open a menu */
  user-select: none;
  -webkit-touch-callout: none;
  text-transform: capitalize;
}
.status-tab.active {
  color: var(--text);
  border-bottom-color: var(--accent);
}
.status-tab.dragging {
  opacity: 0.4;
}
.status-tab.drop-before {
  box-shadow: inset 2px 0 0 var(--accent);
}
.status-tab.drop-after {
  box-shadow: inset -2px 0 0 var(--accent);
}
.status-tab .n {
  font-variant-numeric: tabular-nums;
  color: var(--text-faint);
  font-weight: 500;
}
.status-tab.active .n {
  color: var(--text-dim);
}
.platform-genre-group {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.recent-searches-dropdown {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  width: 220px;
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  padding: 6px;
  box-shadow: 0 12px 32px
    color-mix(in srgb, var(--ui-scrim-base) 45%, transparent);
  z-index: 20;
}
.recent-searches-label {
  color: var(--ui-faint-2);
  font-size: 10.5px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 4px 8px 6px;
}
.recent-search-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  background: none;
  border: none;
  color: var(--ui-text-soft);
  font-size: 13px;
  text-align: left;
  padding: 7px 8px;
  border-radius: 6px;
  cursor: pointer;
}
.recent-search-item:hover {
  background: color-mix(in srgb, var(--ui-wash-base) 6%, transparent);
}
.recent-search-remove {
  color: var(--ui-faint);
  font-size: 11px;
  padding: 2px 4px;
  border-radius: 4px;
}
.recent-search-remove:hover {
  color: var(--ui-error-text);
}
.select-button-wrap,
.presets-wrap {
  position: relative;
}
.presets-dropdown {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  width: 220px;
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  padding: 6px;
  box-shadow: 0 12px 32px
    color-mix(in srgb, var(--ui-scrim-base) 45%, transparent);
  z-index: 20;
}
.preset-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  background: none;
  border: none;
  color: var(--ui-text-soft);
  font-size: 13px;
  text-align: left;
  padding: 8px;
  border-radius: 6px;
  cursor: pointer;
}
.preset-item:hover {
  background: color-mix(in srgb, var(--ui-wash-base) 6%, transparent);
}
.preset-remove {
  color: var(--ui-faint);
  font-size: 11px;
  padding: 2px 4px;
  border-radius: 4px;
}
.preset-remove:hover {
  color: var(--ui-error-text);
}
.preset-empty {
  color: var(--ui-faint);
  font-size: 12px;
  padding: 8px;
  margin: 0;
}
.preset-save {
  display: block;
  width: 100%;
  background: color-mix(in srgb, var(--ui-accent) 12%, transparent);
  border: none;
  color: var(--ui-accent);
  font-size: 12.5px;
  font-weight: 600;
  text-align: left;
  padding: 8px;
  border-radius: 6px;
  cursor: pointer;
  margin-top: 4px;
}
.preset-save:hover {
  background: color-mix(in srgb, var(--ui-accent) 20%, transparent);
}
.first-use-hint {
  position: absolute;
  top: calc(100% + 8px);
  left: 0;
  width: 240px;
  background: var(--surface);
  border: 1px solid var(--accent-line);
  border-radius: 10px;
  padding: 12px 14px;
  box-shadow: 0 12px 32px
    color-mix(in srgb, var(--ui-scrim-base) 45%, transparent);
  z-index: 20;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.first-use-hint span {
  color: var(--text);
  font-size: 0.82rem;
  line-height: 1.5;
}
.first-use-hint-dismiss {
  align-self: flex-end;
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
  color: var(--accent);
  border-radius: 7px;
  padding: 5px 10px;
  font-family: inherit;
  font-size: 0.75rem;
  font-weight: 700;
  cursor: pointer;
}
/* anchored to Select, the tip ran off a phone screen */
@media (max-width: 600px) {
  .first-use-hint {
    position: fixed;
    top: auto;
    left: 16px;
    right: 16px;
    bottom: 16px;
    width: auto;
  }
}
.density-toggle {
  display: flex;
  gap: 2px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 3px;
  box-sizing: border-box;
}
.density-button {
  background: none;
  border: none;
  color: var(--text-faint);
  width: 26px;
  height: 26px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 0.7rem;
  font-weight: 700;
}
.density-button:hover {
  color: var(--text);
  background: color-mix(in srgb, var(--ui-wash-base) 6%, transparent);
}
.density-button.active {
  color: var(--ui-on-accent);
  background: var(--accent);
}
.active-filter-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin: -6px 0 16px;
}
.filter-pill {
  display: flex;
  align-items: center;
  gap: 6px;
  background: color-mix(in srgb, var(--ui-accent) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--ui-accent) 35%, transparent);
  color: #f0c896;
  border-radius: 999px;
  padding: 5px 10px 5px 12px;
  font-size: 12px;
  cursor: pointer;
}
.filter-pill:hover {
  background: color-mix(in srgb, var(--ui-accent) 20%, transparent);
}
.filter-pill-x {
  color: var(--ui-accent);
  font-size: 10px;
}
.filter-pill-clear-all {
  background: none;
  border: none;
  color: var(--ui-faint-2);
  font-size: 12px;
  text-decoration: underline;
  cursor: pointer;
  padding: 5px 4px;
}
.filter-pill-clear-all:hover {
  color: var(--ui-text-soft);
}
.search-suggestions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  color: var(--text-dim);
  font-size: 0.82rem;
  margin-top: -8px;
}
.search-suggestion-item {
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: 999px;
  padding: 5px 12px;
  font-family: inherit;
  font-size: 0.78rem;
  cursor: pointer;
}
.search-suggestion-item:hover {
  border-color: var(--accent-line);
  color: var(--accent);
}
.empty-hint-list {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  text-align: left;
  max-width: 420px;
}
.empty-hint-list li {
  color: var(--text-dim);
  font-size: 0.78rem;
  line-height: 1.5;
  background: var(--surface);
  border: 1px solid var(--border-soft);
  border-radius: 8px;
  padding: 8px 12px;
}
.filter-select:hover {
  border-color: var(--ui-border-hover);
}
.filter-select {
  appearance: none;
  -webkit-appearance: none;
  padding-right: 34px;
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'><path d='M1 1l4 4 4-4' stroke='%23999' stroke-width='1.5' fill='none' stroke-linecap='round' stroke-linejoin='round'/></svg>");
  background-repeat: no-repeat;
  background-position: right 16px center;
}
/* fixed 10-per-row grid, column width only depends on the container, never
   on how many games there are, so adding one more game just starts filling
   the next row instead of resizing every existing card */
.grid-virtual-container {
  position: relative;
  width: 100%;
}
.grid-row {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  display: grid;
  grid-template-columns: repeat(10, 1fr);
  gap: 14px;
  padding-bottom: 14px;
}
.grid-row :deep(.game-card-wrap) {
  width: auto;
  min-width: 0;
}

/* Advanced filters */
.bulk-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 12px;
  padding: 10px 16px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
  border-radius: 10px;
}
.bulk-toolbar .count {
  font-size: 0.85rem;
  font-weight: 700;
  color: var(--accent);
  white-space: nowrap;
}
.bulk-toolbar .btn-solid {
  margin-left: auto;
}
.btn-outline {
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text-dim);
  border-radius: 8px;
  padding: 0 16px;
  height: 36px;
  font-family: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
}
.btn-solid {
  background: var(--accent);
  border: none;
  color: var(--ui-on-accent);
  border-radius: 8px;
  padding: 0 16px;
  height: 36px;
  font-family: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
}
.btn-outline:disabled,
.btn-solid:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.move-notice {
  display: flex;
  align-items: center;
  gap: 12px;
}
.move-undo {
  margin-left: auto;
  padding: 2px 10px;
  border: 1px solid color-mix(in srgb, var(--ui-success) 45%, transparent);
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.move-undo:hover {
  background: color-mix(in srgb, var(--ui-success) 16%, transparent);
}
.form-success.bulk-success {
  color: var(--ui-good-text);
  font-size: 13px;
  background: color-mix(in srgb, var(--ui-success) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--ui-success) 30%, transparent);
  border-radius: 8px;
  padding: 8px 12px;
  margin-bottom: 20px;
}
.select-checkbox {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: rgba(10, 10, 10, 0.8);
  border: 1.5px solid color-mix(in srgb, var(--ui-wash-base) 45%, transparent);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  color: var(--accent, var(--ui-accent));
  font-size: 0.85rem;
  font-weight: 800;
  position: absolute;
  top: 6px;
  left: 6px;
  z-index: 4;
}
.select-checkbox.checked {
  background: var(--accent, var(--ui-accent));
  border-color: var(--accent, var(--ui-accent));
  color: var(--ui-on-accent);
}
.advanced-panel {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 14px;
  margin-top: 10px;
  padding: 14px 16px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
}
.advanced-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.advanced-field-wide {
  grid-column: 1 / -1;
}
.tags-multiselect {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.tag-chip {
  box-sizing: border-box;
  height: 28px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--text-dim);
  border-radius: 999px;
  padding: 0 12px;
  font-size: 0.76rem;
  font-weight: 700;
  cursor: pointer;
}
.tag-chip:hover {
  border-color: var(--ui-border-hover);
}
.tag-chip.active {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--accent);
}
/* a chip that leaves games out reads differently from one that picks them */
.tag-chip.hide-chip.active {
  background: color-mix(in srgb, var(--ui-error) 14%, transparent);
  border-color: color-mix(in srgb, var(--ui-error) 55%, transparent);
  color: var(--ui-error);
  text-decoration: line-through;
}
.advanced-field label {
  color: var(--text-dim);
  font-size: 0.7rem;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.advanced-field .combobox,
.advanced-field .filter-select {
  width: 100%;
}
.advanced-toggles {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding-top: 6px;
  border-top: 1px solid var(--ui-surface-2);
  margin-top: 4px;
}
.toggle-chip {
  box-sizing: border-box;
  height: 28px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--text-dim);
  border-radius: 999px;
  padding: 0 12px;
  font-size: 0.76rem;
  font-weight: 700;
  cursor: pointer;
}
.toggle-chip:hover {
  border-color: var(--ui-border-hover);
}
.toggle-chip.active {
  color: var(--accent);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.clear-advanced {
  margin-left: auto;
  background: none;
  border: none;
  color: var(--ui-dim-3);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: underline;
}
.clear-advanced:hover:not(:disabled) {
  color: var(--ui-heading);
}
.clear-advanced:disabled {
  color: var(--ui-faint);
  cursor: not-allowed;
  text-decoration: none;
}

.empty-state {
  color: var(--text-faint);
  font-size: 0.9rem;
  padding: 40px 0;
  text-align: center;
}
.empty-state.error {
  color: var(--ui-error);
}
/* the first-run "library is empty" guide, which Media has no equivalent of */
.empty-state.rich {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 80px 20px;
}
.empty-state.rich svg {
  color: var(--border);
  margin-bottom: 10px;
}
.empty-state.rich h3 {
  margin: 0;
  color: var(--text);
  font-size: 1.05rem;
}
.empty-state.rich p {
  margin: 0 0 10px;
}

/* List view */
.list-view {
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-x: auto;
}
.list-header,
.list-row {
  display: grid;
  grid-template-columns:
    76px minmax(200px, 1fr)
    100px 84px 64px 46px 104px 104px 128px;
  align-items: center;
  gap: 20px;
  min-width: 1066px;
}
.list-header {
  padding: 0 16px 8px;
}
.list-header span,
.list-header .sort-head {
  color: var(--text-faint);
  font-size: 0.66rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  font-weight: 700;
  text-align: center;
}
/* the header's own colour above is as specific as the shared active rule, so the
   active column needs its own to show */
.list-header .sort-head:hover,
.list-header .sort-head.active {
  color: var(--accent);
}
.list-row {
  padding: 10px 16px;
  background: var(--surface);
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  cursor: pointer;
  transition: border-color 0.15s ease;
}
.list-row:hover {
  border-color: var(--accent-line);
}
.list-thumb-wrap {
  position: relative;
  width: 76px;
}
.list-cover {
  display: block;
  width: 76px;
  aspect-ratio: 2 / 3;
  object-fit: cover;
  border-radius: 6px;
  background: var(--surface-2);
}
.list-title-col {
  min-width: 0;
}
.list-title {
  font-weight: 700;
  font-size: 1.02rem;
  line-height: 1.3;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.list-sub {
  font-size: 0.72rem;
  color: var(--text-faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.icon-cluster {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.icon-btn {
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--text-faint);
  width: 28px;
  height: 28px;
  border-radius: 7px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}
.icon-btn svg {
  width: 12px;
  height: 12px;
}
.icon-btn:hover {
  border-color: var(--accent-line);
  color: var(--text);
}
.icon-btn.active {
  color: var(--accent);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.rank-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 5px;
  background: var(--accent-soft);
  color: var(--accent);
  border: 1px solid var(--accent-line);
  font-size: 0.68rem;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}
.rank-cell {
  display: flex;
  align-items: center;
  justify-content: center;
}
.rank-empty {
  color: var(--text-faint);
  font-size: 0.75rem;
}
.status-cell,
.stat-cell,
.score-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.stat-cell {
  font-size: 0.8rem;
  color: var(--text-dim);
}
.stat-cell.strong {
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--text);
}
.score-cell {
  font-size: 0.82rem;
  font-weight: 700;
  color: var(--accent);
  white-space: nowrap;
}
.score-cell.empty {
  justify-self: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 5px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--text-faint);
  font-weight: 600;
}
.status-pill {
  display: inline-block;
  width: 128px;
  text-align: center;
  background: var(--surface-2);
  color: var(--text-dim);
  padding: 5px 10px;
  border-radius: 999px;
  font-size: 0.6875rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.01em;
  white-space: nowrap;
}
.status-pill.st-playing {
  background: var(--accent-soft);
  color: var(--accent);
}
.status-pill.st-beaten,
.status-pill.st-mastered,
.status-pill.st-played {
  background: var(--good-soft);
  color: var(--good);
}
.status-pill.st-on-hold {
  background: var(--hold-soft);
  color: var(--hold);
}
.status-pill.st-dropped {
  background: var(--dropped-soft);
  color: var(--dropped);
}
.status-pill.st-backlog,
.status-pill.st-wishlist {
  background: var(--plan-soft);
  color: var(--plan);
}
.list-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 130px;
  flex-shrink: 0;
}
.icon-button {
  background: var(--surface-2);
  color: var(--text-faint);
  border: 1px solid var(--border);
  border-radius: 7px;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition:
    background 0.15s ease,
    color 0.15s ease,
    border-color 0.15s ease;
}
.icon-button svg {
  width: 16px;
  height: 16px;
}
.icon-button:hover {
  border-color: var(--accent-line);
  color: var(--text);
}
.icon-button.active {
  color: var(--accent);
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

/* Detail (list + preview) view, a bounded-height split panel so the list
   and the preview each get their own scrollbar instead of the whole page
   scrolling as one long column */
.detail-view {
  display: grid;
  grid-template-columns: 260px 1fr;
  gap: 20px;
  align-items: start;
  height: calc(100vh - 262px);
  min-height: 420px;
}
.detail-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
}
.detail-list-item {
  display: flex;
  align-items: center;
  gap: 12px;
  background: var(--surface);
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  padding: 8px 12px 8px 8px;
  cursor: pointer;
  color: var(--text);
  font-family: inherit;
  font-size: 0.85rem;
  font-weight: 700;
  text-align: left;
  transition: border-color 0.15s ease;
}
.detail-list-item:hover {
  border-color: var(--accent-line);
}
.detail-list-item.active {
  background: var(--accent-soft);
  border-color: var(--accent-line);
}
.detail-list-thumb {
  width: 40px;
  aspect-ratio: 2 / 3;
  object-fit: cover;
  border-radius: 6px;
  background: var(--surface-2);
  flex-shrink: 0;
}
.detail-preview {
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  background: var(--surface);
  height: 100%;
  overflow-y: auto;
}
.preview-banner {
  position: relative;
  height: 260px;
  background-color: var(--surface-2);
  background-size: cover;
  background-repeat: no-repeat;
  background-position: center;
}
.preview-banner-overlay {
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, transparent 40%, var(--surface) 100%);
}
.preview-info {
  padding: 20px;
}
.preview-info h2 {
  margin: 0 0 10px;
  font-size: 1.7rem;
  font-weight: 800;
  color: var(--text);
}
.preview-meta {
  display: flex;
  gap: 8px;
  margin-bottom: 14px;
}
.preview-badge {
  background: var(--surface-2);
  border: 1px solid var(--border);
  padding: 5px 12px;
  border-radius: 999px;
  font-size: 0.6875rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.01em;
  color: var(--text-dim);
  font-variant-numeric: tabular-nums;
}
.preview-details {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--border-soft);
}
.preview-platforms {
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: var(--text);
  font-size: 0.82rem;
}
.preview-links {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.preview-links a {
  color: var(--accent);
  font-size: 0.82rem;
  text-decoration: none;
}
.preview-links a:hover {
  text-decoration: underline;
}
.preview-detail-row {
  display: flex;
  gap: 10px;
  font-size: 0.82rem;
  color: var(--text);
  align-items: baseline;
}
.preview-detail-label {
  color: var(--text-faint);
  font-size: 0.66rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  min-width: 80px;
  flex-shrink: 0;
}
.preview-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.preview-pill {
  background: var(--surface-2);
  border: 1px solid var(--border);
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 0.7rem;
  color: var(--text-dim);
}
.preview-fade-enter-active,
.preview-fade-leave-active {
  transition: opacity 0.2s ease;
}
.preview-fade-enter-from,
.preview-fade-leave-to {
  opacity: 0;
}
.preview-badge.score {
  color: var(--accent);
}
.preview-description-html {
  color: var(--text-dim);
  line-height: 1.6;
  margin: 0 0 18px;
  max-width: 100%;
  overflow-wrap: break-word;
}
.preview-description-html :deep(img),
.preview-description-html :deep(video) {
  max-width: 100%;
  height: auto;
  border-radius: 8px;
  margin: 10px 0;
  display: block;
}
.preview-description-html :deep(h1),
.preview-description-html :deep(h2),
.preview-description-html :deep(h3) {
  margin: 18px 0 6px;
  font-size: 15px;
  font-weight: 700;
  color: var(--text);
}
.preview-description-html :deep(p) {
  margin: 0 0 12px;
}
.preview-description-html :deep(a) {
  color: var(--accent);
}
.preview-description-html :deep(ul) {
  padding-left: 20px;
  margin: 0 0 12px;
}
.preview-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
/* same buttons as the page header's Add game / Select */
.preview-actions .primary-button,
.preview-actions .secondary-button {
  height: 38px;
  padding: 0 18px;
  border-radius: 8px;
  font-family: inherit;
  font-size: 0.85rem;
  font-weight: 700;
}
.preview-actions .primary-button {
  background: var(--accent);
  color: var(--ui-on-accent);
}
.preview-actions .secondary-button {
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-dim);
}
.empty-row {
  color: var(--ui-faint-2);
  font-size: 14px;
}

/* Shared buttons */
.primary-button,
.secondary-button,
.small-button,
.danger-button {
  border: none;
  border-radius: 8px;
  padding: 9px 16px;
  font-weight: 600;
  cursor: pointer;
  font-size: 13px;
}
.primary-button {
  background: var(--ui-accent);
  color: #111;
}
.secondary-button,
.small-button {
  background: color-mix(in srgb, var(--ui-wash-base) 8%, transparent);
  color: var(--ui-heading);
}
.danger-button {
  background: color-mix(in srgb, var(--ui-danger) 18%, transparent);
  color: var(--ui-error-text);
}
.danger-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* Confirm dialog */
.confirm-backdrop {
  position: fixed;
  inset: 0;
  background: color-mix(in srgb, var(--ui-scrim-base) 65%, transparent);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 60;
}
.confirm-dialog {
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: 12px;
  padding: 22px;
  width: 100%;
  max-width: 360px;
  box-shadow: 0 24px 64px
    color-mix(in srgb, var(--ui-scrim-base) 60%, transparent);
}
.confirm-dialog h3 {
  margin: 0 0 8px;
}
.confirm-dialog p {
  margin: 0 0 16px;
  color: var(--ui-dim-3);
  font-size: 14px;
}
.confirm-error {
  color: var(--ui-error-text);
  font-size: 13px;
  margin-bottom: 12px;
}
.confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

/* Mobile, the list view's per-column widths and the detail view's fixed
   260px/1fr split were both designed against a desktop-width container and
   had never been checked below it: list rows squeezed the title (the one
   thing you actually need to read) to zero width, and the detail split
   crushed the preview pane to an unreadable sliver. List scrolls
   horizontally instead of losing the title; detail stacks into one column
   with a shorter, horizontally-scrolling game strip above the preview. */
@media (max-width: 760px) {
  /* Media's phone list: no header, cover and title side by side, every
     other cell stacked under the title. The two dates are dropped here
     since, stacked without their column headers, they'd be unlabeled. */
  .list-view {
    overflow-x: visible;
  }
  .list-header {
    display: none;
  }
  .list-header,
  .list-row {
    min-width: 0;
  }
  .list-row {
    grid-template-columns: 56px minmax(0, 1fr);
    gap: 6px 12px;
  }
  .list-row > *:nth-child(n + 3) {
    grid-column: 2;
    justify-self: start;
  }
  .list-row > *:nth-child(7),
  .list-row > *:nth-child(8) {
    display: none;
  }
  .list-thumb-wrap {
    width: 56px;
  }
  .list-cover {
    width: 100%;
  }
  .detail-view {
    grid-template-columns: 1fr;
    grid-template-rows: auto 1fr;
    height: auto;
  }
  .detail-list {
    flex-direction: row;
    overflow-x: auto;
    overflow-y: hidden;
    height: auto;
    padding-bottom: 6px;
  }
  .detail-list-item {
    flex-direction: column;
    text-align: center;
    width: 84px;
    flex-shrink: 0;
  }
  .detail-list-item span {
    font-size: 11px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    width: 100%;
  }
  .library.locked {
    height: auto;
    overflow-y: visible;
  }
  .library.locked .content {
    height: auto;
  }
}
</style>
