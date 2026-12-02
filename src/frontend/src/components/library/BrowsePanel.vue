<script setup lang="ts" generic="T extends BulkResult">
// Browse in Bulk add: a studio's, genre's or year's titles as a wall of posters,
// about 100 at a time, to tick and add together.
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  type ShallowRef,
} from "vue";
import PickField from "./PickField.vue";
import type { BulkKind, BulkResult, BulkRow } from "../../state/bulkAdd";
import type { OwnedMatch } from "../../utils/ownedTitles";
import { useTicks } from "../../utils/ticks";
import {
  browseOptions,
  browseReady,
  type BrowseFilters,
  type BrowseOption,
  type BrowsePage,
} from "../../services/browse";

const props = defineProps<{
  kind: BulkKind;
  browse: (filters: BrowseFilters, cursor: number) => Promise<BrowsePage<T>>;
  match: (result: T) => OwnedMatch | null;
  rowFor: (result: T) => BulkRow | null;
  details: (result: T) => Promise<[label: string, value: string][]>;
  // load by itself when a filter changes
  live: boolean;
  statusLabel: string;
  blocked: boolean;
}>();
const emit = defineEmits<{ add: [results: T[]]; edit: [id: string] }>();

// ---- filters ----
const SEASONS = [
  { id: "WINTER", name: "Winter" },
  { id: "SPRING", name: "Spring" },
  { id: "SUMMER", name: "Summer" },
  { id: "FALL", name: "Fall" },
];
const FORMATS = [
  { id: "TV", name: "TV" },
  { id: "MOVIE", name: "Movie" },
  { id: "OVA", name: "OVA" },
  { id: "ONA", name: "ONA" },
  { id: "SPECIAL", name: "Special" },
  { id: "TV_SHORT", name: "TV Short" },
];
const isMedia = props.kind !== "game";
const studio = ref<BrowseOption | null>(null);
const person = ref<BrowseOption | null>(null);
const series = ref<BrowseOption | null>(null);
const genre = ref("");
const year = ref("");
const season = ref("");
const format = ref("");
const developer = ref("");
const publisher = ref("");
const sort = ref<BrowseFilters["sort"]>("popular");
const genres = shallowRef<BrowseOption[]>([]);
const find = (field: "studio" | "person" | "series") => (query: string) =>
  browseOptions(props.kind, field, query);

const yearOk = computed(
  () => !year.value || /^(18|19|20)\d\d$/.test(year.value),
);
const filters = computed<BrowseFilters>(() => ({
  sort: sort.value,
  studio: studio.value?.id,
  person: person.value?.id,
  series: series.value?.id,
  genre: genre.value,
  year: yearOk.value ? year.value : "",
  season: season.value,
  format: format.value,
  developer: developer.value.trim(),
  publisher: publisher.value.trim(),
}));
const anyFilter = computed(() =>
  Object.entries(filters.value).some(([k, v]) => k !== "sort" && v),
);
function resetFilters() {
  studio.value = person.value = series.value = null;
  genre.value = year.value = season.value = format.value = "";
  developer.value = publisher.value = "";
}

// ---- the titles ----
const ready = ref<boolean | null>(null);
const titles = shallowRef<T[]>([]);
const next = ref<number | null>(null);
const total = ref<number | null>(null);
const loading = ref(false);
const loadedOnce = ref(false);
const error = ref("");
// what is on screen was asked for with these filters
const shownFilters = ref("");
const stale = computed(
  () => shownFilters.value !== JSON.stringify(filters.value),
);
const hideOwned = ref(false);
let request = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

