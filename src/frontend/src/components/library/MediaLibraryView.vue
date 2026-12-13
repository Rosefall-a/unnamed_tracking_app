<script setup lang="ts">
import TodayDatesButton from "../TodayDatesButton.vue";
import { getUi, hasUi, removeUi, setUi } from "../../state/uiState";
import "../../styles/shared/sortHead.css";
import { readSavedSort } from "../../utils/librarySort";
import type { LibrarySort } from "../../utils/librarySort";
import HeartIcon from "../HeartIcon.vue";
import {
  ref,
  computed,
  nextTick,
  reactive,
  watch,
  onMounted,
  onBeforeUnmount,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import CheckIcon from "../CheckIcon.vue";
import MediaTopBar from "../MediaTopBar.vue";
import QuickAddDialog from "./QuickAddDialog.vue";
import BulkAddDialog from "./BulkAddDialog.vue";
import RateManyDialog, { type RateItem } from "./RateManyDialog.vue";
import ListPickerModal from "../ListPickerModal.vue";
import LibraryEditor from "./LibraryEditor.vue";
import AddButton from "../AddButton.vue";
import { addToMediaList } from "../../services/mediaExtras";
import { useConfirm } from "../../state/dialog";
import { pendingCount, readScore, registerBulkAdd } from "../../state/bulkAdd";
import {
  numberText,
  type EditColumn,
  type EditRow,
  type EditValues,
} from "../../utils/libraryEdit";
import type { OwnedTitle } from "../../utils/ownedTitles";
import type { BrowseFilters, BrowsePage } from "../../services/browse";
import SegmentedTabs from "../SegmentedTabs.vue";
import type { SegmentOption } from "../SegmentedTabs.vue";
import { preferences } from "../../state/preferences";
import { findInLibrary } from "../../utils/mediaDuplicates";
import type { LibraryMatch } from "../../utils/mediaDuplicates";
import { matchesFilters } from "../../utils/libraryFilters";
import type { LibraryFilters } from "../../utils/libraryFilters";
import { blurOnLeave } from "../../utils/blurOnLeave";
import { useTabScroll } from "../../utils/tabScroll";
import {
  STATUS_BUCKETS,
  bucketCounts,
  statusBucket,
  statusBucketLabel,
  bucketToReal,
} from "../../utils/mediaStatus";

// A normalized view-model so this one component can drive Movies, TV
// Shows, and Anime without knowing about seasons, episode tables, or any
// other per-entity detail — each Library.vue page adapts its real
// entities into this shape and reacts to the events below.
export interface LibraryCardVM {
  id: string;
  // 0 to 100 when the card knows better than watched/total (a movie left off part way)
  progressPercent?: number | null;
  title: string;
  poster: string | null;
  status: string;
  favorite: boolean;
  score: number | null;
  personalRank: number | null;
  note: string | null;
  genres: string[];
  isEpisodic: boolean;
  watched: number;
  total: number | null;
  progressLabel: string;
  canAdvance: boolean;
  // No real "currently airing" data source is wired up for any of the
  // three entities yet (would need extending the TVmaze/AniList/TMDB
  // clients) — the field and its always-rendered-but-invisible tag stay
  // here so the capability and layout are ready the moment that data
  // exists, matching the mockup exactly rather than dropping the feature.
  airing?: boolean;
  // "New season" on a finished or paused show with a season you haven't started
  seasonTag?: string | null;
  // The real sub-format (e.g. "TV", "Movie", "OVA") when the entity
  // carries one — currently only Anime does (from AniList/Jikan). Falls
  // back to the generic per-kind typeLabel below when absent.
  format?: string | null;
  // Release/first-air year, shown right under the format label — null
  // when the underlying date is unknown.
  releaseYear: string | null;
  // when it was added to the library (ms), for sorting by recently added
  addedAt?: number | null;
  // when it was started and finished, as YYYY-MM-DD
  startDate?: string | null;
  endDate?: string | null;
  // 1 (most wanted) to 5, or null when unset or nothing is left to prioritize
  priority?: number | null;
  // other spellings of the title, so search finds any of them
  altTitles?: string[];
}

// what Select, Bulk add and Edit all change on a title; left out stays as it is
export interface TitleChange {
  status?: string;
  score?: number | null;
  favorite?: boolean;
  startDate?: string | null;
  endDate?: string | null;
  watched?: number;
}

export interface SearchResultVM {
  title: string;
  poster: string | null;
  description: string | null;
  episodeTotal: number | null;
  releaseYear: string | null;
  // the provider's own id, so adding it saves exactly this title
  providerId?: string | null;
  // the same title at the providers ("mal:5114"), to tell if you have it
  ids?: string[];
  // TMDB's id, when it was browsed there, so exactly it is read for details
  tmdbId?: string | null;
  // "TV", "Movie", "OVA"
  type?: string | null;
}

// a title that was just made, and anything worth checking about it
export interface CreatedTitle {
  id: string;
  note: string | null;
}

export interface QuickAddForm {
  status: string;
  watched: number;
  seen: boolean;
  score: number | null;
  startDate: string | null;
  endDate: string | null;
  // ask the providers nothing more while saving (Bulk add)
  quick?: boolean;
  // mark every episode of every season watched (Bulk add, as Completed)
  finishSeasons?: boolean;
}

export interface EditForm {
  status: string;
  score: number | null;
  watched: number;
  totalEpisodes: number | null;
  seen: boolean;
  // left out by a flow that does not touch the dates, so they stay as they are
  startDate?: string | null;
  endDate?: string | null;
}

// The pill/tab labels shown everywhere in this view come from the shared
// 5-value bucket set in utils/mediaStatus.ts — the pill's CSS modifier
// class is just the bucket key itself (see .pill.watching etc below).
const STATUSES = STATUS_BUCKETS;

const props = defineProps<{
  kind: "movie" | "tv" | "anime";
  addLabel: string;
  items: LibraryCardVM[];
  total: number;
  statusCounts: Record<string, number>;
  // library-wide leaderboard positions from the server
  scoreRanks?: Record<string, number>;
  loading: boolean;
  error: string | null;
  detailRoute: (id: string) => string;
  search: (
    query: string,
  ) => Promise<{ results: SearchResultVM[]; providerErrors: string[] }>;
  createFromResult: (
    result: SearchResultVM,
    form: QuickAddForm,
  ) => Promise<CreatedTitle>;
  // for Bulk add and Select: what you have, more about a result, and changing or
  // removing a title that may not be among the loaded ones
  owned: () => Promise<OwnedTitle[]>;
  browse: (
    filters: BrowseFilters,
    cursor: number,
  ) => Promise<BrowsePage<SearchResultVM>>;
  resultDetails: (result: SearchResultVM) => Promise<[string, string][]>;
  updateTitle: (id: string, change: TitleChange) => Promise<void>;
  // every title there is, for Edit all
  loadAll: () => Promise<LibraryCardVM[]>;
  removeTitle: (id: string) => Promise<void>;
}>();

const emit = defineEmits<{
  (e: "toggle-favorite", id: string): void;
  (e: "advance-episode", id: string): void;
  (e: "save-note", id: string, note: string | null): void;
  (e: "save-edit", id: string, form: EditForm): void;
  (e: "search", query: string): void;
  (
    e: "filters-change",
    filters: LibraryFilters & { statusBucket: string },
  ): void;
  (e: "load-more"): void;
}>();

const router = useRouter();
const route = useRoute();

function maybeLoadMore() {
  if (
    layout.value === "board" ||
    props.loading ||
    props.items.length >= props.total ||
    // what is already loaded is still being drawn a screenful at a time
    renderLimit.value < filteredItems.value.length
  )
    return;
  if (
    window.innerHeight + window.scrollY >=
    document.documentElement.scrollHeight - 1000
  ) {
    emit("load-more");
  }
}
onMounted(() =>
  window.addEventListener("scroll", maybeLoadMore, { passive: true }),
);
onBeforeUnmount(() => window.removeEventListener("scroll", maybeLoadMore));
watch(
  () => props.items.length,
  () => requestAnimationFrame(maybeLoadMore),
);

// The mockup's per-item "type" field (TV/Movie/OVA/Series/Anthology) has
// no real per-item equivalent — none of the three entities carry a
// sub-format string — so this renders a static per-page label instead,
// keeping the same element in the same place rather than dropping it.
const typeLabel = computed(() => {
  if (props.kind === "movie") return "Movie";
  if (props.kind === "tv") return "TV Series";
  return "Anime";
});

const LAYOUT_OPTIONS: SegmentOption[] = [
  {
    value: "list",
    label: "List",
    icon: '<line x1="8" y1="6" x2="21" y2="6" /><line x1="8" y1="12" x2="21" y2="12" /><line x1="8" y1="18" x2="21" y2="18" /><line x1="3" y1="6" x2="3.01" y2="6" /><line x1="3" y1="12" x2="3.01" y2="12" /><line x1="3" y1="18" x2="3.01" y2="18" />',
  },
  {
    value: "shelf",
    label: "Shelf",
    icon: '<rect x="3" y="3" width="7" height="18" rx="1" /><rect x="14" y="3" width="7" height="10" rx="1" />',
  },
  {
    value: "board",
    label: "Board",
    icon: '<rect x="3" y="4" width="6" height="16" rx="1" /><rect x="11" y="4" width="6" height="10" rx="1" /><rect x="19" y="4" width="2" height="7" rx="1" />',
  },
];

// ---- layout + filters ----
// List/Shelf/Board is a persisted, remembered choice — same idea as the
// Shelf card-size toggle below, so switching kinds or reloading doesn't
// reset it back to List every time. Stats is deliberately kept out of
// this persisted value: it's a separate lens on the data, not another
// layout choice, so opening it never overwrites what List/Shelf/Board
// was last set to, and leaving it returns to that remembered layout.
const layout = ref<"list" | "shelf" | "board">(
  getUi<"list" | "shelf" | "board" | null>("libraryLayout", null) ||
    preferences.value.library_default_layout,
);
// the server default arrives a moment after the first render
watch(
  () => preferences.value.library_default_layout,
  (v) => {
    if (!hasUi("libraryLayout")) layout.value = v;
  },
);
watch(layout, (v) => setUi("libraryLayout", v));
// Card size for the Shelf grid, same idea as Games' S/M/L density toggle
// — persisted so it doesn't reset every visit.
const shelfCardSize = ref<"compact" | "cozy" | "large">(
  getUi<"compact" | "cozy" | "large">("libraryShelfCardSize", "cozy") || "cozy",
);
watch(shelfCardSize, (v) => setUi("libraryShelfCardSize", v));
const shelfCardMinWidth = computed(() => {
  if (shelfCardSize.value === "compact") return "150px";
  if (shelfCardSize.value === "large") return "260px";
  return "200px";
});
// Board's cards are fixed-width flex items (each status is its own
// horizontally-scrolling row) rather than a minmax grid, so the same S/M/L
// preference maps to an explicit width instead.
const boardCardMinWidth = computed(() => {
  if (shelfCardSize.value === "compact") return 150;
  if (shelfCardSize.value === "large") return 260;
  return 196;
});
// The status tab survives a page refresh (nothing unmounts on reload) but is
// cleared when you leave the library, so coming back starts on All.
const statusKey = `libraryStatus:${props.kind}`;
function readSavedStatus(): string {
  return getUi<string>(statusKey, "all") || "all";
}
const activeStatus = ref<string>(readSavedStatus());
// the tab row scrolls sideways when the tabs do not fit (utils/tabScroll.ts)
const {
  scroller: tabScroller,
  moreLeft: tabsMoreLeft,
  moreRight: tabsMoreRight,
  measure: measureTabScroll,
} = useTabScroll(activeStatus);
watch(activeStatus, (v) => {
  setUi(statusKey, v);
});
onBeforeUnmount(() => {
  removeUi(statusKey);
});
const searchQuery = ref("");
let filterTimer: ReturnType<typeof setTimeout> | null = null;
function emitFilters() {
  if (filterTimer !== null) clearTimeout(filterTimer);
  filterTimer = setTimeout(() => {
    emit("filters-change", {
      ...filters.value,
      statusBucket: activeStatus.value,
      sort: sortKey.value,
    });
  }, 250);
}
type SortKey = LibrarySort;
const sortKey = ref<SortKey>(readSavedSort(props.kind));
watch(sortKey, (v) => {
  setUi(`librarySort:${props.kind}`, v);
});
// The server reads every page in the sort's own order (progress included), so
// the first page already holds the right titles and the rest load as you scroll.
const selectedGenres = ref<Set<string>>(new Set());
const genreMatchAll = ref(false);
const selectedFormats = ref<Set<string>>(new Set());
const onlyFavorites = ref(false);
const onlyUnrated = ref(false);
const onlyWithNote = ref(false);
const missingFinish = ref(false);
const minScore = ref<number | null>(null);
// kept as text: v-model on a number input would hand back a Number
const yearFrom = ref("");
const yearTo = ref("");
const filtersOpen = ref(false);
const SCORE_OPTIONS = [6, 7, 8, 9];

const allGenres = computed(() => {
  const set = new Set<string>();
  props.items.forEach((it) => it.genres.forEach((g) => set.add(g)));
  return [...set].sort();
});

const allFormats = computed(() => {
  const set = new Set<string>();
  props.items.forEach((it) => it.format && set.add(it.format));
  return [...set].sort();
});

// the number of separate filters in use, shown on the Filters button
const activeFilterCount = computed(
  () =>
    [
      selectedGenres.value.size > 0,
      selectedFormats.value.size > 0,
      onlyFavorites.value,
      onlyUnrated.value,
      onlyWithNote.value,
      missingFinish.value,
      minScore.value !== null,
      yearFrom.value.trim() !== "" || yearTo.value.trim() !== "",
    ].filter(Boolean).length,
);
// A genre chip on a title's page links here as ?genre=Action. It shows exactly
// that, not that on top of whatever filters were left on from last time.
const BASE_PATH: Record<string, string> = {
  movie: "/movies",
  tv: "/tv",
  anime: "/anime",
};
function applyLinkedFilter() {
  if (route.path !== BASE_PATH[props.kind]) return;
  // Repair links here as ?missing=finish to list finished titles with no date
  if (route.query.missing === "finish") {
    clearFilters();
    missingFinish.value = true;
    filtersOpen.value = true;
    return;
  }
  const genre = route.query.genre;
  if (typeof genre !== "string" || !genre) return;
  clearFilters();
  selectedGenres.value = new Set([genre]);
  filtersOpen.value = true;
}
function clearFilters() {
  selectedGenres.value = new Set();
  selectedFormats.value = new Set();
  genreMatchAll.value = false;
  onlyFavorites.value = false;
  onlyUnrated.value = false;
  onlyWithNote.value = false;
  missingFinish.value = false;
  minScore.value = null;
  yearFrom.value = "";
  yearTo.value = "";
}

applyLinkedFilter();
// the library is kept alive, so a link can arrive while it already exists
watch(() => route.fullPath, applyLinkedFilter);

// ---- drawing a long library a screenful at a time ----
// A shelf or list of hundreds of cards is slow to open if every one is drawn
// at once, so the first screenfuls are drawn and a marker below them draws the
// next batch as it nears the screen. Search, sort and filters start over.
const RENDER_STEP = 48;
const renderLimit = ref(RENDER_STEP);
const moreSentinel = ref<HTMLElement | null>(null);
const sentinelObserver =
  typeof IntersectionObserver === "undefined"
    ? null
    : new IntersectionObserver(
        (entries) => {
          if (!entries.some((e) => e.isIntersecting)) return;
          renderLimit.value += RENDER_STEP;
          // asked again, so a marker still in view after the batch draws more
          const el = moreSentinel.value;
          if (el) {
            sentinelObserver?.unobserve(el);
            sentinelObserver?.observe(el);
          }
        },
        { rootMargin: "800px" },
      );
watch(moreSentinel, (el, old) => {
  if (old) sentinelObserver?.unobserve(old);
  if (el) sentinelObserver?.observe(el);
});
onBeforeUnmount(() => sentinelObserver?.disconnect());

// Every filter except the status tab (the Board shows the tabs as rows).
const filters = computed<LibraryFilters>(() => ({
  search: searchQuery.value,
  genres: [...selectedGenres.value],
  genreMatchAll: genreMatchAll.value,
  formats: [...selectedFormats.value],
  onlyFavorites: onlyFavorites.value,
  onlyUnrated: onlyUnrated.value,
  onlyWithNote: onlyWithNote.value,
  missingFinish: missingFinish.value,
  minScore: minScore.value,
  yearFrom: yearFrom.value,
  yearTo: yearTo.value,
}));
function matchesFilterState(it: LibraryCardVM): boolean {
  return matchesFilters(it, filters.value);
}

// Rank is generated, not manually assigned: a place among the rated titles in
// your Library, highest score first, ties by title. The server works it out
// over the whole library, so it never depends on the tab, the search or what
// happens to be loaded.
const rankByItemId = computed(
  () => new Map(Object.entries(props.scoreRanks ?? {})),
);
function computedRank(it: LibraryCardVM): number | null {
  return rankByItemId.value.get(it.id) ?? null;
}

// the server counts by real status; the tabs are the five buckets
// Library: the groups chosen in Settings › Library (by default all but Plan to Watch)
const libraryBuckets = computed<string[]>(
  () => preferences.value.library_statuses_media,
);
const statusCounts = computed<Record<string, number>>(() => {
  const counts = bucketCounts(props.statusCounts);
  const library = libraryBuckets.value.reduce(
    (sum, b) => sum + (counts[b] ?? 0),
    0,
  );
  return { ...counts, library };
});
function inTab(status: string, tab: string): boolean {
  const bucket = statusBucket(status);
  return tab === "library"
    ? libraryBuckets.value.includes(bucket)
    : bucket === tab;
}

function progressPct(it: LibraryCardVM): number {
  if (it.progressPercent != null) return it.progressPercent;
  if (!it.isEpisodic) return it.watched > 0 ? 100 : 0;
  return it.total ? (it.watched / it.total) * 100 : 0;
}

const filteredItems = computed(() => {
  let list = props.items;
  if (activeStatus.value !== "all") {
    list = list.filter((it) => inTab(it.status, activeStatus.value));
  }
  list = list.filter(matchesFilterState);
  const sorted = [...list];
  const year = (it: LibraryCardVM) =>
    it.releaseYear ? parseInt(it.releaseYear, 10) : null;
  // titles missing the sorted value always go last, whichever direction
  const byNullable = (
    value: (it: LibraryCardVM) => number | null,
    direction: 1 | -1,
  ) =>
    sorted.sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      if (va === null && vb === null) return a.title.localeCompare(b.title);
      if (va === null) return 1;
      if (vb === null) return -1;
      return (va - vb) * direction || a.title.localeCompare(b.title);
    });
  if (sortKey.value === "title") {
    sorted.sort((a, b) => a.title.localeCompare(b.title));
  } else if (sortKey.value === "title_desc") {
    sorted.sort((a, b) => b.title.localeCompare(a.title));
  } else if (sortKey.value === "progress") {
    sorted.sort((a, b) => progressPct(b) - progressPct(a));
  } else if (sortKey.value === "score") {
    byNullable((it) => it.score, -1);
  } else if (sortKey.value === "added") {
    byNullable((it) => it.addedAt ?? null, -1);
  } else if (sortKey.value === "year_new") {
    byNullable(year, -1);
  } else if (sortKey.value === "year_old") {
    byNullable(year, 1);
  } else {
    sorted.sort((a, b) => {
      const ra = computedRank(a) ?? 999999;
      const rb = computedRank(b) ?? 999999;
      return ra - rb || a.title.localeCompare(b.title);
    });
  }
  return sorted;
});
const renderedItems = computed(() =>
  filteredItems.value.slice(0, renderLimit.value),
);
watch([searchQuery, sortKey, activeStatus, filters, layout], () => {
  renderLimit.value = RENDER_STEP;
});

