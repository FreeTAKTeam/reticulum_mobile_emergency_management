// Shared checklist template workflows (#170). Rust owns the template records; a
// configured RCH mirrors them through `checklist.template.*` commands.
//
// Contract:
// - Built-in templates are re-seeded on every start, so they are read-only here;
//   operators clone one to customise it.
// - Every local edit bumps `version` and `updated_at`.
// - A hub answer is merged by `updated_at`: the newer name/description wins. RCH
//   templates carry columns only, so hub data never replaces local tasks.
// - A full hub list also removes templates that came from the hub (`RchTemplate`
//   origin, not built-in) and are no longer listed there.
// - Template changes invalidate the `Checklists` projection with key `templates`.

const CHECKLIST_TEMPLATES_PROJECTION_KEY: &str = "templates";

fn builtin_checklist_template_uids() -> Vec<String> {
    default_checklist_templates()
        .map(|templates| templates.into_iter().map(|template| template.uid).collect())
        .unwrap_or_default()
}

fn hub_template_columns(value: &serde_json::Value) -> Option<Vec<ChecklistColumnRecord>> {
    let columns = value.get("columns")?.as_array()?;
    let parsed: Vec<ChecklistColumnRecord> = columns
        .iter()
        .filter_map(|column| serde_json::from_value(column.clone()).ok())
        .collect();
    (!parsed.is_empty()).then_some(parsed)
}

fn hub_template_is_newer(hub: Option<&str>, local: Option<&str>) -> bool {
    match (
        hub.and_then(parse_rfc3339_epoch_seconds),
        local.and_then(parse_rfc3339_epoch_seconds),
    ) {
        (Some(hub), Some(local)) => hub > local,
        (Some(_), None) => true,
        _ => false,
    }
}

impl AppStateStore {
    fn checklist_templates_invalidation(&self, reason: &str) -> Result<ProjectionInvalidation, NodeError> {
        self.bump_projection_revision(
            ProjectionScope::Checklists {},
            Some(CHECKLIST_TEMPLATES_PROJECTION_KEY.to_string()),
            Some(reason.to_string()),
        )
    }

    fn editable_checklist_template(&self, template_uid: &str) -> Result<ChecklistTemplateRecord, NodeError> {
        let template_uid = template_uid.trim();
        if builtin_checklist_template_uids().iter().any(|uid| uid == template_uid) {
            return Err(crate::error_context::contextual_node_error(
                NodeError::InvalidConfig {},
                "built-in checklist templates are read-only; clone one to change it",
            ));
        }
        self.get_checklist_template(template_uid)?.ok_or(NodeError::InvalidConfig {})
    }

    pub(crate) fn update_checklist_template(
        &self,
        template_uid: &str,
        name: Option<&str>,
        description: Option<&str>,
    ) -> Result<(ChecklistTemplateRecord, ProjectionInvalidation), NodeError> {
        let mut template = self.editable_checklist_template(template_uid)?;
        if let Some(name) = name.map(str::trim) {
            if name.is_empty() {
                return Err(NodeError::InvalidConfig {});
            }
            template.name = name.to_string();
        }
        if let Some(description) = description {
            template.description = description.trim().to_string();
        }
        template.version = template.version.saturating_add(1);
        template.updated_at = Some(current_timestamp_rfc3339());
        self.upsert_checklist_template(&template)?;
        let invalidation = self.checklist_templates_invalidation("checklist-template-updated")?;
        Ok((template, invalidation))
    }