async function load(more = false) {
  if (timer) clearTimeout(timer);
  if (!yearOk.value) return;
  const mine = ++request;
  loading.value = true;
  error.value = "";
  const asked = JSON.stringify(filters.value);
  try {
    const page = await props.browse(
      filters.value,
      more ? (next.value ?? 0) : 0,
    );
    if (mine !== request) return;
    const before = more ? titles.value : [];
    const seen = new Set(before.map((t) => t.key));
    titles.value = [
      ...before,
      ...page.results.filter((t) => !seen.has(t.key) && seen.add(t.key)),
    ];
    next.value = page.next;
    total.value = page.total;
    shownFilters.value = asked;
    if (!more) {
      ticks.clear();
      openDetails.value = null;
    }
  } catch (e) {
    if (mine === request)
      error.value = e instanceof Error ? e.message : "The list did not load.";
  } finally {
    if (mine === request) {
      loading.value = false;
      loadedOnce.value = true;
    }
  }
}
watch(filters, () => {
  if (timer) clearTimeout(timer);
  if (props.live && ready.value) timer = setTimeout(() => void load(), 450);
});
async function start() {
  error.value = "";
  try {
    ready.value = await browseReady(props.kind);
    if (!ready.value) return;
    void load();
    genres.value = await browseOptions(props.kind, "genre");
  } catch (e) {
    error.value = e instanceof Error ? e.message : "Browse could not start.";
  }
}
onMounted(start);
onBeforeUnmount(() => {
  request++;
  if (timer) clearTimeout(timer);
});

interface Shown {
  result: T;
  match: OwnedMatch | null;
  row: BulkRow | null;
  free: boolean;
}
const all = computed<Shown[]>(() =>
  titles.value.map((result) => {
    const match = props.match(result);
    const row = props.rowFor(result);
    return {
      result,
      match,
      row,
      free: !match?.sure && (!row || row.state === "failed"),
    };
  }),
);
const shown = computed(() =>
  hideOwned.value
    ? all.value.filter((s) => !s.match?.sure && s.row?.state !== "have")
    : all.value,
);
const ownedCount = computed(
  () => all.value.filter((s) => s.match?.sure).length,
);

// ---- ticking ----
const ticks = useTicks(
  computed(() => shown.value.filter((s) => s.free).map((s) => s.result.key)),
);
function onPoster(s: Shown, e: MouseEvent) {
  if (s.match?.sure) emit("edit", s.match.item.id);
  else if (s.free) ticks.toggle(s.result.key, e.shiftKey);
}
function addTicked() {
  const keys = new Set(ticks.ticked.value);
  emit(
    "add",
    shown.value.filter((s) => keys.has(s.result.key)).map((s) => s.result),
  );
  ticks.clear();
}
function state(s: Shown): string {
  if (s.row?.state === "waiting" || s.row?.state === "saving") return "Adding…";
  if (s.match?.sure) {
    const { status, score } = s.match.item;
    return `✓ ${status}${score === null ? "" : ` ★ ${score}`}`;
  }
  if (s.row?.state === "have") return "You have it";
  if (s.row?.state === "failed") return "Not added";
  return s.match ? "Might have it" : "";
}

// ---- details of one title ----
const openDetails = shallowRef(null) as ShallowRef<T | null>;
const facts = ref<[string, string][]>([]);
const factsNote = ref("");
function closeDetails() {
  openDetails.value = null;
}
async function showDetails(result: T) {
  if (openDetails.value?.key === result.key) {
    openDetails.value = null;
    return;
  }
  openDetails.value = result;
  facts.value = [];
  factsNote.value = "Loading details…";
  try {
    const found = await props.details(result);
    if (openDetails.value?.key !== result.key) return;
    facts.value = found;
    factsNote.value = found.length ? "" : "No more details found.";
  } catch {
    if (openDetails.value?.key === result.key)
      factsNote.value = "The details could not be loaded.";
  }
}

// a smaller copy of the poster where the provider has one
function small(url: string): string {
  return url
    .replace("/t/p/w500/", "/t/p/w185/")
    .replace("/cover/large/", "/cover/medium/");
}
function onPosterError(e: Event, r: T) {
  const img = e.target as HTMLImageElement;
  const tries = [r.poster, ...(r.fallbackPosters ?? [])].filter(
    (u): u is string => !!u,
  );
  const at = Number(img.dataset.at ?? -1) + 1;
  if (at < tries.length) {
    img.dataset.at = String(at);
    img.src = tries[at];
  } else img.hidden = true;
}
</script>

