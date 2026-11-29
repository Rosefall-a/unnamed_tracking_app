<script setup lang="ts">
import { ref, onMounted, watch } from "vue";
import { fetchScanSettings, updateScanSettings } from "../../services/settings";
import type { DataProvider, ImageProvider } from "../../services/settings";
import ToggleButton from "./ToggleButton.vue";

const DATA_PROVIDER_LABELS: Record<DataProvider, string> = {
  Steam: "Steam",
  IGDB: "IGDB",
  GiantBomb: "Giant Bomb",
  GOG: "GOG",
  RetroAchievements: "RetroAchievements",
  HowLongToBeat: "HowLongToBeat (time to beat only)",
  Atlas: "Atlas (your own server)",
};
const IMAGE_PROVIDER_LABELS: Record<ImageProvider, string> = {
  SteamGridDB: "SteamGridDB",
  ScreenScraper: "ScreenScraper",
};

const loading = ref(true);
const saving = ref(false);
const error = ref<string | null>(null);
const saveSuccess = ref(false);

const providerOrder = ref<DataProvider[]>([
  "IGDB",
  "GiantBomb",
  "GOG",
  "Steam",
  "RetroAchievements",
  "HowLongToBeat",
  "Atlas",
]);
const imageProviderOrder = ref<ImageProvider[]>([
  "SteamGridDB",
  "ScreenScraper",
]);
const saveDeveloper = ref(true);
const savePublisher = ref(true);
const saveSeries = ref(true);
const saveTags = ref(true);
const saveFeatures = ref(true);
const saveDescription = ref(true);
const saveAgeRating = ref(true);
const saveReleaseDate = ref(true);
const saveTimeToBeat = ref(true);
const saveKeyArt = ref(true);
const saveBanner = ref(true);
const saveLogo = ref(true);
const saveIcon = ref(true);
const removeGoneAchievements = ref(true);
const providerLastUsed = ref<Record<string, number>>({});

function lastUsedLabel(provider: string): string {
  const at = providerLastUsed.value[provider];
  if (!at) return "never used";
  const seconds = Date.now() / 1000 - at;
  if (seconds < 60) return "used now";
  if (seconds < 3600) return `used ${Math.round(seconds / 60)}m ago`;
  if (seconds < 86400) return `used ${Math.round(seconds / 3600)}h ago`;
  return `used ${Math.round(seconds / 86400)}d ago`;
}

onMounted(async () => {
  try {
    const settings = await fetchScanSettings();
    providerOrder.value = settings.provider_order;
    imageProviderOrder.value = settings.image_provider_order;
    saveDeveloper.value = settings.save_developer;
    savePublisher.value = settings.save_publisher;
    saveSeries.value = settings.save_series;
    saveTags.value = settings.save_tags;
    saveFeatures.value = settings.save_features;
    saveDescription.value = settings.save_description;
    saveAgeRating.value = settings.save_age_rating;
    saveReleaseDate.value = settings.save_release_date;
    saveTimeToBeat.value = settings.save_time_to_beat;
    saveKeyArt.value = settings.save_key_art;
    saveBanner.value = settings.save_banner;
    saveLogo.value = settings.save_logo;
    saveIcon.value = settings.save_icon;
    removeGoneAchievements.value = settings.remove_gone_achievements;
    providerLastUsed.value = settings.provider_last_used;
  } catch (err) {
    error.value =
      err instanceof Error ? err.message : "Could not load scan settings";
  } finally {
    loading.value = false;
  }
});

// same as Profile/Appearance: without this, "Saved" keeps
// showing after a save even once the user starts changing something else,
// reading as if the new change was already saved
watch(
  [
    providerOrder,
    imageProviderOrder,
    saveDeveloper,
    savePublisher,
    saveSeries,
    saveTags,
    saveFeatures,
    saveDescription,
    saveAgeRating,
    saveReleaseDate,
    saveTimeToBeat,
    saveKeyArt,
    saveBanner,
    saveLogo,
    saveIcon,
    removeGoneAchievements,
  ],
  () => {
    saveSuccess.value = false;
  },
  { deep: true },
);

