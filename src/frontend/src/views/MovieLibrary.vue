<script setup lang="ts">
import { mediaPriority } from "../utils/priority";
import { ref, computed, onMounted } from "vue";
import { useKeptAlive } from "../utils/useKeptAlive";
import { useChangesWhileAway } from "../utils/changesWhileAway";
import { readSavedSort } from "../utils/librarySort";
import { fetchLoadedExtent, STALE_AFTER_MS } from "../utils/libraryPaging";
import type { LibraryFilters } from "../utils/libraryFilters";
import {
  fetchMoviesPage,
  updateMovie,
  deleteMovie,
  movieToInput,
  searchMovieMetadata,
  mapMovieResult,
  createMovie,
  movieChanges,
  fetchOwnedMovies,
  getMovie,
} from "../services/movies";
import type {
  BackendMovieMetadataResult,
  MovieMetadataResult,
} from "../services/movies";
import type { Movie, MovieStatus } from "../types/movie";
import { localMediaImage } from "../utils/mediaImages";
import { pickResult, titleWithYear } from "../utils/mediaLookup";
import { formatDuration, progressPercent } from "../utils/watchProgress";
import {
  browseDetails,
  browseTitles,
  type BrowseFilters,
} from "../services/browse";
import MediaLibraryView from "../components/library/MediaLibraryView.vue";
import MovieFormModal from "../components/MovieFormModal.vue";
import type {
  LibraryCardVM,
  SearchResultVM,
  QuickAddForm,
  CreatedTitle,
  EditForm,
} from "../components/library/MediaLibraryView.vue";

const movies = ref<Movie[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);

const COMPLETED_STATUSES: MovieStatus[] = ["watched", "favorite", "rewatch"];

function formatRuntime(minutes: number | null): string {
  return minutes ? formatDuration(minutes) : "–";
}

// a watched movie shows its whole length, one left off part way shows where,
// otherwise just its length
// Finished: just the length. Not finished: minutes watched out of the length.
function movieProgressLabel(m: Movie, seen: boolean): string {
  if (seen) return formatRuntime(m.runtimeMinutes);
  return `${m.progressMinutes ? formatDuration(m.progressMinutes) : 0}/${formatRuntime(m.runtimeMinutes)}`;
}

function toVM(m: Movie): LibraryCardVM {
  const seen = COMPLETED_STATUSES.includes(m.status);
  return {
    id: m.id,
    title: m.title,
    poster: localMediaImage("movie", m.id, "poster", m.posterUrl),
    status: m.status,
    favorite: m.favorite,
    score: m.ratingOverall,
    personalRank: m.personalRank,
    note: m.note,
    genres: m.genres,
    isEpisodic: false,
    watched: seen ? 1 : 0,
    total: 1,
    progressPercent: seen
      ? 100
      : progressPercent(m.progressMinutes, m.runtimeMinutes),
    progressLabel: movieProgressLabel(m, seen),
    canAdvance: false,
    releaseYear: m.releaseDate ? m.releaseDate.slice(0, 4) : null,
    addedAt: Date.parse(m.createdAt) || null,
    startDate: m.startDate,
    endDate: m.endDate,
    priority: mediaPriority(m.status, m.priority),
  };
}

