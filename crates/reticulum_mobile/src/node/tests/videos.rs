fn video_test_interface(kind: &str) -> crate::InterfaceStatusRecord {
    crate::InterfaceStatusRecord {
        interface_hex: "ab".repeat(16),
        label: kind.into(),
        kind: kind.into(),
        state: "connected".into(),
        last_error: None,
        rx_packets: 0,
        rx_bytes: 0,
        last_activity_ms: 0,
    }
}

fn video_test_node(name: &str, mode: HubMode, hub: &str) -> (Node, mpsc::Receiver<Command>) {
    let storage_dir = prepare_storage_dir(name);
    let node = Node::with_storage_dir(storage_dir.to_str()).expect("node storage");
    let (tx, rx) = mpsc::channel(4);
    {
        let mut inner = node.inner.lock().expect("node lock");
        inner.active_config = Some(build_config_fingerprint_for_tests(mode, Some(hub)));
        *inner.status.lock().expect("status lock") = build_status_for_tests();
        inner.cmd_tx = Some(tx);
    }
    (node, rx)
}

#[test]
fn video_requests_go_to_the_hub_over_a_link_and_tell_what_became_of_them() {
    use crate::app_state::VideoRequestState;
    let hub = "ef".repeat(16);
    let (node, mut rx) = video_test_node("video-requests", HubMode::SemiAutonomous {}, &hub);
    assert!(node.list_videos().expect("list").request.is_none());

    node.refresh_videos().expect("list request");
    let request = node.request_video_play("0011223344556677", "v=0 offer").expect("play request");
    for (command_type, args) in [
        ("mission.video.list", json!({})),
        ("mission.video.play", json!({"stream_id": "0011223344556677", "offer": "v=0 offer"})),
    ] {
        let Command::SendBytes { destination_hex, send_mode, fields_bytes, .. } =
            rx.try_recv().expect("send")
        else {
            panic!("video request send");
        };
        assert_eq!(destination_hex, hub);
        assert_eq!(send_mode, SendMode::DirectOnly {});
        let sent = r3akt_profile_rch::decode_commands(&fields_bytes.expect("fields")).expect("commands");
        assert_eq!((sent[0].command_type.as_str(), &sent[0].args), (command_type, &args));
    }
    assert_eq!(node.take_video_play(&request).expect("state"), VideoRequestState::Waiting);
    let listing = node.list_videos().expect("list");
    assert!(listing.hub);
    let shown = serde_json::to_value(&listing).expect("json");
    assert_eq!(shown.pointer("/request/state"), Some(&json!("waiting")));
    assert!(shown.pointer("/request/askedAtMs").is_some_and(JsonValue::is_i64));

    for (stream_id, offer) in [("0011", "v=0"), ("not hex", "v=0"), ("0011223344556677", " ")] {
        assert!(matches!(node.request_video_play(stream_id, offer), Err(NodeError::InvalidConfig {})));
    }
    assert!(rx.try_recv().is_err(), "a bad request is not sent");

    drop(rx);
    node.refresh_videos().expect_err("nothing takes the request");
    let request = node.list_videos().expect("list").request.expect("request");
    assert_eq!(request.state, VideoRequestState::Unsent);
}

#[test]
fn autonomous_rem_has_no_videos_and_asks_nobody() {
    let hub = "ef".repeat(16);
    let (node, mut rx) = video_test_node("video-autonomous", HubMode::Autonomous {}, &hub);
    assert!(!node.list_videos().expect("list").hub);
    assert!(matches!(node.refresh_videos(), Err(NodeError::InvalidConfig {})));
    assert!(rx.try_recv().is_err());
}

#[test]
fn a_radio_is_no_network_for_video() {
    let hub = "ef".repeat(16);
    let (node, _rx) = video_test_node("video-network", HubMode::Connected {}, &hub);
    let network_with = |kinds: &[&str]| {
        let inner = node.inner.lock().expect("node lock");
        let mut status = inner.status.lock().expect("status lock");
        status.running = true;
        status.interfaces = kinds.iter().map(|kind| video_test_interface(kind)).collect();
        drop(status);
        drop(inner);
        node.list_videos().expect("list").network
    };
    assert!(!network_with(&[]));
    assert!(!network_with(&["rnode", "rnode_ble"]));
    assert!(network_with(&["rnode", "tcp_client"]));
}

#[test]
fn a_video_of_this_device_is_named_and_asked_for_once() {
    use crate::app_state::VideoRequestState;
    let hub = "ef".repeat(16);
    let (node, mut rx) = video_test_node("video-publish", HubMode::SemiAutonomous {}, &hub);
    let mut sent = || {
        let Command::SendBytes { destination_hex, fields_bytes, .. } = rx.try_recv().expect("send")
        else {
            panic!("video request send");
        };
        assert_eq!(destination_hex, hub);
        let command = r3akt_profile_rch::decode_commands(&fields_bytes.expect("fields"))
            .expect("commands")
            .remove(0);
        (command.command_type, command.args)
    };
    // Named by the plugin, and cut to what the hub takes without breaking a letter.
    let (request, team) = node
        .request_video_publish("binox", Some("  Équipe forêt nord-ouest n°7 "))
        .expect("publish request");
    assert!(request.starts_with(VIDEO_PUBLISH_PREFIX));
    assert_eq!((team.uid.as_str(), team.team_name.as_str()), (YELLOW_TEAM_UID, "YELLOW"));
    assert_eq!(
        sent(),
        (
            "mission.video.publish".to_string(),
            json!({"name": "Équipe forêt nord-oues", "team_uid": YELLOW_TEAM_UID, "device": "binox"})
        )
    );
    // Without a name of a plugin or a person it is still a valid one.
    node.request_video_publish("camera", None).expect("publish request");
    assert_eq!(sent().1["name"], "camera");
    assert_eq!(node.take_video_publish(&request).expect("state"), VideoRequestState::Waiting);
    assert_eq!(
        node.take_video_play(&request).expect("state"),
        VideoRequestState::Lost,
        "an address is no answer for a player"
    );

    node.unpublish_video("0011223344556677").expect("unpublish");
    assert_eq!(
        sent(),
        ("mission.video.unpublish".to_string(), json!({"stream_id": "0011223344556677"}))
    );
    assert!(matches!(node.unpublish_video("0011"), Err(NodeError::InvalidConfig {})));
    assert!(rx.try_recv().is_err());
}

#[test]
fn a_video_names_its_team_as_rem_does() {
    let blue = "43341e5c822d99857fa6e8641f2ca9c0";
    let mut directory = HubDirectorySnapshot::yellow_only(0);
    directory.active_team_uid = blue.to_string();
    let named = |directory: &HubDirectorySnapshot, aliases: &[crate::types::TeamAliasRecord]| {
        let team = video_team(Some(directory), aliases);
        (team.color, team.team_name)
    };
    let expected = |name: &str| ("BLUE".to_string(), name.to_string());
    assert_eq!(named(&directory, &[]), expected("BLUE"), "not in the hub's list");
    directory.teams.push(crate::types::HubTeamRecord {
        uid: blue.to_string(),
        color: "BLUE".to_string(),
        team_name: "Harbour".to_string(),
    });
    assert_eq!(named(&directory, &[]), expected("Harbour"));
    let alias = |uid: &str, alias: &str| crate::types::TeamAliasRecord {
        team_uid: uid.to_string(),
        alias: alias.to_string(),
    };
    assert_eq!(named(&directory, &[alias(YELLOW_TEAM_UID, "Home")]), expected("Harbour"));
    assert_eq!(named(&directory, &[alias(blue, "Boats")]), expected("Boats"));
}