function reorder<T>(list: T[], index: number, direction: -1 | 1): T[] | null {
  const target = index + direction;
  if (target < 0 || target >= list.length) return null;
  const next = [...list];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

function moveDataProvider(index: number, direction: -1 | 1) {
  const next = reorder(providerOrder.value, index, direction);
  if (next) providerOrder.value = next;
}

function moveImageProvider(index: number, direction: -1 | 1) {
  const next = reorder(imageProviderOrder.value, index, direction);
  if (next) imageProviderOrder.value = next;
}

async function save() {
  saving.value = true;
  error.value = null;
  saveSuccess.value = false;
  try {
    await updateScanSettings({
      provider_order: providerOrder.value,
      image_provider_order: imageProviderOrder.value,
      save_developer: saveDeveloper.value,
      save_publisher: savePublisher.value,
      save_series: saveSeries.value,
      save_tags: saveTags.value,
      save_features: saveFeatures.value,
      save_description: saveDescription.value,
      save_age_rating: saveAgeRating.value,
      save_release_date: saveReleaseDate.value,
      save_time_to_beat: saveTimeToBeat.value,
      save_key_art: saveKeyArt.value,
      save_banner: saveBanner.value,
      save_logo: saveLogo.value,
      save_icon: saveIcon.value,
      remove_gone_achievements: removeGoneAchievements.value,
    });
    saveSuccess.value = true;
  } catch (err) {
    error.value =
      err instanceof Error ? err.message : "Could not save scan settings";
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <p v-if="loading" class="st-muted">Loading…</p>
  <template v-else>
    <section class="settings-section">
      <h2>Who answers first</h2>
      <p class="section-hint">
        The first provider with a match fills in the text. Use the arrows to
        change the order.
      </p>
      <div class="provider-order-row">
        <div class="field-block">
          <span class="field-label">Details</span>
          <p class="field-sublabel">
            The first provider with a match supplies the text fields.
          </p>
          <ol class="provider-list">
            <li
              v-for="(provider, index) in providerOrder"
              :key="provider"
              class="provider-item"
            >
              <span class="provider-item-label">
                {{ DATA_PROVIDER_LABELS[provider] }}
                <small class="provider-last-used">{{
                  lastUsedLabel(provider)
                }}</small>
              </span>
              <div class="provider-arrows">
                <button
                  type="button"
                  :disabled="index === 0"
                  @click="moveDataProvider(index, -1)"
                >
                  ↑
                </button>
                <button
                  type="button"
                  :disabled="index === providerOrder.length - 1"
                  @click="moveDataProvider(index, 1)"
                >
                  ↓
                </button>
              </div>
            </li>
          </ol>
        </div>
        <div class="field-block">
          <span class="field-label">Art</span>
          <p class="field-sublabel">
            Which provider's art wins when more than one has art.
          </p>
          <ol class="provider-list">
            <li
              v-for="(provider, index) in imageProviderOrder"
              :key="provider"
              class="provider-item"
            >
              <span class="provider-item-label">
                {{ IMAGE_PROVIDER_LABELS[provider] }}
                <small class="provider-last-used">{{
                  lastUsedLabel(provider)
                }}</small>
              </span>
              <div class="provider-arrows">
                <button
                  type="button"
                  :disabled="index === 0"
                  @click="moveImageProvider(index, -1)"
                >
                  ↑
                </button>
                <button
                  type="button"
                  :disabled="index === imageProviderOrder.length - 1"
                  @click="moveImageProvider(index, 1)"
                >
                  ↓
                </button>
              </div>
            </li>
          </ol>
        </div>
      </div>
    </section>
    <section class="settings-section">
      <h2>What a search or refresh may change</h2>
      <p class="section-hint">Turn one off and nothing will overwrite it.</p>
      <div class="field-block">
        <span class="field-label">Images</span>
        <p class="field-sublabel">
          Turn off a type to stop search and refresh from changing it.
        </p>
        <div class="refresh-options">
          <ToggleButton v-model="saveKeyArt" label="Key art">
            <strong>Key art</strong>: cover art, used as the game poster
          </ToggleButton>
          <ToggleButton v-model="saveBanner" label="Banner">
            <strong>Banner</strong>: wide hero image for detail pages
          </ToggleButton>
          <ToggleButton v-model="saveLogo" label="Logo">
            <strong>Logo</strong>: transparent title logo
          </ToggleButton>
          <ToggleButton v-model="saveIcon" label="Icon">
            <strong>Icon</strong>: small square icon
          </ToggleButton>
        </div>
      </div>
      <div class="field-block">
        <span class="field-label">Details</span>
        <p class="field-sublabel">
          Turn off a field to stop search and refresh from changing it.
        </p>
        <div class="refresh-options">
          <ToggleButton v-model="saveDeveloper" label="Developer">
            <strong>Developer</strong>: the studio that made the game
          </ToggleButton>
          <ToggleButton v-model="savePublisher" label="Publisher">
            <strong>Publisher</strong>: who released it
          </ToggleButton>
          <ToggleButton v-model="saveSeries" label="Series">
            <strong>Series</strong>: franchise name, e.g. "Halo"
          </ToggleButton>
          <ToggleButton v-model="saveTags" label="Tags">
            <strong>Tags</strong>: Steam genre tags (RPG, Strategy, etc.)
          </ToggleButton>
          <ToggleButton v-model="saveFeatures" label="Features">
            <strong>Features</strong>: Steam categories (Co-op, Controller
            support, etc.)
          </ToggleButton>
          <ToggleButton v-model="saveDescription" label="Description">
            <strong>Description</strong>: the "About This Game" text and
            screenshots
          </ToggleButton>
          <ToggleButton v-model="saveAgeRating" label="Age rating">
            <strong>Age rating</strong>: e.g. "17+"
          </ToggleButton>
          <ToggleButton v-model="saveReleaseDate" label="Release date">
            <strong>Release date</strong>
          </ToggleButton>
          <ToggleButton v-model="saveTimeToBeat" label="Time to beat">
            <strong>Time to beat</strong>: main story hours, from HowLongToBeat
          </ToggleButton>
        </div>
      </div>
    </section>
    <section class="settings-section">
      <h2>Achievements</h2>
      <div class="field-block">
        <p class="field-sublabel">
          A game that gets new achievements after you master it goes back to
          Played. The day you finished it stays on the calendar.
        </p>
        <div class="refresh-options">
          <ToggleButton
            v-model="removeGoneAchievements"
            label="Remove achievements a game no longer has"
          >
            <strong>Remove achievements a game no longer has</strong>: when the
            developer takes one out, it goes from the list on the next sync.
            Turn off to keep every one you have ever seen.
          </ToggleButton>
        </div>
      </div>
      <div v-if="error" class="form-error">{{ error }}</div>
      <div v-if="saveSuccess" class="form-success">Saved</div>
      <button
        type="button"
        class="primary-button"
        :disabled="saving"
        @click="save"
      >
        {{ saving ? "Saving…" : "Save" }}
      </button>
    </section>
  </template>
</template>

<style scoped>
.refresh-options {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  column-gap: 28px;
}
.settings-section h2 {
  margin: 0 0 8px;
  padding-left: 12px;
  border-left: 3px solid var(--ui-accent);
  font-size: 1rem;
  color: var(--ui-heading);
}
.section-hint {
  color: var(--ui-dim-3);
  font-size: 0.82rem;
  line-height: 1.6;
  margin: 0 0 16px;
}
.field-block {
  margin-bottom: 20px;
}
.provider-order-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 24px;
  margin-bottom: 20px;
}
.provider-order-row .field-block {
  margin-bottom: 0;
}
.field-label {
  display: block;
  font-size: 0.85rem;
  color: var(--ui-text-soft);
  margin-bottom: 4px;
}
.field-sublabel {
  color: var(--ui-faint-2);
  font-size: 0.76rem;
  line-height: 1.5;
  margin: 0 0 12px;
}
.provider-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.provider-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: var(--ui-bg-2);
  border: 1px solid var(--ui-border-strong);
  border-radius: 8px;
  padding: 10px 12px;
  color: var(--ui-heading);
  font-size: 0.85rem;
}
.provider-item-label {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.provider-last-used {
  color: var(--ui-faint-2);
  font-size: 0.7rem;
  font-weight: 400;
}
.provider-arrows {
  display: flex;
  gap: 4px;
}
.provider-arrows button {
  background: color-mix(in srgb, var(--ui-wash-base) 8%, transparent);
  border: none;
  border-radius: 6px;
  color: var(--ui-heading);
  width: 26px;
  height: 26px;
  cursor: pointer;
}
.provider-arrows button:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}
.refresh-options {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.form-error {
  color: var(--ui-error-text);
  font-size: 13px;
  background: color-mix(in srgb, var(--ui-danger) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--ui-danger) 30%, transparent);
  border-radius: 8px;
  padding: 8px 10px;
  margin-bottom: 14px;
}
.form-success {
  color: var(--ui-good-text);
  font-size: 13px;
  background: color-mix(in srgb, var(--ui-success) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--ui-success) 30%, transparent);
  border-radius: 8px;
  padding: 8px 10px;
  margin-bottom: 14px;
}
.primary-button {
  background: var(--ui-accent);
  color: #111;
  border: none;
  border-radius: 8px;
  padding: 11px 20px;
  font-weight: 600;
  cursor: pointer;
}
.primary-button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