const items = computed(() => movies.value.map(toVM));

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
  sort: readSavedSort("movie"),
});
async function load(
  filters: LibraryFilters & { statusBucket: string } = currentFilters.value,
) {
  currentFilters.value = filters;
  currentSearch.value = filters.search;
  const request = ++loadRequest;
  if (!movies.value.length) loading.value = true;
  try {
    const page = await fetchMoviesPage(0, pageSize, filters);
    if (request !== loadRequest) return;
    movies.value = page.items;
    total.value = page.total;
    statusCounts.value = page.statusCounts;
    scoreRanks.value = page.scoreRanks;
    loadedAt = Date.now();
  } catch (e) {
    error.value = e instanceof Error ? e.message : "Could not load movies.";
  } finally {
    loading.value = false;
  }
}
async function loadMore() {
  if (loading.value || movies.value.length >= total.value) return;
  loading.value = true;
  // a page asked for under an older search or filter must not land in the new list
  const request = loadRequest;
  try {
    const page = await fetchMoviesPage(
      movies.value.length,
      pageSize,
      currentFilters.value,
    );
    if (request !== loadRequest) return;
    movies.value.push(...page.items);
  } catch (e) {
    error.value =
      e instanceof Error ? e.message : "Could not load more movies.";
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
      const page = await fetchMoviesPage(0, 1, currentFilters.value);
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
      fetchMoviesPage,
      currentFilters.value,
      movies.value.length,
    );
    if (request !== loadRequest) return;
    movies.value = page.items;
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
const catchUp = useChangesWhileAway(movieChanges, movies, {
  refreshMeta,
  reload: () => void reload(),
});
useKeptAlive(() => {
  if (Date.now() - loadedAt >= STALE_AFTER_MS) void reload();
  else catchUp();
});

function findMovie(id: string): Movie {
  const movie = movies.value.find((m) => m.id === id);
  if (!movie) throw new Error(`Movie ${id} not in the loaded list`);
  return movie;
}
function replaceMovie(updated: Movie) {
  refreshMeta();
  const idx = movies.value.findIndex((m) => m.id === updated.id);
  if (idx !== -1) movies.value[idx] = updated;
}

async function onToggleFavorite(id: string) {
  const movie = findMovie(id);
  const next = !movie.favorite;
  movie.favorite = next;
  try {
    replaceMovie(
      await updateMovie(id, { ...movieToInput(movie), favorite: next }),
    );
  } catch {
    movie.favorite = !next;
  }
}

async function onSaveNote(id: string, note: string | null) {
  const movie = findMovie(id);
  replaceMovie(await updateMovie(id, { ...movieToInput(movie), note }));
}

async function onSaveEdit(id: string, form: EditForm) {
  const movie = findMovie(id);
  replaceMovie(
    await updateMovie(id, {
      ...movieToInput(movie),
      status: form.status as MovieStatus,
      ratingOverall: form.score,
      ...(form.startDate !== undefined && { startDate: form.startDate }),
      ...(form.endDate !== undefined && { endDate: form.endDate }),
    }),
  );
}

async function onBulkSetStatus(ids: string[], status: string) {
  for (const id of ids) {
    const movie = findMovie(id);
    replaceMovie(
      await updateMovie(id, {
        ...movieToInput(movie),
        status: status as MovieStatus,
      }),
    );
  }
}
async function onBulkFavorite(ids: string[]) {
  for (const id of ids) {
    const movie = findMovie(id);
    replaceMovie(
      await updateMovie(id, { ...movieToInput(movie), favorite: true }),
    );
  }
}
async function onBulkDelete(ids: string[]) {
  for (const id of ids) {
    await deleteMovie(id);
  }
  movies.value = movies.value.filter((m) => !ids.includes(m.id));
  refreshMeta();
}

// the quick search's own copy of each result, for when the fuller search
// cannot find that exact title again
const quickResults = new Map<string, MovieMetadataResult>();

function toResult(r: MovieMetadataResult): SearchResultVM {
  return {
    title: r.title,
    poster: r.posterUrl,
    description: r.description,
    episodeTotal: null,
    releaseYear: r.year,
    providerId: r.providerId,
  };
}

async function browse(filters: BrowseFilters, cursor: number) {
  const page = await browseTitles<BackendMovieMetadataResult>(
    "movie",
    filters,
    cursor,
  );
  const found = page.results.map(mapMovieResult);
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
): Promise<MovieMetadataResult | undefined> {
  if (result.tmdbId)
    return mapMovieResult(
      await browseDetails<BackendMovieMetadataResult>("movie", result.tmdbId),
    );
  const { results } = await searchMovieMetadata(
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
  const { results, providerErrors } = await searchMovieMetadata(query, 8, true);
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
  let full: MovieMetadataResult | undefined;
  try {
    full = await fullResult(result);
  } catch (e) {
    // a browsed title already came with the basics, so it is saved with those
    if (!result.tmdbId) throw e;
  }
  const match = full ?? quickResults.get(result.providerId ?? "");
  const created = await createMovie({
    title: result.title,
    description: match?.description ?? null,
    releaseDate: match?.releaseDate ?? null,
    runtimeMinutes: match?.runtimeMinutes ?? null,
    director: match?.director ?? null,
    writer: match?.writer ?? null,
    studios: match?.studios ?? [],
    countries: match?.countries ?? [],
    genres: match?.genres ?? [],
    posterUrl: result.poster,
    backdropUrl: match?.backdropUrl ?? null,
    tmdbScore: match?.tmdbScore ?? null,
    status: form.status as MovieStatus,
    ratingOverall: form.score,
    startDate: form.startDate,
    endDate: form.endDate,
  });
  movies.value.push(created);
  refreshMeta();
  return {
    id: created.id,
    note: full ? null : "Check details: only the basics were found.",
  };
}

// what tells two titles with one name apart
async function resultDetails(
  result: SearchResultVM,
): Promise<[string, string][]> {
  const r = await fullResult(result);
  if (!r) return [];
  return (
    [
      ["Released", r.releaseDate],
      ["Director", r.director],
      ["Writer", r.writer],
      ["Length", r.runtimeMinutes ? `${r.runtimeMinutes} min` : null],
      ["Genres", r.genres.join(", ")],
      ["Studios", r.studios.join(", ")],
      ["Countries", r.countries.join(", ")],
      ["Found on", r.provider],
    ] as [string, string | null][]
  ).filter((d): d is [string, string] => !!d[1]);
}

async function updateTitle(
  id: string,
  change: { status?: string; score?: number | null },
): Promise<void> {
  // read first: an update sends every field, so it has to start from the latest
  const current = await getMovie(id);
  replaceMovie(
    await updateMovie(id, {
      ...movieToInput(current),
      ...(change.status !== undefined && {
        status: change.status as MovieStatus,
      }),
      ...(change.score !== undefined && { ratingOverall: change.score }),
    }),
  );
}

function detailRoute(id: string): string {
  return `/movies/${id}`;
}
</script>

<template>
  <MediaLibraryView
    kind="movie"
    add-label="+ Add Movie"
    :items="items"
    :total="total"
    :status-counts="statusCounts"
    :score-ranks="scoreRanks"
    :loading="loading"
    :error="error"
    :detail-route="detailRoute"
    :search="search"
    :create-from-result="createFromResult"
    :owned="fetchOwnedMovies"
    :browse="browse"
    :result-details="resultDetails"
    :update-title="updateTitle"
    :remove-title="(id) => onBulkDelete([id])"
    @filters-change="load"
    @load-more="loadMore"
    @toggle-favorite="onToggleFavorite"
    @save-note="onSaveNote"
    @save-edit="onSaveEdit"
    @bulk-set-status="onBulkSetStatus"
    @bulk-favorite="onBulkFavorite"
    @bulk-delete="onBulkDelete"
  >
    <template #full-edit="{ id, close }">
      <MovieFormModal
        :movie="findMovie(id)"
        @saved="
          (saved) => {
            replaceMovie(saved);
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
