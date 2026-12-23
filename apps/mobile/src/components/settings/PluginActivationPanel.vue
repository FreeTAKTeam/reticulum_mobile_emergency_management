<script setup lang="ts">
import { computed, ref } from "vue";

import { usePluginCatalogueStore } from "../../stores/pluginCatalogueStore";
import { useNodeStore } from "../../stores/nodeStore";
import type { PluginCatalogueEntry } from "./pluginCatalogue";
import { readableAndroidPermissions } from "./pluginPresentation";

/** Status of one catalogue plugin and the single path that installs, approves and turns it on. */
const props = defineProps<{ entry: PluginCatalogueEntry }>();
const catalogue = usePluginCatalogueStore();
const nodeStore = useNodeStore();
const pending = ref(false);
const deciding = ref(false);
const consents = ref<string[]>([]);
const feedback = ref("");

const plugin = computed(() => props.entry.installed);
const bundledPublisher = computed(() =>
  Boolean(plugin.value) && plugin.value?.publisherFingerprint === props.entry.bundled?.signerFingerprint,
);

async function run(action: () => Promise<void>): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  feedback.value = "";
  try {
    await action();
  } catch (error: unknown) {
    feedback.value = error instanceof Error ? error.message : String(error);
  } finally {
    pending.value = false;
  }
}

function activate(): Promise<void> {
  return run(async () => {
    const id = props.entry.pluginId;
    if ((!plugin.value || props.entry.updateAvailable) && !(await catalogue.install(id))) {
      // An update that was declined still leaves a working plugin to turn on.
      if (!catalogue.entry(id)?.installed) {
        feedback.value = "Installation was cancelled. Nothing was changed; activate again when you are ready.";
        return;
      }
    }
    const current = catalogue.entry(id);
    if (!current?.installed) return;
    // Pending defaults mean an earlier activation did not finish, so the optional access is offered again.
    if (!current.installed.trusted || current.bundled?.defaultsPending) {
      consents.value = [];
      deciding.value = true;
    } else {
      await catalogue.activate(id, undefined);
    }
  });
}

function allow(): Promise<void> {
  return run(async () => {
    await catalogue.activate(props.entry.pluginId, consents.value);
    deciding.value = false;
  });
}

function decline(): void {
  deciding.value = false;
  feedback.value = "Not activated. Nothing was changed.";
}
</script>

<template>
  <section class="panel settings-card" data-testid="plugin-activation-panel">
    <dl class="status-rows">
      <div class="status-row"><dt>Status</dt><dd><span class="status-pill">{{ entry.status }}</span></dd></div>
      <div v-if="plugin" class="status-row">
        <dt>Uses on this phone</dt><dd>{{ readableAndroidPermissions(plugin.androidPermissions) }}</dd>
      </div>
    </dl>
    <p v-if="entry.bundled?.summary" class="section-note">{{ entry.bundled.summary }}</p>
    <p class="section-note" role="status">{{ entry.detail }}</p>
    <p v-if="entry.updateAvailable" class="section-note">
      Version {{ entry.bundled?.version }} is included with this REM edition. Updating keeps the plugin's settings.
    </p>

    <div v-if="deciding && plugin" class="config-section-header" data-testid="plugin-activation-decisions">
      <h3>Before it starts</h3>
      <p v-if="bundledPublisher">
        This is the app included with REM: its signature matches the publisher REM expects.
      </p>
      <p v-else>
        REM cannot vouch for this app's publisher. Continue only if you trust where it came from.
        Publisher key: <code>{{ plugin.publisherFingerprint }}</code>
      </p>
      <template v-if="bundledPublisher && entry.bundled?.access.length">
        <p>It will be allowed to read:</p>
        <ul>
          <li v-for="item in entry.bundled.access" :key="item.capability">
            <strong>{{ item.label }}.</strong> {{ item.description }}
          </li>
        </ul>
      </template>
      <p v-else>It gets no access to REM data until you choose what it may do below.</p>
      <label v-for="option in bundledPublisher ? entry.bundled?.consents ?? [] : []" :key="option.key" class="checkbox">
        <input v-model="consents" type="checkbox" :value="option.key" :disabled="pending" />
        <span><strong>{{ option.label }}.</strong> {{ option.description }}</span>
      </label>
      <div class="actions">
        <button type="button" :disabled="pending" @click="allow">Allow and activate</button>
        <button type="button" :disabled="pending" @click="decline">Not now</button>
      </div>
    </div>

    <div v-else class="actions">
      <button v-if="entry.action === 'activate'" type="button" :disabled="pending" @click="activate">Activate</button>
      <button
        v-if="entry.action === 'startNode'"
        type="button"
        :disabled="pending"
        @click="run(() => catalogue.startNode(entry.pluginId))"
      >
        Start REM node
      </button>
      <button v-if="entry.updateAvailable && entry.action !== 'activate'" type="button" :disabled="pending" @click="activate">
        Update
      </button>
      <button
        v-if="plugin?.trusted && plugin.enabled"
        type="button"
        :disabled="pending"
        @click="run(() => nodeStore.setPluginEnabled(entry.pluginId, false))"
      >
        Deactivate
      </button>
      <button
        v-if="plugin?.trusted && plugin.configurationEntrypoint"
        type="button"
        :disabled="pending || !plugin.enabled"
        @click="run(() => nodeStore.openPluginConfiguration(entry.pluginId))"
      >
        Settings and pairing
      </button>
    </div>
    <p v-if="feedback" class="feedback" role="status">{{ feedback }}</p>
  </section>
</template>
