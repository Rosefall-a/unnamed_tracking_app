<script setup lang="ts">
import { newSeason, newSeasonLabel } from "../utils/newSeason";
import { mediaPriority } from "../utils/priority";
import { ref, computed, onMounted } from "vue";
import { useKeptAlive } from "../utils/useKeptAlive";
import { useChangesWhileAway } from "../utils/changesWhileAway";
import { readSavedSort } from "../utils/librarySort";
import { fetchLoadedExtent, STALE_AFTER_MS } from "../utils/libraryPaging";
import type { LibraryFilters } from "../utils/libraryFilters";
import {
  fetchTVShowsPage,
  updateTVShow,
  deleteTVShow,
  tvShowToInput,
  searchTVShowMetadata,
  mapTVShowResult,
  createTVShow,
  updateSeason,
  tvShowChanges,
  fetchOwnedTVShows,
  getTVShow,
  fetchTVShows,
} from "../services/tvShows";
import type {
  SeasonUpdateInput,
  BackendTVShowMetadataResult,
  TVShowMetadataResult,
} from "../services/tvShows";
import type { TVShow, TVShowStatus } from "../types/tv_show";
import { localMediaImage } from "../utils/mediaImages";
import { pickResult, titleWithYear } from "../utils/mediaLookup";
import {
  browseDetails,
  browseTitles,
  type BrowseFilters,
} from "../services/browse";
import MediaLibraryView from "../components/library/MediaLibraryView.vue";
import TVShowFormModal from "../components/TVShowFormModal.vue";
import { spreadEpisodes } from "../utils/libraryEdit";
import { statusBucket, bucketToReal } from "../utils/mediaStatus";
import { useCompletionPrompt } from "../utils/completion";
import type {
  LibraryCardVM,
  SearchResultVM,
  QuickAddForm,
  CreatedTitle,
  TitleChange,
  EditForm,
} from "../components/library/MediaLibraryView.vue";

const shows = ref<TVShow[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);

function seasonProgress(show: TVShow): {
  watched: number;
  total: number | null;
} {
  const watched = show.seasons.reduce((sum, s) => sum + s.episodesWatched, 0);
  const known = show.seasons.every((s) => s.episodeCount !== null);
  const total = known
    ? show.seasons.reduce((sum, s) => sum + (s.episodeCount ?? 0), 0)
    : null;
  return { watched, total };
}
// The season currently being watched: the first one not yet fully watched.
function currentSeason(show: TVShow) {
  return show.seasons.find(
    (s) => s.episodeCount === null || s.episodesWatched < s.episodeCount,
  );
}

function toVM(show: TVShow): LibraryCardVM {
  const { watched, total } = seasonProgress(show);
  return {
    id: show.id,
    title: show.title,
    poster: localMediaImage("tv", show.id, "poster", show.posterUrl),
    status: show.status,
    favorite: show.favorite,
    score: show.ratingOverall,
    personalRank: show.personalRank,
    note: show.note,
    genres: show.genres,
    isEpisodic: true,
    watched,
    total,
    progressLabel: total !== null ? `${watched}/${total}` : `${watched}/–`,
    canAdvance: !!currentSeason(show),
    seasonTag: (() => {
      const found = newSeason(show);
      return found ? newSeasonLabel(found) : null;
    })(),
    releaseYear: show.firstAirDate ? show.firstAirDate.slice(0, 4) : null,
    addedAt: Date.parse(show.createdAt) || null,
    startDate: show.startDate,
    endDate: show.endDate,
    priority: mediaPriority(show.status, show.priority),
  };
}

const items = computed(() => shows.value.map(toVM));

