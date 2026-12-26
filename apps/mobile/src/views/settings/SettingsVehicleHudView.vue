<script setup lang="ts">
import { onMounted, ref } from "vue";

import SettingsLeaveDialog from "../../components/settings/SettingsLeaveDialog.vue";
import SettingsPage from "../../components/settings/SettingsPage.vue";
import SettingsSaveBar from "../../components/settings/SettingsSaveBar.vue";
import { useSettingsDraft } from "../../components/settings/useSettingsDraft";
import { hudSettings, saveHudSettings } from "../../composables/useHudSettings";
import { hasVehicleHudBridge, listOfflineVoices, speakOffline, type HudVoice } from "../../services/vehicleHud";
import { HUD_DEMO_AVAILABLE } from "../../utils/hudDemoGate";
import { HUD_COLORS, HUD_LIMITS, normalizeHudSettings, type HudSettings } from "../../utils/hudSettings";

/** Activation is immediate, like the other plugins; it is not part of the draft. */
type HudDraft = Omit<HudSettings, "enabled">;

function read(): HudDraft {
  const { enabled: _enabled, ...draft } = hudSettings.value;
  return draft;
}

const form = useSettingsDraft<HudDraft>({
  read,
  fingerprint: (draft) => JSON.stringify(draft),
  // An emptied or out-of-range number would silently become something else on save.
  validate: (draft) => {
    const accepted = normalizeHudSettings(draft);
    return Object.keys(HUD_LIMITS).some((key) => accepted[key as keyof HudDraft] !== draft[key as keyof HudDraft])
      ? "Enter a number within the range shown."
      : undefined;
  },
  commit: async (draft) => {
    saveHudSettings(draft);
    return "Saved.";
  },
});
const { draft } = form;

const voices = ref<HudVoice[]>([]);
const voiceStatus = ref("");

onMounted(async () => {
  if (!hasVehicleHudBridge) {
    voiceStatus.value = "Speech works in the Android app only.";
    return;
  }
  try {
    voices.value = await listOfflineVoices();
    if (voices.value.length === 0) {
      voiceStatus.value = "No offline voice is installed. Add one in Android settings, under Text-to-speech.";
    }
  } catch (error: unknown) {
    voiceStatus.value = error instanceof Error ? error.message : String(error);
  }
});

async function testVoice(): Promise<void> {
  voiceStatus.value = "";
  const result = await speakOffline("Vehicle HUD speech test.", draft.speechRate, draft.speechVoice)
    .catch(() => "unavailable" as const);
  if (result === "busy") {
    voiceStatus.value = "Another app or a call is using the audio.";
  } else if (result === "unavailable") {
    voiceStatus.value = "This phone has no offline voice for the chosen language.";
  }
}
</script>

