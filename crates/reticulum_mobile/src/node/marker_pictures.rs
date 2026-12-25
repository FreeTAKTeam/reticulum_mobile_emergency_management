/// Command ID prefix of REM's `mission.marker.picture.get` requests; the
/// receiver only treats results with this prefix as picture answers.
pub(crate) const MARKER_PICTURE_GET_PREFIX: &str = "marker-picture-get-";

/// The `mission.marker.picture.get` command for picture `message_id`. The
/// picture ID also goes in `correlation_id`. Hubs without RCH #346 answer
/// with the command ID there, so the receiver matches on `command_id` first.
fn marker_picture_get_fields(
    identity_hex: &str,
    message_id: &str,
    command_id: &str,
) -> Result<Vec<u8>, NodeError> {
    let command = r3akt_profile_rch::MissionCommandEnvelope {
        command_id: command_id.to_string(),
        source: r3akt_profile_rch::RchSource::new(identity_hex),
        timestamp: r3akt_map_core::time::iso8601_from_unix_ms(crate::numeric::u64_to_i64_saturating(
            now_ms(),
        )),
        command_type: r3akt_map_core::marker_picture::GET_COMMAND.to_string(),
        args: json!({ "message_id": message_id }),
        correlation_id: Some(message_id.to_string()),
        topics: Vec::new(),
    };
    r3akt_profile_rch::encode_commands(&[command]).map_err(|error| {
        crate::error_context::contextual_node_error(NodeError::InternalError {}, error)
    })
}

impl Node {
    /// Picture views of the stored picture markers, keyed by marker hash.
    pub(crate) fn list_map_marker_pictures(
        &self,
    ) -> Result<HashMap<String, crate::app_state::MapMarkerPictureView>, NodeError> {
        self.with_app_state(|app_state, _| app_state.list_map_marker_pictures())
    }

    /// The fetched reduced image of a picture marker, if RCH sent it.
    pub(crate) fn map_marker_picture_image(
        &self,
        object_destination_hash: String,
    ) -> Result<Option<Vec<u8>>, NodeError> {
        self.with_app_state(|app_state, _| {
            let Some(message_id) = picture_message_id(app_state, &object_destination_hash)? else {
                return Ok(None);
            };
            app_state.marker_picture_image(&message_id)
        })
    }

    /// Sends `mission.marker.picture.get` to the configured RCH hub over a
    /// link (LXMF direct delivery). Autonomous REM never asks RCH for the
    /// full image. The answer arrives later in field 10 and updates the
    /// marker projection. A request that cannot be sent, or that gets no
    /// answer in time, can be made again.
    pub(crate) fn request_map_marker_picture(&self, object_destination_hash: String) -> Result<(), NodeError> {
        let (identity_hex, message_id, hub) = {
            let inner = self.inner.lock().map_err(|error| {
                crate::error_context::contextual_node_error(NodeError::InternalError {}, error)
            })?;
            let message_id = picture_message_id(&inner.app_state, &object_destination_hash)?
                .ok_or(NodeError::InvalidConfig {})?;
            let config = inner.active_config.as_ref().ok_or(NodeError::NotRunning {})?;
            if matches!(config.hub_mode, HubMode::Autonomous {}) {
                return Err(NodeError::InvalidConfig {});
            }
            let hub = configured_hub_destination(config)?;
            let identity_hex = inner
                .status
                .lock()
                .map_err(|error| {
                    crate::error_context::contextual_node_error(NodeError::InternalError {}, error)
                })?
                .identity_hex
                .clone();
            (identity_hex, message_id, hub)
        };
        let command_id = format!("{MARKER_PICTURE_GET_PREFIX}{}", map_marker_command_id());
        let fields = marker_picture_get_fields(&identity_hex, &message_id, &command_id)?;
        // Stored before it is queued: the send can fail within milliseconds.
        self.with_app_state(|app_state, bus| {
            let now = crate::numeric::u64_to_i64_saturating(now_ms());
            app_state.start_marker_picture_request(&message_id, &command_id, now)?;
            if let Some(invalidation) = app_state.invalidate_marker_picture(&message_id)? {
                emit_projection_invalidation(bus, invalidation);
            }
            Ok(())
        })?;
        let queued = self.queue_bytes_with_class(
            hub,
            b"Picture request".to_vec(),
            Some(fields),
            // DirectOnly is LXMF direct delivery: it opens (or reuses) a link to RCH.
            SendMode::DirectOnly {},
            OutboundTrafficClass::Event {},
        );
        if queued.is_err() {
            self.with_app_state(|app_state, bus| {
                app_state.fail_marker_picture_request(&command_id)?;
                if let Some(invalidation) = app_state.invalidate_marker_picture(&message_id)? {
                    emit_projection_invalidation(bus, invalidation);
                }
                Ok(())
            })?;
        }
        // The runtime reports a later send failure, see `fail_unsent_marker_picture_request`.
        queued.map(|_| ())
    }
}

fn picture_message_id(
    app_state: &AppStateStore,
    object_destination_hash: &str,
) -> Result<Option<String>, NodeError> {
    Ok(app_state
        .map_marker_core_record(object_destination_hash)?
        .and_then(|marker| marker.picture?.message_id))
}