<template>
  <div class="br">
    <div v-if="ready === false" class="br-setup">
      <p>
        <b
          >Browsing {{ kind === "tv" ? "TV shows" : "movies" }} needs a TMDB
          key.</b
        >
        It is free: make one in your TMDB account settings, then paste it into
        Server settings here.
      </p>
      <router-link to="/settings?section=server&tab=access"
        >Open Server settings</router-link
      >
    </div>
    <template v-else>
      <form class="br-filters" @submit.prevent="load()">
        <PickField
          v-if="isMedia"
          v-model="studio"
          label="Studio"
          :placeholder="kind === 'anime' ? 'Kyoto Animation' : 'Pixar'"
          :find="find('studio')"
        />
        <PickField
          v-if="kind === 'movie'"
          v-model="person"
          label="Director or actor"
          placeholder="Christopher Nolan"
          :find="find('person')"
        />
        <PickField
          v-if="kind === 'movie'"
          v-model="series"
          label="Series"
          placeholder="Toy Story"
          :find="find('series')"
        />
        <label v-if="!isMedia">
          <span>Developer</span>
          <input v-model="developer" placeholder="Valve" />
        </label>
        <label v-if="!isMedia">
          <span>Publisher</span>
          <input v-model="publisher" placeholder="Devolver Digital" />
        </label>
        <label>
          <span>Genre</span>
          <select v-model="genre">
            <option value="">Any</option>
            <option v-for="g in genres" :key="g.id" :value="g.id">
              {{ g.name }}
            </option>
          </select>
        </label>
        <label v-if="isMedia">
          <span>Year</span>
          <input
            v-model.trim="year"
            class="short"
            inputmode="numeric"
            maxlength="4"
            placeholder="Any"
            :aria-invalid="!yearOk"
          />
        </label>
        <label v-if="kind === 'anime'">
          <span>Season</span>
          <select v-model="season">
            <option value="">Any</option>
            <option v-for="s in SEASONS" :key="s.id" :value="s.id">
              {{ s.name }}
            </option>
          </select>
        </label>
        <label v-if="kind === 'anime'">
          <span>Type</span>
          <select v-model="format">
            <option value="">Any</option>
            <option v-for="f in FORMATS" :key="f.id" :value="f.id">
              {{ f.name }}
            </option>
          </select>
        </label>
        <label>
          <span>Sort</span>
          <select v-model="sort" :disabled="!!series">
            <option value="popular">Most popular</option>
            <option value="rated">Highest rated</option>
            <option value="newest">Newest</option>
          </select>
        </label>
        <button
          v-if="!live || stale"
          type="submit"
          class="br-go"
          :disabled="loading || !yearOk"
        >
          Show titles
        </button>
        <button
          v-if="anyFilter"
          type="button"
          class="br-link"
          @click="resetFilters"
        >
          Clear filters
        </button>
      </form>

      <div class="br-bar">
        <label class="br-check">
          <input
            type="checkbox"
            :checked="ticks.allTicked.value"
            :disabled="!shown.some((s) => s.free)"
            @change="ticks.toggleAll"
          />
          Select all
        </label>
        <label class="br-check">
          <input v-model="hideOwned" type="checkbox" />
          Hide what I have<template v-if="ownedCount">
            ({{ ownedCount }})</template
          >
        </label>
        <span class="br-count" aria-live="polite">
          <template v-if="loading">Loading…</template>
          <template v-else-if="titles.length"
            >{{ titles.length
            }}<template v-if="total !== null && total > titles.length">
              of {{ total.toLocaleString() }}</template
            >
            titles</template
          >
        </span>
        <button
          type="button"
          class="br-go"
          :disabled="!ticks.ticked.value.length || blocked"
          @click="addTicked"
        >
          {{
            ticks.ticked.value.length
              ? `Add ${ticks.ticked.value.length} as ${statusLabel}`
              : "Tick titles to add"
          }}
        </button>
      </div>

      <p v-if="error" class="br-err">
        {{ error }}
        <button
          type="button"
          class="br-link"
          @click="
            ready ? load(titles.length > 0 && !stale && next !== null) : start()
          "
        >
          Try again
        </button>
      </p>

      <div v-if="openDetails" class="br-details">
        <button
          type="button"
          class="br-x"
          aria-label="Close details"
          @click="closeDetails"
        >
          ✕
        </button>
        <b
          >{{ openDetails.title }} ({{
            openDetails.releaseYear ?? "no year"
          }})</b
        >
        <p v-if="openDetails.description">{{ openDetails.description }}</p>
        <p v-if="factsNote">{{ factsNote }}</p>
        <dl v-else>
          <template v-for="[label, value] in facts" :key="label">
            <dt>{{ label }}</dt>
            <dd>{{ value }}</dd>
          </template>
        </dl>
      </div>

      <div class="br-scroll" :class="{ dim: loading && !titles.length }">
        <p
          v-if="loadedOnce && !loading && !error && !shown.length"
          class="br-none"
        >
          {{
            titles.length
              ? "You have all of these."
              : "Nothing fits these filters."
          }}
        </p>
        <ul class="br-grid">
          <li
            v-for="s in shown"
            :key="s.result.key"
            :class="{
              on: s.free && ticks.has(s.result.key),
              have: s.match?.sure,
            }"
          >
            <button
              type="button"
              class="br-poster"
              :aria-pressed="s.free ? ticks.has(s.result.key) : undefined"
              :aria-label="
                s.match?.sure
                  ? `Edit ${s.result.title}, already in your library`
                  : s.result.title
              "
              :disabled="!s.free && !s.match?.sure"
              @click="onPoster(s, $event)"
            >
              <span class="br-letter">{{ s.result.title.charAt(0) }}</span>
              <img
                v-if="s.result.poster"
                :src="small(s.result.poster)"
                alt=""
                loading="lazy"
                decoding="async"
                @error="onPosterError($event, s.result)"
              />
              <span v-if="s.free" class="br-tick" aria-hidden="true">✓</span>
              <span
                v-if="state(s)"
                class="br-state"
                :class="{ good: s.match?.sure }"
                >{{ state(s) }}</span
              >
            </button>
            <div class="br-name">
              <b :title="s.result.title">{{ s.result.title }}</b>
              <small>
                {{ s.result.releaseYear ?? "No year" }}
                <button
                  type="button"
                  :aria-label="`More about ${s.result.title}`"
                  @click="showDetails(s.result)"
                >
                  Info
                </button>
              </small>
            </div>
          </li>
        </ul>
        <div v-if="next !== null && titles.length && !stale" class="br-more">
          <button
            type="button"
            class="br-btn"
            :disabled="loading"
            @click="load(true)"
          >
            {{ loading ? "Loading…" : "Load 100 more" }}
          </button>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.br {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
.br-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 8px 10px;
  margin-bottom: 10px;
}
.br-filters > :deep(label) {
  display: flex;
  flex: 1 1 130px;
  flex-direction: column;
  gap: 4px;
  max-width: 220px;
  min-width: 0;
  color: var(--ui-dim);
  font-size: 0.72rem;
  font-weight: 600;
}
.br-filters select,
.br-filters :deep(input) {
  width: 100%;
  height: 36px;
  min-width: 0;
  padding: 0 10px;
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  background: var(--ui-surface-2);
  color: var(--ui-text);
  font: inherit;
  font-size: 0.84rem;
  font-weight: 500;
}
.br-filters select:focus,
.br-filters :deep(input:focus) {
  outline: none;
  border-color: var(--ui-accent-line);
}
.br-filters input[aria-invalid="true"] {
  border-color: var(--ui-danger);
}
.br-check input {
  width: 16px;
  height: 16px;
  accent-color: var(--ui-accent);
}
.br-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  margin-bottom: 10px;
  color: var(--ui-dim);
  font-size: 0.8rem;
}
.br-check {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
}
.br-count {
  flex: 1;
}
.br-go,
.br-btn {
  flex: none;
  height: 36px;
  padding: 0 14px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: var(--ui-accent);
  color: var(--ui-on-accent);
  font: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
}
.br-btn {
  border-color: var(--ui-border-strong);
  background: transparent;
  color: var(--ui-text-soft);
}
.br-go:disabled,
.br-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.br-link {
  height: 36px;
  padding: 0;
  border: none;
  background: none;
  color: var(--ui-accent);
  font: inherit;
  font-size: 0.8rem;
  cursor: pointer;
}
.br-err {
  margin: 0 0 8px;
  color: var(--ui-error);
  font-size: 0.8rem;
}
.br-setup {
  padding: 40px 20px;
  color: var(--ui-dim);
  font-size: 0.9rem;
  line-height: 1.6;
  text-align: center;
}
.br-setup b {
  display: block;
  color: var(--ui-heading);
}
.br-setup a {
  color: var(--ui-accent);
}
.br-details {
  position: relative;
  flex: none;
  max-height: 190px;
  margin-bottom: 10px;
  padding: 10px 40px 10px 12px;
  overflow-y: auto;
  border: 1px solid var(--ui-border);
  border-radius: 10px;
  background: var(--ui-surface-2);
  color: var(--ui-text-soft);
  font-size: 0.8rem;
  line-height: 1.5;
}
.br-details b {
  color: var(--ui-heading);
}
.br-details p {
  margin: 4px 0;
}
.br-details dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 2px 12px;
  margin: 4px 0 0;
}
.br-details dt {
  color: var(--ui-dim-2);
}
.br-details dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.br-x {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 32px;
  height: 32px;
  border: none;
  background: none;
  color: var(--ui-dim);
  cursor: pointer;
}
.br-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.br-scroll.dim {
  opacity: 0.5;
}
.br-none {
  margin: 0;
  padding: 30px 8px;
  color: var(--ui-dim-2);
  font-size: 0.86rem;
  text-align: center;
}
.br-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
  gap: 12px;
  margin: 0;
  padding: 3px;
  list-style: none;
}
.br-grid li {
  min-width: 0;
  content-visibility: auto;
  contain-intrinsic-size: auto 210px;
}
.br-poster {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 2 / 3;
  padding: 0;
  overflow: hidden;
  border: 2px solid transparent;
  border-radius: 8px;
  background: var(--ui-surface-2);
  cursor: pointer;
}
.br-poster:disabled {
  cursor: default;
}
.br-poster img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.br-letter {
  color: var(--ui-faint);
  font-size: 1.8rem;
  font-weight: 800;
}
.br-grid li.on .br-poster {
  border-color: var(--ui-accent);
}
.br-grid li.have img {
  filter: brightness(0.45);
}
.br-tick {
  position: absolute;
  top: 6px;
  right: 6px;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border: 1.5px solid #fff;
  border-radius: 6px;
  background: rgba(10, 10, 10, 0.65);
  color: transparent;
  font-size: 0.8rem;
  font-weight: 800;
}
.br-grid li.on .br-tick {
  border-color: var(--ui-accent);
  background: var(--ui-accent);
  color: var(--ui-on-accent);
}
.br-state {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  padding: 4px 6px;
  background: rgba(10, 10, 10, 0.82);
  color: #fff;
  font-size: 0.7rem;
  font-weight: 700;
}
.br-state.good {
  color: var(--ui-good-text);
}
.br-name b {
  display: -webkit-box;
  margin-top: 5px;
  overflow: hidden;
  color: var(--ui-text);
  font-size: 0.78rem;
  line-height: 1.3;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.br-name small {
  display: flex;
  justify-content: space-between;
  color: var(--ui-dim);
  font-size: 0.72rem;
}
.br-name small button {
  padding: 2px 4px;
  border: none;
  background: none;
  color: var(--ui-accent);
  font: inherit;
  cursor: pointer;
}
.br-more {
  padding: 16px 0;
  text-align: center;
}
@media (max-width: 760px) {
  .br-filters > :deep(label) {
    flex-basis: 42%;
    max-width: none;
  }
  .br-scroll {
    overflow: visible;
  }
  .br-grid {
    grid-template-columns: repeat(auto-fill, minmax(92px, 1fr));
    gap: 10px;
  }
  .br-bar {
    position: sticky;
    top: 0;
    z-index: 2;
    padding: 8px 0;
    background: var(--ui-popover);
  }
  .br-name small button {
    padding: 6px;
  }
}
</style>
