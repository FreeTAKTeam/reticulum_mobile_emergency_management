fn template_answer(command_id: &str, status: r3akt_profile_rch::CommandResultStatus, result: serde_json::Value) -> Vec<u8> {
    r3akt_profile_rch::encode_results(&[r3akt_profile_rch::CommandResultEnvelope {
        command_id: command_id.to_string(),
        status,
        detail: None,
        reason_code: None,
        reason: None,
        required_capabilities: Vec::new(),
        accepted_at: None,
        by_identity: None,
        correlation_id: None,
        result,
    }])
    .unwrap()
}

#[test]
fn hub_template_list_answer_is_merged_and_other_answers_are_ignored() {
    let dir = std::env::temp_dir().join(format!("rem-template-answers-{}", now_ms()));
    let store = AppStateStore::new(Some(dir.to_str().unwrap())).unwrap();
    let list = serde_json::json!({ "templates": [{
        "uid": "hub-template", "template_name": "From RCH", "description": "Shared", "updated_at": "2026-01-01T00:00:00Z",
        "columns": [{ "column_uid": "col-task", "column_name": "Task", "display_order": 0, "column_type": "SHORT_STRING", "column_editable": true, "is_removable": false }]
    }]});

    // Another feature's answer, an acknowledgement and a rejection change nothing.
    for fields in [
        template_answer("library-list-1", r3akt_profile_rch::CommandResultStatus::Completed, list.clone()),
        template_answer("checklist-template-a", r3akt_profile_rch::CommandResultStatus::Accepted, serde_json::Value::Null),
        template_answer("checklist-template-b", r3akt_profile_rch::CommandResultStatus::Rejected, serde_json::Value::Null),
    ] {
        let (_, invalidations) = apply_checklist_template_answers(&store, &fields);
        assert!(invalidations.is_empty());
    }
    assert!(store.get_checklist_template("hub-template").unwrap().is_none());

    let (handled, invalidations) = apply_checklist_template_answers(
        &store,
        &template_answer("checklist-template-c", r3akt_profile_rch::CommandResultStatus::Completed, list),
    );
    assert!(handled);
    assert_eq!(invalidations.len(), 1);
    assert_eq!(invalidations[0].key.as_deref(), Some("templates"));
    assert_eq!(store.get_checklist_template("hub-template").unwrap().unwrap().name, "From RCH");
    drop(store);
    let _ = std::fs::remove_dir_all(dir);
}
