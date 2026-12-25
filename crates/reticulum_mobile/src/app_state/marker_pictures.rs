// Picture markers (r3akt-uas #19). The picture metadata lives on the shared
// marker record; this REM table only keeps the bytes the record cannot hold,
// keyed by the picture ID (the marker message's LXMF message ID): the
// relayed thumbnail and the reduced image fetched from RCH on demand.

/// How long REM waits for the hub before it offers a retry. Two minutes, as for
/// the hub's answer to a Library download.
pub(crate) const MARKER_PICTURE_ANSWER_DEADLINE_MS: i64 = 120_000;

/// What the map needs to draw and inspect a picture marker.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapMarkerPictureView {
    pub message_id: Option<String>,
    pub captured_at: Option<String>,
    pub crop: Option<String>,
    pub camera: Option<serde_json::Value>,
    pub thumbnail_width: u32,
    pub thumbnail_height: u32,
    /// `data:` URL of the hash-checked thumbnail; `None` draws the fallback.
    pub thumbnail_data_url: Option<String>,
    /// `requested`, `failed` (never left this device), `no_reply` (the hub did
    /// not answer in time), or the last RCH answer: `ok`, `pending`,
    /// `unavailable`, `unauthorized`, `invalid` (image hash mismatch).
    pub image_status: Option<String>,
    /// While `requested`: when that turns into `no_reply`.
    pub image_retry_at_ms: Option<i64>,
}

/// The status to show for a stored one, and when it changes by itself. A
/// request older than the deadline, or from before a clock change, is over.
fn marker_picture_status(
    stored: Option<String>,
    requested_at_ms: i64,
    now_ms: i64,
) -> (Option<String>, Option<i64>) {
    if stored.as_deref() != Some("requested") {
        return (stored, None);
    }
    let waited = now_ms.saturating_sub(requested_at_ms);
    if (0..MARKER_PICTURE_ANSWER_DEADLINE_MS).contains(&waited) {
        let retry_at = requested_at_ms.saturating_add(MARKER_PICTURE_ANSWER_DEADLINE_MS);
        (stored, Some(retry_at))
    } else {
        (Some("no_reply".to_string()), None)
    }
}

/// Thumbnail, stored status and time of the latest request.
type StoredMarkerPicture = (Option<Vec<u8>>, Option<String>, i64);

fn marker_picture_store_error(error: rusqlite::Error) -> NodeError {
    crate::error_context::contextual_node_error(NodeError::IoError {}, error)
}

