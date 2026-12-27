// Live videos over LXMF: the hub's announcements in field 13, and its answers
// to REM's requests in field 10. Only the configured hub is trusted.

/// No address of a video server is longer.
const VIDEO_URL_MAX_BYTES: usize = 1024;
/// More would not fit the hub's own limit for a WebRTC answer.
const VIDEO_ANSWER_MAX_BYTES: usize = 128 * 1024;

fn persist_received_video(
    state: &NodeRuntimeState,
    bus: &EventBus,
    source: Option<&str>,
    sent_at_s: Option<f64>,
    fields_bytes: Option<&[u8]>,
) -> bool {
    let hub = state
        .config
        .hub_identity_hash
        .as_deref()
        .and_then(crate::delivery_policy::normalize_hex_32);
    let (Some(hub), Some(source), Some(fields_bytes)) = (hub, source, fields_bytes) else {
        return false;
    };
    if hub != source || matches!(state.config.hub_mode, HubMode::Autonomous {}) {
        return false;
    }
    let now = crate::numeric::u64_to_i64_saturating(now_ms());
    let announced = match r3akt_video::decode_video_announcement(fields_bytes) {
        Ok(Some(announcement)) => Some(state.app_state.apply_video_announcement(
            &hub,
            &announcement,
            video_confirmed_at(sent_at_s, now),
        )),
        Ok(None) => None,
        Err(error) => {
            warn!("[video] announcement not read: {error}");
            None
        }
    };
    let answered = apply_video_answers(&state.app_state, &hub, fields_bytes, now);
    let handled = announced.is_some() || answered.is_some();
    match announced.unwrap_or(Ok(false)) {
        Ok(true) => emit_video_change(&state.app_state, bus, None),
        Ok(false) => {}
        Err(error) => warn!("[video] announcement not stored: {error}"),
    }
    if let Some(command_id) = answered {
        emit_video_change(&state.app_state, bus, Some(command_id));
    }
    handled
}

/// An announcement can wait for hours at a propagation node, so its age counts.
/// A hub with a fast clock can't confirm a video for the future.
fn video_confirmed_at(sent_at_s: Option<f64>, now: i64) -> i64 {
    let sent_at = sent_at_s
        .filter(|seconds| seconds.is_finite() && *seconds > 0.0)
        .and_then(|seconds| Duration::try_from_secs_f64(seconds).ok())
        .and_then(|time| i64::try_from(time.as_millis()).ok());
    sent_at.map_or(now, |sent_at| sent_at.min(now))
}

/// Returns the last request that these fields answer.
fn apply_video_answers(
    app_state: &AppStateStore,
    hub: &str,
    fields_bytes: &[u8],
    now: i64,
) -> Option<String> {
    let results = r3akt_profile_rch::decode_results(fields_bytes).ok()?;
    let mut answered = None;
    for result in results {
        let id = result.command_id.as_str();
        let list = id.starts_with(crate::node::VIDEO_LIST_PREFIX);
        if !is_video_request_id(id)
            || result.status == r3akt_profile_rch::CommandResultStatus::Accepted
        {
            continue;
        }
        let refused = |reason: &str| {
            app_state.finish_video_request(
                &result.command_id,
                &crate::app_state::VideoRequestState::Refused { reason: reason.to_string() },
            )
        };
        let stored = if result.status == r3akt_profile_rch::CommandResultStatus::Rejected {
            refused(result.reason_code.as_deref().unwrap_or("rejected"))
        } else if list {
            match video_list(&result.result) {
                Some((videos, complete)) => {
                    app_state.apply_video_list(hub, &result.command_id, &videos, complete, now)
                }
                None => refused("invalid_answer"),
            }
        } else {
            let answer = if id.starts_with(crate::node::VIDEO_PUBLISH_PREFIX) {
                video_address(&result.result)
            } else if id.starts_with(crate::node::VIDEO_UNPUBLISH_PREFIX) {
                Some(String::new())
            } else {
                video_answer(&result.result)
            };
            match answer {
                Some(answer) => app_state.finish_video_request(
                    &result.command_id,
                    &crate::app_state::VideoRequestState::Answered { answer },
                ),
                None => refused("invalid_answer"),
            }
        };
        if let Err(error) = stored {
            warn!("[video] answer {} not stored: {error}", result.command_id);
        }
        answered = Some(result.command_id);
    }
    answered
}

