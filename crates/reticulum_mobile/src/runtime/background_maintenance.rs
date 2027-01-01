fn spawn_peer_maintenance_tasks(
    state: &NodeRuntimeState,
    bus: &EventBus,
    power_saver_rx: watch::Receiver<bool>,
) {
    // Peer freshness/relay maintenance.
    {
        let bus = bus.clone();
        let state = state.clone();
        let power_saver_rx = power_saver_rx.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(5));
            loop {
                interval.tick().await;
                refresh_peer_snapshot(&state).await;
                if !*power_saver_rx.borrow() {
                    sync_auto_propagation_node(&state, &bus).await;
                }
                spawn_local_custody_recovery(&state, &bus, None);
            }
        });
    }

    // Saved peer route maintenance. Passive announces are opportunistic; keep
    // asking the transport for managed peers so late or asymmetric mesh routes
    // can still be resolved without changing global node readiness.
    {
        let bus = bus.clone();
        let state = state.clone();
        let power_saver_rx = power_saver_rx.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(SAVED_PEER_ROUTE_REFRESH_INTERVAL);
            interval.tick().await;
            let mut last_refresh_ms = now_ms();
            loop {
                interval.tick().await;
                if *power_saver_rx.borrow() {
                    continue;
                }
                let now = now_ms();
                if *state.background_rx.borrow()
                    && !cadence_remaining(last_refresh_ms, now, BACKGROUND_PEER_RETRY_INTERVAL)
                        .is_zero()
                {
                    continue;
                }
                last_refresh_ms = now;
                let destinations = {
                    let messaging = state.messaging.lock().await;
                    saved_peer_destinations_needing_route_refresh(&messaging)
                };
                if !destinations.is_empty() {
                    info!(
                        "[announce] saved peer route refresh destinations={}",
                        destinations.join(","),
                    );
                }
                for destination_hex in destinations {
                    if let Ok(destination) = parse_address_hash(destination_hex.as_str()) {
                        state.transport.request_path(&destination, None, None).await;
                    }
                    spawn_managed_peer_resolution(state.clone(), bus.clone(), destination_hex);
                }
            }
        });
    }

    // Keep desired peer links warm. Fresh REM-capable LXMF delivery announces
    // add desired link targets; explicit disconnect removes them.
    {
        let bus = bus.clone();
        let state = state.clone();
        let power_saver_rx = power_saver_rx.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(SAVED_PEER_LINK_MAINTENANCE_INTERVAL);
            let mut was_background = false;
            loop {
                interval.tick().await;
                let background = *state.background_rx.borrow();
                if was_background && !background {
                    state.managed_peer_links.clear_all_failures().await;
                }
                was_background = background;
                if !*power_saver_rx.borrow() {
                    maintain_managed_peer_links_once(&state, &bus).await;
                }
            }
        });
    }
}

/// Time left until work last done at `last_ms` is due again. Uses wall time because
/// Tokio's clock stops while Android suspends the CPU.
fn cadence_remaining(last_ms: u64, now_ms: u64, interval: Duration) -> Duration {
    // A clock set backwards makes the work due now instead of stalling it.
    now_ms.checked_sub(last_ms).map_or(Duration::ZERO, |elapsed| {
        interval.saturating_sub(Duration::from_millis(elapsed))
    })
}

fn spawn_propagation_maintenance_task(state: &NodeRuntimeState, bus: &EventBus) {
    // Propagation receive maintenance. Relay sends are store-and-forward, so
    // receivers must poll the selected relay even when nobody taps Sync.
    let bus = bus.clone();
    let state = state.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(AUTO_PROPAGATION_SYNC_INTERVAL);
        loop {
            interval.tick().await;
            tokio::spawn(run_due_propagation_sync(state.clone(), bus.clone()));
        }
    });
}

