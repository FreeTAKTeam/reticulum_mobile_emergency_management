// Live videos of the team, as the hub tells of them. A video itself never
// goes over LXMF: this holds what exists, and the requests to the hub.

/// A video that nobody confirmed for this long is forgotten. Ended ones stay
/// as long, so an older announcement that arrives late can't bring them back.
const VIDEO_KEPT_MS: i64 = 24 * 60 * 60 * 1000;
/// Longer than a list takes over a radio link.
const VIDEO_LIST_DEADLINE_MS: i64 = 120_000;
/// The hub drops a request to watch or to send that is older than 30 seconds.
const VIDEO_PLAY_DEADLINE_MS: i64 = 45_000;
const VIDEO_REQUEST_KEPT_MS: i64 = 10 * 60 * 1000;

/// One live video of the team.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VideoRecord {
    pub(crate) stream_id: String,
    pub(crate) name: Option<String>,
    /// Destination hash of the map object that the video belongs to.
    pub(crate) object_id: Option<String>,
    pub(crate) started_at_ms: i64,
    /// When the hub last said that the video is live.
    pub(crate) confirmed_at_ms: i64,
    /// False once the hub's word is older than it is good for. The video may
    /// still be live.
    pub(crate) confirmed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum VideoRequestKind {
    List,
    Play,
    Publish,
    Unpublish,
}

impl VideoRequestKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::List => "list",
            Self::Play => "play",
            Self::Publish => "publish",
            Self::Unpublish => "unpublish",
        }
    }

    fn deadline_ms(self) -> i64 {
        match self {
            Self::List => VIDEO_LIST_DEADLINE_MS,
            Self::Play | Self::Publish | Self::Unpublish => VIDEO_PLAY_DEADLINE_MS,
        }
    }
}

/// Where this device may send a video. The address holds a key: it is for the
/// sender only, and never for a log or a screen.
#[derive(Clone, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VideoAddress {
    pub(crate) stream_id: String,
    pub(crate) url: String,
}

/// What became of a request to the hub.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "state")]
pub(crate) enum VideoRequestState {
    Waiting,
    /// `answer` is the video server's WebRTC answer, or a `VideoAddress` as
    /// JSON for a request to send. It is empty for a list.
    Answered { answer: String },
    /// `reason` is the hub's code, such as `not_live`.
    Refused { reason: String },
    /// The request never left this device.
    Unsent,
    /// No answer came in time.
    Lost,
}

fn video_store_error(error: impl std::fmt::Debug) -> NodeError {
    crate::error_context::contextual_node_error(NodeError::IoError {}, error)
}

impl AppStateStore {
    fn initialize_videos(connection: &Connection) -> Result<(), NodeError> {
        connection
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS rem_videos (
                    stream_id TEXT PRIMARY KEY,
                    hub TEXT NOT NULL,
                    revision INTEGER NOT NULL,
                    live INTEGER NOT NULL,
                    name TEXT,
                    object_id TEXT,
                    started_at_ms INTEGER NOT NULL,
                    valid_for_ms INTEGER NOT NULL,
                    confirmed_at_ms INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS rem_video_requests (
                    command_id TEXT PRIMARY KEY,
                    kind TEXT NOT NULL,
                    asked_at_ms INTEGER NOT NULL,
                    state TEXT NOT NULL,
                    detail TEXT NOT NULL DEFAULT ''
                );
                -- No request survives a restart.
                DELETE FROM rem_video_requests;",
            )
            .map_err(video_store_error)
    }

    /// Applies one announcement of `hub`. Returns whether the list changed.
    /// Announcements can arrive late, twice or in the wrong order, so only a
    /// higher revision counts.
    pub(crate) fn apply_video_announcement(
        &self,
        hub: &str,
        announcement: &r3akt_video::VideoAnnouncement,
        confirmed_at_ms: i64,
    ) -> Result<bool, NodeError> {
        let connection = self.connect()?;
        forget_old_videos(&connection, hub, crate::numeric::u64_to_i64_saturating(now_ms()))?;
        match announcement {
            r3akt_video::VideoAnnouncement::Start(start) => {
                put_live_video(&connection, hub, start, confirmed_at_ms, false)
            }
            r3akt_video::VideoAnnouncement::End(end) => connection
                .execute(
                    "INSERT INTO rem_videos (stream_id, hub, revision, live, started_at_ms, valid_for_ms, confirmed_at_ms)
                     VALUES (?1, ?2, ?3, 0, 0, 0, ?4)
                     ON CONFLICT(stream_id) DO UPDATE SET revision = excluded.revision, live = 0,
                        confirmed_at_ms = excluded.confirmed_at_ms
                     WHERE excluded.revision > rem_videos.revision",
                    params![hex::encode(end.stream_id), hub, end.revision, confirmed_at_ms],
                )
                .map(|changed| changed > 0)
                .map_err(video_store_error),
        }
    }