const boardPageStarts = reactive<Record<string, number>>({});
const boardViewportWidth = ref(0);
const boardVisibleCount = computed(() =>
  Math.max(
    1,
    Math.floor(
      (boardViewportWidth.value + 14) / (boardCardMinWidth.value + 14),
    ) || 1,
  ),
);
function resetBoardPages() {
  Object.keys(boardPageStarts).forEach((key) => delete boardPageStarts[key]);
}
function moveBoard(status: string, direction: -1 | 1, available: number) {
  const current = boardPageStarts[status] ?? 0;
  if (direction < 0) {
    boardPageStarts[status] = Math.max(0, current - available);
    return;
  }
  if (
    current + available >= props.items.length &&
    props.items.length < props.total
  ) {
    emit("load-more");
  }
  boardPageStarts[status] = current + available;
}
watch([activeStatus, filters, sortKey], () => {
  resetBoardPages();
  emitFilters();
});
// a tab restored after a refresh has to reach the server query too
if (activeStatus.value !== "all") emitFilters();
watch(boardViewportWidth, resetBoardPages);
function updateBoardViewport() {
  const shelf = document.querySelector<HTMLElement>(".board-shelf");
  boardViewportWidth.value = shelf?.clientWidth ?? 0;
}
onMounted(updateBoardViewport);
watch([shelfCardSize, layout], () =>
  requestAnimationFrame(updateBoardViewport),
);
window.addEventListener("resize", updateBoardViewport);
onBeforeUnmount(() =>
  window.removeEventListener("resize", updateBoardViewport),
);

const boardGroups = computed(() => {
  const statuses =
    activeStatus.value === "all"
      ? STATUSES
      : STATUSES.filter((s) =>
          activeStatus.value === "library"
            ? libraryBuckets.value.includes(s.key)
            : s.key === activeStatus.value,
        );
  return statuses
    .map((s) => {
      let rowItems = props.items.filter(
        (it) => statusBucket(it.status) === s.key,
      );
      rowItems = rowItems.filter(matchesFilterState);
      const start = boardPageStarts[s.key] ?? 0;
      return {
        status: s,
        rowItems,
        visibleItems: rowItems.slice(start, start + boardVisibleCount.value),
        start,
      };
    })
    .filter((g) => g.rowItems.length > 0);
});

function toggleFormat(f: string) {
  const next = new Set(selectedFormats.value);
  if (next.has(f)) next.delete(f);
  else next.add(f);
  selectedFormats.value = next;
}

function toggleGenre(g: string) {
  const next = new Set(selectedGenres.value);
  if (next.has(g)) next.delete(g);
  else next.add(g);
  selectedGenres.value = next;
}

// ---- select / bulk edit ----
const selectMode = ref(false);
const selectedIds = ref<Set<string>>(new Set());
const bulkStatusValue = ref("");