async fn run_due_propagation_sync(state: NodeRuntimeState, bus: EventBus) {
    if *state.power_saver_rx.borrow() {
        return;
    }
    let requested_at_ms = now_ms();
    let last_sync_ms = state.last_propagation_sync_ms.load(Ordering::Acquire);
    if *state.background_rx.borrow()
        && !cadence_remaining(
            last_sync_ms,
            requested_at_ms,
            BACKGROUND_PROPAGATION_SYNC_INTERVAL,
        )
        .is_zero()
    {
        return;
    }
    // Automatic relay polling can fan out across several candidates.
    // Do not put that background workload on an RNode-only LoRa link;
    // explicit propagation sync and direct sends remain available; a
    // relay-capable interface resumes polling as soon as it is active.
    if !has_active_relay_transport_interface(&state).await {
        return;
    }
    sync_auto_propagation_node(&state, &bus).await;
    let Some(relay_hex) = state.active_propagation_node_hex.lock().await.clone() else {
        return;
    };
    if state
        .propagation_sync_inflight
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    state
        .last_propagation_sync_ms
        .store(requested_at_ms, Ordering::Release);
    info!(
        "[sync] automatic propagation sync scheduled relay={relay_hex} limit={AUTO_PROPAGATION_SYNC_LIMIT}"
    );
    run_propagation_sync_job(
        state,
        bus,
        Some(AUTO_PROPAGATION_SYNC_LIMIT),
        requested_at_ms,
        relay_hex,
    )
    .await;
}

/// Runs what fell due while the CPU was suspended, then answers so Android can
/// release its wake lock.
fn spawn_background_heartbeat(
    state: &NodeRuntimeState,
    bus: &EventBus,
    resp: cb::Sender<Result<(), NodeError>>,
) {
    state.announce_heartbeat.notify_one();
    let sync = run_due_propagation_sync(state.clone(), bus.clone());
    tokio::spawn(async move {
        tokio::join!(sync, tokio::time::sleep(BACKGROUND_HEARTBEAT_MIN_AWAKE));
        let _ = resp.send(Ok(()));
    });
}

fn spawn_receipt_listener(
    state: &NodeRuntimeState,
    bus: &EventBus,
    mut receipt_rx: mpsc::UnboundedReceiver<String>,
) {
    let bus = bus.clone();
    let sdk = state.sdk.clone();
    let state = state.clone();
    tokio::spawn(async move {
        while let Some(message_id_hex) = receipt_rx.recv().await {
            if let Some(store) = &state.sdk.local_propagation {
                if let Ok(Some(record)) = store.message(&message_id_hex) {
                    if !record.state.terminal() {
                        let _ = store.delivered(&record.transient_id, &message_id_hex, false,
                            crate::numeric::u64_to_i64_saturating(now_ms() / 1000));
                        let _ = publish_local_custody(&state, &bus).await;
                    }
                    continue;
                }
            }
            let maybe_record = state
                .messaging
                .lock()
                .await
                .update_message_delivery_state(sdkmsg::MessageDeliveryUpdate {
                    message_id_hex: message_id_hex.as_str(),
                    state: Some(sdkmsg::MessageState::Delivered),
                    transport_state: Some(sdkmsg::TransportDeliveryState::TransportDelivered),
                    application_ack_state: None,
                    detail: Some("transport receipt".to_string()),
                    last_wire_message_id_hex: None,
                    updated_at_ms: now_ms(),
                })
                .map(|record| from_sdk_message_record_with_persisted(&state, record));

            if let Some(record) = maybe_record {
                sdk.record_delivery_acknowledged(
                    &record.message_id_hex,
                    &record.destination_hex,
                    record.source_hex.as_deref(),
                    None,
                    None,
                    None,
                    None,
                    None,
                    record.detail.as_deref(),
                );
                bus.emit(NodeEvent::MessageUpdated {
                    message: record.clone(),
                });
            }

            let pending = state
                .pending_lxmf_deliveries
                .lock()
                .await
                .values_mut()
                .find(|pending| pending.message_id_hex == message_id_hex)
                .map(|pending| {
                    pending.unproven_link = None;
                    pending.clone()
                });
            if let Some(pending) = pending {
                sdk.record_delivery_acknowledged(
                    &pending.message_id_hex,
                    &pending.destination_hex,
                    None,
                    pending.correlation_id.as_deref(),
                    pending.command_id.as_deref(),
                    pending.command_type.as_deref(),
                    pending.event_uid.as_deref(),
                    pending.mission_uid.as_deref(),
                    Some("transport receipt"),
                );
                emit_lxmf_delivery_with_source(
                    &state.app_state, &bus,
                    &pending,
                    None,
                    LxmfDeliveryStatus::Delivered {},
                    ApplicationAckState::Waiting {},
                    Some("transport receipt".to_string()),
                );
            }
        }
    });
}
