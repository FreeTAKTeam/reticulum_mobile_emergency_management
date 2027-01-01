#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn chat_over_a_restarted_peers_stale_link_is_delivered_only_after_proof() {
    let _guard = test_lock().lock().await;
    let (relay, node_a, node_b) = start_node_pair("stale-link-chat").await;
    let destination = node_b.get_status().lxmf_destination_hex;
    remove_and_save_again(&node_a, &node_b);
    let config_b = node_b.inner.lock().unwrap().active_config.clone().unwrap();
    let send = |body: &str| {
        node_a
            .send_lxmf(SendLxmfRequest {
                destination_hex: destination.clone(),
                body_utf8: body.to_owned(),
                title: None,
                send_mode: SendMode::Auto {},
            })
            .expect("send chat")
    };
    let state_of = |id: &str| {
        let app_state = node_a.inner.lock().unwrap().app_state.clone();
        app_state.message_for_wire(id).unwrap().unwrap().state
    };
    let wait_delivered = |id: String| async move {
        let deadline = Instant::now() + TEST_TIMEOUT;
        while state_of(&id) != (MessageState::Delivered {}) {
            assert!(
                Instant::now() < deadline,
                "proof must be persisted, state={:?}",
                state_of(&id)
            );
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    wait_delivered(send("warm link")).await;

    // The peer process restarts: node A keeps its side of the Link.
    stop_node(node_b).await;
    let node_b = Node::with_storage_dir(config_b.storage_dir.as_deref()).unwrap();
    let received = node_b.subscribe_events();
    node_b.start(config_b.to_config()).unwrap();
    wait_until_running(&node_b);

    let body = "sent over the stale link";
    let id = send(body);
    assert_eq!(
        state_of(&id),
        MessageState::SentDirect {},
        "the fixture must submit on the stale link, without proof"
    );
    wait_for_event(&received, TEST_TIMEOUT, |event| {
        matches!(event,
            NodeEvent::MessageReceived { message }
                if message.body_utf8 == body && message.message_id_hex == id)
    })
    .expect("the unproven message is sent again on a fresh link, as the same message");
    wait_delivered(id).await;

    stop_node(node_a).await;
    stop_node(node_b).await;
    relay.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn unproven_direct_only_chat_times_out_instead_of_using_custody() {
    let _guard = test_lock().lock().await;
    let (relay, node_a, node_b) = start_node_pair("unproven-direct-chat").await;
    let destination = node_b.get_status().lxmf_destination_hex;
    let received = node_b.subscribe_events();
    let send = |body: &str| {
        node_a
            .send_lxmf(SendLxmfRequest {
                destination_hex: destination.clone(),
                body_utf8: body.to_owned(),
                title: None,
                send_mode: SendMode::DirectOnly {},
            })
            .expect("send chat")
    };
    send("warm link");
    wait_for_event(&received, TEST_TIMEOUT, |event| {
        matches!(event, NodeEvent::MessageReceived { .. })
    })
    .expect("fixture has an established Link");
    stop_node(node_b).await;

    let updates = node_a.subscribe_events();
    let id = send("nobody is there");
    wait_for_event(&updates, TEST_TIMEOUT, |event| {
        matches!(event,
            NodeEvent::MessageUpdated { message }
                if message.message_id_hex == id
                    && matches!(message.state, MessageState::TimedOut {}))
    })
    .expect("an unproven direct-only message is shown as not delivered");
    assert!(node_a.list_local_propagation().unwrap().is_empty());
    stop_node(node_a).await;
    relay.shutdown().await;
}

/// Removal ignores every alias of a peer; one left over refuses custody for the saved peer.
fn remove_and_save_again(node: &Node, peer: &Node) {
    let status = peer.get_status();
    let app_state = node.inner.lock().unwrap().app_state.clone();
    let saved = SavedPeerRecord {
        destination_hex: status.lxmf_destination_hex.clone(),
        label: None,
        saved_at_ms: 1,
        identity_hex: Some(status.identity_hex.clone()),
        lxmf_destination_hex: Some(status.lxmf_destination_hex.clone()),
        app_data: None,
        display_name: None,
        last_route_seen_at_ms: None,
        last_hops: None,
        circle_tier: CircleTier::default(),
    };
    app_state
        .add_ignored_peer_destinations(&[status.app_destination_hex])
        .unwrap();
    node.set_saved_peers(vec![saved.clone()]).unwrap();
    node.set_saved_peers(Vec::new()).unwrap();
    let ignored = app_state.get_ignored_peer_destinations().unwrap();
    assert!(
        ignored.contains(&status.identity_hex),
        "the fixture must ignore an alias, ignored={ignored:?}"
    );
    node.set_saved_peers(vec![saved]).unwrap();
    assert_eq!(
        app_state.get_ignored_peer_destinations().unwrap(),
        Vec::<String>::new()
    );
}
