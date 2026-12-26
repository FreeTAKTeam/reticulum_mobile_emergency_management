#[test]
fn background_work_is_due_by_wall_time() {
    let interval = Duration::from_secs(300);
    let last = 1_000_000;
    assert_eq!(
        cadence_remaining(last, last + 100_000, interval),
        Duration::from_secs(200)
    );
    assert!(cadence_remaining(last, last + 300_000, interval).is_zero());
    assert!(
        cadence_remaining(last, last - 1, interval).is_zero(),
        "a clock set backwards must not stall the work"
    );
}

#[tokio::test]
async fn unreachable_peers_back_off_further_in_the_background() {
    let destination = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let target = ManagedPeerLinkTarget {
        destination_hex: destination.to_string(),
        kind: ManagedPeerLinkKind::LxmfDelivery,
    };
    let (background_tx, background_rx) = watch::channel(false);
    let links = ManagedPeerLinks {
        background_rx: Some(background_rx),
        ..ManagedPeerLinks::default()
    };
    links.add_desired(target.clone()).await;
    for (background, longest_wait_ms) in [(false, 60_000), (true, 900_000)] {
        background_tx.send_replace(background);
        for _ in 0..12 {
            links.finish_reconnect(&target, Err("timeout".into())).await;
        }
        let wait_ms = links.failures.lock().await[destination]
            .next_retry_at_ms
            .saturating_sub(now_ms());
        assert!(
            wait_ms <= longest_wait_ms && wait_ms > longest_wait_ms - 5_000,
            "background={background} wait_ms={wait_ms}"
        );
    }

    links.clear_all_failures().await;
    assert_eq!(links.desired_targets().await, vec![target]);
}

#[tokio::test]
async fn a_connected_interface_is_not_probed_again() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("listener");
    let endpoints = vec![listener.local_addr().expect("address").to_string()];
    let interface = AddressHash::new_from_slice(&[1u8; 16]);
    let registry: ActiveInterfaceRegistry = Arc::new(TokioMutex::new(HashMap::from([(
        interface,
        new_interface_status(interface, endpoints[0].clone(), "connected"),
    )])));

    assert!(tcp_data_path_up(&registry, &endpoints).await);
    let accepted = tokio::time::timeout(Duration::from_millis(100), listener.accept()).await;
    assert!(accepted.is_err(), "no second connection to the server");

    registry.lock().await.clear();
    assert!(tcp_data_path_up(&registry, &endpoints).await);
    listener.accept().await.expect("probe while disconnected");
}
