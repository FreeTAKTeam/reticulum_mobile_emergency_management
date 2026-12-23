<script setup lang="ts">
import type { PluginCapabilityRecord } from "@reticulum/node-client";
import { computed, onMounted, ref } from "vue";

import PluginMapSessionList from "../../components/map/PluginMapSessionList.vue";
import PluginActivationPanel from "../../components/settings/PluginActivationPanel.vue";
import SettingsPage from "../../components/settings/SettingsPage.vue";
import { PLUGIN_CAPABILITY_DEFINITIONS } from "../../components/settings/pluginPresentation";
import { useNodeStore } from "../../stores/nodeStore";
import { usePluginCatalogueStore } from "../../stores/pluginCatalogueStore";

const props = defineProps<{ pluginId: string }>();
const nodeStore = useNodeStore();
const pending = ref("");
const feedback = ref("");
const catalogue = usePluginCatalogueStore();
const entry = computed(() => catalogue.entry(props.pluginId));
const plugin = computed(() => entry.value?.installed);
// Publisher trust outlives the plugin app, so revoking it must work after the app was removed.
const nativeRecord = computed(() => nodeStore.plugins.find((record) => record.pluginId === props.pluginId));
const declaredCapabilities = computed(() =>
  PLUGIN_CAPABILITY_DEFINITIONS.filter((item) => plugin.value?.declaredCapabilities[item.key]),
);

async function run(key: string, action: () => Promise<void>): Promise<void> {
  if (pending.value) return;
  pending.value = key;
  feedback.value = "";
  try {
    await action();
  } catch (error: unknown) {
    feedback.value = error instanceof Error ? error.message : String(error);
  } finally {
    pending.value = "";
  }
}

async function uninstall(): Promise<void> {
  if (!(await catalogue.uninstall(props.pluginId))) feedback.value = "The plugin is still installed.";
}

onMounted(() => run("refresh", async () => {
  await catalogue.refresh();
  await catalogue.checkHealth(props.pluginId);
}));

function setCapability(current: PluginCapabilityRecord, key: keyof PluginCapabilityRecord, enabled: boolean): Promise<void> {
  return run(key, () => nodeStore.grantPluginCapabilities(props.pluginId, { ...current, [key]: enabled }));
}
</script>

<template>
  <SettingsPage
    :title="entry?.displayName ?? 'Plugin'"
    :description="entry ? `Version ${entry.version} · ${entry.status}` : ''"
    :back="{ name: 'settings-plugins' }"
    back-label="Back to plugins"
  >
    <section v-if="!entry && pending !== 'refresh'" class="panel settings-card">
      <p class="section-note">This plugin is not installed and is not included with this REM edition.</p>
    </section>
    <PluginActivationPanel v-else-if="entry" :entry="entry" />
    <p v-if="feedback" class="feedback" role="status">{{ feedback }}</p>
    <template v-if="plugin">
      <section v-if="plugin.trusted" class="panel settings-card">
        <div class="config-section-header"><h3>Allow it to</h3></div>
        <div class="plugin-capability-grid">
          <label v-for="capability in declaredCapabilities" :key="capability.key" class="checkbox">
            <input
              type="checkbox"
              :checked="plugin.grantedCapabilities[capability.key]"
              :disabled="Boolean(pending)"
              @change="setCapability(plugin.grantedCapabilities, capability.key, ($event.target as HTMLInputElement).checked)"
            />
            {{ capability.label }}
          </label>
        </div>
        <PluginMapSessionList :plugin-id="plugin.pluginId" />
      </section>

      <details class="panel settings-advanced">
        <summary>Technical details</summary>
        <dl class="status-rows">
          <div class="status-row"><dt>ID</dt><dd><code>{{ plugin.pluginId }}</code></dd></div>
          <div class="status-row"><dt>Package</dt><dd><code>{{ plugin.packageName }}</code></dd></div>
          <div class="status-row"><dt>Publisher</dt><dd><code>{{ plugin.publisherFingerprint }}</code></dd></div>
          <div class="status-row"><dt>Android permissions</dt><dd>{{ plugin.androidPermissions.join(", ") || "None declared" }}</dd></div>
        </dl>
      </details>

      <section class="panel settings-card danger-zone">
        <div class="config-section-header">
          <h3>Uninstall</h3>
          <p>Removes the plugin app and its settings from this phone. Android asks you to confirm.</p>
        </div>
        <div class="actions">
          <button type="button" class="danger-button" :disabled="Boolean(pending)" @click="run('uninstall', uninstall)">
            Uninstall plugin
          </button>
        </div>
      </section>
    </template>

    <section v-if="nativeRecord?.trusted" class="panel settings-card danger-zone">
      <div class="config-section-header">
        <h3>Revoke publisher</h3>
        <p>Removes trust from every plugin signed by this publisher.</p>
      </div>
      <div class="actions">
        <button
          type="button"
          class="danger-button"
          :disabled="Boolean(pending)"
          @click="run('revoke', () => nodeStore.revokePluginPublisher(nativeRecord?.publisherFingerprint ?? ''))"
        >
          Revoke publisher
        </button>
      </div>
    </section>
  </SettingsPage>
</template>
