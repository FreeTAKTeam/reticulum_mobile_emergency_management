use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};

pub(crate) const COMMUNITY_MISSION_UID: &str = "rem-community";
pub(crate) const COMMUNITY_TOPIC: &str = "rem.community-status.v1";
/// Still sent: phones on 1.9.5 and older accept only B04 (issue #417).
pub(crate) const COMMUNITY_PREFIX: &str = "MECP/2/B04";
/// MECP v1.5.0 Private Use code (SPEC §6.5); `rem` is the app designator (§6.1).
const COMMUNITY_PRIVATE_USE_CODE: &str = "MECP/2/U04";
const REM_APP_DESIGNATOR: &str = "rem";
const COMMUNITY_PAYLOAD_PREFIX: &str = "REMCS1:";
const COMMUNITY_MAX_FUTURE_MS: u64 = 5 * 60 * 1_000;
const COMMUNITY_MAX_AGE_MS: u64 = 7 * 24 * 60 * 60 * 1_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct CommunityStatusPayloadV1 {
    a: u8,
    b: bool,
    c: u8,
    h: String,
    n: String,
    p: u8,
    r: Vec<String>,
    s: HouseholdStatus,
    u: u64,
    v: u8,
}

fn normalize_household_id(raw: &str) -> Result<String, NodeError> {
    let household_id = raw.trim().to_ascii_lowercase();
    if household_id.len() != 16 || !household_id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(crate::error_context::invalid_config(
            "household ID must be exactly 16 hexadecimal characters",
        ));
    }
    Ok(household_id)
}

/// The standard household name used whenever the operator leaves it blank:
/// `Household <call sign>`, capped at the 64-character profile limit.
pub(crate) fn default_household_name(display_name: &str) -> String {
    let call_sign = display_name.split_whitespace().collect::<Vec<_>>().join(" ");
    let name = if call_sign.is_empty() {
        "Household".to_string()
    } else {
        format!("Household {call_sign}")
    };
    name.chars().take(64).collect::<String>().trim_end().to_string()
}

