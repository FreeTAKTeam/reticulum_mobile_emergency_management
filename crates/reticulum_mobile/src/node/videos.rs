// Live videos: the hub says over LXMF what exists and passes on a WebRTC offer
// and its answer. The picture then comes straight from the video server.

pub(crate) const VIDEO_LIST_PREFIX: &str = "video-list-";
pub(crate) const VIDEO_PLAY_PREFIX: &str = "video-play-";
pub(crate) const VIDEO_PUBLISH_PREFIX: &str = "video-publish-";
pub(crate) const VIDEO_UNPUBLISH_PREFIX: &str = "video-unpublish-";
/// The hub takes names of up to this length.
const VIDEO_NAME_MAX_BYTES: usize = 24;
/// The hub's own limit for an offer.
const VIDEO_OFFER_MAX_BYTES: usize = 128 * 1024;
/// Gives the connection to the hub time to come up after a start.
const VIDEO_REFRESH_DELAY: Duration = Duration::from_secs(20);

/// What the Videos screen shows.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VideoListing {
    /// False without a hub: videos only come from one.
    pub(crate) hub: bool,
    /// Whether a connection other than a radio is up. The picture needs one.
    pub(crate) network: bool,
    pub(crate) items: Vec<crate::app_state::VideoRecord>,
    /// The newest question to the hub for its list, if this run asked.
    pub(crate) request: Option<VideoListRequest>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VideoListRequest {
    pub(crate) asked_at_ms: i64,
    #[serde(flatten)]
    pub(crate) state: crate::app_state::VideoRequestState,
}

pub(crate) fn is_video_stream_id(text: &str) -> bool {
    hex::decode(text).is_ok_and(|bytes| bytes.len() == 8)
}

/// As much of `text` as the hub takes, without cutting a character.
fn video_name(text: &str) -> String {
    let mut name = String::new();
    for character in text.trim().chars().filter(|character| !character.is_control()) {
        if name.len() + character.len_utf8() > VIDEO_NAME_MAX_BYTES {
            break;
        }
        name.push(character);
    }
    name.trim_end().to_string()
}

/// The team that a video goes to. Named as in REM's own team list: the
/// person's alias, else the hub's name, else the color.
fn video_team(
    directory: Option<&HubDirectorySnapshot>,
    aliases: &[crate::types::TeamAliasRecord],
) -> crate::types::HubTeamRecord {
    let uid = active_team_uid(directory);
    let color = canonical_team_color_for_uid(uid).unwrap_or("YELLOW");
    let alias = aliases.iter().find(|alias| alias.team_uid == uid).map(|alias| alias.alias.clone());
    let named = directory
        .and_then(|directory| directory.teams.iter().find(|team| team.uid == uid))
        .map(|team| team.team_name.clone());
    crate::types::HubTeamRecord {
        uid: uid.to_string(),
        color: color.to_string(),
        team_name: alias
            .into_iter()
            .chain(named.filter(|name| name != color))
            .find(|name| !name.trim().is_empty())
            .unwrap_or_else(|| color.replace('_', " ")),
    }
}

fn is_ip_interface(interface: &crate::InterfaceStatusRecord) -> bool {
    !interface.kind.starts_with("rnode")
}

impl Node {
    /// Whether an interface that is not a radio is up.
    fn has_ip_interface(&self) -> Result<bool, NodeError> {
        let inner = self.inner.lock().map_err(|error| {
            crate::error_context::contextual_node_error(NodeError::InternalError {}, error)
        })?;
        let status = inner.status.lock().map_err(|error| {
            crate::error_context::contextual_node_error(NodeError::InternalError {}, error)
        })?;
        Ok(status.running && status.interfaces.iter().any(is_ip_interface))
    }

    pub(crate) fn list_videos(&self) -> Result<VideoListing, NodeError> {
        let network = self.has_ip_interface()?;
        let Ok((hub, _)) = self.library_hub_target() else {
            return Ok(VideoListing { hub: false, network, items: Vec::new(), request: None });
        };
        let now = crate::numeric::u64_to_i64_saturating(now_ms());
        self.with_app_state(|app_state, _| {
            Ok(VideoListing {
                hub: true,
                network,
                items: app_state.live_videos(&hub, now)?,
                request: app_state
                    .latest_video_list_request(now)?
                    .map(|(state, asked_at_ms)| VideoListRequest { asked_at_ms, state }),
            })
        })
    }

    /// Asks the hub which videos of the team are live. The answer changes the list.
    pub(crate) fn refresh_videos(&self) -> Result<(), NodeError> {
        self.ask_hub_for_video(
            crate::app_state::VideoRequestKind::List,
            VIDEO_LIST_PREFIX,
            "mission.video.list",
            json!({}),
        )
        .map(|_| ())
    }

    /// Passes a WebRTC offer to the hub. `take_video_play` gives what became
    /// of the returned request.
    pub(crate) fn request_video_play(
        &self,
        stream_id: &str,
        offer: &str,
    ) -> Result<String, NodeError> {
        if !is_video_stream_id(stream_id) || offer.trim().is_empty() || offer.len() > VIDEO_OFFER_MAX_BYTES {
            return Err(NodeError::InvalidConfig {});
        }
        self.ask_hub_for_video(
            crate::app_state::VideoRequestKind::Play,
            VIDEO_PLAY_PREFIX,
            "mission.video.play",
            json!({ "stream_id": stream_id, "offer": offer }),
        )
    }