// Only the very first load shows the loading state; a refresh when the
// page comes back swaps data in quietly, so titles never blink away.
let loadRequest = 0;
let loadedAt = 0;
const total = ref(0);
const statusCounts = ref<Record<string, number>>({});
const scoreRanks = ref<Record<string, number>>({});
const pageSize = 100;
const currentSearch = ref("");
const currentFilters = ref<LibraryFilters & { statusBucket: string }>({
  search: "",
  genres: [],
  genreMatchAll: false,
  formats: [],
  onlyFavorites: false,
  onlyUnrated: false,
  onlyWithNote: false,
  minScore: null,
  yearFrom: "",
  yearTo: "",
  statusBucket: "all",
  sort: readSavedSort("tv"),
});
async function load(
  filters: LibraryFilters & { statusBucket: string } = currentFilters.value,
) {
  currentFilters.value = filters;
  currentSearch.value = filters.search;
  const request = ++loadRequest;
  if (!shows.value.length) loading.value = true;
  try {
    const page = await fetchTVShowsPage(0, pageSize, filters);
    if (request !== loadRequest) return;
    shows.value = page.items;
    total.value = page.total;
    statusCounts.value = page.statusCounts;
    scoreRanks.value = page.scoreRanks;
    loadedAt = Date.now();
  } catch (e) {
    error.value = e instanceof Error ? e.message : "Could not load TV shows.";
  } finally {
    loading.value = false;
  }
}
async function loadMore() {
  if (loading.value || shows.value.length >= total.value) return;
  loading.value = true;
  // a page asked for under an older search or filter must not land in the new list
  const request = loadRequest;
  try {
    const page = await fetchTVShowsPage(
      shows.value.length,
      pageSize,
      currentFilters.value,
    );
    if (request !== loadRequest) return;
    shows.value.push(...page.items);
  } catch (e) {
    error.value =
      e instanceof Error ? e.message : "Could not load more TV shows.";
  } finally {
    loading.value = false;
  }
}
// Counts and ranks only (one small request): they change when a rating, a status
// or the number of titles does, and they are all that changed.
let metaTimer: ReturnType<typeof setTimeout> | null = null;
function refreshMeta() {
  if (metaTimer !== null) clearTimeout(metaTimer);
  metaTimer = setTimeout(async () => {
    metaTimer = null;
    try {
      const page = await fetchTVShowsPage(0, 1, currentFilters.value);
      total.value = page.total;
      statusCounts.value = page.statusCounts;
      scoreRanks.value = page.scoreRanks;
    } catch {
      // the next full read corrects them
    }
  }, 400);
}

// Read again in place: every title already loaded stays, so coming back never
// shrinks the library to its first page and then refills it.
async function reload() {
  const request = ++loadRequest;
  try {
    const page = await fetchLoadedExtent(
      fetchTVShowsPage,
      currentFilters.value,
      shows.value.length,
    );
    if (request !== loadRequest) return;
    shows.value = page.items;
    total.value = page.total;
    statusCounts.value = page.statusCounts;
    scoreRanks.value = page.scoreRanks;
    loadedAt = Date.now();
  } catch {
    // keep what is shown; the next visit tries again
  }
}

onMounted(load);
// a library read a moment ago is left alone; an older one is checked again
// titles saved elsewhere (their own page) are caught up on their own
const catchUp = useChangesWhileAway(tvShowChanges, shows, {
  refreshMeta,
  reload: () => void reload(),
});
useKeptAlive(() => {
  if (Date.now() - loadedAt >= STALE_AFTER_MS) void reload();
  else catchUp();
});

function findShow(id: string): TVShow {
  const show = shows.value.find((s) => s.id === id);
  if (!show) throw new Error(`TV show ${id} not in the loaded list`);
  return show;
}
function replaceShow(updated: TVShow) {
  refreshMeta();
  const idx = shows.value.findIndex((s) => s.id === updated.id);
  if (idx !== -1) shows.value[idx] = updated;
}

async function onToggleFavorite(id: string) {
  const show = findShow(id);
  const next = !show.favorite;
  show.favorite = next;
  try {
    replaceShow(
      await updateTVShow(id, { ...tvShowToInput(show), favorite: next }),
    );
  } catch {
    show.favorite = !next;
  }
}

async function onSaveNote(id: string, note: string | null) {
  const show = findShow(id);
  replaceShow(await updateTVShow(id, { ...tvShowToInput(show), note }));
}

// No cap on episodes watched — metadata's episode count is often wrong
// or stale, and a rewatch can genuinely outrun it too.
const askToComplete = useCompletionPrompt();
// the last episode watched: offer to move it to Completed
async function offerCompleted(id: string) {
  const show = findShow(id);
  if (!(await askToComplete(show))) return;
  replaceShow(
    await updateTVShow(id, {
      ...tvShowToInput(show),
      status: bucketToReal("completed") as TVShowStatus,
    }),
  );
}

async function onAdvanceEpisode(id: string) {
  const show = findShow(id);
  const season = currentSeason(show);
  if (!season) return;
  const updated = await updateSeason(id, season.id, {
    episodesWatched: season.episodesWatched + 1,
  });
  replaceShow(updated);
  // pressing + on a show that is still Plan to Watch or On Hold means it has
  // been started (or picked up again), so it moves to Watching
  const bucket = statusBucket(updated.status);
  if (bucket === "plan" || bucket === "hold") {
    replaceShow(
      await updateTVShow(id, {
        ...tvShowToInput(updated),
        status: bucketToReal("watching") as TVShowStatus,
      }),
    );
  }
  await offerCompleted(id);
}