function toggleSelectMode() {
  selectMode.value = !selectMode.value;
  clearSelection();
}
// as each was when ticked: a filter change can take it out of the loaded ones
const selectedCards = new Map<string, LibraryCardVM>();
function cardOf(id: string): LibraryCardVM | undefined {
  return props.items.find((i) => i.id === id) ?? selectedCards.get(id);
}
let lastTicked: string | null = null;
// the order the titles are in on screen, for a run of them with Shift
const shownIds = () =>
  layout.value === "board"
    ? boardGroups.value.flatMap((g) => g.visibleItems.map((i) => i.id))
    : filteredItems.value.map((i) => i.id);
function select(ids: string[]) {
  for (const id of ids) {
    const card = cardOf(id);
    if (card) selectedCards.set(id, card);
  }
  selectedIds.value = new Set([...selectedIds.value, ...ids]);
  bulkNote.value = null;
}
function toggleSelectItem(id: string, run = false) {
  const ids = run ? shownIds() : [];
  const from = lastTicked === null ? -1 : ids.indexOf(lastTicked);
  const to = ids.indexOf(id);
  lastTicked = id;
  if (from !== -1 && to !== -1) {
    select(ids.slice(Math.min(from, to), Math.max(from, to) + 1));
    return;
  }
  if (!selectedIds.value.has(id)) {
    select([id]);
    return;
  }
  const next = new Set(selectedIds.value);
  next.delete(id);
  selectedIds.value = next;
  bulkNote.value = null;
}
function clearSelection() {
  selectedIds.value = new Set();
  selectedCards.clear();
  lastTicked = null;
  bulkNote.value = null;
}

// Everything that fits the search and filters, also what has not been scrolled
// to yet: those pages are read first.
const selectingAll = ref(false);
const selectAllCount = computed(() =>
  props.items.length < props.total ? props.total : filteredItems.value.length,
);
async function selectAll() {
  selectingAll.value = true;
  try {
    while (props.items.length < props.total) {
      const before = props.items.length;
      if (!props.loading) emit("load-more");
      await nextTick();
      while (props.loading) await new Promise((r) => setTimeout(r, 50));
      if (!selectMode.value) return;
      if (props.items.length <= before) break;
    }
    select(filteredItems.value.map((i) => i.id));
    if (props.items.length < props.total)
      bulkNote.value = {
        text: "Not every title could be loaded, so only the loaded ones are selected.",
        bad: true,
      };
  } finally {
    selectingAll.value = false;
  }
}

// ---- changing everything selected ----
const bulkNote = ref<{ text: string; bad: boolean } | null>(null);
const bulkBusy = ref("");
const titles = (n: number) => (n === 1 ? "1 title" : `${n} titles`);
// One title's failure does not stop the rest, and is told afterwards. The ones
// that failed stay selected, so pressing the button again tries only those.
async function runBulk(
  doing: string,
  done: string,
  ids: string[],
  one: (id: string) => Promise<void>,
  atOnce = 2,
) {
  if (bulkBusy.value) return;
  bulkNote.value = null;
  const queue = [...ids];
  const failed: string[] = [];
  let reason = "";
  let finished = 0;
  bulkBusy.value = `${doing} 0 of ${ids.length}…`;
  const work = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      try {
        await one(id);
      } catch (e) {
        failed.push(id);
        reason = e instanceof Error ? e.message : "";
      }
      finished++;
      bulkBusy.value = `${doing} ${finished} of ${ids.length}…`;
    }
  };
  await Promise.all(Array.from({ length: atOnce }, work));
  bulkBusy.value = "";
  if (failed.length) {
    selectedIds.value = new Set(failed);
    bulkNote.value = {
      text: `${titles(failed.length)} of ${ids.length} failed and stayed selected. ${reason}`,
      bad: true,
    };
  } else
    bulkNote.value = { text: `${done} ${titles(ids.length)}.`, bad: false };
}
async function changeTitle(id: string, change: TitleChange) {
  await props.updateTitle(id, change);
  const kept = selectedCards.get(id);
  if (kept) selectedCards.set(id, { ...kept, ...change });
}
async function bulkApplyStatus() {
  const bucket = bulkStatusValue.value;
  bulkStatusValue.value = "";
  if (!bucket) return;
  const status = bucketToReal(bucket);
  await runBulk("Changing", "Changed", [...selectedIds.value], (id) =>
    changeTitle(id, { status }),
  );
}
// when every one selected is a favorite already, the button takes them off
const allFavorites = computed(() =>
  [...selectedIds.value].every((id) => cardOf(id)?.favorite),
);
async function bulkFavorite() {
  const favorite = !allFavorites.value;
  const ids = [...selectedIds.value].filter(
    (id) => cardOf(id)?.favorite !== favorite,
  );
  await runBulk(
    "Saving",
    favorite ? "Added to favorites:" : "Removed from favorites:",
    ids,
    (id) => changeTitle(id, { favorite }),
  );
}
const confirm = useConfirm();
async function bulkDelete() {
  const ids = [...selectedIds.value];
  const ok = await confirm({
    title: "Remove from library",
    message: `Remove ${titles(ids.length)} from your library? ${ids.length === 1 ? "It goes" : "They go"} to the trash, where you can restore ${ids.length === 1 ? "it" : "them"} from Settings.`,
    confirmLabel: "Remove",
    danger: true,
  });
  if (!ok) return;
  await runBulk("Removing", "Moved to the trash:", ids, async (id) => {
    await props.removeTitle(id);
    selectedCards.delete(id);
    const next = new Set(selectedIds.value);
    next.delete(id);
    selectedIds.value = next;
  });
}
const rating = ref<RateItem[]>([]);
function openRating() {
  bulkNote.value = null;
  rating.value = [...selectedIds.value]
    .map(cardOf)
    .filter((i): i is LibraryCardVM => !!i)
    .map((i) => ({
      id: i.id,
      title: i.title,
      year: i.releaseYear,
      poster: i.poster,
      score: i.score,
    }));
}
function ratingDone(count: number) {
  rating.value = [];
  bulkNote.value = { text: `Rated ${titles(count)}.`, bad: false };
}
const pickingList = ref(false);
async function addToList(list: { id: string; name: string }) {
  pickingList.value = false;
  // one at a time: each goes after the one before it
  await runBulk(
    "Adding",
    `In "${list.name}" now:`,
    [...selectedIds.value],
    async (id) => {
      await addToMediaList(list.id, props.kind, id);
    },
    1,
  );
}

function handleCardClick(it: LibraryCardVM, e?: MouseEvent) {
  if (selectMode.value) {
    toggleSelectItem(it.id, !!e?.shiftKey);
    return;
  }
  router.push(props.detailRoute(it.id));
}

// ---- notes modal ----
const noteOpen = ref(false);
const noteTargetId = ref<string | null>(null);
const noteText = ref("");
function openNote(it: LibraryCardVM) {
  noteTargetId.value = it.id;
  noteText.value = it.note ?? "";
  noteOpen.value = true;
}
function closeNote() {
  noteOpen.value = false;
  noteTargetId.value = null;
}
function saveNote() {
  if (!noteTargetId.value) return;
  emit("save-note", noteTargetId.value, noteText.value.trim() || null);
  closeNote();
}

// ---- episode advance ----
// No cap on how far watched can go past the known total — metadata's
// episode count is often wrong or stale, and a rewatch can outrun it too.
function advanceEpisode(it: LibraryCardVM) {
  if (!it.canAdvance) return;
  emit("advance-episode", it.id);
  const nowWatched = it.watched + 1;
  const justFinished = it.total !== null && nowWatched >= it.total;
  if (justFinished && it.score === null) {
    openFinishRating(it, statusBucket(it.status), nowWatched, it.total);
  }
}

// ---- "you finished it" rating prompt ----
// Only appears once something is actually complete (episodes caught up to
// the known total, or the status is edited to Completed) rather than on
// every single episode tick — a rating is worth asking for once, not
// nagging for every checkbox click.
const finishOpen = ref(false);
const finishTargetId = ref<string | null>(null);
const finishTitle = ref("");
const finishPoster = ref<string | null>(null);
const finishScore = ref<number | null>(null);
const finishBucket = ref("completed");
const finishWatched = ref(0);
const finishTotalEpisodes = ref<number | null>(null);
function openFinishRating(
  it: LibraryCardVM,
  bucket: string,
  watched: number,
  totalEpisodes: number | null,
) {
  finishTargetId.value = it.id;
  finishTitle.value = it.title;
  finishPoster.value = it.poster;
  finishScore.value = null;
  finishBucket.value = bucket;
  finishWatched.value = watched;
  finishTotalEpisodes.value = totalEpisodes;
  finishOpen.value = true;
}
function closeFinish() {
  finishOpen.value = false;
  finishTargetId.value = null;
}
function stepFinishScore(delta: number) {
  const base = finishScore.value ?? 0;
  finishScore.value = Math.max(
    0,
    Math.min(10, Math.round((base + delta) * 10) / 10),
  );
}
function finishSave() {
  if (!finishTargetId.value) return;
  emit("save-edit", finishTargetId.value, {
    status: bucketToReal(finishBucket.value),
    score: finishScore.value,
    watched: finishWatched.value,
    totalEpisodes: finishTotalEpisodes.value,
    seen: finishWatched.value > 0,
  });
  closeFinish();
}

// ---- small edit modal ----
const editOpen = ref(false);
const editTargetId = ref<string | null>(null);
const editForm = reactive<EditForm>({
  status: "plan",
  score: null,
  watched: 0,
  totalEpisodes: null,
  seen: false,
  startDate: null,
  endDate: null,
});
function openEdit(it: LibraryCardVM) {
  editTargetId.value = it.id;
  editForm.status = statusBucket(it.status);
  editForm.score = it.score;
  editForm.watched = it.watched;
  editForm.totalEpisodes = it.total;
  editForm.seen = it.watched > 0;
  editForm.startDate = it.startDate ?? null;
  editForm.endDate = it.endDate ?? null;
  editOpen.value = true;
}
function closeEdit() {
  editOpen.value = false;
  editTargetId.value = null;
}
const editTarget = computed(
  () => props.items.find((i) => i.id === editTargetId.value) ?? null,
);
const editInitial = computed(() =>
  editTarget.value
    ? {
        title: editTarget.value.title,
        poster: editTarget.value.poster,
        description: null,
        releaseYear: editTarget.value.releaseYear,
      }
    : null,
);
// "Edit more": the full edit form for the same title, which the page supplies
const fullEditId = ref<string | null>(null);
function editMore() {
  fullEditId.value = editTargetId.value;
  closeEdit();
}
function saveEdit() {
  if (!editTargetId.value) return;
  const target = props.items.find((i) => i.id === editTargetId.value);
  const wasCompleted = target
    ? statusBucket(target.status) === "completed"
    : false;
  const justCompleted = editForm.status === "completed" && !wasCompleted;
  const id = editTargetId.value;
  const totalEpisodes = editForm.totalEpisodes;
  // Setting status to Completed catches episodes watched up to the known
  // total automatically — no reason to make someone type in the number
  // themselves when the app already knows it.
  const watched =
    editForm.status === "completed" && totalEpisodes !== null
      ? totalEpisodes
      : editForm.watched;
  // a cleared number box reads "" rather than null
  const blank = (v: number | null | "") =>
    v === "" || v === null || Number.isNaN(v) ? null : v;
  const score = blank(editForm.score);
  const scoreAlreadySet = score !== null;
  // Favorite, Rewatch and the like all show as "Completed" here; saving without
  // touching the status must not turn them into plain Watched.
  const statusUnchanged =
    !!target && editForm.status === statusBucket(target.status);
  emit("save-edit", id, {
    ...editForm,
    score,
    totalEpisodes: blank(totalEpisodes),
    watched,
    status:
      statusUnchanged && target ? target.status : bucketToReal(editForm.status),
    startDate: editForm.startDate || null,
    endDate: editForm.endDate || null,
  });
  closeEdit();
  if (target && justCompleted && !scoreAlreadySet) {
    openFinishRating(target, "completed", watched, totalEpisodes);
  }
}