/// The household ID derived from the node's own app destination (first 16 hex).
pub(crate) fn household_id_from_app_destination(app_destination_hex: &str) -> Option<String> {
    let normalized = app_destination_hex.trim().to_ascii_lowercase();
    (normalized.len() >= 16 && normalized.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then(|| normalized[..16].to_string())
}

/// Fills the standard defaults so a household profile never stays empty: a blank
/// name becomes `Household <call sign>` and a blank ID becomes the node's own
/// destination prefix as soon as the identity is known.
pub(crate) fn apply_household_defaults(
    community: &mut CommunitySettingsRecord,
    display_name: &str,
    app_destination_hex: &str,
) {
    if community.household_name.trim().is_empty() {
        community.household_name = default_household_name(display_name);
    }
    if community.household_id.trim().is_empty() {
        if let Some(household_id) = household_id_from_app_destination(app_destination_hex) {
            community.household_id = household_id;
        }
    }
}

fn local_app_destination_hex(inner: &NodeInner) -> String {
    inner
        .status
        .lock()
        .map(|status| status.app_destination_hex.clone())
        .unwrap_or_default()
}

/// Normalizes the community record for persistence. The household ID may still
/// be empty before the node has started for the first time (no identity yet);
/// every other field is validated exactly like a published profile.
pub(crate) fn normalize_stored_community_settings(
    settings: &CommunitySettingsRecord,
) -> Result<CommunitySettingsRecord, NodeError> {
    let household_id = if settings.household_id.trim().is_empty() {
        String::new()
    } else {
        normalize_household_id(&settings.household_id)?
    };
    normalize_profile_fields(settings, household_id)
}

fn normalize_community_settings(
    settings: &CommunitySettingsRecord,
) -> Result<CommunitySettingsRecord, NodeError> {
    let household_id = normalize_household_id(&settings.household_id)?;
    normalize_profile_fields(settings, household_id)
}

fn normalize_profile_fields(
    settings: &CommunitySettingsRecord,
    household_id: String,
) -> Result<CommunitySettingsRecord, NodeError> {
    let household_name = settings.household_name.trim().to_string();
    if !(1..=64).contains(&household_name.chars().count()) {
        return Err(crate::error_context::invalid_config(
            "household name is required (1 to 64 characters) when a household profile is set",
        ));
    }
    if settings.adults > 20 || settings.children > 20 || settings.pets > 20 {
        return Err(crate::error_context::invalid_config(
            "household adults, children and pets must each be 20 or fewer",
        ));
    }
    let mut roles = Vec::new();
    for raw in &settings.role_badges {
        let role = raw.split_whitespace().collect::<Vec<_>>().join(" ");
        if !(1..=24).contains(&role.chars().count()) {
            return Err(crate::error_context::invalid_config(
                "each role badge must be 1 to 24 characters",
            ));
        }
        if !roles.iter().any(|existing: &String| existing.eq_ignore_ascii_case(&role)) {
            roles.push(role);
        }
    }
    if roles.len() > 5 {
        return Err(crate::error_context::invalid_config(
            "at most five role badges are allowed",
        ));
    }
    Ok(CommunitySettingsRecord {
        household_id,
        household_name,
        adults: settings.adults,
        children: settings.children,
        pets: settings.pets,
        role_badges: roles,
        status: settings.status,
        preferred_map_layer: settings.preferred_map_layer,
    })
}

fn encode_community_status_body(
    settings: &CommunitySettingsRecord,
    saver_active: bool,
    updated_at_ms: u64,
) -> Result<String, NodeError> {
    let normalized = normalize_community_settings(settings)?;
    let payload = CommunityStatusPayloadV1 {
        a: normalized.adults,
        b: saver_active,
        c: normalized.children,
        h: normalized.household_id.clone(),
        n: normalized.household_name,
        p: normalized.pets,
        r: normalized.role_badges,
        s: normalized.status,
        u: updated_at_ms,
        v: 1,
    };
    let canonical = serde_json::to_vec(&payload)
        .map_err(|error| crate::error_context::contextual_node_error(NodeError::InternalError {}, error))?;
    Ok(format!(
        "{COMMUNITY_PREFIX} #HH_{} {COMMUNITY_PAYLOAD_PREFIX}{}",
        payload.h,
        URL_SAFE_NO_PAD.encode(canonical)
    ))
}

/// The tokens after the code of a `MECP/2/B04` or `MECP/2/U04 rem` body.
fn community_status_fields(body: &str) -> Option<std::str::SplitWhitespace<'_>> {
    let mut parts = body.split_whitespace();
    match parts.next()? {
        COMMUNITY_PREFIX => {}
        COMMUNITY_PRIVATE_USE_CODE if parts.next() == Some(REM_APP_DESIGNATOR) => {}
        _ => return None,
    }
    Some(parts)
}

pub(crate) fn is_community_status_body(body: &str) -> bool {
    community_status_fields(body).is_some()
}

fn parse_community_status_body(
    body: &str,
    now_ms: u64,
) -> Result<CommunityStatusPayloadV1, NodeError> {
    parse_community_status_body_with_staleness(body, now_ms, false)
}

