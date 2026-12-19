import type { ChecklistTemplateRecord } from "./contracts";
import { cloneChecklistTemplateRecord, createDefaultChecklistTemplates } from "./checklist-memory-templates";

export interface ChecklistTemplateUpdateInput {
  templateUid: string;
  name?: string;
  description?: string;
}

export interface ChecklistTemplateCloneInput {
  sourceTemplateUid: string;
  name: string;
  description?: string;
}

// Mirrors the native contract for the web/test client: built-in templates are
// read-only (clone one to change it) and every edit bumps the version.
const BUILTIN_TEMPLATE_UIDS = new Set(createDefaultChecklistTemplates().map((template) => template.uid));

function editableTemplate(templates: ChecklistTemplateRecord[], templateUid: string): ChecklistTemplateRecord {
  const uid = templateUid.trim();
  if (BUILTIN_TEMPLATE_UIDS.has(uid)) {
    throw new Error("Built-in checklist templates are read-only; clone one to change it.");
  }
  const template = templates.find((item) => item.uid === uid);
  if (!template) {
    throw new Error(`Checklist template ${uid} not found.`);
  }
  return template;
}

export function isBuiltinChecklistTemplate(templateUid: string): boolean {
  return BUILTIN_TEMPLATE_UIDS.has(templateUid.trim());
}

export function updateInMemoryChecklistTemplate(
  templates: ChecklistTemplateRecord[],
  input: ChecklistTemplateUpdateInput,
): ChecklistTemplateRecord {
  const template = editableTemplate(templates, input.templateUid);
  if (input.name !== undefined) {
    if (!input.name.trim()) {
      throw new Error("Template name is required.");
    }
    template.name = input.name.trim();
  }
  if (input.description !== undefined) {
    template.description = input.description.trim();
  }
  template.version += 1;
  template.updatedAt = new Date().toISOString();
  return cloneChecklistTemplateRecord(template);
}

export function cloneInMemoryChecklistTemplate(
  templates: ChecklistTemplateRecord[],
  input: ChecklistTemplateCloneInput,
): ChecklistTemplateRecord {
  const name = input.name.trim();
  const source = templates.find((item) => item.uid === input.sourceTemplateUid.trim());
  if (!name || !source) {
    throw new Error("A source template and a name are required.");
  }
  const timestamp = new Date().toISOString();
  const clone: ChecklistTemplateRecord = {
    ...cloneChecklistTemplateRecord(source),
    uid: `tmpl-${Date.now()}`,
    name,
    description: input.description?.trim() ?? source.description,
    version: 1,
    originType: "EXISTING_TEMPLATE_CLONE",
    createdAt: timestamp,
    updatedAt: timestamp,
    sourceFilename: undefined,
  };
  templates.unshift(clone);
  return cloneChecklistTemplateRecord(clone);
}

export function deleteInMemoryChecklistTemplate(templates: ChecklistTemplateRecord[], templateUid: string): void {
  const template = editableTemplate(templates, templateUid);
  templates.splice(templates.indexOf(template), 1);
}