// ---- quick add: the shared dialog; this view says what the form asks and what adding does ----
const quickAddOpen = ref(false);
const quickAddPick = ref<SearchResultVM | null>(null);
// what a new title starts as: Settings › Library › Adding
const addStatus = () => preferences.value[`add_status_${props.kind}`] ?? "plan";
const quickAddForm = reactive<QuickAddForm>({
  status: addStatus(),
  watched: 0,
  seen: false,
  score: null,
  startDate: null,
  endDate: null,
});
const quickAddSaving = ref(false);

function openQuickAdd() {
  quickAddOpen.value = true;
}
function closeQuickAdd() {
  quickAddOpen.value = false;
  quickAddPick.value = null;
  duplicateCheck++;
  quickAddDuplicate.value = null;
}
// Already in the library? Said before adding, so the same title is not added
// twice by accident; adding it anyway is still allowed (a second copy, a rewatch).
const quickAddDuplicate = ref<LibraryMatch | null>(null);
// only the latest pick's answer counts, if another was picked meanwhile
let duplicateCheck = 0;
async function checkDuplicate(result: SearchResultVM) {
  const mine = ++duplicateCheck;
  quickAddDuplicate.value = null;
  try {
    const found = await findInLibrary(
      props.kind,
      result.title,
      result.releaseYear,
    );
    if (mine === duplicateCheck) quickAddDuplicate.value = found;
  } catch {
    // no warning if the check itself fails; adding still works
  }
}
function pickQuickAddResult(result: SearchResultVM) {
  quickAddPick.value = result;
  void checkDuplicate(result);
  quickAddForm.status = addStatus();
  quickAddForm.watched = 0;
  quickAddForm.seen = false;
  quickAddForm.score = null;
  quickAddForm.startDate = null;
  quickAddForm.endDate = null;
}
// The max attribute alone doesn't stop someone from typing past it — a
// fresh add has no legitimate reason to start above the known total
// (unlike the ongoing rewatch case, where advancing past it is allowed).
function clampQuickAddWatched() {
  const max = quickAddPick.value?.episodeTotal;
  if (max !== null && max !== undefined && quickAddForm.watched > max) {
    quickAddForm.watched = max;
  }
}
async function saveQuickAdd(result: SearchResultVM) {
  quickAddSaving.value = true;
  // Same as the edit modal: picking Completed catches episodes watched up
  // to the known total automatically instead of leaving it at 0.
  const watched =
    quickAddForm.status === "completed" && result.episodeTotal !== null
      ? result.episodeTotal
      : quickAddForm.watched;
  try {
    await props.createFromResult(result, {
      ...quickAddForm,
      watched,
      status: bucketToReal(quickAddForm.status),
    });
    closeQuickAdd();
  } finally {
    quickAddSaving.value = false;
  }
}

// ---- edit all ----
const editAllOpen = ref(false);
const editColumns = computed<EditColumn[]>(() => [
  { key: "status", label: "Status", kind: "status" },
  { key: "score", label: "Score", kind: "score" },
  ...(props.kind === "movie"
    ? []
    : [{ key: "watched", label: "Episodes", kind: "episodes" } as const]),
  { key: "startDate", label: "Started", kind: "date" },
  { key: "endDate", label: "Finished", kind: "date" },
  { key: "favorite", label: "Favorite", kind: "favorite" },
]);
async function editRows(): Promise<EditRow[]> {
  return (await props.loadAll()).map((it) => ({
    id: it.id,
    title: it.title,
    year: it.releaseYear,
    poster: it.poster,
    episodeTotal: it.total,
    values: {
      status: statusBucket(it.status),
      score: numberText(it.score),
      watched: String(it.watched),
      startDate: it.startDate ?? "",
      endDate: it.endDate ?? "",
      favorite: it.favorite ? "yes" : "",
    },
  }));
}
async function saveEditRow(id: string, v: EditValues) {
  await props.updateTitle(id, {
    ...("status" in v && { status: bucketToReal(v.status) }),
    ...("score" in v && { score: readScore(v.score) ?? null }),
    ...("favorite" in v && { favorite: v.favorite === "yes" }),
    ...("startDate" in v && { startDate: v.startDate || null }),
    ...("endDate" in v && { endDate: v.endDate || null }),
    ...("watched" in v && { watched: Number(v.watched) }),
  });
}

// ---- bulk add ----
const bulkAddOpen = ref(false);
type BulkVM = SearchResultVM & { key: string };
const withKey = (r: SearchResultVM): BulkVM => ({
  ...r,
  key: r.providerId || `${r.title}|${r.releaseYear ?? ""}`,
});
async function bulkSearch(query: string) {
  const { results, providerErrors } = await props.search(query);
  const seen = new Set<string>();
  return {
    results: results
      .map(withKey)
      .filter((r) => !seen.has(r.key) && seen.add(r.key)),
    providerErrors,
  };
}
async function bulkBrowse(filters: BrowseFilters, cursor: number) {
  const page = await props.browse(filters, cursor);
  return { ...page, results: page.results.map(withKey) };
}
registerBulkAdd(props.kind, {
  create: async (result, values) => {
    const picked = result as BulkVM;
    const completed = values.status === "completed";
    return await props.createFromResult(picked, {
      status: bucketToReal(values.status),
      score: values.score,
      watched: completed ? (picked.episodeTotal ?? 0) : 0,
      seen: completed,
      startDate: null,
      endDate: null,
      finishSeasons: completed,
      quick: true,
    });
  },
  update: (id, change) =>
    props.updateTitle(id, {
      ...(change.status !== undefined && {
        status: bucketToReal(change.status),
      }),
      ...(change.score !== undefined && { score: change.score }),
    }),
  remove: (id) => props.removeTitle(id),
  owned: () => props.owned(),
});
// the light edit when the title is loaded here, its own page when it is not
function editFromBulk(id: string) {
  const loaded = props.items.find((i) => i.id === id);
  if (loaded) openEdit(loaded);
  else {
    bulkAddOpen.value = false;
    void router.push(props.detailRoute(id));
  }
}

defineExpose({ openQuickAdd });
</script>

