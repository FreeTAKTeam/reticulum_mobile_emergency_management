const PICTURE_ID: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const PICTURE_THUMB: &[u8] = &[0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];

fn picture_marker_payload(thumbnail_sha256: &str) -> JsonValue {
    let mut marker = r3akt_map_core::MarkerRecord::create_with_id(
        r3akt_map_core::MarkerDraft {
            marker_type: "picture".into(),
            symbol: "picture".into(),
            name: "Picture".into(),
            category: "picture".into(),
            position: r3akt_map_core::Position::new(44.5, -1.25).expect("position"),
            notes: None,
            origin_rch: "feedfeed".into(),
        },
        "0123456789abcdef0123456789abcdef".into(),
        "local".into(),
        1_763_380_800_000,
    );
    let mut picture = r3akt_map_core::marker_picture::MarkerPicture::parse(&json!({
        "thumbnail": {"media_type": "image/jpeg", "width": 160, "height": 120, "sha256": thumbnail_sha256},
        "captured_at": "2026-11-17T12:00:00Z",
        "crop": "centre"
    }))
    .expect("picture");
    picture.message_id = Some(PICTURE_ID.into());
    marker.picture = Some(picture);
    marker.api_value()
}

/// An RCH team relay: the replica event in field 13 and the JPEG in field 6.
fn picture_relay_fields(payload: &JsonValue, image: Option<&[u8]>) -> Vec<u8> {
    let event = json!({ "event_type": "mission.marker.created", "payload": payload });
    let mut fields = vec![(
        rmpv::Value::from(crate::lxmf_fields::FIELD_EVENT),
        rmpv::ext::to_value(&event).expect("event"),
    )];
    if let Some(image) = image {
        fields.push((
            rmpv::Value::from(6),
            rmpv::Value::Array(vec!["jpg".into(), rmpv::Value::Binary(image.to_vec())]),
        ));
    }
    let mut bytes = Vec::new();
    rmpv::encode::write_value(&mut bytes, &rmpv::Value::Map(fields)).expect("encode");
    bytes
}

fn store_relayed_picture(name: &str, image: Option<&[u8]>) -> crate::app_state::MapMarkerPictureView {
    let storage_dir = prepare_storage_dir(name);
    let store = AppStateStore::new(storage_dir.to_str()).expect("store");
    let payload = picture_marker_payload(&r3akt_map_core::marker_picture::sha256_hex(PICTURE_THUMB));
    store.apply_map_marker_replica(&payload).expect("replica");
    crate::runtime::store_received_marker_picture_thumbnail(
        &store,
        &picture_relay_fields(&payload, image),
    );
    let pictures = store.list_map_marker_pictures().expect("pictures");
    assert_eq!(store.list_map_markers().expect("markers").len(), 1, "the marker always shows");
    pictures
        .get("0123456789abcdef0123456789abcdef")
        .cloned()
        .expect("picture view")
}

#[test]
fn relayed_picture_marker_keeps_its_hash_checked_thumbnail() {
    let view = store_relayed_picture("marker-picture-thumbnail", Some(PICTURE_THUMB));
    assert_eq!(view.message_id.as_deref(), Some(PICTURE_ID));
    assert_eq!((view.thumbnail_width, view.thumbnail_height), (160, 120));
    assert_eq!(view.crop.as_deref(), Some("centre"));
    assert_eq!(
        view.thumbnail_data_url.as_deref(),
        Some(crate::app_state::jpeg_data_url(PICTURE_THUMB).as_str())
    );
}

#[test]
fn mismatching_or_missing_thumbnail_falls_back_but_keeps_the_marker() {
    let tampered = store_relayed_picture("marker-picture-mismatch", Some(&[0xff, 0xd8, 9]));
    assert_eq!(tampered.thumbnail_data_url, None);
    let missing = store_relayed_picture("marker-picture-missing", None);
    assert_eq!(missing.thumbnail_data_url, None);
    assert_eq!(missing.message_id.as_deref(), Some(PICTURE_ID));
}

#[test]
fn picture_get_uses_the_shared_rch_command_shape() {
    let fields = marker_picture_get_fields("abcd", PICTURE_ID, "marker-picture-get-7").expect("fields");
    let commands = r3akt_profile_rch::decode_commands(&fields).expect("commands");
    assert_eq!(commands.len(), 1);
    assert_eq!(commands[0].command_type, "mission.marker.picture.get");
    assert_eq!(commands[0].args, json!({ "message_id": PICTURE_ID }));
    assert_eq!(commands[0].correlation_id.as_deref(), Some(PICTURE_ID));
    assert_eq!(commands[0].command_id, "marker-picture-get-7");
}

