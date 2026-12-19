fn template_test_store(name: &str) -> (AppStateStore, ChecklistTemplateRecord) {
    let store = AppStateStore::new(Some(test_storage_dir(name).to_str().unwrap())).unwrap();
    let template = store
        .import_checklist_template_csv(&ChecklistTemplateImportCsvRequest {
            template_uid: Some("tmpl-custom".to_string()),
            name: "Custom".to_string(),
            description: Some("Imported".to_string()),
            csv_text: "Task,CompletedDTG,Description\nTorch,+1 hour,Light\nRadio,+2 hours,Comms\n".to_string(),
            source_filename: Some("custom.csv".to_string()),
        })
        .unwrap();
    (store, template)
}

fn templates_invalidation(invalidation: &ProjectionInvalidation) -> bool {
    matches!(invalidation.scope, ProjectionScope::Checklists {})
        && invalidation.key.as_deref() == Some("templates")
}

#[test]
fn template_update_clone_and_delete_are_versioned_and_invalidate() {
    let (store, template) = template_test_store("template-workflows");

    let (updated, invalidation) = store
        .update_checklist_template("tmpl-custom", Some("Renamed"), Some("New text"))
        .unwrap();
    assert!(templates_invalidation(&invalidation));
    assert_eq!(updated.name, "Renamed");
    assert_eq!(updated.description, "New text");
    assert_eq!(updated.version, template.version + 1);
    assert_eq!(updated.tasks.len(), template.tasks.len());
    assert!(store.update_checklist_template("tmpl-custom", Some("  "), None).is_err());

    let (clone, _) = store.clone_checklist_template("tmpl-custom", "Copy", None).unwrap();
    assert_ne!(clone.uid, "tmpl-custom");
    assert_eq!(clone.name, "Copy");
    assert_eq!(clone.description, "New text");
    assert_eq!(clone.version, 1);
    assert!(matches!(clone.origin_type, ChecklistOriginType::ExistingTemplateClone {}));
    assert_eq!(clone.tasks.len(), template.tasks.len());

    assert!(templates_invalidation(&store.delete_checklist_template("tmpl-custom").unwrap()));
    assert!(store.get_checklist_template("tmpl-custom").unwrap().is_none());
    assert!(store.get_checklist_template(&clone.uid).unwrap().is_some());
    assert!(store.delete_checklist_template("tmpl-custom").is_err());
}

#[test]
fn builtin_templates_are_read_only_but_can_be_cloned() {
    let (store, _) = template_test_store("template-builtin");
    let builtin = "tmpl-24-hour-survival-pack";
    assert!(store.update_checklist_template(builtin, Some("Mine"), None).is_err());
    assert!(store.delete_checklist_template(builtin).is_err());
    let (clone, _) = store.clone_checklist_template(builtin, "My pack", None).unwrap();
    assert!(!clone.tasks.is_empty());
    assert_eq!(store.get_checklist_template(builtin).unwrap().unwrap().name, "24 Hour Survival Pack");
}

#[test]
fn hub_template_list_merges_by_updated_at_and_prunes_hub_templates() {
    let (store, template) = template_test_store("template-hub-merge");
    let local_updated = template.updated_at.clone().unwrap();

    // An older hub copy does not overwrite the local name.
    let stale = json!([{ "uid": "tmpl-custom", "template_name": "Stale", "updated_at": "2000-01-01T00:00:00Z", "columns": [] }]);
    assert!(store.merge_hub_checklist_templates(stale.as_array().unwrap(), false).unwrap().is_none());
    assert_eq!(store.get_checklist_template("tmpl-custom").unwrap().unwrap().name, "Custom");

    let hub_list = json!([
        { "uid": "tmpl-custom", "template_name": "Hub rename", "description": "From hub", "updated_at": "2999-01-01T00:00:00Z", "columns": [] },
        { "uid": "hub-only", "template_name": "Hub template", "description": "Columns only", "updated_at": "2026-01-01T00:00:00Z",
          "columns": [{ "column_uid": "col-task", "column_name": "Task", "display_order": 0, "column_type": "SHORT_STRING", "column_editable": true, "is_removable": false }] },
        { "uid": "tmpl-24-hour-survival-pack", "template_name": "Hijack", "updated_at": "2999-01-01T00:00:00Z" }
    ]);
    let invalidation = store.merge_hub_checklist_templates(hub_list.as_array().unwrap(), true).unwrap();
    assert!(invalidation.as_ref().is_some_and(templates_invalidation));
    let merged = store.get_checklist_template("tmpl-custom").unwrap().unwrap();
    assert_eq!(merged.name, "Hub rename");
    assert_eq!(merged.description, "From hub");
    assert_eq!(merged.tasks.len(), template.tasks.len(), "hub data never replaces local tasks");
    assert_ne!(merged.updated_at.as_deref(), Some(local_updated.as_str()));
    let hub_only = store.get_checklist_template("hub-only").unwrap().unwrap();
    assert!(matches!(hub_only.origin_type, ChecklistOriginType::RchTemplate {}));
    assert_eq!(hub_only.columns.len(), 1);
    assert_eq!(store.get_checklist_template("tmpl-24-hour-survival-pack").unwrap().unwrap().name, "24 Hour Survival Pack");

    // Removed on the hub: the hub-origin copy goes, local templates and built-ins stay.
    let empty = json!([]);
    store.merge_hub_checklist_templates(empty.as_array().unwrap(), true).unwrap();
    assert!(store.get_checklist_template("hub-only").unwrap().is_none());
    assert!(store.get_checklist_template("tmpl-custom").unwrap().is_some());
    assert!(store.get_checklist_template("tmpl-24-hour-survival-pack").unwrap().is_some());
}