<template>
  <div class="lib-root">
    <MediaTopBar :active="kind">
      <template #actions>
        <SegmentedTabs
          :options="LAYOUT_OPTIONS"
          :model-value="layout"
          aria-label="Layout"
          @update:model-value="layout = $event as 'list' | 'shelf' | 'board'"
        />
      </template>
    </MediaTopBar>

    <div class="lib-inner">
      <div class="page-head">
        <div>
          <h1>
            {{
              kind === "movie" ? "Movies" : kind === "tv" ? "TV shows" : "Anime"
            }}
          </h1>
          <div class="sub">
            {{ total }} {{ total === 1 ? "title" : "titles" }}
          </div>
        </div>
        <div style="display: flex; gap: 8px">
          <button
            type="button"
            class="select-btn"
            :class="{ on: selectMode }"
            @click="toggleSelectMode"
          >
            {{ selectMode ? "Done" : "Select" }}
          </button>
          <AddButton
            :label="addLabel"
            :disabled="selectMode"
            :pending="pendingCount(kind)"
            @add="openQuickAdd"
            @bulk="bulkAddOpen = true"
            @edit="editAllOpen = true"
          />
          <slot name="actions"></slot>
        </div>
      </div>

      <div v-if="selectMode" class="bulk-bar">
        <span class="count">{{ selectedIds.size }} selected</span>
        <button
          type="button"
          class="btn-outline"
          :disabled="!!bulkBusy || selectingAll || !selectAllCount"
          @click="selectAll"
        >
          {{ selectingAll ? "Loading…" : `Select all (${selectAllCount})` }}
        </button>
        <button
          type="button"
          class="btn-outline"
          :disabled="!selectedIds.size || !!bulkBusy"
          @click="clearSelection"
        >
          Clear
        </button>
        <select
          v-model="bulkStatusValue"
          aria-label="Set the status of the selected titles"
          :disabled="!selectedIds.size || !!bulkBusy"
          @change="bulkApplyStatus"
        >
          <option value="">Set status to...</option>
          <option v-for="s in STATUSES" :key="s.key" :value="s.key">
            {{ s.label }}
          </option>
        </select>
        <button
          type="button"
          class="btn-outline"
          :disabled="!selectedIds.size || !!bulkBusy"
          @click="openRating"
        >
          Set ratings
        </button>
        <button
          type="button"
          class="btn-outline"
          :disabled="!selectedIds.size || !!bulkBusy"
          @click="bulkFavorite"
        >
          {{
            selectedIds.size && allFavorites
              ? "Remove from favorites"
              : "Add to favorites"
          }}
        </button>
        <button
          type="button"
          class="btn-outline"
          :disabled="!selectedIds.size || !!bulkBusy"
          @click="pickingList = true"
        >
          Add to list
        </button>
        <div class="spacer"></div>
        <button
          type="button"
          class="btn-outline"
          :disabled="!selectedIds.size || !!bulkBusy"
          @click="bulkDelete"
        >
          Remove from library
        </button>
        <p
          v-if="bulkBusy || bulkNote"
          class="bulk-note"
          :class="{ bad: !bulkBusy && bulkNote?.bad }"
          role="status"
        >
          {{ bulkBusy || bulkNote?.text }}
        </p>
      </div>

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
            v-model="searchQuery"
            placeholder="Search your library..."
            aria-label="Search your library"
          />
        </div>
        <select v-model="sortKey" class="sort-select" aria-label="Sort by">
          <option value="rank">Sort: Rank</option>
          <option value="score">Sort: Score, highest first</option>
          <option value="title">Sort: Title A–Z</option>
          <option value="title_desc">Sort: Title Z–A</option>
          <option value="added">Sort: Recently added</option>
          <option value="year_new">Sort: Release year, newest</option>
          <option value="year_old">Sort: Release year, oldest</option>
          <option value="progress">Sort: Progress</option>
        </select>
        <button
          type="button"
          class="filter-btn"
          :class="{ 'active-filter': activeFilterCount }"
          @click="filtersOpen = !filtersOpen"
        >
          Filters
          <span v-if="activeFilterCount" class="count">{{
            activeFilterCount
          }}</span>
        </button>
        <div
          v-if="layout === 'shelf' || layout === 'board'"
          class="card-size-toggle"
          title="Card size"
        >
          <button
            v-for="s in ['compact', 'cozy', 'large']"
            :key="s"
            type="button"
            class="card-size-button"
            :class="{ active: shelfCardSize === s }"
            :title="s"
            @click="shelfCardSize = s as typeof shelfCardSize"
          >
            {{ s === "compact" ? "S" : s === "cozy" ? "M" : "L" }}
          </button>
        </div>
      </div>
      <div v-if="filtersOpen" class="filter-panel">
        <div class="filter-group">
          <span class="filter-label">Show</span>
          <button
            type="button"
            class="genre-chip"
            :class="{ selected: onlyFavorites }"
            @click="onlyFavorites = !onlyFavorites"
          >
            Favorites
          </button>
          <button
            type="button"
            class="genre-chip"
            :class="{ selected: onlyUnrated }"
            @click="onlyUnrated = !onlyUnrated"
          >
            Not scored yet
          </button>
          <button
            type="button"
            class="genre-chip"
            :class="{ selected: onlyWithNote }"
            @click="onlyWithNote = !onlyWithNote"
          >
            Has a note
          </button>
          <button
            type="button"
            class="genre-chip"
            :class="{ selected: missingFinish }"
            title="Completed titles with no finish date, which keeps them off the calendar, history and yearly stats"
            @click="missingFinish = !missingFinish"
          >
            No finish date
          </button>
        </div>
        <div class="filter-group">
          <span class="filter-label">Score</span>
          <button
            v-for="s in SCORE_OPTIONS"
            :key="s"
            type="button"
            class="genre-chip"
            :class="{ selected: minScore === s }"
            @click="minScore = minScore === s ? null : s"
          >
            {{ s }}+
          </button>
        </div>
        <div class="filter-group">
          <span class="filter-label">Year</span>
          <input
            :value="yearFrom"
            type="number"
            class="year-input"
            placeholder="From"
            aria-label="Released from year"
            @input="yearFrom = ($event.target as HTMLInputElement).value"
          />
          <span class="filter-dash">to</span>
          <input
            :value="yearTo"
            type="number"
            class="year-input"
            placeholder="To"
            aria-label="Released up to year"
            @input="yearTo = ($event.target as HTMLInputElement).value"
          />
        </div>
        <div v-if="allFormats.length > 1" class="filter-group">
          <span class="filter-label">Format</span>
          <button
            v-for="f in allFormats"
            :key="f"
            type="button"
            class="genre-chip"
            :class="{ selected: selectedFormats.has(f) }"
            @click="toggleFormat(f)"
          >
            {{ f }}
          </button>
        </div>
        <div v-if="allGenres.length" class="filter-group">
          <span class="filter-label">Genre</span>
          <button
            v-for="g in allGenres"
            :key="g"
            type="button"
            class="genre-chip"
            :class="{ selected: selectedGenres.has(g) }"
            @click="toggleGenre(g)"
          >
            {{ g }}
          </button>
          <button
            v-if="selectedGenres.size > 1"
            type="button"
            class="genre-chip match-mode"
            :class="{ selected: genreMatchAll }"
            title="Require every selected genre instead of any of them"
            @click="genreMatchAll = !genreMatchAll"
          >
            {{ genreMatchAll ? "Match all" : "Match any" }}
          </button>
        </div>
        <div class="filter-foot">
          <span class="filter-result"
            >{{ filteredItems.length }} of {{ total }} loaded/matching</span
          >
          <button
            v-if="activeFilterCount"
            type="button"
            class="filter-clear"
            @click="clearFilters"
          >
            Clear filters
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
            type="button"
            class="status-tab"
            :class="{ active: activeStatus === 'all' }"
            @click="activeStatus = 'all'"
          >
            All <span class="n">{{ statusCounts.all }}</span>
          </button>
          <button
            type="button"
            class="status-tab"
            :class="{ active: activeStatus === 'library' }"
            @click="activeStatus = 'library'"
          >
            Library <span class="n">{{ statusCounts.library }}</span>
          </button>
          <button
            v-for="s in STATUSES"
            :key="s.key"
            type="button"
            class="status-tab"
            :class="{ active: activeStatus === s.key }"
            @click="activeStatus = s.key"
          >
            {{ s.label }} <span class="n">{{ statusCounts[s.key] ?? 0 }}</span>
          </button>
        </div>
      </div>

      <div class="body">
        <!-- only when nothing is on screen: loading the next page must not
             unmount the list, which would throw the scroll position away -->
        <p v-if="loading && !items.length" class="empty-state">Loading…</p>
        <p v-else-if="error" class="empty-state error">{{ error }}</p>

        <!-- ===== STATS ===== -->
        <!-- ===== LIST ===== -->
        <template v-else-if="layout === 'list'">
          <p v-if="!filteredItems.length" class="empty-state">
            Nothing matches. Try a different filter or search.
          </p>
          <div v-else class="list-scroll">
            <div class="list-row-header">
              <span></span>
              <button
                type="button"
                class="sort-head left"
                :class="{ active: sortKey === 'title' }"
                @click="sortKey = 'title'"
              >
                Title
              </button>
              <span></span>
              <button
                type="button"
                class="sort-head"
                :class="{ active: sortKey === 'progress' }"
                @click="sortKey = 'progress'"
              >
                Progress
              </button>
              <button
                type="button"
                class="sort-head"
                :class="{ active: sortKey === 'score' }"
                @click="sortKey = 'score'"
              >
                Score
              </button>
              <span>Rank</span>
              <span>Status</span>
            </div>
            <div class="list-rows">
              <div
                v-for="it in renderedItems"
                :key="it.id"
                class="list-row"
                @click="handleCardClick(it, $event)"
                @mousedown="
                  selectMode && $event.shiftKey && $event.preventDefault()
                "
              >
                <div class="list-thumb-wrap">
                  <div class="list-thumb">
                    <img
                      v-if="it.poster"
                      :src="it.poster"
                      :alt="it.title"
                      loading="lazy"
                      decoding="async"
                    />
                  </div>
                  <div
                    v-if="selectMode"
                    class="select-checkbox"
                    :class="{ checked: selectedIds.has(it.id) }"
                    @click.stop="toggleSelectItem(it.id, $event.shiftKey)"
                  >
                    <CheckIcon v-if="selectedIds.has(it.id)" />
                  </div>
                </div>
                <div class="list-title-col">
                  <div class="list-title">{{ it.title }}</div>
                  <div class="list-type">
                    {{ it.format ?? typeLabel
                    }}<template v-if="it.releaseYear">
                      · {{ it.releaseYear }}</template
                    ><template v-if="it.priority">
                      · Priority {{ it.priority }}</template
                    >
                  </div>
                  <div
                    v-if="it.seasonTag && !it.airing"
                    class="airing-tag season-tag"
                  >
                    {{ it.seasonTag }}
                  </div>
                  <div
                    v-else
                    class="airing-tag"
                    :class="{ invisible: !it.airing }"
                  >
                    <span class="dot"></span>Airing
                  </div>
                </div>
                <div class="icon-cluster no-card-click">
                  <button
                    type="button"
                    class="icon-btn"
                    :class="{ active: it.favorite }"
                    title="Favorite"
                    @click.stop="emit('toggle-favorite', it.id)"
                  >
                    <HeartIcon :filled="it.favorite" />
                  </button>
                  <button
                    type="button"
                    class="icon-btn"
                    :class="{ active: it.note }"
                    :title="it.note ? 'Edit note' : 'Add note'"
                    @click.stop="openNote(it)"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <path d="M14 3v4a1 1 0 0 0 1 1h4" />
                      <path
                        d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"
                      />
                      <line x1="8" y1="13" x2="16" y2="13" />
                      <line x1="8" y1="17" x2="13" y2="17" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    class="icon-btn"
                    title="Edit"
                    @click.stop="openEdit(it)"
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
                <div class="list-progress">
                  <div class="list-progress-label">{{ it.progressLabel }}</div>
                  <button
                    v-if="it.canAdvance"
                    type="button"
                    class="plus-btn no-card-click"
                    title="Mark next episode watched"
                    @click.stop="advanceEpisode(it)"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2.5"
                      stroke-linecap="round"
                    >
                      <line x1="12" y1="5" x2="12" y2="19" />
                      <line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                  </button>
                  <div v-else class="plus-btn-spacer"></div>
                </div>
                <div class="score-tag" :class="{ empty: !it.score }">
                  {{ it.score ? `★ ${it.score}` : "–" }}
                </div>
                <div class="rank-cell">
                  <span v-if="computedRank(it)" class="rank-badge"
                    >#{{ computedRank(it) }}</span
                  >
                  <span v-else class="rank-empty">–</span>
                </div>
                <div class="status-cell">
                  <span class="pill" :class="statusBucket(it.status)">{{
                    statusBucketLabel(it.status)
                  }}</span>
                </div>
              </div>
            </div>
          </div>
          <div
            v-if="renderLimit < filteredItems.length"
            ref="moreSentinel"
            class="render-sentinel"
          ></div>
          <div v-if="items.length < total" class="load-more-indicator">
            {{ loading ? "Loading more…" : "Scroll for more" }}
          </div>
        </template>

        <!-- ===== SHELF ===== -->
        <template v-else-if="layout === 'shelf'">
          <p v-if="!filteredItems.length" class="empty-state">
            Nothing matches. Try a different filter or search.
          </p>
          <div
            v-else
            class="shelf-grid"
            :style="{
              gridTemplateColumns: `repeat(auto-fill, minmax(${shelfCardMinWidth}, 1fr))`,
            }"
          >
            <div
              v-for="it in renderedItems"
              :key="it.id"
              class="shelf-card"
              @click="handleCardClick(it, $event)"
              @mousedown="
                selectMode && $event.shiftKey && $event.preventDefault()
              "
              @mouseleave="blurOnLeave"
            >
              <div class="shelf-art-wrap">
                <div class="shelf-art">
                  <img
                    v-if="it.poster"
                    :src="it.poster"
                    :alt="it.title"
                    loading="lazy"
                    decoding="async"
                  />
                </div>
                <div
                  v-if="selectMode"
                  class="select-checkbox"
                  :class="{ checked: selectedIds.has(it.id) }"
                  @click.stop="toggleSelectItem(it.id, $event.shiftKey)"
                >
                  <CheckIcon v-if="selectedIds.has(it.id)" />
                </div>
                <span v-if="computedRank(it)" class="shelf-rank rank-badge"
                  >#{{ computedRank(it) }}</span
                >

                <div v-if="!selectMode" class="sc-actions no-card-click">
                  <button
                    v-if="it.canAdvance"
                    type="button"
                    class="sc-action"
                    title="Mark next episode watched"
                    @click.stop="advanceEpisode(it)"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2.5"
                      stroke-linecap="round"
                    >
                      <line x1="12" y1="5" x2="12" y2="19" />
                      <line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    class="sc-action"
                    :class="{ active: it.favorite }"
                    title="Favorite"
                    @click.stop="emit('toggle-favorite', it.id)"
                  >
                    <HeartIcon :filled="it.favorite" />
                  </button>
                  <button
                    type="button"
                    class="sc-action"
                    :class="{ active: it.note }"
                    :title="it.note ? 'Edit note' : 'Add note'"
                    @click.stop="openNote(it)"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <path d="M14 3v4a1 1 0 0 0 1 1h4" />
                      <path
                        d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"
                      />
                      <line x1="8" y1="13" x2="16" y2="13" />
                      <line x1="8" y1="17" x2="13" y2="17" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    class="sc-action"
                    title="Edit"
                    @click.stop="openEdit(it)"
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
              </div>
              <!-- progress and type first, right under the cover, then name
                   and rating, the same order as a game's card -->
              <div class="shelf-body">
                <div class="shelf-meta-row">
                  <span class="shelf-sub">{{ it.progressLabel }}</span>
                  <span class="shelf-type">{{ it.format ?? typeLabel }}</span>
                </div>
                <div class="shelf-title-row">
                  <div class="shelf-title">{{ it.title }}</div>
                  <div class="score-tag" :class="{ empty: !it.score }">
                    {{ it.score ? `★ ${it.score}` : "–" }}
                  </div>
                </div>
                <div class="shelf-progress-row">
                  <div class="list-progress-track">
                    <div
                      class="list-progress-fill"
                      :style="{ width: progressPct(it) + '%' }"
                    ></div>
                  </div>
                  <div v-if="it.airing" class="airing-tag">
                    <span class="dot"></span>Airing
                  </div>
                  <div v-else-if="it.seasonTag" class="airing-tag season-tag">
                    {{ it.seasonTag }}
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div
            v-if="renderLimit < filteredItems.length"
            ref="moreSentinel"
            class="render-sentinel"
          ></div>
          <div v-if="items.length < total" class="load-more-indicator">
            {{ loading ? "Loading more…" : "Scroll for more" }}
          </div>
        </template>

        <!-- ===== BOARD ===== -->
        <template v-else-if="layout === 'board'">
          <p v-if="!boardGroups.length" class="empty-state">
            Nothing matches. Try a different filter or search.
          </p>
          <div
            v-for="group in boardGroups"
            :key="group.status.key"
            class="board-section"
          >
            <div class="board-heading">
              <h2>{{ group.status.label }}</h2>
              <span class="n">{{ group.rowItems.length }}</span>
              <div class="board-nav">
                <button
                  type="button"
                  :disabled="group.start === 0"
                  @click="moveBoard(group.status.key, -1, boardVisibleCount)"
                >
                  ‹
                </button>
                <button
                  type="button"
                  :disabled="
                    group.start + boardVisibleCount >= group.rowItems.length &&
                    items.length >= total
                  "
                  @click="moveBoard(group.status.key, 1, boardVisibleCount)"
                >
                  ›
                </button>
              </div>
            </div>
            <div
              class="board-shelf"
              :style="{
                gridTemplateColumns: `repeat(${boardVisibleCount}, minmax(0, 1fr))`,
              }"
            >
              <div
                v-for="it in group.visibleItems"
                :key="it.id"
                class="board-card"
                @click="handleCardClick(it, $event)"
                @mousedown="
                  selectMode && $event.shiftKey && $event.preventDefault()
                "
              >
                <div class="board-art-wrap">
                  <div class="board-art">
                    <img
                      v-if="it.poster"
                      :src="it.poster"
                      :alt="it.title"
                      loading="lazy"
                      decoding="async"
                    />
                  </div>
                  <div
                    v-if="selectMode"
                    class="select-checkbox"
                    :class="{ checked: selectedIds.has(it.id) }"
                    @click.stop="toggleSelectItem(it.id, $event.shiftKey)"
                  >
                    <CheckIcon v-if="selectedIds.has(it.id)" />
                  </div>
                  <span v-if="computedRank(it)" class="board-rank rank-badge"
                    >#{{ computedRank(it) }}</span
                  >
                </div>
                <div class="board-title-row">
                  <div class="board-title">{{ it.title }}</div>
                  <span class="score-tag" :class="{ empty: !it.score }">{{
                    it.score ? `★ ${it.score}` : "–"
                  }}</span>
                </div>
                <div class="shelf-type">{{ it.format ?? typeLabel }}</div>
                <div v-if="it.releaseYear" class="shelf-year">
                  {{ it.releaseYear }}
                </div>
                <div class="board-progress-row">
                  <div class="list-progress-track">
                    <div
                      class="list-progress-fill"
                      :style="{ width: progressPct(it) + '%' }"
                    ></div>
                  </div>
                  <div class="board-progress-info">
                    <span class="shelf-sub">{{ it.progressLabel }}</span>
                    <button
                      v-if="it.canAdvance"
                      type="button"
                      class="plus-btn no-card-click"
                      title="Mark next episode watched"
                      @click.stop="advanceEpisode(it)"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2.5"
                        stroke-linecap="round"
                      >
                        <line x1="12" y1="5" x2="12" y2="19" />
                        <line x1="5" y1="12" x2="19" y2="12" />
                      </svg>
                    </button>
                  </div>
                  <div v-if="it.airing" class="airing-tag">
                    <span class="dot"></span>Airing
                  </div>
                  <div v-else-if="it.seasonTag" class="airing-tag season-tag">
                    {{ it.seasonTag }}
                  </div>
                </div>
                <div class="board-footer-row">
                  <div class="icon-cluster shelf-icon-cluster no-card-click">
                    <button
                      type="button"
                      class="icon-btn"
                      :class="{ active: it.favorite }"
                      title="Favorite"
                      @click.stop="emit('toggle-favorite', it.id)"
                    >
                      <HeartIcon :filled="it.favorite" />
                    </button>
                    <button
                      type="button"
                      class="icon-btn"
                      :class="{ active: it.note }"
                      :title="it.note ? 'Edit note' : 'Add note'"
                      @click.stop="openNote(it)"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      >
                        <path d="M14 3v4a1 1 0 0 0 1 1h4" />
                        <path
                          d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"
                        />
                        <line x1="8" y1="13" x2="16" y2="13" />
                        <line x1="8" y1="17" x2="13" y2="17" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      class="icon-btn"
                      title="Edit"
                      @click.stop="openEdit(it)"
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
                        <path
                          d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"
                        />
                      </svg>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>

    <!-- ===== Notes modal ===== -->
    <div v-if="noteOpen" class="modal-overlay" @click.self="closeNote">
      <div class="modal-card">
        <h3>Notes</h3>
        <div class="sub">Only visible to you.</div>
        <textarea
          v-model="noteText"
          placeholder="Nothing written yet: first impressions, things to remember, why you dropped it..."
        ></textarea>
        <div class="modal-actions">
          <button type="button" class="btn-outline" @click="closeNote">
            Cancel
          </button>
          <button type="button" class="btn-solid" @click="saveNote">
            Save
          </button>
        </div>
      </div>
    </div>

    <!-- ===== "You finished it" rating prompt ===== -->
    <div v-if="finishOpen" class="modal-overlay" @click.self="closeFinish">
      <div class="modal-card finish-card">
        <div
          v-if="finishPoster"
          class="finish-poster"
          :style="{ backgroundImage: `url(${finishPoster})` }"
        ></div>
        <div class="finish-body">
          <div class="finish-eyebrow">You finished it</div>
          <h3>{{ finishTitle }}</h3>
          <div class="sub">Give it a rating, or skip for now.</div>
          <div class="decimal-rate finish-rate">
            <button type="button" @click="stepFinishScore(-0.5)">−</button>
            <input
              v-model.number="finishScore"
              type="number"
              min="0"
              max="10"
              step="0.1"
              placeholder="–"
            />
            <span class="of10">/ 10</span>
            <button type="button" @click="stepFinishScore(0.5)">+</button>
          </div>
          <div class="modal-actions">
            <button type="button" class="btn-outline" @click="closeFinish">
              Skip
            </button>
            <button type="button" class="btn-solid" @click="finishSave">
              Save rating
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- before the edit windows, so they open on top of it -->
    <LibraryEditor
      v-if="editAllOpen"
      :noun="kind === 'movie' ? 'movies' : kind === 'tv' ? 'TV shows' : 'anime'"
      :columns="editColumns"
      :statuses="STATUSES"
      :load="editRows"
      :save="saveEditRow"
      @close="editAllOpen = false"
    />

    <RateManyDialog
      v-if="rating.length"
      :items="rating"
      :save="(id, score) => changeTitle(id, { score })"
      @close="rating = []"
      @done="ratingDone"
    />
    <ListPickerModal
      v-if="pickingList"
      :count="selectedIds.size"
      @close="pickingList = false"
      @picked="addToList"
    />

    <BulkAddDialog
      v-if="bulkAddOpen"
      :kind="kind"
      :noun="kind === 'movie' ? 'movies' : kind === 'tv' ? 'TV shows' : 'anime'"
      :statuses="STATUSES"
      :default-status="addStatus()"
      :search="bulkSearch"
      :browse="bulkBrowse"
      :details="resultDetails"
      :owned="owned"
      :paused="editOpen || !!fullEditId"
      @close="bulkAddOpen = false"
      @edit="editFromBulk"
    >
      <template #meta="{ result }">
        <span v-if="result.episodeTotal"
          >{{ result.episodeTotal }} episode{{
            result.episodeTotal === 1 ? "" : "s"
          }}</span
        >
        <span v-if="result.type">{{ result.type }}</span>
      </template>
    </BulkAddDialog>

    <!-- ===== Light edit: the same dialog as quick add, opened on the title ===== -->
    <QuickAddDialog
      v-if="editOpen && editInitial"
      title="Edit"
      :section-label="`Your ${addLabel.replace('+ Add ', '').toLowerCase()}`"
      submit-label="Save"
      more-label="Edit more"
      :initial="editInitial"
      :search="async () => ({ results: [], providerErrors: [] })"
      :saving="false"
      @close="closeEdit"
      @add="saveEdit"
      @more="editMore"
    >
      <template #meta="{ result }">
        <span v-if="result.releaseYear">{{ result.releaseYear }}</span>
      </template>
      <template #fields>
        <label class="qa-field qa-wide">
          <span>Status</span>
          <select v-model="editForm.status">
            <option v-for="s in STATUSES" :key="s.key" :value="s.key">
              {{ s.label }}
            </option>
          </select>
        </label>
        <label v-if="editTarget?.isEpisodic" class="qa-field">
          <span>Episodes watched</span>
          <input v-model.number="editForm.watched" type="number" min="0" />
        </label>
        <label v-if="editTarget?.isEpisodic" class="qa-field">
          <span>Total episodes</span>
          <input
            v-model.number="editForm.totalEpisodes"
            type="number"
            min="0"
            placeholder="Unknown"
          />
        </label>
        <label class="qa-field">
          <span>Your rating (0–10)</span>
          <input
            v-model.number="editForm.score"
            type="number"
            min="0"
            max="10"
            step="0.1"
            placeholder="–"
          />
        </label>
        <label class="qa-field">
          <span>Started</span>
          <input v-model="editForm.startDate" type="date" />
        </label>
        <label class="qa-field">
          <span>Finished</span>
          <input v-model="editForm.endDate" type="date" />
        </label>
        <TodayDatesButton
          v-model:start="editForm.startDate"
          v-model:end="editForm.endDate"
        />
      </template>
    </QuickAddDialog>

    <slot
      v-if="fullEditId"
      name="full-edit"
      :id="fullEditId"
      :close="() => (fullEditId = null)"
    />

    <!-- ===== Quick Add ===== -->
    <QuickAddDialog
      v-if="quickAddOpen"
      :title="addLabel.replace('+ ', '')"
      :search="search"
      :saving="quickAddSaving"
      @close="closeQuickAdd"
      @pick="pickQuickAddResult"
      @add="saveQuickAdd"
    >
      <template #meta="{ result }">
        <span v-if="result.releaseYear">{{ result.releaseYear }}</span>
        <span v-if="result.episodeTotal"
          >{{ result.episodeTotal }} episode{{
            result.episodeTotal === 1 ? "" : "s"
          }}</span
        >
      </template>
      <template #fields="{ result }">
        <div v-if="quickAddDuplicate" class="qa-duplicate qa-wide" role="alert">
          <strong>Already in your library</strong>
          <span
            >{{ quickAddDuplicate.title
            }}<template v-if="quickAddDuplicate.year">
              ({{ quickAddDuplicate.year }})</template
            >
            is there as {{ quickAddDuplicate.status }}. Adding it again makes a
            second copy.</span
          >
          <router-link :to="quickAddDuplicate.to" @click="closeQuickAdd"
            >Open the one you have</router-link
          >
        </div>
        <label class="qa-field">
          <span>Status</span>
          <select v-model="quickAddForm.status">
            <option v-for="s in STATUSES" :key="s.key" :value="s.key">
              {{ s.label }}
            </option>
          </select>
        </label>
        <label v-if="kind !== 'movie'" class="qa-field">
          <span
            >Episodes watched<template v-if="result.episodeTotal">
              of {{ result.episodeTotal }}</template
            ></span
          >
          <input
            v-model.number="quickAddForm.watched"
            type="number"
            min="0"
            :max="result.episodeTotal ?? undefined"
            @change="clampQuickAddWatched"
          />
        </label>
        <label class="qa-field">
          <span>Your rating (0–10)</span>
          <input
            v-model.number="quickAddForm.score"
            type="number"
            min="0"
            max="10"
            step="0.1"
            placeholder="–"
          />
        </label>
        <label class="qa-field">
          <span>Start date</span>
          <input v-model="quickAddForm.startDate" type="date" />
        </label>
        <label class="qa-field">
          <span>End date</span>
          <input v-model="quickAddForm.endDate" type="date" />
        </label>
        <TodayDatesButton
          v-model:start="quickAddForm.startDate"
          v-model:end="quickAddForm.endDate"
        />
      </template>
    </QuickAddDialog>
  </div>