fn picture_answer_fields(command_id: &str, status: &str, result: JsonValue, image: Option<&[u8]>) -> Vec<u8> {
    correlated_picture_answer_fields(command_id, PICTURE_ID, status, result, image)
}

fn correlated_picture_answer_fields(
    command_id: &str,
    correlation_id: &str,
    status: &str,
    result: JsonValue,
    image: Option<&[u8]>,
) -> Vec<u8> {
    let envelope = json!({
        "command_id": command_id,
        "status": status,
        "correlation_id": correlation_id,
        "reason_code": (status == "rejected").then_some("unauthorized"),
        "result": result,
    });
    let mut fields = vec![(
        rmpv::Value::from(crate::lxmf_fields::FIELD_RESULTS),
        rmpv::ext::to_value(&envelope).expect("result"),
    )];
    if let Some(image) = image {
        fields.push((
            rmpv::Value::from(6),
            rmpv::Value::Array(vec!["jpg".into(), rmpv::Value::Binary(image.to_vec())]),
        ));
    }
    let mut bytes = Vec::new();
    rmpv::encode::write_value(&mut bytes, &rmpv::Value::Map(fields)).expect("encode");
    bytes
}

#[test]
fn picture_answers_are_read_from_field_10_and_hash_checked() {
    let id = format!("{MARKER_PICTURE_GET_PREFIX}1");
    let image: &[u8] = &[0xff, 0xd8, 0xff, 7, 7, 7];
    let sha = r3akt_map_core::marker_picture::sha256_hex(image);
    let answer = |status: &str, result: JsonValue, image: Option<&[u8]>| {
        crate::runtime::marker_picture_answers(&picture_answer_fields(&id, status, result, image))
    };
    let expected = |status: &str, image: Option<&[u8]>| {
        vec![crate::runtime::MarkerPictureAnswer {
            command_id: id.clone(),
            message_id: Some(PICTURE_ID.to_string()),
            status: status.to_string(),
            image: image.map(<[u8]>::to_vec),
        }]
    };

    assert_eq!(
        answer("result", json!({"status": "ok", "sha256": sha}), Some(image)),
        expected("ok", Some(image))
    );
    assert_eq!(
        answer("result", json!({"status": "ok", "sha256": sha}), Some(&[1, 2])),
        expected("invalid", None)
    );
    for status in ["pending", "unavailable"] {
        assert_eq!(
            answer("result", json!({"status": status, "message_id": PICTURE_ID}), None),
            expected(status, None)
        );
    }
    assert_eq!(
        answer("rejected", json!({"status": "unauthorized"}), None),
        expected("unauthorized", None)
    );
    assert!(answer("accepted", JsonValue::Null, None).is_empty());
    let other = picture_answer_fields("hub-directory-1", "result", json!({"status": "ok"}), None);
    assert!(crate::runtime::marker_picture_answers(&other).is_empty());
}

