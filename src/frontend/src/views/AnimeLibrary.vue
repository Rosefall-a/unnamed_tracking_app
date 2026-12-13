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
  fetchAnimePage,
  updateAnime,
  deleteAnime,
  animeToInput,
  searchAnimeMetadata,
  mapBackendAnimeMetadataResult,
  createAnime,
  updateSeason,
  animeChanges,
  fetchOwnedAnime,
  getAnime,
  fetchAnime,
} from "../services/anime";
import type {
  BackendAnimeMetadataResult,
  AnimeMetadataResult,
  SeasonUpdateInput,
} from "../services/anime";
import type { Anime, AnimeStatus } from "../types/anime";
import { localMediaImage } from "../utils/mediaImages";
import { browseTitles, type BrowseFilters } from "../services/browse";
import MediaLibraryView from "../components/library/MediaLibraryView.vue";
import AnimeFormModal from "../components/AnimeFormModal.vue";
import { displayTitle } from "../utils/displayTitle";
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

const shows = ref<Anime[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);
function seasonProgress(show: Anime): {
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
function currentSeason(show: Anime) {
  return show.seasons.find(
    (s) => s.episodeCount === null || s.episodesWatched < s.episodeCount,
  );
}

function toVM(show: Anime): LibraryCardVM {
  const { watched, total } = seasonProgress(show);
  return {
    id: show.id,
    title: displayTitle(show),
    poster: localMediaImage("anime", show.id, "poster", show.posterUrl),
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
    format: show.format,
    releaseYear: show.firstAirDate ? show.firstAirDate.slice(0, 4) : null,
    addedAt: Date.parse(show.createdAt) || null,
    startDate: show.startDate,
    endDate: show.endDate,
    priority: mediaPriority(show.status, show.priority),
    altTitles: [
      show.title,
      show.titleEnglish,
      show.titleRomaji,
      show.titleNative,
    ].filter((t): t is string => !!t),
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
  sort: readSavedSort("anime"),
});
async function load(
  filters: LibraryFilters & { statusBucket: string } = currentFilters.value,
) {
  currentFilters.value = filters;
  currentSearch.value = filters.search;
  const request = ++loadRequest;
  if (!shows.value.length) loading.value = true;
  try {
    const page = await fetchAnimePage(0, pageSize, filters);
    if (request !== loadRequest) return;
    shows.value = page.items;
    total.value = page.total;
    statusCounts.value = page.statusCounts;
    scoreRanks.value = page.scoreRanks;
    loadedAt = Date.now();
  } catch (e) {
    error.value = e instanceof Error ? e.message : "Could not load anime.";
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
    const page = await fetchAnimePage(
      shows.value.length,
      pageSize,
      currentFilters.value,
    );
    if (request !== loadRequest) return;
    shows.value.push(...page.items);
  } catch (e) {
    error.value = e instanceof Error ? e.message : "Could not load more anime.";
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
      const page = await fetchAnimePage(0, 1, currentFilters.value);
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
      fetchAnimePage,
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
const catchUp = useChangesWhileAway(animeChanges, shows, {
  refreshMeta,
  reload: () => void reload(),
});
useKeptAlive(() => {
  if (Date.now() - loadedAt >= STALE_AFTER_MS) void reload();
  else catchUp();
});

function findShow(id: string): Anime {
  const show = shows.value.find((s) => s.id === id);
  if (!show) throw new Error(`Anime ${id} not in the loaded list`);
  return show;
}
function replaceShow(updated: Anime) {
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
      await updateAnime(id, { ...animeToInput(show), favorite: next }),
    );
  } catch {
    show.favorite = !next;
  }
}

async function onSaveNote(id: string, note: string | null) {
  const show = findShow(id);
  replaceShow(await updateAnime(id, { ...animeToInput(show), note }));
}

// No cap on episodes watched — metadata's episode count is often wrong
// or stale, and a rewatch can genuinely outrun it too.
const askToComplete = useCompletionPrompt();
// the last episode watched: offer to move it to Completed
async function offerCompleted(id: string) {
  const show = findShow(id);
  if (!(await askToComplete(show))) return;
  replaceShow(
    await updateAnime(id, {
      ...animeToInput(show),
      status: bucketToReal("completed") as AnimeStatus,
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
      await updateAnime(id, {
        ...animeToInput(updated),
        status: bucketToReal("watching") as AnimeStatus,
      }),
    );
  }
  await offerCompleted(id);
}

async function onSaveEdit(id: string, form: EditForm) {
  const show = findShow(id);
  replaceShow(
    await updateAnime(id, {
      ...animeToInput(show),
      status: form.status as AnimeStatus,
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
  await deleteAnime(id);
  shows.value = shows.value.filter((t) => t.id !== id);
  refreshMeta();
}

// The full results of every search, so adding one saves exactly the title that
// was picked without searching again, even after another search was made.
const lastResults = new Map<string, AnimeMetadataResult>();
const resultKey = (r: AnimeMetadataResult) =>
  `${r.provider}:${r.providerId}:${r.title}`;

function toResult(r: AnimeMetadataResult): SearchResultVM {
  return {
    title: r.title,
    poster: r.posterUrl,
    description: r.description,
    episodeTotal: r.episodeCount,
    releaseYear: r.firstAirDate ? r.firstAirDate.slice(0, 4) : null,
    providerId: resultKey(r),
    type: r.format,
    ids: [
      ...(r.provider === "AniList" ? [`anilist:${r.providerId}`] : []),
      ...(r.malId ? [`mal:${r.malId}`] : []),
    ],
  };
}

async function browse(filters: BrowseFilters, cursor: number) {
  const page = await browseTitles<BackendAnimeMetadataResult>(
    "anime",
    filters,
    cursor,
  );
  const found = page.results.map(mapBackendAnimeMetadataResult);
  for (const r of found) lastResults.set(resultKey(r), r);
  return { ...page, results: found.map(toResult) };
}

async function search(
  query: string,
): Promise<{ results: SearchResultVM[]; providerErrors: string[] }> {
  const { results, providerErrors } = await searchAnimeMetadata(query);
  for (const r of results) lastResults.set(resultKey(r), r);
  return {
    results: results.map(toResult),
    providerErrors,
  };
}

async function createFromResult(
  result: SearchResultVM,
  form: QuickAddForm,
): Promise<CreatedTitle> {
  // the picked result as the search gave it; only a title added some other way
  // is looked up again
  let match = result.providerId
    ? lastResults.get(result.providerId)
    : undefined;
  if (!match) {
    const { results } = await searchAnimeMetadata(result.title, 1);
    // only that exact title: a near match would save another one's details
    match = results.find(
      (r) =>
        r.title === result.title &&
        (!result.releaseYear ||
          r.firstAirDate?.slice(0, 4) === result.releaseYear),
    );
  }
  // Pass the episode count through explicitly instead of leaving seasons
  // omitted (which auto-creates a default Season 1 with no count) — the
  // metadata search already knows the total, so there's no reason the
  // progress bar and "watched/total" label should come up unknown.
  const episodeCount = match?.episodeCount ?? result.episodeTotal ?? null;
  const created = await createAnime(
    {
      title: result.title,
      titleEnglish: match?.titleEnglish,
      titleRomaji: match?.titleRomaji,
      titleNative: match?.titleNative,
      description: match?.description ?? null,
      firstAirDate: match?.firstAirDate ?? null,
      episodeRuntimeMinutes: match?.episodeRuntimeMinutes ?? null,
      studios: match?.studios ?? [],
      genres: match?.genres ?? [],
      posterUrl: result.poster,
      backdropUrl: match?.backdropUrl ?? null,
      format: match?.format ?? null,
      anilistScore: match?.anilistScore ?? null,
      malScore: match?.malScore ?? null,
      externalId: match?.malId ?? null,
      // AniList is the primary provider, so provider_id is its id whenever
      // AniList matched (the common case) — kept separately from
      // externalId (MAL's) so episode sync has a fallback when Jikan is
      // unreachable or never matched this title.
      anilistId: match?.provider === "AniList" ? match.providerId : null,
      status: form.status as AnimeStatus,
      ratingOverall: form.score,
      startDate: form.startDate,
      endDate: form.endDate,
      seasons: [{ seasonNumber: 1, episodeCount }],
    },
    form.quick,
  );
  let finalShow = created;
  let note = match ? null : "Check details: only the basics were found.";
  const firstSeason = created.seasons[0];
  if (firstSeason && form.watched > 0) {
    // the title exists by now, so a failure here is a note, not a failed add
    try {
      finalShow = await updateSeason(created.id, firstSeason.id, {
        episodesWatched: form.watched,
        ...(form.finishSeasons && { status: form.status as AnimeStatus }),
      });
    } catch {
      note = "Added, but its episodes could not be marked watched.";
    }
  } else if (form.finishSeasons) {
    note ??= "Its episode count is unknown, so none are marked watched.";
  }
  shows.value.push(finalShow);
  refreshMeta();
  return { id: created.id, note };
}

// what tells two titles with one name apart; the search already gave it all
async function resultDetails(
  result: SearchResultVM,
): Promise<[string, string][]> {
  const r = lastResults.get(result.providerId ?? "");
  if (!r) return [];
  return (
    [
      ["First aired", r.firstAirDate],
      ["Type", r.format],
      ["Episodes", r.episodeCount ? String(r.episodeCount) : null],
      ["Genres", r.genres.join(", ")],
      ["Studios", r.studios.join(", ")],
      ["Found on", r.provider],
    ] as [string, string | null][]
  ).filter((d): d is [string, string] => !!d[1]);
}

async function updateTitle(id: string, change: TitleChange): Promise<void> {
  // read first: an update sends every field, so it has to start from the latest
  const current = await getAnime(id);
  replaceShow(
    await updateAnime(id, {
      ...animeToInput(current),
      ...(change.status !== undefined && {
        status: change.status as AnimeStatus,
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
  return (await fetchAnime()).map(toVM);
}

function detailRoute(id: string): string {
  return `/anime/${id}`;
}
</script>

<template>
  <MediaLibraryView
    kind="anime"
    add-label="+ Add Anime"
    :items="items"
    :total="total"
    :status-counts="statusCounts"
    :score-ranks="scoreRanks"
    :loading="loading"
    :error="error"
    :detail-route="detailRoute"
    :search="search"
    :create-from-result="createFromResult"
    :owned="fetchOwnedAnime"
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
      <AnimeFormModal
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