</template>

<style scoped>
/* Ported 1:1 from the "Library Layouts" design mockup — same tokens,
   same component shapes. */
.lib-root {
  --bg: var(--ui-bg);
  --surface: var(--ui-surface);
  --surface-2: var(--ui-surface-2);
  --border: var(--ui-border);
  --border-soft: var(--ui-border-soft);
  --accent: var(--ui-accent);
  --accent-soft: var(--ui-accent-soft);
  --accent-line: var(--ui-accent-line);
  --good: var(--ui-good);
  --good-soft: color-mix(in srgb, var(--ui-good) 16%, transparent);
  --hold: var(--ui-info);
  --hold-soft: color-mix(in srgb, var(--ui-info) 16%, transparent);
  --dropped: var(--ui-danger-muted);
  --dropped-soft: color-mix(in srgb, var(--ui-danger-muted) 16%, transparent);
  --plan: #9d8cd9;
  --plan-soft: rgba(157, 140, 217, 0.16);
  --live: #e5484d;
  --text: var(--ui-text);
  --text-dim: var(--ui-dim);
  --text-faint: #666;
  min-height: 100vh;
  background: var(--bg);
  color: var(--text);
  font-family: system-ui, sans-serif;
}
.lib-root * {
  box-sizing: border-box;
}
.lib-root svg {
  display: block;
}
.lib-inner {
  padding: 24px 24px 60px 48px;
  box-sizing: border-box;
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
.select-btn.on {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--accent);
}

