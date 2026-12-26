#[tokio::test]
async fn background_heartbeat_answers_so_android_can_release_its_wake_lock() {
    let _guard = test_lock().lock().await;
    let relay = TcpRelayHandle::start().await;
    let storage = prepare_storage_dir("background_heartbeat");
    let node = Node::new().expect("node storage");
    assert!(matches!(
        node.run_background_heartbeat(),
        Err(NodeError::NotRunning {})
    ));

    node.start(build_config(
        "background-heartbeat",
        storage.as_path(),
        relay.address().as_str(),
    ))
    .expect("start node");
    node.set_app_foreground(false).expect("background");
    let started = std::time::Instant::now();
    node.run_background_heartbeat().expect("heartbeat");
    assert!(started.elapsed() < BACKGROUND_HEARTBEAT_TIMEOUT);

    stop_node(node).await;
    relay.shutdown().await;
}
