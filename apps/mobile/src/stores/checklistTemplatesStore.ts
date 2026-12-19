import type { ChecklistTemplateRecord } from "@reticulum/node-client";
import { defineStore } from "pinia";
import { ref } from "vue";

import { createProjectionClientAccessor } from "../utils/projectionClient";
import { useChecklistsStore } from "./checklistsStore";
import { useNodeStore } from "./nodeStore";

const getProjectionClient = createProjectionClientAccessor("checklists");

// Edit, clone and delete of checklist templates (#170). The native runtime owns the
// rules (built-ins are read-only, versions, hub mirroring); this store only
// dispatches the request and refreshes the template projection.
export const useChecklistTemplatesStore = defineStore("checklistTemplates", () => {
  const nodeStore = useNodeStore();
  const checklistsStore = useChecklistsStore();
  const pending = ref(false);

  async function run<T>(operation: () => Promise<T>, detailUid?: string): Promise<T> {
    pending.value = true;
    try {
      const result = await operation();
      await checklistsStore.refreshTemplates();
      if (detailUid) {
        await checklistsStore.refreshDetail(detailUid);
      }
      return result;
    } finally {
      pending.value = false;
    }
  }

  const client = () => getProjectionClient(nodeStore.settings.clientMode);

  function updateTemplate(templateUid: string, name: string, description: string): Promise<ChecklistTemplateRecord> {
    return run(() => client().updateChecklistTemplate({ templateUid, name, description }), templateUid);
  }

  function cloneTemplate(sourceTemplateUid: string, name: string): Promise<ChecklistTemplateRecord> {
    return run(() => client().cloneChecklistTemplate({ sourceTemplateUid, name }));
  }

  function deleteTemplate(templateUid: string): Promise<void> {
    return run(() => client().deleteChecklistTemplate(templateUid));
  }

  return { pending, updateTemplate, cloneTemplate, deleteTemplate };
});
