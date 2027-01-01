    loop {
        let (cmd, command_lane) = tokio::select! {
            biased;
            Some(cmd) = priority_cmd_rx.recv() => (cmd, RuntimeCommandLane::Priority),
            Some(cmd) = cmd_rx.recv() => (cmd, RuntimeCommandLane::Normal),
            else => break,
        };
        match cmd {
            Command::ImportRelayChat { plugin_id, record, resp } => {
                let result = import_relay_chat(&state, &bus, &plugin_id, *record).await;
                let _ = resp.send(result);
            }

            Command::ListLocalPropagation {resp} => {
                let result = if state.sdk.local_propagation_init_failed { Err(NodeError::IoError {}) }
                    else { publish_local_custody(&state,&bus).await.and_then(|()|state.projection_journal.local_propagation()) };
                let _=resp.send(result);
            },
            Command::Stop { resp } => {
                mark_runtime_stopped(&status, &bus);
                let _ = resp.send(Ok(()));
                break;
            }
            #[cfg(test)]
            Command::OutputLinkStatus { destination_hex, resp } => {
                let status = match parse_address_hash(&destination_hex) {
                    Ok(destination) => match state.transport.delivery_link(&destination).await {
                        Some(link) => Some(link.lock().await.status()),
                        None => None,
                    },
                    Err(_) => None,
                };
                let _ = resp.send(status);
            }
            Command::AnnounceNow {} => {
                spawn_manual_announce(
                    &command_executor,
                    command_lane,
                    &transport,
                    &app_destination,
                    &lxmf_destination,
                    &announce_capabilities,
                );
            }
            Command::SetLogLevel { level } => {
                crate::logger::NodeLogger::global().set_level(level);
            }
            Command::RequestPeerIdentity {
                destination_hex,
                resp,
            } => {
                let state = state.clone();
                let bus = bus.clone();
                command_executor.spawn(command_lane, RuntimeCommandClass::Work, resp, async move {
                    let result = resolve_peer_route(&state, &bus, destination_hex.as_str()).await;
                    if let Err(err) = &result {
                        state.messaging.lock().await.record_resolution_error(
                            destination_hex.as_str(),
                            Some(err.to_string()),
                        );
                        emit_peer_changed(&state, &bus, destination_hex.as_str()).await;
                    }
                    result
                });
            }
            Command::SetAnnounceCapabilities {
                capability_string,
                resp,
            } => {
                spawn_announce_capability_update(
                    &command_executor,
                    command_lane,
                    &transport,
                    (&app_destination, &lxmf_destination),
                    &announce_capabilities,
                    capability_string,
                    resp,
                );
            }
            Command::ConnectPeer {
                destination_hex,
                resp,
            } => {
                spawn_connect_peer_command(
                    &command_executor,
                    command_lane,
                    &state,
                    &bus,
                    destination_hex,
                    resp,
                );
            }
            Command::DisconnectPeer {
                destination_hex,
                resp,
            } => {
                spawn_disconnect_peer_command(
                    &command_executor,
                    command_lane,
                    &state,
                    &bus,
                    destination_hex,
                    resp,
                );
            }
            Command::SetSavedPeers { peers, resp } => {
                spawn_saved_peer_projection_command(
                    &command_executor,
                    command_lane,
                    &state,
                    &bus,
                    peers,
                    resp,
                );
            }
            Command::SendBytes {
                destination_hex,
                bytes,
                fields_bytes,
                send_mode,
                traffic_class,
                resp,
            } => {
                spawn_send_bytes_command(
                    &command_executor,
                    &state,
                    &bus,
                    &transport,
                    &receipt_tracker,
                    SendBytesCommand {
                        destination_hex,
                        bytes,
                        fields_bytes,
                        send_mode,
                        traffic_class,
                        resp,
                    },
                );
            }
            Command::SendLxmf {request,requested_destination_hex,fields_bytes,resp} => {
                spawn_send_lxmf_command(&command_executor,&state,&bus,request,requested_destination_hex,fields_bytes,resp);
            }
            Command::RetryLxmf {
                message_id_hex,
                delivery_destination_hex,
                resp,
            } => {
                let state = state.clone();
                let bus = bus.clone();
                log_send_task(
                    SendTaskClass::General,
                    format!(
                        "[lxmf][queue] enqueued general retry message_id={message_id_hex}",
                    ),
                );
                command_executor.spawn_send(resp, async move {
                    let result = async {
                        if local_message_in_custody(&state, &message_id_hex).await? {
                            return Ok::<(), NodeError>(());
                        }
                        let persisted = state
                            .app_state
                            .list_messages(None)?
                            .into_iter()
                            .find(|message| message.message_id_hex == message_id_hex);
                        let mut outbound = state
                            .messaging
                            .lock()
                            .await
                            .outbound(message_id_hex.as_str())
                            .or_else(|| {
                                persisted.as_ref().map(|message| {
                                    sdkmsg::StoredOutboundMessage {
                                        request: sdkmsg::SendMessageRequest {
                                            destination_hex: message
                                                .requested_destination_hex
                                                .clone()
                                                .unwrap_or_else(|| message.destination_hex.clone()),
                                            body_utf8: message.body_utf8.clone(),
                                            title: message.title.clone(),
                                            send_mode: match message.method {
                                                MessageMethod::Propagated {} => {
                                                    sdkmsg::SendMode::PropagationOnly
                                                }
                                                MessageMethod::Direct {} => {
                                                    sdkmsg::SendMode::DirectOnly
                                                }
                                                MessageMethod::Opportunistic {}
                                                | MessageMethod::Resource {} => {
                                                    sdkmsg::SendMode::Auto
                                                }
                                            },
                                            use_propagation_node: false,
                                        },
                                        message_id_hex: message.message_id_hex.clone(),
                                    }
                                })
                            })
                            .ok_or(NodeError::InvalidConfig {})?;
                        let logical_destination_hex = persisted
                            .as_ref()
                            .and_then(|message| message.requested_destination_hex.clone())
                            .unwrap_or_else(|| outbound.request.destination_hex.clone());
                        outbound.request.destination_hex = delivery_destination_hex;
                        let persisted_class = persisted.as_ref().map_or(
                            OutboundTrafficClass::Chat {},
                            |message| message.traffic_class,
                        );
                        let request = SendLxmfRequest {
                            destination_hex: outbound.request.destination_hex.clone(),
                            body_utf8: outbound.request.body_utf8.clone(),
                            title: outbound.request.title.clone(),
                            send_mode: match outbound.request.effective_send_mode() {
                                sdkmsg::SendMode::Auto => SendMode::Auto {},
                                sdkmsg::SendMode::DirectOnly => SendMode::DirectOnly {},
                                sdkmsg::SendMode::PropagationOnly => SendMode::PropagationOnly {},
                            },
                        };
                        let report = send_lxmf_with_delivery_policy(
                            &state,
                            &bus,
                            request.destination_hex.as_str(),
                            request.body_utf8.as_bytes(),
                            request.title.clone(),
                            None,
                            None,
                            request.send_mode,
                            SendTaskClass::General,
                            true,
                        OutboundTrafficClass::Chat {},
)
                        .await?;
                        let retried_state = if let Some(custody) = &report.local_custody {
                            match custody.state {
                                crate::types::LocalPropagationState::Delivered | crate::types::LocalPropagationState::Acknowledged => MessageState::Delivered {},
                                crate::types::LocalPropagationState::Expired | crate::types::LocalPropagationState::Evicted => MessageState::Failed {},
                                _ => MessageState::Queued {},
                            }
                        } else if report.used_propagation_node
                            && matches!(
                                report.outcome,
                                RnsSendOutcome::SentDirect | RnsSendOutcome::SentBroadcast
                            ) {
                            MessageState::SentToPropagation {}
                        } else if matches!(
                            report.representation,
                            LxmfDeliveryRepresentation::Resource {}
                        ) {
                            MessageState::Delivered {}
                        } else {
                            MessageState::SentDirect {}
                        };
                        let retried = MessageRecord {
                            message_id_hex: outbound.message_id_hex.clone(),
                            conversation_id: conversation_id_for(
                                report.resolved_destination_hex.as_str(),
                            ),
                            direction: MessageDirection::Outbound {},
                            destination_hex: report.resolved_destination_hex.clone(),
                            source_hex: Some(address_hash_to_hex(
                                &state.lxmf_destination.lock().await.desc.address_hash,
                            )),
                            requested_destination_hex: Some(logical_destination_hex.clone()),
                            delivery_destination_hex: Some(report.resolved_destination_hex.clone()),
                            recipient_identity_hex: None,
                            last_wire_message_id_hex: Some(report.message_id_hex.clone()),
                            title: outbound.request.title.clone(),
                            body_utf8: outbound.request.body_utf8.clone(),
                            traffic_class: persisted_class,
                            method: match (report.method, report.representation) {
                                (LxmfDeliveryMethod::Propagated {}, _) => {
                                    MessageMethod::Propagated {}
                                }
                                (LxmfDeliveryMethod::Opportunistic {}, _) => {
                                    MessageMethod::Opportunistic {}
                                }
                                (_, LxmfDeliveryRepresentation::Resource {}) => {
                                    MessageMethod::Resource {}
                                }
                                _ => MessageMethod::Direct {},
                            },
                            state: retried_state,
                            transport_state: transport_state_for_message_state(retried_state),
                            application_ack_state: ApplicationAckState::NotRequired {},
                            detail: Some(report.local_custody.as_ref().map(|entry| local_custody_detail(entry.state).to_owned())
                                .unwrap_or_else(|| format!("retry of {}", outbound.message_id_hex))),
                            sent_at_ms: report.local_custody.is_none().then(now_ms),
                            received_at_ms: None,
                            updated_at_ms: now_ms(),
                        };
                        upsert_message_record(&state, &bus, retried, false).await;
                        outbound.request.destination_hex = logical_destination_hex;
                        state.messaging.lock().await.store_outbound(
                            sdkmsg::StoredOutboundMessage {
                                request: outbound.request,
                                message_id_hex: outbound.message_id_hex.clone(),
                            },
                        );
                        track_chat_proof(&state, &bus, request, report).await;
                        Ok::<(), NodeError>(())
                    }
                    .await;
                    if let Err(err) = &result {
                        bus.emit(NodeEvent::Error {
                            code: node_error_code(err).to_string(),
                            message: format!(
                                "retry_lxmf failed message_id={message_id_hex} reason={err}"
                            ),
                        });
                    }
                    result
                });
            }
            Command::CancelLxmf {
                message_id_hex,
                resp,
            } => {
                spawn_cancel_lxmf_command(
                    &command_executor,
                    command_lane,
                    &state,
                    &bus,
                    message_id_hex,
                    resp,
                );
            }
            Command::SetActivePropagationNode {
                destination_hex,
                resp,
            } => {
                spawn_active_propagation_node_command(
                    &command_executor,
                    command_lane,
                    &state,
                    &bus,
                    destination_hex,
                    resp,
                );
            }
            Command::RequestLxmfSync { limit, resp } => {
                spawn_sync_request_command(
                    &command_executor,
                    command_lane,
                    &state,
                    &bus,
                    limit,
                    resp,
                );
            }
            Command::RunBackgroundHeartbeat { resp } => {
                spawn_background_heartbeat(&state, &bus, resp);
            }
            Command::ListAnnounces { resp } => {
                spawn_list_announces_command(&command_executor, command_lane, &state, resp);
            }
            Command::ListPeers { resp } => {
                spawn_list_peers_command(&command_executor, command_lane, &state, resp);
            }
            Command::ListConversations { resp } => {
                spawn_list_conversations_command(&command_executor, command_lane, &state, resp);
            }
            Command::ListMessages {
                conversation_id,
                resp,
            } => {
                spawn_list_messages_command(
                    &command_executor,
                    command_lane,
                    &state,
                    conversation_id,
                    resp,
                );
            }
            Command::DeleteConversation {
                conversation_id,
                resp,
            } => {
                spawn_delete_conversation_command(
                    &command_executor,
                    command_lane,
                    &state,
                    &bus,
                    conversation_id,
                    resp,
                );
            }
            Command::GetLxmfSyncStatus { resp } => {
                spawn_sync_status_command(&command_executor, command_lane, &state, resp);
            }
            Command::BroadcastBytes { bytes, resp } => {
                spawn_broadcast_command(&command_executor, command_lane, &state, &bus, bytes, resp);
            }
            Command::RefreshHubDirectory { resp } => {
                spawn_hub_refresh_command(
                    &command_executor,
                    command_lane,
                    &config,
                    &state,
                    &bus,
                    resp,
                );
            }
        }
    }