fn parse_community_status_body_with_staleness(
    body: &str,
    now_ms: u64,
    allow_stale: bool,
) -> Result<CommunityStatusPayloadV1, NodeError> {
    let mut parts = community_status_fields(body).ok_or(NodeError::InvalidConfig {})?;
    let tag = parts.next().ok_or(NodeError::InvalidConfig {})?;
    let encoded = parts
        .next()
        .and_then(|value| value.strip_prefix(COMMUNITY_PAYLOAD_PREFIX))
        .ok_or(NodeError::InvalidConfig {})?;
    if parts.next().is_some() {
        return Err(NodeError::InvalidConfig {});
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(encoded)
        .map_err(|_| NodeError::InvalidConfig {})?;
    let payload: CommunityStatusPayloadV1 =
        serde_json::from_slice(&bytes).map_err(|_| NodeError::InvalidConfig {})?;
    let canonical = serde_json::to_vec(&payload).map_err(|_| NodeError::InternalError {})?;
    if bytes != canonical {
        return Err(NodeError::InvalidConfig {});
    }
    if payload.v != 1 || tag != format!("#HH_{}", payload.h) {
        return Err(NodeError::InvalidConfig {});
    }
    let settings = CommunitySettingsRecord {
        household_id: payload.h.clone(),
        household_name: payload.n.clone(),
        adults: payload.a,
        children: payload.c,
        pets: payload.p,
        role_badges: payload.r.clone(),
        status: payload.s,
        preferred_map_layer: PreferredMapLayer::Base {},
    };
    normalize_community_settings(&settings)?;
    if payload.u > now_ms.saturating_add(COMMUNITY_MAX_FUTURE_MS)
        || (!allow_stale && now_ms.saturating_sub(payload.u) > COMMUNITY_MAX_AGE_MS)
    {
        return Err(NodeError::InvalidConfig {});
    }
    Ok(payload)
}

fn community_event_for(
    source_identity: &str,
    source_name: Option<String>,
    settings: &CommunitySettingsRecord,
    saver_active: bool,
    updated_at_ms: u64,
) -> Result<EventProjectionRecord, NodeError> {
    let source_identity = normalize_hex_32(source_identity).ok_or(NodeError::InvalidConfig {})?;
    Ok(EventProjectionRecord {
        uid: format!("rem-community-status-v1:{source_identity}"),
        command_id: format!("community-status-{updated_at_ms}"),
        source_identity,
        source_display_name: source_name,
        timestamp: updated_at_ms.to_string(),
        command_type: "event.create".to_string(),
        mission_uid: COMMUNITY_MISSION_UID.to_string(),
        content: encode_community_status_body(settings, saver_active, updated_at_ms)?,
        callsign: settings.household_name.clone(),
        server_time: None,
        client_time: None,
        keywords: vec!["B04".to_string(), COMMUNITY_TOPIC.to_string()],
        content_hashes: Vec::new(),
        updated_at_ms,
        deleted_at_ms: None,
        correlation_id: None,
        topics: vec![COMMUNITY_TOPIC.to_string()],
        latitude: None,
        longitude: None,
    })
}

fn community_payload_matches(
    existing: &EventProjectionRecord,
    settings: &CommunitySettingsRecord,
    saver_active: bool,
    now_ms: u64,
) -> Result<bool, NodeError> {
    let payload = parse_community_status_body_with_staleness(&existing.content, now_ms, true)?;
    let settings = normalize_community_settings(settings)?;
    Ok(payload.a == settings.adults
        && payload.b == saver_active
        && payload.c == settings.children
        && payload.h == settings.household_id
        && payload.n == settings.household_name
        && payload.p == settings.pets
        && payload.r == settings.role_badges
        && payload.s == settings.status)
}

pub(crate) fn community_event_is_newer(
    existing: Option<&EventProjectionRecord>,
    incoming: &EventProjectionRecord,
    now_ms: u64,
) -> Result<bool, NodeError> {
    let incoming_payload = parse_community_status_body(&incoming.content, now_ms)?;
    if incoming.mission_uid != COMMUNITY_MISSION_UID
        || incoming.command_type != "event.create"
        || incoming.source_identity.is_empty()
        || incoming.uid != format!("rem-community-status-v1:{}", incoming.source_identity)
    {
        return Err(NodeError::InvalidConfig {});
    }
    let Some(existing) = existing else { return Ok(true) };
    let existing_payload =
        parse_community_status_body_with_staleness(&existing.content, now_ms, true)?;
    Ok(incoming_payload.u > existing_payload.u)
}

impl Node {
    pub fn get_community_statuses(
        &self,
    ) -> Result<Vec<CommunityStatusProjectionRecord>, NodeError> {
        let inner = self.inner.lock().map_err(|error| {
            crate::error_context::contextual_node_error(NodeError::InternalError {}, error)
        })?;
        let current_time_ms = now_ms();
        Ok(inner
            .app_state
            .get_events()?
            .into_iter()
            .filter_map(|record| {
                if record.mission_uid != COMMUNITY_MISSION_UID
                    || record.command_type != "event.create"
                    || record.deleted_at_ms.is_some()
                    || !record.topics.iter().any(|topic| topic == COMMUNITY_TOPIC)
                    || record.uid
                        != format!("rem-community-status-v1:{}", record.source_identity)
                {
                    return None;
                }
                let payload = parse_community_status_body(&record.content, current_time_ms).ok()?;
                Some(CommunityStatusProjectionRecord {
                    household_id: payload.h,
                    household_name: payload.n,
                    adults: payload.a,
                    children: payload.c,
                    pets: payload.p,
                    role_badges: payload.r,
                    status: payload.s,
                    saver_active: payload.b,
                    updated_at_ms: payload.u,
                    source_identity: record.source_identity,
                })
            })
            .collect())
    }

    /// Republishes this phone's B04 for the stored profile. Refused unless this
    /// phone reports for the household, so one household has one B04 sender.
    pub fn publish_community_status(&self) -> Result<EventProjectionRecord, NodeError> {
        let (event, should_publish, traffic_class) = {
            let mut inner = self.inner.lock().map_err(|error| {
                crate::error_context::contextual_node_error(NodeError::InternalError {}, error)
            })?;
            ensure_this_phone_reports(&inner.app_state)?;
            let mut settings = inner
                .app_state
                .get_app_settings()?
                .ok_or(NodeError::InvalidConfig {})?;
            apply_household_defaults(
                &mut settings.community,
                &settings.display_name,
                &local_app_destination_hex(&inner),
            );
            let (event, should_publish) =
                prepare_community_status_event(&inner, &settings.community)?;
            let traffic_class = if inner.power_state.saver_active
                && inner.community_status_sent_in_saver
            {
                OutboundTrafficClass::Event {}
            } else {
                if inner.power_state.saver_active && inner.cmd_tx.is_some() {
                    inner.community_status_sent_in_saver = true;
                }
                OutboundTrafficClass::CommunityStatus {}
            };
            (event, should_publish, traffic_class)
        };
        if should_publish {
            // Battery broadcasts run on Android's main thread; only enqueue the fan-out.
            self.upsert_event_queued(event.clone(), traffic_class)?;
        }
        Ok(event)
    }
}

/// Builds the next B04 record for `community`, timestamped after the stored one,
/// and whether it differs from what peers already have.
fn prepare_community_status_event(
    inner: &NodeInner,
    community: &CommunitySettingsRecord,
) -> Result<(EventProjectionRecord, bool), NodeError> {
    let (identity_hex, node_name) = {
        let status = inner.status.lock().map_err(|error| {
            crate::error_context::contextual_node_error(NodeError::InternalError {}, error)
        })?;
        (status.identity_hex.clone(), status.name.clone())
    };
    let existing = inner
        .app_state
        .get_events()?
        .into_iter()
        .find(|record| record.uid == format!("rem-community-status-v1:{identity_hex}"));
    let current_time_ms = now_ms();
    let updated_at_ms = existing
        .as_ref()
        .and_then(|record| {
            parse_community_status_body_with_staleness(&record.content, current_time_ms, true).ok()
        })
        .map_or(current_time_ms, |payload| {
            current_time_ms.max(payload.u.saturating_add(1))
        });
    let saver_active = inner.power_state.saver_active;
    let event = community_event_for(
        &identity_hex,
        Some(node_name),
        community,
        saver_active,
        updated_at_ms,
    )?;
    let should_publish = existing
        .as_ref()
        .map(|record| {
            community_payload_matches(record, community, saver_active, current_time_ms)
                .map(|matches| !matches)
        })
        .transpose()?
        .unwrap_or(true);
    Ok((event, should_publish))
}
