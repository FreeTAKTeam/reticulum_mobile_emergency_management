// Shared checklist template workflows (#170). The local change is authoritative
// and happens first; a configured RCH then gets the matching `checklist.template.*`
// command over the existing LXMF command channel (field 9 -> field 10). Answers
// are merged in `runtime/checklist_template_hub_receive.rs`.

/// Command ID prefix REM's receiver treats as checklist template answers.
pub(crate) const CHECKLIST_TEMPLATE_COMMAND_PREFIX: &str = "checklist-template-";

/// Gives the hub link time to come up after a start, then asks for the hub's templates once.
const CHECKLIST_TEMPLATE_HUB_REFRESH_DELAY: Duration = Duration::from_secs(30);

fn checklist_template_hub_json(template: &ChecklistTemplateRecord, identity_hex: &str) -> JsonValue {
    json!({
        "uid": template.uid,
        "template_name": template.name,
        "description": template.description,
        "created_by_team_member_rns_identity": identity_hex,
        "created_at": template.created_at,
        "updated_at": template.updated_at,
        "columns": template.columns,
    })
}

impl Node {
    /// Sends one template command to the configured hub. Autonomous REM, or a
    /// stopped node, keeps the change local only.
    fn send_checklist_template_hub_command(&self, command_type: &str, args: JsonValue) -> Result<(), NodeError> {
        let Ok((hub, identity_hex)) = self.library_hub_target() else {
            return Ok(());
        };
        let queued = library_hub_fields(
            &identity_hex,
            format!("{CHECKLIST_TEMPLATE_COMMAND_PREFIX}{}", map_marker_command_id()),
            command_type,
            args,
            None,
        )
        .and_then(|fields| {
            self.queue_bytes_with_class(
                hub,
                b"Checklist template".to_vec(),
                Some(fields),
                SendMode::DirectOnly {},
                OutboundTrafficClass::Checklist {},
            )
        });
        // The local change already stands; a failed mirror is reported, not undone.
        if let Err(error) = queued {
            self.with_app_state(|_, bus| {
                bus.emit(NodeEvent::Error {
                    code: "ChecklistTemplateHubError".to_string(),
                    message: format!("{command_type} not sent to the hub: {error}"),
                });
                Ok(())
            })?;
        }
        Ok(())
    }

    fn hub_identity_hex(&self) -> String {
        self.library_hub_target().map(|(_, identity)| identity).unwrap_or_default()
    }

    fn mirror_checklist_template_create(&self, template: &ChecklistTemplateRecord, source_uid: Option<&str>) -> Result<(), NodeError> {
        let mut template_json = checklist_template_hub_json(template, &self.hub_identity_hex());
        if let (Some(source_uid), Some(map)) = (source_uid, template_json.as_object_mut()) {
            map.insert("source_template_uid".to_string(), json!(source_uid));
        }
        // A clone is sent as a create carrying REM's uid, so REM and RCH share one id.
        self.send_checklist_template_hub_command("checklist.template.create", json!({ "template": template_json }))
    }

    pub(crate) fn update_checklist_template(
        &self,
        template_uid: &str,
        name: Option<String>,
        description: Option<String>,
    ) -> Result<ChecklistTemplateRecord, NodeError> {
        let template = self.with_app_state(|app_state, bus| {
            let (template, invalidation) =
                app_state.update_checklist_template(template_uid, name.as_deref(), description.as_deref())?;
            emit_projection_invalidation(bus, invalidation);
            Ok(template)
        })?;
        self.send_checklist_template_hub_command(
            "checklist.template.update",
            json!({
                "template_uid": template.uid,
                "patch": { "template_name": template.name, "description": template.description },
            }),
        )?;
        Ok(template)
    }

    pub(crate) fn clone_checklist_template(
        &self,
        source_template_uid: &str,
        name: &str,
        description: Option<String>,
    ) -> Result<ChecklistTemplateRecord, NodeError> {
        let template = self.with_app_state(|app_state, bus| {
            let (template, invalidation) =
                app_state.clone_checklist_template(source_template_uid, name, description.as_deref())?;
            emit_projection_invalidation(bus, invalidation);
            Ok(template)
        })?;
        self.mirror_checklist_template_create(&template, Some(source_template_uid.trim()))?;
        Ok(template)
    }

    pub(crate) fn delete_checklist_template(&self, template_uid: &str) -> Result<(), NodeError> {
        self.with_app_state(|app_state, bus| {
            emit_projection_invalidation(bus, app_state.delete_checklist_template(template_uid)?);
            Ok(())
        })?;
        self.send_checklist_template_hub_command(
            "checklist.template.delete",
            json!({ "template_uid": template_uid.trim() }),
        )
    }

    /// Asks the configured hub for its templates; the answer is merged on arrival.
    pub(crate) fn refresh_hub_checklist_templates(&self) -> Result<(), NodeError> {
        self.send_checklist_template_hub_command("checklist.template.list", json!({}))
    }
}

fn spawn_checklist_template_hub_refresh(runtime: &Runtime, node: std::sync::Weak<Mutex<NodeInner>>) {
    runtime.spawn(async move {
        tokio::time::sleep(CHECKLIST_TEMPLATE_HUB_REFRESH_DELAY).await;
        let Some(inner) = node.upgrade() else {
            return;
        };
        let node = Node { inner };
        if let Err(error) = node.refresh_hub_checklist_templates() {
            if let Ok(inner) = node.inner.lock() {
                inner.bus.emit(NodeEvent::Error {
                    code: "ChecklistTemplateHubRefreshError".to_string(),
                    message: format!("checklist template hub refresh failed: {error}"),
                });
            }
        }
    });
}
