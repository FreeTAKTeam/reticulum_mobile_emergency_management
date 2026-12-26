const VIDEO_TEST_HUB: &str = "0123456789abcdef0123456789abcdef";

fn video_answer_fields(
    command_id: &str,
    status: r3akt_profile_rch::CommandResultStatus,
    reason_code: Option<&str>,
    result: serde_json::Value,
) -> Vec<u8> {
    r3akt_profile_rch::encode_results(&[r3akt_profile_rch::CommandResultEnvelope {
        command_id: command_id.to_string(),
        status,
        detail: None,
        reason_code: reason_code.map(str::to_string),
        reason: None,
        required_capabilities: Vec::new(),
        accepted_at: None,
        by_identity: None,
        correlation_id: None,
        result,
    }])
    .unwrap()
}

#[test]
fn hub_video_answers_fill_the_list_and_end_the_request_to_watch() {
    use crate::app_state::{VideoRequestKind, VideoRequestState};
    use r3akt_profile_rch::CommandResultStatus::{Accepted, Completed, Rejected};
    let dir = std::env::temp_dir().join(format!("rem-video-answers-{}", now_ms()));
    let store = AppStateStore::new(Some(dir.to_str().unwrap())).unwrap();
    let now = crate::numeric::u64_to_i64_saturating(now_ms());
    let apply = |fields: &[u8]| apply_video_answers(&store, VIDEO_TEST_HUB, fields, now);

    // As RCH's docs/video-server.md has it, with one entry of a later version.
    let list = serde_json::json!({"status": "ok", "total": 2, "items": [
        {"stream_id": "0011223344556677", "revision": 3, "started_at": 1_763_380_800, "valid_for_minutes": 30,
         "name": "Drone 1", "object_id": "00112233445566778899aabbccddeeff"},
        {"stream_id": 7},
    ]});
    assert_eq!(apply(&video_answer_fields("library-list-1", Completed, None, list.clone())), None);
    store.start_video_request("video-list-1", VideoRequestKind::List, now).unwrap();
    assert_eq!(apply(&video_answer_fields("video-list-1", Accepted, None, serde_json::Value::Null)), None);
    assert_eq!(apply(&video_answer_fields("video-list-1", Completed, None, list)).as_deref(), Some("video-list-1"));
    let videos = store.live_videos(VIDEO_TEST_HUB, now).unwrap();
    assert_eq!(videos.len(), 1);
    assert_eq!(videos[0].name.as_deref(), Some("Drone 1"));
    assert_eq!(videos[0].started_at_ms, 1_763_380_800_000);
    assert_eq!(videos[0].object_id.as_deref(), Some("00112233445566778899aabbccddeeff"));

    for (id, fields, expected) in [
        (
            "video-play-1",
            video_answer_fields("video-play-1", Completed, None, serde_json::json!({"status": "ok", "answer": "v=0"})),
            VideoRequestState::Answered { answer: "v=0".into() },
        ),
        (
            "video-play-2",
            video_answer_fields("video-play-2", Rejected, Some("not_live"), serde_json::Value::Null),
            VideoRequestState::Refused { reason: "not_live".into() },
        ),
        (
            "video-play-3",
            video_answer_fields("video-play-3", Completed, None, serde_json::json!({"status": "ok"})),
            VideoRequestState::Refused { reason: "invalid_answer".into() },
        ),
    ] {
        store.start_video_request(id, VideoRequestKind::Play, now).unwrap();
        assert_eq!(apply(&fields).as_deref(), Some(id));
        assert_eq!(store.take_video_play_request(id, now).unwrap(), expected);
    }
    drop(store);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_delayed_announcement_counts_from_when_the_hub_sent_it() {
    let now = 1_763_380_800_000;
    assert_eq!(video_confirmed_at(Some(1_763_380_000.5), now), 1_763_380_000_500);
    assert_eq!(video_confirmed_at(Some(1_763_390_000.0), now), now, "the hub's clock is ahead");
    for unusable in [None, Some(0.0), Some(-1.0), Some(f64::NAN), Some(f64::INFINITY), Some(f64::MAX)] {
        assert_eq!(video_confirmed_at(unusable, now), now);
    }
}
