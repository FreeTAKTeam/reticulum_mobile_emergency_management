async fn mark_peer_destinations_ignored(state: &NodeRuntimeState, destinations: &[String]) {
    let destinations = normalized_unique_destinations(destinations.iter().cloned());
    if destinations.is_empty() {
        return;
    }
    {
        let mut ignored = state.ignored_peer_destinations.lock().await;
        ignored.extend(destinations.iter().cloned());
    }
    if let Err(err) = state.app_state.add_ignored_peer_destinations(&destinations) {
        debug!(
            "[peers] failed to persist ignored destinations={} reason={}",
            destinations.join(","),
            err,
        );
    }
}

/// Clear every alias of these peers, because removal marks them all as ignored.
async fn clear_ignored_peer_destinations(state: &NodeRuntimeState, destinations: &[String]) {
    let mut aliases = destinations.to_vec();
    for destination in destinations {
        if let Ok(address) = parse_address_hash(destination) {
            if let Some(identity) = state.transport.destination_identity(&address).await {
                let app = DestinationName::new(APP_DESTINATION_NAME.0, APP_DESTINATION_NAME.1);
                aliases.push(
                    SingleOutputDestination::new(identity, app)
                        .desc
                        .address_hash
                        .to_hex_string(),
                );
            }
        }
        if let Some(peer) = peer_for_any_destination_hex(state, destination).await {
            aliases.extend(equivalent_peer_destinations(&peer).map(ToOwned::to_owned));
        }
    }
    let destinations = normalized_unique_destinations(aliases);
    if destinations.is_empty() {
        return;
    }
    {
        let mut ignored = state.ignored_peer_destinations.lock().await;
        for destination in &destinations {
            ignored.remove(destination);
        }
    }
    if let Err(err) = state
        .app_state
        .remove_ignored_peer_destinations(&destinations)
    {
        debug!(
            "[peers] failed to clear ignored destinations={} reason={}",
            destinations.join(","),
            err,
        );
    }
}

async fn peer_destinations_are_ignored(
    state: &NodeRuntimeState,
    destinations: impl IntoIterator<Item = String>,
) -> bool {
    let destinations = normalized_unique_destinations(destinations);
    if destinations.is_empty() {
        return false;
    }
    let ignored = state.ignored_peer_destinations.lock().await;
    destinations
        .iter()
        .any(|destination| ignored.contains(destination))
}