.bulk-bar {
  margin-top: 12px;
  padding: 10px 16px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
  border-radius: 10px;
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.bulk-bar .count {
  font-size: 0.85rem;
  font-weight: 700;
  color: var(--accent);
  white-space: nowrap;
}
.bulk-bar select {
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: 7px;
  padding: 7px 10px;
  font-family: inherit;
  font-size: 0.82rem;
  cursor: pointer;
}
.bulk-bar button:disabled,
.bulk-bar select:disabled {
  opacity: 0.45;
  cursor: default;
}
.bulk-note {
  flex-basis: 100%;
  margin: 0;
  font-size: 0.85rem;
}
.bulk-note.bad {
  color: var(--ui-error);
}
.bulk-bar .spacer {
  flex: 1;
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
.search-wrap svg {
  position: absolute;
  left: 11px;
  top: 50%;
  transform: translateY(-50%);
  width: 15px;
  height: 15px;
  color: var(--text-faint);
  pointer-events: none;
}
.search-wrap input {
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
.search-wrap input:focus {
  outline: none;
  border-color: var(--accent-line);
}
.sort-select {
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
.card-size-toggle {
  display: flex;
  gap: 2px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 3px;
}
.card-size-button {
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
.card-size-button:hover {
  color: var(--text);
  background: color-mix(in srgb, var(--ui-wash-base) 6%, transparent);
}
.card-size-button.active {
  color: var(--ui-on-accent);
  background: var(--accent);
}
.filter-panel {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
}
.filter-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.filter-label {
  min-width: 56px;
  font-size: 0.7rem;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-dim);
}
.year-input {
  box-sizing: border-box;
  width: 84px;
  height: 28px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 8px;
  color: var(--text);
  padding: 0 10px;
  font-size: 0.78rem;
}
.filter-dash {
  font-size: 0.76rem;
  color: var(--text-dim);
}
.match-mode {
  margin-left: 6px;
}
.filter-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--border-soft);
}
.filter-result {
  font-size: 0.76rem;
  color: var(--text-dim);
}
.filter-clear {
  background: none;
  border: none;
  color: var(--accent);
  font-size: 0.78rem;
  font-weight: 700;
  cursor: pointer;
}
.genre-chip {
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
.genre-chip.selected {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--accent);
}

.status-tabs {
  margin-top: 14px;
  display: flex;
  border-bottom: 1px solid var(--border-soft);
}
.status-tabs-scroll {
  flex: 1;
  min-width: 0;
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  /* the open tab's underline sits on the row's own line */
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
}
.status-tab.active {
  color: var(--text);
  border-bottom-color: var(--accent);
}
.status-tab .n {
  font-variant-numeric: tabular-nums;
  color: var(--text-faint);
  font-weight: 500;
}
.status-tab.active .n {
  color: var(--text-dim);
}

.body {
  padding-top: 22px;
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

/* Solid-fill chips, same visual language as the app's own active-tab
   buttons (the segmented tabs' active state: solid color, dark text) so
   status reads as a confident, deliberate color instead of a faint tint
   with a stray dot in front of it. */
/* A small masked icon per status (currentColor-tinted, so one image works
   for every state) reads faster than color alone and gives each status a
   distinct silhouette instead of relying purely on hue. */
.pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  width: 128px;
  font-size: 0.6875rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.01em;
  padding: 5px 10px;
  border-radius: 999px;
  white-space: nowrap;
  text-align: center;
}
.pill::before {
  content: "";
  width: 10px;
  height: 10px;
  flex-shrink: 0;
  background: currentColor;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-position: center;
  -webkit-mask-size: contain;
  mask-size: contain;
}
.pill.watching {
  background: var(--accent-soft);
  color: var(--accent);
}
.pill.watching::before {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M8 5v14l11-7z'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M8 5v14l11-7z'/%3E%3C/svg%3E");
}
.pill.completed {
  background: var(--good-soft);
  color: var(--good);
}
.pill.completed::before {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='4 12 9 17 20 6'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='4 12 9 17 20 6'/%3E%3C/svg%3E");
}
.pill.hold {
  background: var(--hold-soft);
  color: var(--hold);
}
.pill.hold::before {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect x='5' y='4' width='5' height='16'/%3E%3Crect x='14' y='4' width='5' height='16'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect x='5' y='4' width='5' height='16'/%3E%3Crect x='14' y='4' width='5' height='16'/%3E%3C/svg%3E");
}
.pill.dropped {
  background: var(--dropped-soft);
  color: var(--dropped);
}
.pill.dropped::before {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='3' stroke-linecap='round'%3E%3Cline x1='5' y1='5' x2='19' y2='19'/%3E%3Cline x1='19' y1='5' x2='5' y2='19'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='3' stroke-linecap='round'%3E%3Cline x1='5' y1='5' x2='19' y2='19'/%3E%3Cline x1='19' y1='5' x2='5' y2='19'/%3E%3C/svg%3E");
}
.pill.plan {
  background: var(--plan-soft);
  color: var(--plan);
}
.pill.plan::before {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M6 3h12v18l-6-4-6 4z'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M6 3h12v18l-6-4-6 4z'/%3E%3C/svg%3E");
}

.airing-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 0.68rem;
  font-weight: 700;
  color: var(--live);
  margin-top: 3px;
  height: 14px;
}
.airing-tag.season-tag {
  color: var(--accent);
}
.airing-tag.invisible {
  visibility: hidden;
}
.airing-tag .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--live);
  animation: pulse 1.6s ease-in-out infinite;
}
@keyframes pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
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
.status-cell {
  display: flex;
  align-items: center;
  justify-content: center;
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
.plus-btn {
  background: transparent;
  border: 1.5px solid var(--accent-line);
  color: var(--accent);
  width: 26px;
  height: 26px;
  border-radius: 50%;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}
/* Reserves the plus button's own footprint even when it isn't rendered,
   so the episode-count label's right edge stays put instead of drifting
   further right on rows that have no advance button. */
.plus-btn-spacer {
  width: 26px;
  flex-shrink: 0;
}
.plus-btn svg {
  width: 12px;
  height: 12px;
  display: block;
}
.plus-btn:hover {
  background: var(--accent);
  color: var(--ui-on-accent);
}
.plus-btn:disabled {
  opacity: 0.3;
  cursor: default;
  background: var(--surface-2);
  border-color: var(--border);
  color: var(--text-faint);
}
.score-tag {
  font-size: 0.82rem;
  font-weight: 700;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  text-align: right;
}
/* In the List row specifically, the score sits in its own centered grid
   column (unlike Shelf/Board, where it's right-aligned inline next to the
   title) — so it needs to line up under the "Score" header instead. */
.list-row > .score-tag {
  text-align: center;
}
.score-tag.empty {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 5px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--text-faint);
  font-weight: 600;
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
  color: var(--accent);
  font-size: 0.85rem;
  font-weight: 800;
  position: absolute;
  top: 6px;
  left: 6px;
  z-index: 4;
}
.select-checkbox.checked {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--ui-on-accent);
}

/* LIST */
.list-scroll {
  overflow-x: auto;
}
.list-row-header,
.list-rows {
  min-width: 870px;
}
.list-rows {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.list-row {
  display: grid;
  grid-template-columns:
    76px minmax(180px, 1fr)
    90px 170px 60px 46px 128px;
  align-items: center;
  gap: 20px;
  background: var(--surface);
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  padding: 10px 16px;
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
.list-thumb {
  width: 76px;
  aspect-ratio: 2 / 3;
  border-radius: 6px;
  background-color: var(--surface-2);
  overflow: hidden;
}
.list-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.list-title-col {
  min-width: 0;
}
.list-title {
  font-weight: 700;
  font-size: 1.02rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.3;
}
.list-type {
  font-size: 0.72rem;
  color: var(--text-faint);
}
/* One line: episode count, then the advance button, centered as a unit
   under the "Progress" header — matching how Score/Rank/Status center
   under their own headers. */
.list-progress {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
}
/* the advance button sits at the cell's right edge so it never pushes the
   count off the center of the "Progress" header */
.list-progress > .plus-btn,
.list-progress > .plus-btn-spacer {
  position: absolute;
  right: 0;
}
.list-progress-track {
  flex: 1;
  min-width: 40px;
  height: 7px;
  border-radius: 999px;
  background: var(--border-soft);
  overflow: hidden;
  box-shadow: inset 0 1px 2px
    color-mix(in srgb, var(--ui-scrim-base) 30%, transparent);
}
.list-progress-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--accent), var(--ui-accent-bright));
  border-radius: 999px;
}
.list-progress-label {
  font-size: 0.7rem;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
/* Bigger in the List row specifically — with the bar gone, the count is
   the only content in that cell, so it carries more visual weight. */
.list-progress > .list-progress-label {
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--text);
  text-align: center;
}
.list-row-header {
  display: grid;
  grid-template-columns:
    76px minmax(180px, 1fr)
    90px 170px 60px 46px 128px;
  gap: 20px;
  padding: 0 16px 8px;
  font-size: 0.66rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-faint);
  font-weight: 700;
}
.list-row-header span:nth-child(4),
.list-row-header span:nth-child(5),
.list-row-header span:nth-child(6),
.list-row-header span:nth-child(7) {
  text-align: center;
}