    /// Applies the hub's answer to the list request `command_id`, or nothing
    /// if REM did not ask. With `complete`, a video that the hub left out has ended.
    pub(crate) fn apply_video_list(
        &self,
        hub: &str,
        command_id: &str,
        videos: &[r3akt_video::VideoStart],
        complete: bool,
        now: i64,
    ) -> Result<bool, NodeError> {
        let mut connection = self.connect()?;
        let transaction = connection.transaction().map_err(video_store_error)?;
        let Some(asked_at) = video_request_asked_at(&transaction, command_id)? else {
            return Ok(false);
        };
        forget_old_videos(&transaction, hub, now)?;
        for video in videos {
            put_live_video(&transaction, hub, video, now, true)?;
        }
        if complete {
            let listed: Vec<String> =
                videos.iter().map(|video| hex::encode(video.stream_id)).collect();
            for video in stored_live_videos(&transaction, hub, now)? {
                // One announced since the question may be missing from the answer.
                if !listed.contains(&video.stream_id) && video.confirmed_at_ms < asked_at {
                    transaction
                        .execute(
                            "UPDATE rem_videos SET live = 0, confirmed_at_ms = ?2 WHERE stream_id = ?1",
                            params![video.stream_id, now],
                        )
                        .map_err(video_store_error)?;
                }
            }
        }
        transaction
            .execute(
                "UPDATE rem_video_requests SET state = 'answered' WHERE command_id = ?1",
                params![command_id],
            )
            .map_err(video_store_error)?;
        transaction.commit().map_err(video_store_error)?;
        Ok(true)
    }

    /// The live videos of `hub`, newest first.
    pub(crate) fn live_videos(&self, hub: &str, now: i64) -> Result<Vec<VideoRecord>, NodeError> {
        stored_live_videos(&self.connect()?, hub, now)
    }

    pub(crate) fn start_video_request(
        &self,
        command_id: &str,
        kind: VideoRequestKind,
        now: i64,
    ) -> Result<(), NodeError> {
        let connection = self.connect()?;
        connection
            .execute(
                "DELETE FROM rem_video_requests WHERE asked_at_ms < ?1",
                params![now.saturating_sub(VIDEO_REQUEST_KEPT_MS)],
            )
            .map_err(video_store_error)?;
        connection
            .execute(
                "INSERT INTO rem_video_requests (command_id, kind, asked_at_ms, state)
                 VALUES (?1, ?2, ?3, 'waiting')",
                params![command_id, kind.as_str(), now],
            )
            .map(|_| ())
            .map_err(video_store_error)
    }

    /// Records how a waiting request ended. Returns whether it was waiting.
    pub(crate) fn finish_video_request(
        &self,
        command_id: &str,
        end: &VideoRequestState,
    ) -> Result<bool, NodeError> {
        let (state, detail) = match end {
            VideoRequestState::Waiting | VideoRequestState::Lost => return Ok(false),
            VideoRequestState::Answered { answer } => ("answered", answer.as_str()),
            VideoRequestState::Refused { reason } => ("refused", reason.as_str()),
            VideoRequestState::Unsent => ("unsent", ""),
        };
        self.connect()?
            .execute(
                "UPDATE rem_video_requests SET state = ?2, detail = ?3
                 WHERE command_id = ?1 AND state = 'waiting'",
                params![command_id, state, detail],
            )
            .map(|changed| changed > 0)
            .map_err(video_store_error)
    }

