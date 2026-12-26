<script setup lang="ts">
import { PhCaretRight as CaretRight } from "@phosphor-icons/vue";
import { onMounted, ref } from "vue";

import SettingsPage from "../../components/settings/SettingsPage.vue";
import { hudSettings } from "../../composables/useHudSettings";
import { usePluginCatalogueStore } from "../../stores/pluginCatalogueStore";

const catalogue = usePluginCatalogueStore();
const refreshing = ref(false);
const feedback = ref("");

async function refresh(): Promise<void> {
  if (refreshing.value) return;
  refreshing.value = true;
  feedback.value = "";
  try {
    await catalogue.refresh();
  } catch (error: unknown) {
    feedback.value = error instanceof Error ? error.message : String(error);
  } finally {
    refreshing.value = false;
  }
}

onMounted(refresh);
</script>

<template>
  <SettingsPage title="Plugins" description="Android plugin apps that extend REM.">
    <section class="panel settings-card" data-testid="plugin-settings-panel">
      <p class="section-note">
        Plugins are separate Android apps. Open one and choose Activate: REM installs the copy
        included with this edition, asks what it may do, and starts it with the node.
      </p>
      <div class="actions">
        <button type="button" :disabled="refreshing" @click="refresh">Refresh installed plugins</button>
      </div>
      <p v-if="feedback" class="feedback" role="status">{{ feedback }}</p>
      <nav v-if="catalogue.entries.length" class="settings-rows" aria-label="Plugins">
        <RouterLink
          v-for="entry in catalogue.entries"
          :key="entry.pluginId"
          :to="{ name: 'settings-plugin-detail', params: { pluginId: entry.pluginId } }"
          class="settings-row"
        >
          <span class="settings-row-copy">
            <strong>{{ entry.displayName }}</strong>
            <small>Version {{ entry.version }} · {{ entry.detail }}</small>
          </span>
          <span class="status-pill">{{ entry.status }}</span>
          <CaretRight :size="18" aria-hidden="true" />
        </RouterLink>
      </nav>
      <p v-else class="section-note">No plugin APKs were discovered.</p>
    </section>
    <section class="panel settings-card">
      <div class="config-section-header">
        <h3>Built into REM</h3>
        <p>Nothing to install. Turn it on when you need it.</p>
      </div>
      <nav class="settings-rows" aria-label="Built-in plugins">
        <RouterLink :to="{ name: 'settings-vehicle-hud' }" class="settings-row">
          <span class="settings-row-copy">
            <strong>Vehicle HUD</strong>
            <small>Markers, events and chat on the windshield.</small>
          </span>
          <span class="status-pill">{{ hudSettings.enabled ? "Active" : "Inactive" }}</span>
          <CaretRight :size="18" aria-hidden="true" />
        </RouterLink>
      </nav>
    </section>
  </SettingsPage>
</template>