pub(crate) fn jpeg_data_url(bytes: &[u8]) -> String {
    use base64::Engine as _;
    format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

impl AppStateStore {
    fn initialize_marker_pictures(connection: &Connection) -> Result<(), NodeError> {
        connection
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS rem_marker_pictures (
                    message_id TEXT PRIMARY KEY,
                    thumbnail BLOB,
                    image BLOB,
                    image_status TEXT
                );",
            )
            .map_err(marker_picture_store_error)?;
        // Added after 1.9.5: the latest request, for the deadline and late
        // answers. A request from before has neither and can be retried at once.
        if connection
            .prepare("SELECT requested_at_ms FROM rem_marker_pictures LIMIT 0")
            .is_err()
        {
            connection
                .execute_batch(
                    "ALTER TABLE rem_marker_pictures ADD COLUMN requested_at_ms INTEGER NOT NULL DEFAULT 0;
                     ALTER TABLE rem_marker_pictures ADD COLUMN request_command_id TEXT;",
                )
                .map_err(marker_picture_store_error)?;
        }
        Ok(())
    }

    pub(crate) fn store_marker_picture_thumbnail(
        &self,
        message_id: &str,
        thumbnail: &[u8],
    ) -> Result<(), NodeError> {
        self.connect()?
            .execute(
                "INSERT INTO rem_marker_pictures (message_id, thumbnail) VALUES (?1, ?2)
                 ON CONFLICT(message_id) DO UPDATE SET thumbnail = excluded.thumbnail",
                params![message_id, thumbnail],
            )
            .map(|_| ())
            .map_err(marker_picture_store_error)
    }

    /// Records that `command_id` asks the hub for the full image. It replaces
    /// any earlier request for the same picture.
    pub(crate) fn start_marker_picture_request(
        &self,
        message_id: &str,
        command_id: &str,
        now_ms: i64,
    ) -> Result<(), NodeError> {
        self.connect()?
            .execute(
                "INSERT INTO rem_marker_pictures (message_id, image_status, requested_at_ms, request_command_id)
                 VALUES (?1, 'requested', ?2, ?3)
                 ON CONFLICT(message_id) DO UPDATE SET image_status = excluded.image_status,
                    requested_at_ms = excluded.requested_at_ms,
                    request_command_id = excluded.request_command_id",
                params![message_id, now_ms, command_id],
            )
            .map(|_| ())
            .map_err(marker_picture_store_error)
    }

    /// Marks a request that never left this device as `failed`. Returns its
    /// picture, or `None` when it is no longer the one being waited for.
    pub(crate) fn fail_marker_picture_request(
        &self,
        command_id: &str,
    ) -> Result<Option<String>, NodeError> {
        self.connect()?
            .query_row(
                "UPDATE rem_marker_pictures SET image_status = 'failed'
                 WHERE request_command_id = ?1 AND image_status = 'requested' RETURNING message_id",
                params![command_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(marker_picture_store_error)
    }

    /// The picture that request `command_id` asked for, while it is the latest
    /// request for that picture.
    pub(crate) fn marker_picture_for_request(
        &self,
        command_id: &str,
    ) -> Result<Option<String>, NodeError> {
        self.connect()?
            .query_row(
                "SELECT message_id FROM rem_marker_pictures WHERE request_command_id = ?1",
                params![command_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(marker_picture_store_error)
    }

    /// Applies the hub's answer to request `command_id`. An image is welcome
    /// however late it comes. Any other answer counts only for the latest
    /// request, and never hides an image that is already here.
    pub(crate) fn apply_marker_picture_answer(
        &self,
        message_id: &str,
        command_id: &str,
        status: &str,
        image: Option<&[u8]>,
    ) -> Result<(), NodeError> {
        let connection = self.connect()?;
        let applied = if let Some(image) = image {
            connection.execute(
                "INSERT INTO rem_marker_pictures (message_id, image, image_status) VALUES (?1, ?2, ?3)
                 ON CONFLICT(message_id) DO UPDATE SET
                    image = excluded.image, image_status = excluded.image_status",
                params![message_id, image, status],
            )
        } else {
            connection.execute(
                "UPDATE rem_marker_pictures
                 SET image_status = CASE WHEN image IS NULL THEN ?3 ELSE 'ok' END
                 WHERE message_id = ?1 AND COALESCE(request_command_id, ?2) = ?2",
                params![message_id, command_id, status],
            )
        };
        applied.map(|_| ()).map_err(marker_picture_store_error)
    }

    fn marker_picture_row(
        &self,
        message_id: &str,
    ) -> Result<StoredMarkerPicture, NodeError> {
        self.connect()?
            .query_row(
                "SELECT thumbnail, image_status, requested_at_ms FROM rem_marker_pictures WHERE message_id = ?1",
                params![message_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map(Option::unwrap_or_default)
            .map_err(marker_picture_store_error)
    }

    /// The fetched reduced image of a picture marker, if RCH sent it.
    pub fn marker_picture_image(&self, message_id: &str) -> Result<Option<Vec<u8>>, NodeError> {
        self.connect()?
            .query_row(
                "SELECT image FROM rem_marker_pictures WHERE message_id = ?1",
                params![message_id],
                |row| row.get::<_, Option<Vec<u8>>>(0),
            )
            .optional()
            .map(Option::flatten)
            .map_err(marker_picture_store_error)
    }

    /// Picture views of every stored picture marker, by marker hash.
    pub fn list_map_marker_pictures(
        &self,
    ) -> Result<HashMap<String, MapMarkerPictureView>, NodeError> {
        let markers =
            r3akt_map_core::sqlite::load_all(&self.connect()?).map_err(map_marker_store_error)?;
        let now = crate::numeric::u64_to_i64_saturating(now_ms());
        markers
            .into_iter()
            .filter_map(|marker| Some((marker.object_destination_hash, marker.picture?)))
            .map(|(hash, picture)| {
                let (thumbnail, stored_status, requested_at_ms) =
                    match picture.message_id.as_deref() {
                        Some(id) => self.marker_picture_row(id)?,
                        None => (None, None, 0),
                    };
                let (image_status, image_retry_at_ms) =
                    marker_picture_status(stored_status, requested_at_ms, now);
                let view = MapMarkerPictureView {
                    message_id: picture.message_id,
                    captured_at: picture.captured_at,
                    crop: picture
                        .crop
                        .and_then(|crop| serde_json::to_value(crop).ok())
                        .and_then(|crop| crop.as_str().map(str::to_string)),
                    camera: picture
                        .camera
                        .and_then(|camera| serde_json::to_value(camera).ok()),
                    thumbnail_width: picture.thumbnail.width,
                    thumbnail_height: picture.thumbnail.height,
                    thumbnail_data_url: thumbnail.as_deref().map(jpeg_data_url),
                    image_status,
                    image_retry_at_ms,
                };
                Ok((hash, view))
            })
            .collect()
    }

    /// The marker that carries picture `message_id`, for invalidations.
    pub(crate) fn map_marker_for_picture(
        &self,
        message_id: &str,
    ) -> Result<Option<r3akt_map_core::MarkerRecord>, NodeError> {
        let markers =
            r3akt_map_core::sqlite::load_all(&self.connect()?).map_err(map_marker_store_error)?;
        Ok(markers.into_iter().find(|marker| {
            marker
                .picture
                .as_ref()
                .and_then(|picture| picture.message_id.as_deref())
                == Some(message_id)
        }))
    }

    /// Bumps the marker projection for the marker carrying `message_id`.
    pub(crate) fn invalidate_marker_picture(
        &self,
        message_id: &str,
    ) -> Result<Option<ProjectionInvalidation>, NodeError> {
        let Some(marker) = self.map_marker_for_picture(message_id)? else {
            return Ok(None);
        };
        self.bump_projection_revision(
            ProjectionScope::MapMarkers {},
            Some(marker.object_destination_hash),
            Some("marker-picture".to_string()),
        )
        .map(Some)
    }
}