/// The videos of a list answer, and whether it names all of them. One entry
/// that can't be read makes the list incomplete, not useless.
fn video_list(result: &serde_json::Value) -> Option<(Vec<r3akt_video::VideoStart>, bool)> {
    let items = result.get("items")?.as_array()?;
    let videos: Vec<_> = items.iter().filter_map(video_start).collect();
    let total = result.get("total").and_then(serde_json::Value::as_u64);
    let complete = total == u64::try_from(videos.len()).ok();
    Some((videos, complete))
}

fn video_start(item: &serde_json::Value) -> Option<r3akt_video::VideoStart> {
    let number = |key: &str| item.get(key).and_then(serde_json::Value::as_u64);
    let text = |key: &str| item.get(key).and_then(serde_json::Value::as_str);
    Some(r3akt_video::VideoStart {
        stream_id: hex::decode(text("stream_id")?).ok()?.try_into().ok()?,
        revision: number("revision")?.try_into().ok()?,
        started_at: number("started_at")?,
        valid_for_minutes: number("valid_for_minutes")?.try_into().ok()?,
        name: text("name").map(str::to_string),
        object_id: text("object_id")
            .and_then(|text| hex::decode(text).ok())
            .and_then(|bytes| bytes.try_into().ok()),
    })
}

fn video_answer(result: &serde_json::Value) -> Option<String> {
    result
        .get("answer")?
        .as_str()
        .filter(|answer| !answer.trim().is_empty() && answer.len() <= VIDEO_ANSWER_MAX_BYTES)
        .map(str::to_string)
}

/// Where this device may send its video, as the JSON of a `VideoAddress`.
fn video_address(result: &serde_json::Value) -> Option<String> {
    let text = |key: &str| result.get(key).and_then(serde_json::Value::as_str);
    let address = crate::app_state::VideoAddress {
        stream_id: text("stream_id").filter(|id| crate::node::is_video_stream_id(id))?.to_string(),
        url: text("url")
            .filter(|url| url.starts_with("rtmp://") || url.starts_with("rtmps://"))
            .filter(|url| url.len() <= VIDEO_URL_MAX_BYTES)?
            .to_string(),
    };
    serde_json::to_string(&address).ok()
}

fn is_video_request_id(id: &str) -> bool {
    [
        crate::node::VIDEO_LIST_PREFIX,
        crate::node::VIDEO_PLAY_PREFIX,
        crate::node::VIDEO_PUBLISH_PREFIX,
        crate::node::VIDEO_UNPUBLISH_PREFIX,
    ]
    .iter()
    .any(|prefix| id.starts_with(prefix))
}

/// A request that could not be sent must not wait for an answer.
fn fail_unsent_video_request(state: &NodeRuntimeState, bus: &EventBus, command_id: Option<&str>) {
    let Some(command_id) = command_id.filter(|id| is_video_request_id(id)) else {
        return;
    };
    match state
        .app_state
        .finish_video_request(command_id, &crate::app_state::VideoRequestState::Unsent)
    {
        Ok(true) => emit_video_change(&state.app_state, bus, Some(command_id.to_string())),
        Ok(false) => {}
        Err(error) => warn!("[video] request state not stored: {error}"),
    }
}

/// `key` names the request that ended, if one did.
pub(crate) fn emit_video_change(app_state: &AppStateStore, bus: &EventBus, key: Option<String>) {
    match app_state.bump_projection_revision(
        ProjectionScope::Videos {},
        key,
        Some("video".to_string()),
    ) {
        Ok(invalidation) => bus.emit(NodeEvent::ProjectionInvalidated { invalidation }),
        Err(error) => warn!("[video] projection revision failed: {error:?}"),
    }
}