    /// The state of the newest list request, and when it was made.
    pub(crate) fn latest_video_list_request(
        &self,
        now: i64,
    ) -> Result<Option<(VideoRequestState, i64)>, NodeError> {
        self.connect()?
            .query_row(
                "SELECT state, detail, asked_at_ms FROM rem_video_requests WHERE kind = 'list'
                 ORDER BY asked_at_ms DESC, rowid DESC LIMIT 1",
                [],
                |row| Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(video_store_error)
            .map(|row| {
                row.map(|(state, detail, asked_at)| {
                    (video_request_state(VideoRequestKind::List, &state, detail, asked_at, now), asked_at)
                })
            })
    }

    /// The state of a request to watch or to send. An ended one is removed: a
    /// WebRTC answer serves one connection only, and an address holds a key.
    /// One that is not known is lost.
    pub(crate) fn take_video_request(
        &self,
        command_id: &str,
        kind: VideoRequestKind,
        now: i64,
    ) -> Result<VideoRequestState, NodeError> {
        let connection = self.connect()?;
        let row: Option<(String, String, i64)> = connection
            .query_row(
                "SELECT state, detail, asked_at_ms FROM rem_video_requests
                 WHERE command_id = ?1 AND kind = ?2",
                params![command_id, kind.as_str()],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(video_store_error)?;
        let state = row.map_or(VideoRequestState::Lost, |(state, detail, asked_at)| {
            video_request_state(kind, &state, detail, asked_at, now)
        });
        if state != VideoRequestState::Waiting {
            connection
                .execute("DELETE FROM rem_video_requests WHERE command_id = ?1", params![command_id])
                .map_err(video_store_error)?;
        }
        Ok(state)
    }
}

fn video_request_state(
    kind: VideoRequestKind,
    state: &str,
    detail: String,
    asked_at: i64,
    now: i64,
) -> VideoRequestState {
    match state {
        "answered" => VideoRequestState::Answered { answer: detail },
        "refused" => VideoRequestState::Refused { reason: detail },
        "unsent" => VideoRequestState::Unsent,
        _ if now.saturating_sub(asked_at) > kind.deadline_ms() => VideoRequestState::Lost,
        _ => VideoRequestState::Waiting,
    }
}

fn video_request_asked_at(
    connection: &Connection,
    command_id: &str,
) -> Result<Option<i64>, NodeError> {
    connection
        .query_row(
            "SELECT asked_at_ms FROM rem_video_requests WHERE command_id = ?1",
            params![command_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(video_store_error)
}

/// Stores a live video unless a newer revision is known. The hub's list may
/// bring back a video of the same revision, an announcement may not.
fn put_live_video(
    connection: &Connection,
    hub: &str,
    video: &r3akt_video::VideoStart,
    confirmed_at_ms: i64,
    from_list: bool,
) -> Result<bool, NodeError> {
    connection
        .execute(
            "INSERT INTO rem_videos (stream_id, hub, revision, live, name, object_id,
                started_at_ms, valid_for_ms, confirmed_at_ms)
             VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(stream_id) DO UPDATE SET revision = excluded.revision, live = 1,
                name = excluded.name, object_id = excluded.object_id,
                started_at_ms = excluded.started_at_ms, valid_for_ms = excluded.valid_for_ms,
                confirmed_at_ms = MAX(excluded.confirmed_at_ms, rem_videos.confirmed_at_ms)
             WHERE excluded.revision > rem_videos.revision
                OR (excluded.revision = rem_videos.revision AND (?9 OR rem_videos.live = 1))",
            params![
                hex::encode(video.stream_id),
                hub,
                video.revision,
                video.name,
                video.object_id.map(hex::encode),
                crate::numeric::u64_to_i64_saturating(video.started_at.saturating_mul(1000)),
                i64::from(video.valid_for_minutes) * 60_000,
                confirmed_at_ms,
                from_list,
            ],
        )
        .map(|changed| changed > 0)
        .map_err(video_store_error)
}

/// Another hub's videos mean nothing here.
fn forget_old_videos(connection: &Connection, hub: &str, now: i64) -> Result<(), NodeError> {
    connection
        .execute(
            "DELETE FROM rem_videos WHERE hub <> ?1 OR confirmed_at_ms < ?2",
            params![hub, now.saturating_sub(VIDEO_KEPT_MS)],
        )
        .map(|_| ())
        .map_err(video_store_error)
}

fn stored_live_videos(
    connection: &Connection,
    hub: &str,
    now: i64,
) -> Result<Vec<VideoRecord>, NodeError> {
    let mut statement = connection
        .prepare(
            "SELECT stream_id, name, object_id, started_at_ms, confirmed_at_ms, valid_for_ms
             FROM rem_videos WHERE hub = ?1 AND live = 1 AND confirmed_at_ms >= ?2
             ORDER BY started_at_ms DESC, stream_id",
        )
        .map_err(video_store_error)?;
    let rows = statement
        .query_map(params![hub, now.saturating_sub(VIDEO_KEPT_MS)], |row| {
            let confirmed_at_ms: i64 = row.get(4)?;
            Ok(VideoRecord {
                stream_id: row.get(0)?,
                name: row.get(1)?,
                object_id: row.get(2)?,
                started_at_ms: row.get(3)?,
                confirmed_at_ms,
                confirmed: now.saturating_sub(confirmed_at_ms) <= row.get(5)?,
            })
        })
        .map_err(video_store_error)?;
    rows.collect::<Result<_, _>>().map_err(video_store_error)
}