async function onSaveEdit(id: string, form: EditForm) {
  const show = findShow(id);
  replaceShow(
    await updateTVShow(id, {
      ...tvShowToInput(show),
      status: form.status as TVShowStatus,
      ratingOverall: form.score,
      ...(form.startDate !== undefined && { startDate: form.startDate }),
      ...(form.endDate !== undefined && { endDate: form.endDate }),
    }),
  );
  // The small edit modal's "episodes watched" and "total episodes" are
  // flat numbers; apply them to the current season the same way the
  // quick "+" button does, rather than pretending a show-level episode
  // count exists as its own field. Falls back to the last season once
  // everything is already watched (currentSeason has nothing left to
  // pick) so the fields stay editable after a show is fully caught up.
  const updatedShow = findShow(id);
  const season =
    currentSeason(updatedShow) ??
    updatedShow.seasons[updatedShow.seasons.length - 1];
  if (season) {
    const before = seasonProgress(updatedShow);
    const watchedDelta = form.watched - before.watched;
    // The box holds the whole show's total, not this season's count, so only
    // an edit to it changes anything: comparing it with one season's count
    // made every save of a multi-season show overwrite that season.
    const totalChanged = form.totalEpisodes !== before.total;
    const seasonUpdates: SeasonUpdateInput = {};
    if (watchedDelta !== 0) {
      seasonUpdates.episodesWatched = Math.max(
        0,
        season.episodesWatched + watchedDelta,
      );
    }
    if (totalChanged) {
      // the difference lands on this season, the rest keep their counts
      seasonUpdates.episodeCount =
        form.totalEpisodes === null || before.total === null
          ? form.totalEpisodes
          : Math.max(
              0,
              (season.episodeCount ?? 0) + form.totalEpisodes - before.total,
            );
    }
    if (Object.keys(seasonUpdates).length > 0) {
      replaceShow(await updateSeason(id, season.id, seasonUpdates));
    }
  }
  await offerCompleted(id);
}

async function removeTitle(id: string) {
  await deleteTVShow(id);
  shows.value = shows.value.filter((t) => t.id !== id);
  refreshMeta();
}

// the quick search's own copy of each result, for when the fuller search
// cannot find that exact show again
const quickResults = new Map<string, TVShowMetadataResult>();

function toResult(r: TVShowMetadataResult): SearchResultVM {
  return {
    title: r.title,
    poster: r.posterUrl,
    description: r.description,
    episodeTotal: r.seasons.length
      ? r.seasons.reduce((sum, s) => sum + (s.episodeCount ?? 0), 0)
      : null,
    releaseYear: r.year,
    providerId: r.providerId,
    ids: r.tvmazeId ? [`tvmaze:${r.tvmazeId}`] : [],
  };
}

async function browse(filters: BrowseFilters, cursor: number) {
  const page = await browseTitles<BackendTVShowMetadataResult>(
    "tv",
    filters,
    cursor,
  );
  const found = page.results.map(mapTVShowResult);
  for (const r of found) quickResults.set(r.providerId, r);
  return {
    ...page,
    results: found.map((r) => ({ ...toResult(r), tmdbId: r.providerId })),
  };
}

// Everything the providers have on exactly this result, or undefined when that
// exact one is not found: never another title's details.
async function fullResult(
  result: SearchResultVM,
): Promise<TVShowMetadataResult | undefined> {
  if (result.tmdbId)
    return mapTVShowResult(
      await browseDetails<BackendTVShowMetadataResult>("tv", result.tmdbId),
    );
  const { results } = await searchTVShowMetadata(
    titleWithYear(result.title, result.releaseYear),
    8,
  );
  return pickResult(results, {
    title: result.title,
    year: result.releaseYear,
    providerId: result.providerId,
  });
}

async function search(
  query: string,
): Promise<{ results: SearchResultVM[]; providerErrors: string[] }> {
  const { results, providerErrors } = await searchTVShowMetadata(
    query,
    8,
    true,
  );
  for (const r of results) quickResults.set(r.providerId, r);
  return {
    results: results.map(toResult),
    providerErrors,
  };
}

