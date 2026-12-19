// Shared checklist template workflows (#170) JNI surface: edit, clone and delete
// a template. Rust persists the change and mirrors it to a configured RCH.

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChecklistTemplateUpdateInput {
    template_uid: String,
    name: Option<String>,
    description: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChecklistTemplateCloneInput {
    source_template_uid: String,
    name: String,
    description: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChecklistTemplateUidInput {
    template_uid: String,
}

#[jni_boundary]
#[no_mangle]
pub extern "system" fn Java_network_reticulum_emergency_ReticulumBridge_updateChecklistTemplateJson(
    mut env: JNIEnv,
    _class: JClass,
    payload: JString,
) -> jstring {
    let Some(input) = map_marker_input::<ChecklistTemplateUpdateInput>(&mut env, payload) else {
        return ptr::null_mut();
    };
    let node = initialized_node_or_return!();
    let result = node
        .update_checklist_template(&input.template_uid, input.name, input.description)
        .map(|template| checklist_template_json(&template));
    map_marker_result(&mut env, result)
}

#[jni_boundary]
#[no_mangle]
pub extern "system" fn Java_network_reticulum_emergency_ReticulumBridge_cloneChecklistTemplateJson(
    mut env: JNIEnv,
    _class: JClass,
    payload: JString,
) -> jstring {
    let Some(input) = map_marker_input::<ChecklistTemplateCloneInput>(&mut env, payload) else {
        return ptr::null_mut();
    };
    let node = initialized_node_or_return!();
    let result = node
        .clone_checklist_template(&input.source_template_uid, &input.name, input.description)
        .map(|template| checklist_template_json(&template));
    map_marker_result(&mut env, result)
}

#[jni_boundary]
#[no_mangle]
pub extern "system" fn Java_network_reticulum_emergency_ReticulumBridge_deleteChecklistTemplateJson(
    mut env: JNIEnv,
    _class: JClass,
    payload: JString,
) -> jstring {
    let Some(input) = map_marker_input::<ChecklistTemplateUidInput>(&mut env, payload) else {
        return ptr::null_mut();
    };
    let node = initialized_node_or_return!();
    let result = node
        .delete_checklist_template(&input.template_uid)
        .map(|()| json!({ "deleted": true, "templateUid": input.template_uid }));
    map_marker_result(&mut env, result)
}
