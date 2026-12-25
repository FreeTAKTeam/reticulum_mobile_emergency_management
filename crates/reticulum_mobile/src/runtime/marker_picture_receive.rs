// Picture markers (r3akt-uas #19): the relayed thumbnail in field 6 and RCH's
// field-10 answers to `mission.marker.picture.get`. Decoding and hash checks
// come from `r3akt_map_core::marker_picture`.

/// Stores the hash-checked thumbnail of a relayed picture marker. A missing
/// or mismatching thumbnail is dropped; the marker itself is applied anyway
/// and the map draws the picture fallback.
pub(crate) fn store_received_marker_picture_thumbnail(app_state: &AppStateStore, fields_bytes: &[u8]) {
    let Some(fields) = r3akt_map_core::msgpack::to_json(fields_bytes) else {
        return;
    };
    let received = match r3akt_map_core::marker_picture::decode_relay(&fields, String::new()) {
        Ok(Some(received)) => received,
        Ok(None) => return,
        Err(error) => {
            warn!("[lxmf][marker] picture marker rejected error={error}");
            return;
        }
    };
    let message_id = received
        .marker
        .picture
        .as_ref()
        .and_then(|picture| picture.message_id.as_deref());
    match (message_id, received.thumbnail) {
        (Some(message_id), Some(thumbnail)) => {
            if let Err(error) = app_state.store_marker_picture_thumbnail(message_id, &thumbnail) {
                warn!("[lxmf][marker] picture thumbnail not stored: {error}");
            }
        }
        (_, None) => warn!(
            "[lxmf][marker] picture thumbnail missing or hash mismatch marker={}",
            received.marker.object_destination_hash
        ),
        (None, Some(_)) => warn!(
            "[lxmf][marker] picture without message_id marker={}",
            received.marker.object_destination_hash
        ),
    }
}

/// One RCH answer to REM's picture request.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct MarkerPictureAnswer {
    /// REM's own ID of the request.
    pub(crate) command_id: String,
    /// The picture ID, when the answer carries one.
    pub(crate) message_id: Option<String>,
    /// `ok`, `pending`, `unavailable`, `unauthorized`, or `invalid` when the
    /// image does not match its announced SHA-256.
    pub(crate) status: String,
    pub(crate) image: Option<Vec<u8>>,
}

/// The answers to REM's picture requests in one message from the hub.
pub(crate) fn marker_picture_answers(fields_bytes: &[u8]) -> Vec<MarkerPictureAnswer> {
    use r3akt_map_core::marker_picture::{image_field, message_id, sha256_hex, FIELD_IMAGE_KEY};
    let Ok(results) = r3akt_profile_rch::decode_results(fields_bytes) else {
        return Vec::new();
    };
    let fields = r3akt_map_core::msgpack::to_json(fields_bytes);
    results
        .into_iter()
        .filter(|result| {
            result
                .command_id
                .starts_with(crate::node::MARKER_PICTURE_GET_PREFIX)
                && result.status != r3akt_profile_rch::CommandResultStatus::Accepted
        })
        .map(|result| {
            let text = |key: &str| result.result.get(key).and_then(serde_json::Value::as_str);
            // Hubs without RCH #346 put the command ID in `correlation_id`.
            let picture_id = [result.correlation_id.as_deref(), text("message_id")]
                .into_iter()
                .flatten()
                .find_map(|id| message_id(id).ok());
            let status = text("status")
                .or(result.reason_code.as_deref())
                .unwrap_or("unavailable")
                .to_ascii_lowercase();
            let answer = |status: String, image| MarkerPictureAnswer {
                command_id: result.command_id.clone(),
                message_id: picture_id.clone(),
                status,
                image,
            };
            if status != "ok" {
                return answer(status, None);
            }
            let image = fields
                .as_ref()
                .and_then(|fields| image_field(fields.get(FIELD_IMAGE_KEY)?))
                .map(|(_, data)| data)
                .filter(|data| {
                    text("sha256").is_some_and(|sha| sha.eq_ignore_ascii_case(&sha256_hex(data)))
                });
            match image {
                Some(image) => answer(status, Some(image)),
                None => answer("invalid".to_string(), None),
            }
        })
        .collect()
}

/// Applies RCH's answers to picture requests; only the configured hub is
/// trusted to answer. Returns whether the message was such an answer.
fn persist_received_marker_picture_answer(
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
    let answers = marker_picture_answers(fields_bytes);
    for answer in &answers {
        let stored = store_marker_picture_answer(&state.app_state, answer);
        emit_marker_picture_change(state, bus, stored);
    }
    !answers.is_empty()
}

/// Stores one answer and returns the picture it is about. REM's own request
/// names the picture; an answer to an earlier request must name it itself.
pub(crate) fn store_marker_picture_answer(
    app_state: &AppStateStore,
    answer: &MarkerPictureAnswer,
) -> Result<Option<String>, NodeError> {
    let requested = app_state.marker_picture_for_request(&answer.command_id)?;
    let Some(message_id) = requested.or_else(|| answer.message_id.clone()) else {
        info!(
            "[lxmf][marker] picture answer to an earlier request ignored command={} status={}",
            answer.command_id, answer.status
        );
        return Ok(None);
    };
    info!(
        "[lxmf][marker] picture answer message_id={message_id} status={}",
        answer.status
    );
    app_state.apply_marker_picture_answer(
        &message_id,
        &answer.command_id,
        &answer.status,
        answer.image.as_deref(),
    )?;
    Ok(Some(message_id))
}

/// A picture request that could not be sent must not wait for an answer that
/// cannot come (REM #352).
fn fail_unsent_marker_picture_request(
    state: &NodeRuntimeState,
    bus: &EventBus,
    command_id: Option<&str>,
) {
    if let Some(command_id) =
        command_id.filter(|id| id.starts_with(crate::node::MARKER_PICTURE_GET_PREFIX))
    {
        let failed = state.app_state.fail_marker_picture_request(command_id);
        emit_marker_picture_change(state, bus, failed);
    }
}

fn emit_marker_picture_change(
    state: &NodeRuntimeState,
    bus: &EventBus,
    changed: Result<Option<String>, NodeError>,
) {
    let invalidation = changed.and_then(|message_id| match message_id {
        Some(message_id) => state.app_state.invalidate_marker_picture(&message_id),
        None => Ok(None),
    });
    match invalidation {
        Ok(Some(invalidation)) => bus.emit(NodeEvent::ProjectionInvalidated { invalidation }),
        Ok(None) => {}
        Err(error) => warn!("[lxmf][marker] picture state not stored: {error}"),
    }
}
