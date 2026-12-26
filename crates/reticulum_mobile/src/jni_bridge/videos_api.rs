// Live videos JNI surface: the list, and the WebRTC offer and answer that go
// through the hub. The player in the WebView connects to the video server.

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct VideoPlayInput {
    stream_id: String,
    offer: String,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct VideoPlayRequestInput {
    request_id: String,
}

#[jni_boundary]
#[no_mangle]
pub extern "system" fn Java_network_reticulum_emergency_ReticulumBridge_listVideosJson(
    mut env: JNIEnv,
    _class: JClass,
) -> jstring {
    let node = initialized_node_or_return!();
    let result = node.list_videos();
    map_marker_result(&mut env, result)
}

/// Asks the hub for its list; the answer arrives as a Videos update.
#[jni_boundary]
#[no_mangle]
pub extern "system" fn Java_network_reticulum_emergency_ReticulumBridge_refreshVideosJson(
    mut env: JNIEnv,
    _class: JClass,
) -> jstring {
    let node = initialized_node_or_return!();
    let result = node.refresh_videos().map(|()| json!({ "requested": true }));
    map_marker_result(&mut env, result)
}

#[jni_boundary]
#[no_mangle]
pub extern "system" fn Java_network_reticulum_emergency_ReticulumBridge_requestVideoPlayJson(
    mut env: JNIEnv,
    _class: JClass,
    payload: JString,
) -> jstring {
    let Some(input) = map_marker_input::<VideoPlayInput>(&mut env, payload) else {
        return ptr::null_mut();
    };
    let node = initialized_node_or_return!();
    let result = node
        .request_video_play(&input.stream_id, &input.offer)
        .map(|request_id| json!({ "requestId": request_id }));
    map_marker_result(&mut env, result)
}

/// What became of a request to watch. An ended one is given only once.
#[jni_boundary]
#[no_mangle]
pub extern "system" fn Java_network_reticulum_emergency_ReticulumBridge_takeVideoPlayJson(
    mut env: JNIEnv,
    _class: JClass,
    payload: JString,
) -> jstring {
    let Some(input) = map_marker_input::<VideoPlayRequestInput>(&mut env, payload) else {
        return ptr::null_mut();
    };
    let node = initialized_node_or_return!();
    let result = node.take_video_play(&input.request_id);
    map_marker_result(&mut env, result)
}