    pub(crate) fn clone_checklist_template(
        &self,
        source_template_uid: &str,
        name: &str,
        description: Option<&str>,
    ) -> Result<(ChecklistTemplateRecord, ProjectionInvalidation), NodeError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(NodeError::InvalidConfig {});
        }
        let mut template = self
            .get_checklist_template(source_template_uid.trim())?
            .ok_or(NodeError::InvalidConfig {})?;
        let timestamp = current_timestamp_rfc3339();
        template.uid = format!("tmpl-{}", now_ms());
        template.name = name.to_string();
        if let Some(description) = description {
            template.description = description.trim().to_string();
        }
        template.version = 1;
        template.origin_type = ChecklistOriginType::ExistingTemplateClone {};
        template.created_at = Some(timestamp.clone());
        template.updated_at = Some(timestamp);
        template.source_filename = None;
        self.upsert_checklist_template(&template)?;
        let invalidation = self.checklist_templates_invalidation("checklist-template-cloned")?;
        Ok((template, invalidation))
    }

    pub(crate) fn delete_checklist_template(
        &self,
        template_uid: &str,
    ) -> Result<ProjectionInvalidation, NodeError> {
        let template = self.editable_checklist_template(template_uid)?;
        self.connect()?
            .execute("DELETE FROM checklist_templates WHERE uid = ?1", params![template.uid])
            .map_err(|error| crate::error_context::contextual_node_error(NodeError::IoError {}, error))?;
        self.checklist_templates_invalidation("checklist-template-deleted")
    }

    /// Merges templates answered by the hub. `full_list` is true for a
    /// `checklist.template.list` answer, which also prunes hub templates gone there.
    pub(crate) fn merge_hub_checklist_templates(
        &self,
        hub_templates: &[serde_json::Value],
        full_list: bool,
    ) -> Result<Option<ProjectionInvalidation>, NodeError> {
        let builtin = builtin_checklist_template_uids();
        let mut changed = false;
        let mut listed = std::collections::HashSet::new();
        for value in hub_templates {
            let Some(uid) = value.get("uid").and_then(serde_json::Value::as_str).map(str::trim) else {
                continue;
            };
            if uid.is_empty() || builtin.iter().any(|builtin_uid| builtin_uid == uid) {
                continue;
            }
            listed.insert(uid.to_string());
            let text = |key: &str| value.get(key).and_then(serde_json::Value::as_str).map(str::trim);
            let hub_name = text("template_name").or_else(|| text("name")).filter(|name| !name.is_empty());
            let hub_updated_at = text("updated_at").map(str::to_string);
            match self.get_checklist_template(uid)? {
                Some(mut local) => {
                    if !hub_template_is_newer(hub_updated_at.as_deref(), local.updated_at.as_deref()) {
                        continue;
                    }
                    let name = hub_name.unwrap_or(local.name.as_str()).to_string();
                    let description = text("description").unwrap_or(local.description.as_str()).to_string();
                    if name == local.name && description == local.description {
                        continue;
                    }
                    local.name = name;
                    local.description = description;
                    local.version = local.version.saturating_add(1);
                    local.updated_at = hub_updated_at;
                    self.upsert_checklist_template(&local)?;
                }
                None => {
                    let template = ChecklistTemplateRecord {
                        uid: uid.to_string(),
                        name: hub_name.unwrap_or("Template").to_string(),
                        description: text("description").unwrap_or_default().to_string(),
                        version: 1,
                        origin_type: ChecklistOriginType::RchTemplate {},
                        created_at: text("created_at").map(str::to_string),
                        updated_at: hub_updated_at,
                        source_filename: None,
                        columns: hub_template_columns(value).unwrap_or_else(checklist_template_columns),
                        tasks: Vec::new(),
                    };
                    self.upsert_checklist_template(&template)?;
                }
            }
            changed = true;
        }
        if full_list {
            for local in self.list_checklist_templates()? {
                let from_hub = matches!(local.origin_type, ChecklistOriginType::RchTemplate {});
                if from_hub && !listed.contains(&local.uid) && !builtin.iter().any(|uid| uid == &local.uid) {
                    self.connect()?
                        .execute("DELETE FROM checklist_templates WHERE uid = ?1", params![local.uid])
                        .map_err(|error| crate::error_context::contextual_node_error(NodeError::IoError {}, error))?;
                    changed = true;
                }
            }
        }
        if !changed {
            return Ok(None);
        }
        self.checklist_templates_invalidation("checklist-templates-hub-merged").map(Some)
    }
}
