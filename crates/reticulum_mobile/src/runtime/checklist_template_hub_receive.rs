// Shared checklist template answers from RCH (#170). Only the configured hub is
// trusted. A `checklist.template.list` answer carries `templates` and is merged as
// the full hub list; a create/update/clone answer is a single template value.
// Rejections are logged: the local change stands and the next list reconciles.

fn persist_received_checklist_template_answer(
    state: &NodeRuntimeState,
    bus: &EventBus,
    source: Option<&str>,
    fields_bytes: Option<&[u8]>,
) -> bool {
    let hub = state
        .config
        .hub_identity_hash
        .as_deref()
        .and_then(crate::delivery_policy::normalize_hex_32);
    let (Some(source), Some(fields_bytes)) = (source, fields_bytes) else {
        return false;
    };
    if hub.as_deref() != Some(source) {
        return false;
    }
    let (handled, invalidations) = apply_checklist_template_answers(&state.app_state, fields_bytes);
    for invalidation in invalidations {
        bus.emit(NodeEvent::ProjectionInvalidated { invalidation });
    }
    handled
}

/// Merges hub template answers; returns whether any result was a template answer.
fn apply_checklist_template_answers(
    app_state: &AppStateStore,
    fields_bytes: &[u8],
) -> (bool, Vec<crate::types::ProjectionInvalidation>) {
    let Ok(results) = r3akt_profile_rch::decode_results(fields_bytes) else {
        return (false, Vec::new());
    };
    let mut handled = false;
    let mut invalidations = Vec::new();
    for result in results {
        if !result.command_id.starts_with(crate::node::CHECKLIST_TEMPLATE_COMMAND_PREFIX) {
            continue;
        }
        handled = true;
        match result.status {
            r3akt_profile_rch::CommandResultStatus::Accepted => continue,
            r3akt_profile_rch::CommandResultStatus::Rejected => {
                warn!(
                    "[checklist][template] hub rejected {}: {}",
                    result.command_id,
                    result.reason_code.as_deref().unwrap_or("rejected")
                );
                continue;
            }
            r3akt_profile_rch::CommandResultStatus::Completed => {}
        }
        let merged = match result.result.get("templates").and_then(serde_json::Value::as_array) {
            Some(templates) => app_state.merge_hub_checklist_templates(templates, true),
            None if result.result.get("columns").is_some() => {
                app_state.merge_hub_checklist_templates(std::slice::from_ref(&result.result), false)
            }
            // A delete answer: the local delete already happened.
            None => Ok(None),
        };
        match merged {
            Ok(Some(invalidation)) => invalidations.push(invalidation),
            Ok(None) => {}
            Err(error) => warn!("[checklist][template] hub answer not stored: {error}"),
        }
    }
    (handled, invalidations)
}