<template>
  <SettingsPage
    title="Vehicle HUD"
    description="REM markers, events and chat on the windshield. Set it up before you drive."
    :back="{ name: 'settings-plugins' }"
    back-label="Back to plugins"
  >
    <section class="panel settings-card">
      <dl class="status-rows">
        <div class="status-row">
          <dt>Status</dt>
          <dd><span class="status-pill">{{ hudSettings.enabled ? "Active" : "Inactive" }}</span></dd>
        </div>
      </dl>
      <p class="section-note">
        While active, Vehicle HUD appears under More. It is a display aid, not a certified driving instrument.
      </p>
      <div class="actions">
        <template v-if="hudSettings.enabled">
          <RouterLink v-slot="{ navigate }" to="/hud" custom>
            <button type="button" @click="navigate">Open HUD</button>
          </RouterLink>
          <button type="button" @click="saveHudSettings({ enabled: false })">Deactivate</button>
        </template>
        <button v-else type="button" @click="saveHudSettings({ enabled: true })">Activate</button>
        <RouterLink v-if="HUD_DEMO_AVAILABLE" v-slot="{ navigate }" to="/hud?demo=1" custom>
          <button type="button" @click="navigate">Demonstration</button>
        </RouterLink>
      </div>
    </section>

    <section class="panel settings-card">
      <div class="config-section-header"><h3>Display</h3></div>
      <label class="checkbox">
        <input v-model="draft.mirrored" type="checkbox" />
        Mirror for the windshield
      </label>
      <label class="checkbox">
        <input v-model="draft.daylightBoost" type="checkbox" />
        Maximum visibility in daylight
      </label>
      <p class="section-note">
        In daylight the HUD turns white and bold at full brightness. For the extra brightness many phones
        keep for direct sun, turn on Adaptive brightness in Android settings.
      </p>
      <div class="settings-fields">
        <label>
          Colour
          <select v-model="draft.color">
            <option v-for="color in HUD_COLORS" :key="color.value" :value="color.value">{{ color.label }}</option>
          </select>
        </label>
        <label>
          Brightness (10–100%)
          <input v-model.number="draft.brightness" type="number" min="10" max="100" step="10" />
        </label>
        <label>
          Speed
          <select v-model="draft.speedUnits">
            <option value="kmh">km/h</option>
            <option value="mph">mph</option>
          </select>
        </label>
      </div>
    </section>

    <section class="panel settings-card">
      <div class="config-section-header"><h3>Markers ahead</h3></div>
      <div class="settings-fields">
        <label>
          Field of view (30–180°)
          <input v-model.number="draft.fieldOfView" type="number" min="30" max="180" step="10" />
        </label>
        <label>
          Maximum distance (1–100 km)
          <input v-model.number="draft.maxDistanceKm" type="number" min="1" max="100" />
        </label>
        <label>
          Markers at once (1–10)
          <input v-model.number="draft.maxMarkers" type="number" min="1" max="10" />
        </label>
      </div>
    </section>

    <section class="panel settings-card">
      <div class="config-section-header"><h3>Cards</h3></div>
      <label class="checkbox"><input v-model="draft.showEventCard" type="checkbox" /> Show the latest event</label>
      <label class="checkbox"><input v-model="draft.showChatCard" type="checkbox" /> Show the latest chat message</label>
      <label class="checkbox"><input v-model="draft.hideMessageContent" type="checkbox" /> Hide message text, on screen and in speech</label>
      <div class="settings-fields">
        <label>
          Fade after (0–600 seconds, 0 = never)
          <input v-model.number="draft.cardSeconds" type="number" min="0" max="600" step="10" />
        </label>
        <label>
          Message preview (20–200 characters)
          <input v-model.number="draft.chatPreviewLength" type="number" min="20" max="200" step="10" />
        </label>
      </div>
    </section>

    <section class="panel settings-card">
      <div class="config-section-header">
        <h3>Speech</h3>
        <p>Uses voices installed on this phone. Nothing is sent to a speech service.</p>
      </div>
      <label class="checkbox"><input v-model="draft.speakChat" type="checkbox" /> Chat messages</label>
      <label class="checkbox"><input v-model="draft.speakEvents" type="checkbox" /> Events</label>
      <label class="checkbox"><input v-model="draft.speakCritical" type="checkbox" /> Critical events (Mayday)</label>
      <label class="checkbox"><input v-model="draft.speakMarkers" type="checkbox" /> Approaching markers</label>
      <div class="settings-fields">
        <label>
          Announce markers at (100–5000 m)
          <input v-model.number="draft.markerAnnounceM" type="number" min="100" max="5000" step="100" />
        </label>
        <label>
          Speech rate (0.5–2)
          <input v-model.number="draft.speechRate" type="number" min="0.5" max="2" step="0.1" />
        </label>
        <label>
          Voice
          <select v-model="draft.speechVoice">
            <option value="">Phone language</option>
            <option v-for="voice in voices" :key="voice.name" :value="voice.name">
              {{ voice.language }} · {{ voice.name }}
            </option>
          </select>
        </label>
      </div>
      <div v-if="hasVehicleHudBridge" class="actions">
        <button type="button" @click="testVoice">Test voice</button>
      </div>
      <p v-if="voiceStatus" class="section-note" role="status">{{ voiceStatus }}</p>
    </section>

    <template #footer>
      <SettingsSaveBar
        :dirty="form.dirty.value"
        :saving="form.saving.value"
        :feedback="form.feedback.value || form.validationError.value || ''"
        @save="form.save"
        @discard="form.discard"
      />
      <SettingsLeaveDialog :open="form.leavePending.value" @answer="form.answerLeave" />
    </template>
  </SettingsPage>
</template>