    pub(crate) fn take_video_play(
        &self,
        request_id: &str,
    ) -> Result<crate::app_state::VideoRequestState, NodeError> {
        self.take_video_request(request_id, crate::app_state::VideoRequestKind::Play)
    }

    fn take_video_request(
        &self,
        request_id: &str,
        kind: crate::app_state::VideoRequestKind,
    ) -> Result<crate::app_state::VideoRequestState, NodeError> {
        let now = crate::numeric::u64_to_i64_saturating(now_ms());
        self.with_app_state(|app_state, _| app_state.take_video_request(request_id, kind, now))
    }

    /// Asks the hub where this device may send a video of `device`, a kind that
    /// the hub knows. `take_video_publish` gives what became of the returned
    /// request. Without `name` the video is named after the person. Also gives
    /// the team that can watch it.
    pub(crate) fn request_video_publish(
        &self,
        device: &str,
        name: Option<&str>,
    ) -> Result<(String, crate::types::HubTeamRecord), NodeError> {
        let (team, own_name) = {
            let inner = self.inner.lock().map_err(|error| {
                crate::error_context::contextual_node_error(NodeError::InternalError {}, error)
            })?;
            let settings = inner.app_state.get_app_settings()?;
            let directory = inner.hub_directory_snapshot.lock().map_err(|error| {
                crate::error_context::contextual_node_error(NodeError::InternalError {}, error)
            })?;
            let aliases = settings.as_ref().map_or(&[][..], |settings| &settings.teams.aliases);
            (
                video_team(directory.as_ref(), aliases),
                settings.map(|settings| settings.display_name).unwrap_or_default(),
            )
        };
        let name = name
            .into_iter()
            .chain([own_name.as_str(), device])
            .map(video_name)
            .find(|name| !name.is_empty())
            .ok_or(NodeError::InvalidConfig {})?;
        let request_id = self.ask_hub_for_video(
            crate::app_state::VideoRequestKind::Publish,
            VIDEO_PUBLISH_PREFIX,
            "mission.video.publish",
            json!({ "name": name, "team_uid": team.uid, "device": device }),
        )?;
        Ok((request_id, team))
    }

    pub(crate) fn take_video_publish(
        &self,
        request_id: &str,
    ) -> Result<crate::app_state::VideoRequestState, NodeError> {
        self.take_video_request(request_id, crate::app_state::VideoRequestKind::Publish)
    }

    /// Ends a video that this device sends. The hub refuses one of another device.
    pub(crate) fn unpublish_video(&self, stream_id: &str) -> Result<(), NodeError> {
        if !is_video_stream_id(stream_id) {
            return Err(NodeError::InvalidConfig {});
        }
        self.ask_hub_for_video(
            crate::app_state::VideoRequestKind::Unpublish,
            VIDEO_UNPUBLISH_PREFIX,
            "mission.video.unpublish",
            json!({ "stream_id": stream_id }),
        )
        .map(|_| ())
    }

    fn ask_hub_for_video(
        &self,
        kind: crate::app_state::VideoRequestKind,
        prefix: &str,
        command_type: &str,
        args: JsonValue,
    ) -> Result<String, NodeError> {
        let (hub, identity_hex) = self.library_hub_target()?;
        let command_id = format!("{prefix}{}", map_marker_command_id());
        let fields = library_hub_fields(&identity_hex, command_id.clone(), command_type, args, None)?;
        // Stored before it is queued: the send can fail within milliseconds.
        let now = crate::numeric::u64_to_i64_saturating(now_ms());
        self.with_app_state(|app_state, bus| {
            app_state.start_video_request(&command_id, kind, now)?;
            crate::runtime::emit_video_change(app_state, bus, Some(command_id.clone()));
            Ok(())
        })?;
        let queued = self.queue_bytes_with_class(
            hub,
            b"Video request".to_vec(),
            Some(fields),
            SendMode::DirectOnly {},
            OutboundTrafficClass::Event {},
        );
        if let Err(error) = queued {
            self.with_app_state(|app_state, bus| {
                app_state.finish_video_request(
                    &command_id,
                    &crate::app_state::VideoRequestState::Unsent,
                )?;
                crate::runtime::emit_video_change(app_state, bus, Some(command_id.clone()));
                Ok(())
            })?;
            return Err(error);
        }
        Ok(command_id)
    }
}

/// Asks for the list once after a start, because announcements were missed
/// meanwhile. A radio is spared: there REM asks when the person opens the list.
fn spawn_video_refresh(runtime: &Runtime, node: std::sync::Weak<Mutex<NodeInner>>) {
    runtime.spawn(async move {
        tokio::time::sleep(VIDEO_REFRESH_DELAY).await;
        let Some(inner) = node.upgrade() else {
            return;
        };
        let node = Node { inner };
        if node.library_hub_target().is_ok() && node.has_ip_interface().unwrap_or(false) {
            if let Err(error) = node.refresh_videos() {
                log::warn!("[video] list not asked for: {error}");
            }
        }
    });
}