#[test]
fn picture_get_is_refused_when_autonomous_and_sent_over_a_hub_link_otherwise() {
    let hub = "ef".repeat(16);
    for (name, mode) in [
        ("autonomous", HubMode::Autonomous {}),
        ("semi", HubMode::SemiAutonomous {}),
        ("connected", HubMode::Connected {}),
    ] {
        let storage_dir = prepare_storage_dir(&format!("marker-picture-request-{name}"));
        let node = Node::with_storage_dir(storage_dir.to_str()).expect("node storage");
        let (tx, mut rx) = mpsc::channel(4);
        {
            let mut inner = node.inner.lock().expect("node lock");
            inner
                .app_state
                .apply_map_marker_replica(&picture_marker_payload(&r3akt_map_core::marker_picture::sha256_hex(PICTURE_THUMB)))
                .expect("replica");
            inner.active_config = Some(build_config_fingerprint_for_tests(mode, Some(&hub)));
            *inner.status.lock().expect("status lock") = build_status_for_tests();
            // Connected routing needs an active team directory to reach RCH.
            *inner.hub_directory_snapshot.lock().expect("directory lock") = Some(HubDirectorySnapshot {
                items: vec![crate::types::HubDirectoryPeerRecord {
                    identity: "78".repeat(16),
                    destination_hash: "ab".repeat(16),
                    display_name: None,
                    announce_capabilities: Vec::new(),
                    client_type: Some("rem".into()),
                    registered_mode: None,
                    last_seen: None,
                    status: Some("active".into()),
                }],
                ..HubDirectorySnapshot::yellow_only(123)
            });
            inner.cmd_tx = Some(tx);
        }
        let result = node.request_map_marker_picture("0123456789abcdef0123456789abcdef".into());
        if name == "autonomous" {
            assert!(matches!(result, Err(NodeError::InvalidConfig {})));
            assert!(rx.try_recv().is_err(), "autonomous REM sends nothing");
            continue;
        }
        result.expect("request");
        let Command::SendBytes { destination_hex, send_mode, .. } = rx.try_recv().expect("send")
        else {
            panic!("picture request send");
        };
        assert_eq!(destination_hex, hub);
        assert_eq!(send_mode, SendMode::DirectOnly {}, "{name} uses a link to RCH");

        let shown = || {
            let pictures = node.list_map_marker_pictures().expect("pictures");
            pictures["0123456789abcdef0123456789abcdef"].image_status.clone()
        };
        assert_eq!(shown().as_deref(), Some("requested"));
        // The runtime no longer takes commands: the request cannot even be queued.
        drop(rx);
        node.request_map_marker_picture("0123456789abcdef0123456789abcdef".into())
            .expect_err("nothing takes the request");
        assert_eq!(shown().as_deref(), Some("failed"));
    }
}

/// A store with one relayed picture marker and its thumbnail.
fn picture_store(name: &str) -> (std::path::PathBuf, AppStateStore) {
    let storage_dir = prepare_storage_dir(name);
    let store = AppStateStore::new(storage_dir.to_str()).expect("store");
    let payload = picture_marker_payload(&r3akt_map_core::marker_picture::sha256_hex(PICTURE_THUMB));
    store.apply_map_marker_replica(&payload).expect("replica");
    crate::runtime::store_received_marker_picture_thumbnail(
        &store,
        &picture_relay_fields(&payload, Some(PICTURE_THUMB)),
    );
    (storage_dir, store)
}

fn shown_picture(store: &AppStateStore) -> crate::app_state::MapMarkerPictureView {
    let view = store.list_map_marker_pictures().expect("pictures")["0123456789abcdef0123456789abcdef"].clone();
    assert!(view.thumbnail_data_url.is_some(), "the thumbnail always shows");
    view
}

fn receive_picture_answer(store: &AppStateStore, fields: &[u8]) {
    let answers = crate::runtime::marker_picture_answers(fields);
    assert_eq!(answers.len(), 1, "one answer");
    crate::runtime::store_marker_picture_answer(store, &answers[0]).expect("stored");
}

fn wall_clock_ms() -> i64 {
    crate::numeric::u64_to_i64_saturating(now_ms())
}

/// REM #352: a hub that never answers must not leave the picture waiting forever.
#[test]
fn picture_request_without_an_answer_can_be_retried_after_a_restart() {
    let (storage_dir, store) = picture_store("marker-picture-no-reply");
    let deadline = crate::app_state::MARKER_PICTURE_ANSWER_DEADLINE_MS;
    let started = wall_clock_ms();
    store
        .start_marker_picture_request(PICTURE_ID, "marker-picture-get-1", started)
        .expect("request");
    let waiting = shown_picture(&store);
    assert_eq!(waiting.image_status.as_deref(), Some("requested"));
    assert_eq!(waiting.image_retry_at_ms, Some(started + deadline));

    // The same request, made longer ago than the hub gets to answer.
    store
        .start_marker_picture_request(PICTURE_ID, "marker-picture-get-1", started - deadline)
        .expect("request");
    drop(store);
    let store = AppStateStore::new(storage_dir.to_str()).expect("reopened");
    let over = shown_picture(&store);
    assert_eq!(over.image_status.as_deref(), Some("no_reply"));
    assert_eq!(over.image_retry_at_ms, None);

    // A clock that was set back does not make the user wait for it to catch up.
    store
        .start_marker_picture_request(PICTURE_ID, "marker-picture-get-1", started + 10 * deadline)
        .expect("request");
    assert_eq!(shown_picture(&store).image_status.as_deref(), Some("no_reply"));

    // The answer still counts when it comes after all.
    let late = picture_answer_fields("marker-picture-get-1", "result", json!({"status": "pending"}), None);
    receive_picture_answer(&store, &late);
    assert_eq!(shown_picture(&store).image_status.as_deref(), Some("pending"));
}

