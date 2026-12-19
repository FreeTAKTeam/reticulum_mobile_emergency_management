import { computed, ref, type Ref } from "vue";
import { useRouter } from "vue-router";

import { useChecklistsStore } from "../stores/checklistsStore";
import { useChecklistTemplatesStore } from "../stores/checklistTemplatesStore";

// Edit, clone and delete for the template shown in the checklist detail view (#170).
export function useChecklistTemplateActions(templateUid: Ref<string>) {
  const router = useRouter();
  const checklistsStore = useChecklistsStore();
  const templatesStore = useChecklistTemplatesStore();

  const template = computed(() => checklistsStore.getTemplateById(templateUid.value));
  const mode = ref<"idle" | "edit" | "clone">("idle");
  const draftName = ref("");
  const draftDescription = ref("");
  const errorMessage = ref("");

  function open(next: "edit" | "clone"): void {
    errorMessage.value = "";
    draftName.value = next === "edit" ? template.value?.name ?? "" : `${template.value?.name ?? "Template"} copy`;
    draftDescription.value = template.value?.description ?? "";
    mode.value = next;
  }

  async function attempt(operation: () => Promise<void>): Promise<void> {
    errorMessage.value = "";
    try {
      await operation();
      mode.value = "idle";
    } catch (error) {
      errorMessage.value = error instanceof Error ? error.message : String(error);
    }
  }

  function save(): Promise<void> {
    return attempt(async () => {
      if (mode.value === "edit") {
        await templatesStore.updateTemplate(templateUid.value, draftName.value, draftDescription.value);
        return;
      }
      const clone = await templatesStore.cloneTemplate(templateUid.value, draftName.value);
      await router.push(`/checklists/${encodeURIComponent(clone.uid)}`);
    });
  }

  function remove(): Promise<void> {
    if (!window.confirm(`Delete the template "${template.value?.name ?? templateUid.value}"? Checklists made from it are kept.`)) {
      return Promise.resolve();
    }
    return attempt(async () => {
      await templatesStore.deleteTemplate(templateUid.value);
      await router.replace("/checklists");
    });
  }

  return {
    templateMode: mode,
    draftName,
    draftDescription,
    templateError: errorMessage,
    templatePending: computed(() => templatesStore.pending),
    openTemplateForm: open,
    saveTemplateForm: save,
    removeTemplate: remove,
  };
}
