fn send_test_telemetry(from: &Node, to: &Node, callsign: &str) -> (String, String) {
    let destination = to.get_status().app_destination_hex;
    let position = TelemetryPositionRecord {
        callsign: callsign.to_owned(),
        lat: 43.9674,
        lon: -66.1261,
        alt: None,
        course: None,
        speed: None,
        accuracy: None,
        updated_at_ms: now_ms(),
    };
    let target = MissionReplicationTarget {
        app_destination_hex: destination.clone(),
        send_mode: SendMode::Auto {},
    };
    let (body, fields) = build_telemetry_replication_payload(&position, &target).unwrap();
    let metadata = parse_mission_sync_metadata(&fields).unwrap();
    from.send_bytes(destination, body, Some(fields), SendMode::Auto {})
        .expect("send telemetry");
    (
        metadata.command_id.expect("command id"),
        metadata.command_type.expect("command type"),
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn telemetry_retry_reaches_a_restarted_peer_over_a_fresh_link() {
    let _guard = test_lock().lock().await;
    let (relay, node_a, node_b) = start_node_pair("stale-link-telemetry").await;
    let config_b = node_b.inner.lock().unwrap().active_config.clone().unwrap();
    let updates = node_a.subscribe_events();
    let (id, kind) = send_test_telemetry(&node_a, &node_b, "WarmLink");
    wait_for_operational_ack(&updates, &id, &kind);

    // The peer process restarts: node A keeps its side of the Link.
    stop_node(node_b).await;
    let node_b = Node::with_storage_dir(config_b.storage_dir.as_deref()).unwrap();
    node_b.start(config_b.to_config()).unwrap();
    wait_until_running(&node_b);

    let (id, kind) = send_test_telemetry(&node_a, &node_b, "StaleLink");
    let mut retried = false;
    wait_for_event(&updates, TEST_TIMEOUT, |event| {
        let NodeEvent::LxmfDelivery { update } = event else {
            return false;
        };
        if update.command_id.as_deref() != Some(id.as_str()) {
            return false;
        }
        assert!(
            !matches!(update.status, crate::types::LxmfDeliveryStatus::TimedOut {}),
            "the retry was lost on the same dead link"
        );
        retried |= update.detail.as_deref() == Some("ack timeout; retrying direct delivery");
        matches!(update.status, crate::types::LxmfDeliveryStatus::Acknowledged {})
    })
    .unwrap_or_else(|| panic!("{kind} was never acknowledged"));
    assert!(retried, "the fixture must lose the first send on the stale link");
    assert!(node_b
        .get_telemetry_positions()
        .unwrap()
        .iter()
        .any(|entry| entry.callsign == "StaleLink"));

    stop_node(node_a).await;
    stop_node(node_b).await;
    relay.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn missing_application_ack_after_a_proof_keeps_the_link() {
    let _guard = test_lock().lock().await;
    let (relay, node_a, node_b) = start_node_pair("proven-telemetry-link").await;
    // A receiver in power saver proves the packet but sends no application ack.
    node_b.inner.lock().unwrap().power_saver_tx.send_replace(true);
    let updates = node_a.subscribe_events();
    let (id, _) = send_test_telemetry(&node_a, &node_b, "ProvenLink");
    let mut proven = false;
    wait_for_event(&updates, TEST_TIMEOUT, |event| {
        match event {
            NodeEvent::PeerChanged { change } => assert!(
                !proven || change.active_link,
                "a proven link was closed: {change:?}"
            ),
            NodeEvent::LxmfDelivery { update }
                if update.command_id.as_deref() == Some(id.as_str()) =>
            {
                proven |= matches!(update.status, crate::types::LxmfDeliveryStatus::Delivered {});
                return matches!(update.status, crate::types::LxmfDeliveryStatus::TimedOut {});
            }
            _ => {}
        }
        false
    })
    .expect("the unacknowledged command times out after its retry");
    assert!(proven, "the fixture must deliver a transport proof");

    stop_node(node_a).await;
    stop_node(node_b).await;
    relay.shutdown().await;
}

fn wait_for_stale_output_link(node: &Node, destination_hex: &str) {
    use reticulum::transport::destination::link::LinkStatus;
    let commands = node.inner.lock().unwrap().cmd_tx.clone().unwrap();
    let deadline = Instant::now() + TEST_TIMEOUT;
    loop {
        let (resp, status) = crossbeam_channel::bounded(1);
        commands
            .try_send(Command::OutputLinkStatus {
                destination_hex: destination_hex.to_owned(),
                resp,
            })
            .unwrap();
        match status.recv_timeout(TEST_TIMEOUT).unwrap() {
            Some(LinkStatus::Stale) => return,
            Some(LinkStatus::Active) if Instant::now() < deadline => {}
            other => panic!("the link never became Stale: {other:?}"),
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn send_to_a_restarted_peer_does_not_wait_on_a_stale_link() {
    let _guard = test_lock().lock().await;
    // The RNode policy waits 75 s for a link, far longer than TEST_TIMEOUT.
    let (relay, node_a, node_b) = start_node_pair_with_profile("stale-status-link", true).await;
    let config_a = node_a.inner.lock().unwrap().active_config.clone().unwrap();
    let destination_a = node_a.get_status().lxmf_destination_hex;
    let updates = node_b.subscribe_events();
    let (id, kind) = send_test_telemetry(&node_b, &node_a, "WarmLink");
    wait_for_operational_ack(&updates, &id, &kind);

    stop_node(node_a).await;
    let node_a = Node::with_storage_dir(config_a.storage_dir.as_deref()).unwrap();
    node_a.start(config_a.to_config()).unwrap();
    wait_until_running(&node_a);
    wait_for_stale_output_link(&node_b, &destination_a);

    // `send_bytes` blocks until the packet is out, so the wait alone would miss a stall.
    let started = Instant::now();
    let (id, kind) = send_test_telemetry(&node_b, &node_a, "AfterStale");
    wait_for_operational_ack(&updates, &id, &kind);
    let elapsed = started.elapsed();
    assert!(elapsed < TEST_TIMEOUT, "the send waited on the Stale link for {elapsed:?}");

    stop_node(node_a).await;
    stop_node(node_b).await;
    relay.shutdown().await;
}