#[test]
fn late_picture_answers_leave_the_latest_request_consistent() {
    let (_, store) = picture_store("marker-picture-late");
    let image: &[u8] = &[0xff, 0xd8, 0xff, 7, 7, 7];
    let sha = r3akt_map_core::marker_picture::sha256_hex(image);
    let status = |store: &AppStateStore| shown_picture(store).image_status;
    let answer = |command: &str, status: &str, image: Option<&[u8]>| {
        picture_answer_fields(command, "result", json!({"status": status, "sha256": sha}), image)
    };
    for command in ["marker-picture-get-1", "marker-picture-get-2"] {
        store
            .start_marker_picture_request(PICTURE_ID, command, wall_clock_ms())
            .expect("request");
    }

    // Neither the first request's answer nor its send failure ends the second.
    receive_picture_answer(&store, &answer("marker-picture-get-1", "pending", None));
    assert_eq!(status(&store).as_deref(), Some("requested"));
    assert_eq!(store.fail_marker_picture_request("marker-picture-get-1").expect("fail"), None);
    assert_eq!(status(&store).as_deref(), Some("requested"));

    // Its image is what the user asked for, and stays when the second answers.
    receive_picture_answer(&store, &answer("marker-picture-get-1", "ok", Some(image)));
    assert_eq!(status(&store).as_deref(), Some("ok"));
    receive_picture_answer(&store, &answer("marker-picture-get-2", "unavailable", None));
    assert_eq!(status(&store).as_deref(), Some("ok"));
    assert_eq!(store.marker_picture_image(PICTURE_ID).expect("image").as_deref(), Some(image));
}

#[test]
fn unsent_picture_request_fails_at_once() {
    let (_, store) = picture_store("marker-picture-unsent");
    store
        .start_marker_picture_request(PICTURE_ID, "marker-picture-get-1", wall_clock_ms())
        .expect("request");
    assert_eq!(
        store.fail_marker_picture_request("marker-picture-get-1").expect("fail").as_deref(),
        Some(PICTURE_ID)
    );
    assert_eq!(shown_picture(&store).image_status.as_deref(), Some("failed"));
}

/// Hubs without RCH #346 put the command ID in `correlation_id`, and a
/// refusal from them names no picture at all.
#[test]
fn answers_without_the_picture_id_reach_the_request_that_asked() {
    let (_, store) = picture_store("marker-picture-old-hub");
    let command = "marker-picture-get-1";
    for (status, result, shown) in [
        ("result", json!({"status": "pending", "message_id": PICTURE_ID}), "pending"),
        ("rejected", json!({"status": "unauthorized"}), "unauthorized"),
    ] {
        store
            .start_marker_picture_request(PICTURE_ID, command, wall_clock_ms())
            .expect("request");
        let fields = correlated_picture_answer_fields(command, command, status, result, None);
        receive_picture_answer(&store, &fields);
        assert_eq!(shown_picture(&store).image_status.as_deref(), Some(shown));
    }
}

/// A phone that was stuck on "requested" before this version can retry at once.
#[test]
fn picture_request_from_an_older_version_can_be_retried() {
    let (storage_dir, store) = picture_store("marker-picture-upgrade");
    drop(store);
    rusqlite::Connection::open(storage_dir.join("app_state.db"))
        .expect("db")
        .execute_batch(
            "ALTER TABLE rem_marker_pictures DROP COLUMN requested_at_ms;
             ALTER TABLE rem_marker_pictures DROP COLUMN request_command_id;
             UPDATE rem_marker_pictures SET image_status = 'requested';",
        )
        .expect("1.9.5 table");
    let store = AppStateStore::new(storage_dir.to_str()).expect("upgraded");
    assert_eq!(shown_picture(&store).image_status.as_deref(), Some("no_reply"));
    let late = picture_answer_fields("marker-picture-get-0", "result", json!({"status": "pending"}), None);
    receive_picture_answer(&store, &late);
    assert_eq!(shown_picture(&store).image_status.as_deref(), Some("pending"));
}