async function createFromResult(
  result: SearchResultVM,
  form: QuickAddForm,
): Promise<CreatedTitle> {
  let full: TVShowMetadataResult | undefined;
  try {
    full = await fullResult(result);
  } catch (e) {
    // a browsed title already came with the basics, so it is saved with those
    if (!result.tmdbId) throw e;
  }
  const match = full ?? quickResults.get(result.providerId ?? "");
  // TMDB results carry a real per-season breakdown; TVmaze's don't (it has
  // no season-level endpoint wired up here) — fall back to a single
  // Season 1 using the flat episode total so there's always somewhere for
  // "episodes watched" to land, regardless of which provider found it.
  const seasons =
    match?.seasons && match.seasons.length > 0
      ? match.seasons
      : [{ seasonNumber: 1, episodeCount: result.episodeTotal ?? undefined }];
  const created = await createTVShow({
    title: result.title,
    description: match?.description ?? null,
    firstAirDate: match?.firstAirDate ?? null,
    episodeRuntimeMinutes: match?.episodeRuntimeMinutes ?? null,
    creators: match?.creators ?? [],
    studios: match?.studios ?? [],
    genres: match?.genres ?? [],
    posterUrl: result.poster,
    backdropUrl: match?.backdropUrl ?? null,
    tmdbScore: match?.tmdbScore ?? null,
    // Only TVmaze IDs are useful here — that's the only provider the
    // episode sync knows how to call back into. tvmazeId survives even
    // when TMDB/OMDb "owns" the merged search result (see search.py's
    // _merge_or_append), unlike providerId which only reflects whichever
    // provider happened to match the title first.
    externalId: match?.tvmazeId ?? null,
    status: form.status as TVShowStatus,
    ratingOverall: form.score,
    startDate: form.startDate,
    endDate: form.endDate,
    seasons,
  });
  let finalShow = created;
  let note = full ? null : "Check details: only the basics were found.";
  // the show exists by now, so a failure here is a note, not a failed add
  try {
    if (form.finishSeasons) {
      const known = created.seasons.filter((s) => s.episodeCount);
      for (const season of known) {
        finalShow = await updateSeason(created.id, season.id, {
          episodesWatched: season.episodeCount as number,
          status: form.status as TVShowStatus,
        });
      }
      if (known.length < created.seasons.length)
        note ??=
          "Some episode counts are unknown, so not all are marked watched.";
    } else {
      const firstSeason = created.seasons[0];
      if (firstSeason && form.watched > 0) {
        finalShow = await updateSeason(created.id, firstSeason.id, {
          episodesWatched: form.watched,
        });
      }
    }
  } catch {
    note = "Added, but its episodes could not be marked watched.";
  }
  shows.value.push(finalShow);
  refreshMeta();
  return { id: created.id, note };
}

// what tells two titles with one name apart
async function resultDetails(
  result: SearchResultVM,
): Promise<[string, string][]> {
  const r = await fullResult(result);
  if (!r) return [];
  return (
    [
      ["First aired", r.firstAirDate],
      ["Made by", r.creators.join(", ")],
      ["Seasons", r.seasons.length ? String(r.seasons.length) : null],
      ["Genres", r.genres.join(", ")],
      ["Studios", r.studios.join(", ")],
      ["Countries", r.countries.join(", ")],
      ["Found on", r.provider],
    ] as [string, string | null][]
  ).filter((d): d is [string, string] => !!d[1]);
}

async function updateTitle(id: string, change: TitleChange): Promise<void> {
  // read first: an update sends every field, so it has to start from the latest
  const current = await getTVShow(id);
  replaceShow(
    await updateTVShow(id, {
      ...tvShowToInput(current),
      ...(change.status !== undefined && {
        status: change.status as TVShowStatus,
      }),
      ...(change.startDate !== undefined && { startDate: change.startDate }),
      ...(change.endDate !== undefined && { endDate: change.endDate }),
      ...(change.score !== undefined && { ratingOverall: change.score }),
      ...(change.favorite !== undefined && { favorite: change.favorite }),
    }),
  );
  if (change.watched !== undefined)
    for (const season of spreadEpisodes(current.seasons, change.watched))
      replaceShow(
        await updateSeason(id, season.id, {
          episodesWatched: season.episodesWatched,
        }),
      );
}
async function loadAll(): Promise<LibraryCardVM[]> {
  return (await fetchTVShows()).map(toVM);
}

function detailRoute(id: string): string {
  return `/tv/${id}`;
}
</script>

<template>
  <MediaLibraryView
    kind="tv"
    add-label="+ Add Show"
    :items="items"
    :total="total"
    :status-counts="statusCounts"
    :score-ranks="scoreRanks"
    :loading="loading"
    :error="error"
    :detail-route="detailRoute"
    :search="search"
    :create-from-result="createFromResult"
    :owned="fetchOwnedTVShows"
    :browse="browse"
    :result-details="resultDetails"
    :update-title="updateTitle"
    :load-all="loadAll"
    :remove-title="removeTitle"
    @filters-change="load"
    @load-more="loadMore"
    @toggle-favorite="onToggleFavorite"
    @advance-episode="onAdvanceEpisode"
    @save-note="onSaveNote"
    @save-edit="onSaveEdit"
  >
    <template #full-edit="{ id, close }">
      <TVShowFormModal
        :show="findShow(id)"
        @saved="
          (saved) => {
            replaceShow(saved);
            close();
          }
        "
        @deleted="
          () => {
            close();
            void reload();
          }
        "
        @closed="close"
      />
    </template>
  </MediaLibraryView>
</template>
