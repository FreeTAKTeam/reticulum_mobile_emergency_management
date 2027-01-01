// A link whose peer process died stays `Active` until its keepalive window lapses (up to
// 12 minutes), so a missing proof is the first evidence that the link is dead.
#[cfg(not(test))]
const CHAT_PROOF_TIMEOUT: Duration = DEFAULT_LXMF_ACK_TIMEOUT;
// Shorter than the loopback link's own keepalive window, so tests exercise this path.
#[cfg(test)]
const CHAT_PROOF_TIMEOUT: Duration = Duration::from_secs(5);

/// Track the receiver's proof for one submitted chat packet and recover it if none arrives.
async fn track_chat_proof(
    state: &NodeRuntimeState,
    bus: &EventBus,
    request: SendLxmfRequest,
    report: LxmfSendReport,
) {
    if matches!(report.method, LxmfDeliveryMethod::Propagated {})
        || report.receipt_hash_hex.is_none()
    {
        return;
    }
    register_receipt_tracking(
        &state.receipt_tracker,
        report.receipt_hash_hex.as_deref(),
        &report.message_id_hex,
    );
    let Ok(destination) = parse_address_hash(&report.resolved_destination_hex) else {
        return;
    };
    let link = if matches!(report.method, LxmfDeliveryMethod::Direct {}) {
        state.transport.delivery_link(&destination).await
    } else {
        None
    };
    let timeout = if destination_uses_rnode_ble_route(state, &destination).await {
        RNODE_BLE_LINK_CONNECT_TIMEOUT
    } else {
        CHAT_PROOF_TIMEOUT
    };
    let state = state.clone();
    let bus = bus.clone();
    tokio::spawn(async move {
        tokio::time::sleep(timeout).await;
        if !chat_awaits_proof(&state, &report.message_id_hex) {
            return;
        }
        info!(
            "[lxmf][chat] no delivery proof message_id={} destination={} timeout_ms={}",
            report.message_id_hex,
            report.resolved_destination_hex,
            timeout.as_millis(),
        );
        // Close only the link this message used, never a concurrent replacement.
        if let Some(link) = link {
            link.lock().await.close();
        }
        recover_unproven_chat(&state, &bus, request, report).await;
    });
}

fn chat_awaits_proof(state: &NodeRuntimeState, wire_message_id_hex: &str) -> bool {
    match state.app_state.message_for_wire(wire_message_id_hex) {
        Ok(message) => message.is_some_and(|message| {
            matches!(message.state, MessageState::SentDirect {})
                && message.last_wire_message_id_hex.as_deref() == Some(wire_message_id_hex)
        }),
        Err(error) => {
            warn!("[lxmf][chat] proof check failed message_id={wire_message_id_hex}: {error}");
            false
        }
    }
}

/// Custody resends the identical signed wire, so a receiver that did get it sees one message.
async fn recover_unproven_chat(
    state: &NodeRuntimeState,
    bus: &EventBus,
    request: SendLxmfRequest,
    report: LxmfSendReport,
) {
    // Custody may use a relay, which a direct-only message must not.
    if matches!(request.send_mode, SendMode::Auto {})
        && state.sdk.local_propagation.is_some()
        && report.outgoing.is_some()
    {
        match deposit_offline_message(
            state,
            bus,
            &request.destination_hex,
            request.body_utf8.as_bytes(),
            request.title,
            None,
            None,
            OutboundTrafficClass::Chat {},
            report.outgoing,
        )
        .await
        {
            Ok(_) => {
                spawn_local_custody_recovery(state, bus, Some(report.resolved_destination_hex));
                return;
            }
            Err(error) => warn!(
                "[lxmf][chat] unproven message not stored message_id={}: {error}",
                report.message_id_hex,
            ),
        }
    }
    let timed_out = state
        .messaging
        .lock()
        .await
        .update_message_delivery_state(sdkmsg::MessageDeliveryUpdate {
            message_id_hex: &report.message_id_hex,
            state: Some(sdkmsg::MessageState::TimedOut),
            transport_state: Some(sdkmsg::TransportDeliveryState::TimedOut),
            application_ack_state: None,
            detail: Some("No delivery proof from the recipient".to_string()),
            last_wire_message_id_hex: None,
            updated_at_ms: now_ms(),
        })
        .map(|record| from_sdk_message_record_with_persisted(state, record));
    if let Some(record) = timed_out {
        upsert_message_record(state, bus, record, false).await;
    }
}
