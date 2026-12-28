// Plugin video API (plugin API 1.6). A plugin that has a picture asks REM for
// an address, REM asks the hub, and the plugin sends there by itself.

const PLUGIN_VIDEO_API_MINOR: u16 = 6;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct PluginVideoPublishInput {
    device: String,
    name: Option<String>,
}

fn handle_plugin_video_operation(
    node: &Node,
    plugin_id: &str,
    operation: &str,
    payload: &Value,
) -> Option<PluginMapResult> {
    if !matches!(operation, "video.publish" | "video.publish.take" | "video.unpublish") {
        return None;
    }
    Some((|| {
        let allowed = node.list_plugins().map_err(plugin_map_node_error)?.iter().any(|plugin| {
            plugin.discovered.plugin_id == plugin_id
                && crate::app_state::plugin_map_capability_allowed(
                    plugin,
                    PLUGIN_VIDEO_API_MINOR,
                    |capabilities| capabilities.video_publish,
                )
        });
        if !allowed {
            return Err(plugin_map_denied(
                "video needs a trusted, enabled API 1.6 plugin with videoPublish declared and granted",
            ));
        }
        let text = |key: &str| payload.get(key).and_then(Value::as_str).unwrap_or_default();
        match operation {
            "video.publish" => {
                let input: PluginVideoPublishInput = serde_json::from_value(payload.clone())
                    .map_err(|error| plugin_map_invalid(error.to_string()))?;
                node.request_video_publish(&input.device, input.name.as_deref()).map(
                    |(request_id, team)| {
                        json!({
                            "requestId": request_id,
                            "team": { "name": team.team_name, "color": team.color },
                        })
                    },
                )
            }
            "video.publish.take" => {
                let state = node
                    .take_video_publish(text("requestId"))
                    .map_err(plugin_map_node_error)?;
                return plugin_video_state(&state);
            }
            _ => node.unpublish_video(text("streamId")).map(|()| json!({ "requested": true })),
        }
        .map_err(plugin_video_error)
    })())
}

/// An address is flattened into the state, so a plugin reads one object.
fn plugin_video_state(state: &crate::app_state::VideoRequestState) -> PluginMapResult {
    let internal = |error: serde_json::Error| ("HostError", error.to_string());
    let crate::app_state::VideoRequestState::Answered { answer } = state else {
        return serde_json::to_value(state).map_err(internal);
    };
    let address: crate::app_state::VideoAddress = serde_json::from_str(answer).map_err(internal)?;
    Ok(json!({ "state": "answered", "streamId": address.stream_id, "url": address.url }))
}

fn plugin_video_error(error: NodeError) -> (&'static str, String) {
    match error {
        NodeError::NotRunning {} => ("NoHub", "REM is not connected".to_string()),
        // An autonomous REM, or one without a hub.
        NodeError::InvalidConfig {} => ("NoHub", plugin_map_node_error(error).1),
        other => plugin_map_node_error(other),
    }
}
