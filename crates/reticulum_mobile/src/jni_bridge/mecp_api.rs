/// Builds the text of an MECP event. It needs no running node.
#[jni_boundary]
#[no_mangle]
pub extern "system" fn Java_network_reticulum_emergency_ReticulumBridge_encodeMecpJson(
    mut env: JNIEnv,
    _class: JClass,
    payload: JString,
) -> jstring {
    let Some(draft) = parse_jni_payload::<crate::mecp_events::EventDraft>(&mut env, payload) else {
        return ptr::null_mut();
    };
    match crate::mecp_events::encode_event(draft) {
        Ok(content) => ok_json_result(&mut env, &json!({ "content": content })),
        Err(error) => {
            set_last_error("InvalidConfig", format!("This event cannot be sent: {error}."));
            ptr::null_mut()
        }
    }
}
