use reticulum_mobile_jni_boundary::jni_boundary;

include!("jni_bridge/core_inputs.rs");
include!("jni_bridge/domain_inputs.rs");
include!("jni_bridge/parsing.rs");
include!("jni_bridge/config_parsing.rs");
include!("jni_bridge/team_conversions.rs");
include!("jni_bridge/conversions.rs");
include!("jni_bridge/settings_conversions.rs");
include!("jni_bridge/json_records.rs");
include!("jni_bridge/wire_events.rs");
include!("jni_bridge/lifecycle_api.rs");
include!("jni_bridge/delivery_api.rs");
include!("jni_bridge/messaging_api.rs");
include!("jni_bridge/local_propagation_api.rs");
include!("jni_bridge/state_api.rs");
include!("jni_bridge/community_power_onboarding_api.rs");
include!("jni_bridge/household_situation_api.rs");
include!("jni_bridge/checklist_api.rs");
include!("jni_bridge/mission_plugin_api.rs");
include!("jni_bridge/mecp_api.rs");
include!("jni_bridge/hil_api.rs");
include!("jni_bridge/sos_telemetry_api.rs");
include!("jni_bridge/plugin_map_api.rs");
include!("jni_bridge/plugin_map_session_api.rs");
include!("jni_bridge/plugin_map_nearby_api.rs");
include!("jni_bridge/plugin_relay_api.rs");
include!("jni_bridge/plugin_video_api.rs");
include!("jni_bridge/plugin_host_api.rs");
include!("jni_bridge/plugin_decode_api.rs");
include!("jni_bridge/map_markers_api.rs");
include!("jni_bridge/library_api.rs");
include!("jni_bridge/videos_api.rs");
include!("jni_bridge/checklist_template_api.rs");

#[cfg(test)]
mod rnode_config_tests {
    use super::*;

    #[test]
    fn rnode_config_defaults_missing_legacy_radio_fields() {
        let settings = to_rnode_settings_record(Some(RnodeSettingsInput::default()))
            .expect("legacy RNode settings should use defaults");

        assert_eq!(settings.region, "US915");
        assert_eq!(settings.profile, "REM-LF-RURAL-v1");
        assert_eq!(settings.frequency_hz, 915_000_000);
    }

    #[test]
    fn rnode_config_rejects_explicit_unknown_region_and_profile() {
        let bad_region = to_rnode_settings_record(Some(RnodeSettingsInput {
            region: Some("XX000".to_string()),
            ..RnodeSettingsInput::default()
        }));
        assert!(matches!(bad_region, Err(NodeError::InvalidConfig {})));

        let bad_profile = to_rnode_settings_record(Some(RnodeSettingsInput {
            profile: Some("REM-TYPO-v1".to_string()),
            ..RnodeSettingsInput::default()
        }));
        assert!(matches!(bad_profile, Err(NodeError::InvalidConfig {})));
    }

    #[test]
    fn rnode_config_rejects_frequency_outside_hardware_bounds() {
        for frequency_hz in [1, RNODE_FREQUENCY_MAX_HZ + 1] {
            let result = to_rnode_settings_record(Some(RnodeSettingsInput {
                frequency_hz: Some(frequency_hz),
                ..RnodeSettingsInput::default()
            }));
            assert!(matches!(result, Err(NodeError::InvalidConfig {})));
        }
    }
}

#[cfg(test)]
mod community_contract_tests {
    use super::*;

    #[test]
    fn legacy_jni_settings_and_peers_receive_migration_defaults() {
        let settings: AppSettingsInput = serde_json::from_value(serde_json::json!({
            "displayName": "Legacy",
            "autoConnectSaved": false,
            "announceCapabilities": "R3AKT,EMergencyMessages",
            "tcpClients": [],
            "broadcast": true,
            "transportNodeEnabled": true,
            "announceIntervalSeconds": 1800,
            "telemetry": {
                "enabled": false,
                "publishIntervalSeconds": 360,
                "accuracyThresholdMeters": null,
                "staleAfterMinutes": 30,
                "expireAfterMinutes": 180
            },
            "hub": {
                "mode": "Autonomous",
                "identityHash": "",
                "apiBaseUrl": "",
                "apiKey": "",
                "refreshIntervalSeconds": 3600
            }
        }))
        .expect("legacy settings input");
        let settings = to_app_settings_record(settings).expect("legacy settings conversion");
        assert_eq!(settings.community, CommunitySettingsRecord::default());
        assert_eq!(settings.power, PowerPolicyRecord::default());
        assert_eq!(
            app_settings_json(&settings)["community"]["status"],
            "all_home"
        );

        let peer: SavedPeerInput = serde_json::from_value(serde_json::json!({
            "destination": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "label": null,
            "savedAt": 1
        }))
        .expect("legacy peer input");
        let peer = to_saved_peer_record(peer).expect("legacy peer conversion");
        assert_eq!(peer.circle_tier, CircleTier::Inner {});
        assert_eq!(saved_peer_json(&peer)["circleTier"], "inner");
    }

    #[test]
    fn jni_contract_rejects_malformed_tier_and_power_threshold() {
        let malformed_peer: SavedPeerInput = serde_json::from_value(serde_json::json!({
            "destination": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "label": null,
            "savedAt": 1,
            "circleTier": "trusted"
        }))
        .expect("malformed peer input shape");
        assert!(matches!(
            to_saved_peer_record(malformed_peer),
            Err(NodeError::InvalidConfig {})
        ));
        assert!(matches!(
            parse_power_threshold(Some(25)),
            Err(NodeError::InvalidConfig {})
        ));
    }
}

#[cfg(test)]
mod derived_tier_contract_tests {
    use super::*;
    #[test]
    fn saved_peer_write_accepts_missing_and_ignored_tiers() {
        for tier in [None, Some("inner"), Some("outer"), Some("old-client-value")] {
            let mut input = serde_json::json!({"destination": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "savedAt": 1});
            if let Some(tier) = tier {
                input["circleTier"] = serde_json::json!(tier);
            }
            let peer =
                to_explicit_saved_peer_record(serde_json::from_value(input).unwrap()).unwrap();
            assert_eq!(
                peer.circle_tier,
                if tier == Some("inner") {
                    CircleTier::Inner {}
                } else {
                    CircleTier::Outer {}
                }
            );
        }
    }
}

#[cfg(test)]
mod announce_contract_tests {
    use super::*;

    #[test]
    fn a_listed_announce_names_its_class_like_the_live_event() {
        let json = announce_record_json(&crate::types::AnnounceRecord {
            destination_hex: "aa".repeat(16),
            identity_hex: "bb".repeat(16),
            destination_kind: "lxmf_delivery".to_string(),
            announce_class: crate::types::AnnounceClass::RchHubServer {},
            app_data: "92c403524348".to_string(),
            display_name: Some("RCH".to_string()),
            hops: 1,
            interface_hex: "cc".repeat(16),
            received_at_ms: 42,
        });

        assert_eq!(json["announce_class"], "RchHubServer");
        assert_eq!(json["destination_kind"], "lxmf_delivery");
        assert_eq!(json["destination_hex"], "aa".repeat(16));
        assert_eq!(json["received_at_ms"], 42);
    }
}

include!("jni_bridge/sensor_geometry_api.rs");