/* SHELF */
.shelf-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 14px;
  align-items: stretch;
}
.shelf-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  cursor: pointer;
}
.shelf-art-wrap {
  position: relative;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid transparent;
}
.shelf-art {
  aspect-ratio: 2 / 3;
  background-color: var(--surface-2);
  overflow: hidden;
  transition: transform 0.2s ease;
}
.shelf-art img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.shelf-art-wrap:hover .shelf-art {
  transform: scale(1.04);
}
.shelf-rank {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 2;
}
.shelf-card {
  transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}
.shelf-card:hover {
  transform: translateY(-3px);
}
.shelf-art-wrap {
  transition:
    box-shadow 0.28s ease,
    border-color 0.2s ease;
}
.shelf-card:hover .shelf-art-wrap {
  border-color: var(--border);
  box-shadow: 0 14px 30px
    color-mix(in srgb, var(--ui-scrim-base) 45%, transparent);
}
/* Actions ride on the poster and only appear while the card is hovered
   or has keyboard focus, like the Games cards. */
.sc-actions {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 3;
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  padding: 26px 8px 8px;
  background: linear-gradient(
    to top,
    color-mix(in srgb, var(--ui-scrim-base) 65%, transparent),
    transparent
  );
  opacity: 0;
  transform: translateY(6px);
  transition:
    opacity 0.2s ease,
    transform 0.2s ease;
  pointer-events: none;
}
.shelf-card:hover .sc-actions,
.shelf-card:focus-within .sc-actions {
  opacity: 1;
  transform: translateY(0);
  pointer-events: auto;
}
.sc-action {
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid color-mix(in srgb, var(--ui-wash-base) 16%, transparent);
  background: rgba(20, 20, 20, 0.6);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  color: var(--ui-heading);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.15s ease;
}
.sc-action svg {
  width: 13px;
  height: 13px;
}
.sc-action:hover {
  background: rgba(60, 60, 60, 0.9);
}
.sc-action.active {
  color: #ff6f91;
  border-color: rgba(255, 111, 145, 0.4);
  background: rgba(224, 86, 122, 0.2);
}
.shelf-meta-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 3px;
  min-width: 0;
}
.shelf-meta-row .shelf-type {
  margin: 0;
}
.shelf-body {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  margin-top: 8px;
}
.shelf-title-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
}
.shelf-title {
  min-width: 0;
  font-size: 0.85rem;
  font-weight: 700;
  line-height: 1.3;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  /* Reserved so every card in a row keeps its progress/status rows lined
     up regardless of title length — a one-line title leaves blank space
     here rather than everything below it drifting up. */
  min-height: calc(1.3em * 2);
}
.shelf-type {
  margin-top: 2px;
  font-size: 0.7rem;
  color: var(--text-faint);
}
.shelf-year {
  margin-top: 1px;
  font-size: 0.68rem;
  color: var(--text-faint);
  opacity: 0.75;
}
.shelf-progress-row {
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.shelf-progress-info {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.shelf-sub {
  font-size: 0.72rem;
  color: var(--text-faint);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
}
.shelf-progress-info .plus-btn {
  flex-shrink: 0;
}
/* Shared by Board: bar, then episode count, then the advance button, all
   on one line — same order as the List layout's row. */
.shelf-footer-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 8px;
  margin-top: 8px;
}
/* Shrunk a notch versus List's icon buttons so favorite/note/edit never
   force a Shelf card wider than its own art — the footer still wraps to
   a second line at the smallest card size rather than clipping. */
.shelf-icon-cluster {
  gap: 6px;
}
.shelf-icon-cluster .icon-btn {
  width: 24px;
  height: 24px;
}
.shelf-icon-cluster .icon-btn svg {
  width: 11px;
  height: 11px;
}

/* BOARD */
.board-section {
  margin-top: 24px;
}
.board-section:first-child {
  margin-top: 16px;
}
.board-heading {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 12px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border-soft);
}
.board-nav {
  margin-left: auto;
  display: flex;
  gap: 6px;
}
.board-nav button {
  width: 30px;
  height: 30px;
  border: 1px solid var(--border-soft);
  border-radius: 6px;
  background: var(--surface-2);
  color: var(--text);
  cursor: pointer;
}
.board-nav button:disabled {
  opacity: 0.35;
  cursor: default;
}
.load-more-indicator {
  padding: 14px;
  text-align: center;
  color: var(--text-faint);
  font-size: 0.8rem;
}
.board-heading h2 {
  font-size: 1rem;
  font-weight: 800;
  margin: 0;
}
.board-heading .n {
  font-size: 0.78rem;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
}
.board-shelf {
  display: grid;
  gap: 14px;
  width: 100%;
  min-width: 0;
  padding-bottom: 8px;
}
.board-card {
  min-width: 0;
  width: auto;
  display: flex;
  flex-direction: column;
  background: var(--surface);
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  padding: 10px;
  cursor: pointer;
  transition: border-color 0.15s ease;
}
.board-card:hover {
  border-color: var(--accent-line);
}
.board-art-wrap {
  position: relative;
  border-radius: 7px;
  overflow: hidden;
  margin-bottom: 8px;
}
.board-art {
  aspect-ratio: 2 / 3;
  background-color: var(--surface-2);
  overflow: hidden;
  transition: transform 0.2s ease;
}
.board-art img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.board-art-wrap:hover .board-art {
  transform: scale(1.04);
}
.board-rank {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 2;
}
.board-title-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
}
.board-title {
  min-width: 0;
  font-size: 0.84rem;
  font-weight: 700;
  line-height: 1.3;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: calc(1.3em * 2);
}
.board-progress-row {
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.board-progress-info {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.board-progress-info .plus-btn {
  flex-shrink: 0;
}
.board-footer-row {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  margin-top: 8px;
}

/* Top rated — the one Stats panel built from real artwork instead of
   bars, so the page isn't wall-to-wall charts. */

/* Modals */
.modal-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--ui-z-modal);
  background: color-mix(in srgb, var(--ui-scrim-base) 60%, transparent);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.modal-card {
  width: 100%;
  max-width: 440px;
  background: var(--ui-popover);
  border: 1px solid var(--border);
  border-radius: var(--ui-radius-dialog);
  padding: 22px;
  box-shadow: 0 24px 64px
    color-mix(in srgb, var(--ui-scrim-base) 60%, transparent);
}
.modal-card h3 {
  margin: 0 0 4px;
  font-size: 1.05rem;
  font-weight: 800;
}
.modal-card .sub {
  font-size: 0.78rem;
  color: var(--text-faint);
  margin-bottom: 14px;
}
.modal-card textarea {
  width: 100%;
  min-height: 100px;
  resize: vertical;
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--text);
  border-radius: 8px;
  padding: 10px;
  font-family: inherit;
  font-size: 0.88rem;
  line-height: 1.5;
}
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 14px;
}
.qa-duplicate {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, var(--ui-accent) 45%, transparent);
  background: color-mix(in srgb, var(--ui-accent) 10%, transparent);
  font-size: 13px;
  color: var(--ui-text-soft);
}
.qa-duplicate strong {
  color: var(--ui-accent-bright);
  font-size: 13px;
}
.qa-duplicate a {
  align-self: flex-start;
  color: var(--ui-accent-bright);
  font-weight: 600;
  text-decoration: none;
}
.qa-duplicate a:hover {
  text-decoration: underline;
}
.qa-wide {
  grid-column: 1 / -1;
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
.btn-solid:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.decimal-rate {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 16px;
  margin: 10px 0 4px;
}
.decimal-rate button {
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--text);
  font-size: 1.2rem;
  font-weight: 700;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}
.decimal-rate button:hover {
  border-color: var(--accent-line);
  color: var(--accent);
}
.decimal-rate input {
  width: 100px;
  text-align: center;
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--accent);
  border-radius: 10px;
  padding: 8px 0;
  font-family: inherit;
  font-size: 1.6rem;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}
.decimal-rate input:focus {
  outline: none;
  border-color: var(--accent-line);
}
.decimal-rate .of10 {
  color: var(--text-faint);
  font-size: 0.9rem;
}
.finish-card {
  max-width: 460px;
  display: flex;
  gap: 16px;
  align-items: flex-start;
}
.finish-poster {
  width: 88px;
  aspect-ratio: 2 / 3;
  border-radius: 10px;
  background-size: cover;
  background-repeat: no-repeat;
  background-position: center;
  background-color: var(--surface-2);
  flex-shrink: 0;
  box-shadow: 0 12px 26px -10px
    color-mix(in srgb, var(--ui-scrim-base) 60%, transparent);
}
.finish-body {
  flex: 1;
  min-width: 0;
}
.finish-eyebrow {
  font-size: 0.68rem;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-weight: 800;
  color: var(--accent);
  margin-bottom: 4px;
}
.finish-card h3 {
  margin: 0 0 4px;
  font-size: 1.15rem;
  font-weight: 800;
}
.finish-rate {
  justify-content: flex-start;
  margin: 16px 0 4px;
}

/* phones and narrow windows: the seven-column list row can't fit, so it
   collapses to poster + title with the status/progress/score tags stacked
   underneath, and the padding meant for the sidebar gutter shrinks */
@media (max-width: 720px) {
  .lib-inner {
    padding: 16px 14px 60px;
  }
  .page-head {
    align-items: flex-start;
  }
  .list-row-header {
    display: none;
  }
  .list-row-header,
  .list-rows {
    min-width: 0;
  }
  /* a phone row: the poster on the left, the title across the top, and
     progress, score, rank and status on one line under it, instead of one
     line each, which made every title a screen tall */
  .list-row {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    align-content: center;
    gap: 6px 10px;
    min-height: 104px;
    box-sizing: border-box;
    padding: 10px 12px 10px 80px;
  }
  .list-thumb-wrap {
    position: absolute;
    left: 12px;
    top: 10px;
    width: 56px;
  }
  .list-title-col {
    flex: 1 1 100%;
    min-width: 0;
    box-sizing: border-box;
    padding-right: 104px;
  }
  .list-row .icon-cluster {
    position: absolute;
    top: 10px;
    right: 12px;
  }
  .list-row .score-tag.empty,
  .list-row .rank-cell:has(.rank-empty) {
    display: none;
  }
  .list-row .status-cell,
  .list-row .status-cell .pill {
    width: auto;
    min-width: 0;
  }
  .list-row .status-cell .pill {
    padding: 4px 10px;
  }
  .list-thumb {
    width: 100%;
  }
  /* the columns are set inline from the card size, so this needs !important */
  .shelf-grid {
    grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)) !important;
  }
}
</style>
