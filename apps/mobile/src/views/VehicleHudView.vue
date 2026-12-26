<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import HudChatCard from "../components/hud/HudChatCard.vue";
import HudCompass from "../components/hud/HudCompass.vue";
import HudEventCard from "../components/hud/HudEventCard.vue";
import HudMarkerLayer from "../components/hud/HudMarkerLayer.vue";
import HudSpeed from "../components/hud/HudSpeed.vue";
import { useHudDemoSource } from "../composables/useHudDemoSource";
import { useHudFeed } from "../composables/useHudFeed";
import { useHudNavigation } from "../composables/useHudNavigation";
import { hudSettings, saveHudSettings } from "../composables/useHudSettings";
import { useHudLiveSource } from "../composables/useHudSource";
import { useHudSpeech } from "../composables/useHudSpeech";
import { hasVehicleHudBridge, openHudDevice } from "../services/vehicleHud";
import { HUD_DEMO_AVAILABLE, isHudDemoRoute } from "../utils/hudDemoGate";

const CONTROLS_VISIBLE_MS = 5_000;

const route = useRoute();
const router = useRouter();
const demo = HUD_DEMO_AVAILABLE && isHudDemoRoute(route.query);
const source = demo ? useHudDemoSource() : useHudLiveSource();
const navigation = useHudNavigation(source, hudSettings);
const speech = useHudSpeech(source, hudSettings, navigation);
const { now, status, speed, heading, shownHeading, placed, labelWidth } = navigation;
const { gpsError, iconFor } = source;
const visibleMs = (): number => hudSettings.value.cardSeconds * 1000;
const { card: eventCard } = useHudFeed({
  items: source.events, ready: source.eventsReady, now, visibleMs, onArrival: speech.announceEvent,
});
const { card: chatCard } = useHudFeed({
  items: source.messages, ready: source.messagesReady, now, visibleMs, onArrival: speech.announceMessage,
});

const showsEta = computed(() => placed.value.some((marker) => marker.etaSeconds !== undefined));
// Android dims the real backlight; without that bridge, dim the picture.
const stageOpacity = computed(() => hasVehicleHudBridge ? 1 : hudSettings.value.brightness / 100);
const screen = computed(() => ({
  brightness: hudSettings.value.brightness, daylightBoost: hudSettings.value.daylightBoost,
}));
/** Reported by the phone's light sensor while the daylight setting is on. */
const daylight = ref(false);

const controlsVisible = ref(true);
let controlsTimer: number | undefined;
let device: ReturnType<typeof openHudDevice> | undefined;

function showControls(): void {
  controlsVisible.value = true;
  window.clearTimeout(controlsTimer);
  controlsTimer = window.setTimeout(() => { controlsVisible.value = false; }, CONTROLS_VISIBLE_MS);
}

function leave(): void {
  if (router.options.history.state.back) {
    router.back();
  } else {
    void router.replace("/dashboard");
  }
}

function onKey(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    leave();
  }
}

function setAppInert(inert: boolean): void {
  document.getElementById("app")?.toggleAttribute("inert", inert);
}

watch(screen, (value) => device?.setScreen(value));

onMounted(() => {
  device = openHudDevice(
    screen.value,
    (compass) => { source.compass.value = compass; },
    (value) => { daylight.value = value; },
  );
  setAppInert(true);
  window.addEventListener("keydown", onKey);
  showControls();
});
onBeforeUnmount(() => {
  void device?.close();
  setAppInert(false);
  window.removeEventListener("keydown", onKey);
  window.clearTimeout(controlsTimer);
});
</script>

<template>
  <!-- Outside the app shell: nothing but the HUD may light up the glass. -->
  <Teleport to="body">
    <section
      class="vehicle-hud"
      :style="{ '--hud': hudSettings.color }"
      aria-label="Vehicle HUD"
      data-testid="vehicle-hud"
      @click="showControls"
    >
      <div
        class="hud-stage"
        :class="{ mirrored: hudSettings.mirrored, daylight }"
        :style="{ opacity: stageOpacity }"
        data-testid="hud-stage"
      >
        <HudCompass :shown="shownHeading" :heading="heading" :field-of-view="hudSettings.fieldOfView" />
        <HudMarkerLayer :markers="placed" :label-width="labelWidth" :icon-for="iconFor" :stale="status !== 'fresh'" />
        <div class="hud-bottom">
          <div class="hud-panel">
            <Transition name="hud-fade">
              <HudEventCard
                v-if="hudSettings.showEventCard && eventCard"
                :key="eventCard.item.key"
                :event="eventCard.item"
                :age-ms="eventCard.ageMs"
              />
            </Transition>
          </div>
          <HudSpeed
            :speed="speed"
            :units="hudSettings.speedUnits"
            :status="status"
            :gps-error="gpsError"
            :straight-line-eta="showsEta"
          />
          <div class="hud-panel">
            <Transition name="hud-fade">
              <HudChatCard
                v-if="hudSettings.showChatCard && chatCard"
                :key="chatCard.item.key"
                :message="chatCard.item"
                :age-ms="chatCard.ageMs"
                :hide-content="hudSettings.hideMessageContent"
                :preview-length="hudSettings.chatPreviewLength"
              />
            </Transition>
          </div>
        </div>
        <p v-if="demo" class="hud-demo">DEMO</p>
      </div>
      <!-- Touched on the phone, not read in the glass, so never mirrored. -->
      <div class="hud-controls" :class="{ visible: controlsVisible }">
        <button type="button" @click="leave">Exit HUD</button>
        <button type="button" :aria-pressed="hudSettings.mirrored" @click="saveHudSettings({ mirrored: !hudSettings.mirrored })">
          Mirror {{ hudSettings.mirrored ? "off" : "on" }}
        </button>
      </div>
    </section>
  </Teleport>
</template>

<style src="./VehicleHudView.css"></style>
