const VIDEO_HUB: &str = "0123456789abcdef0123456789abcdef";
const VIDEO_MINUTE_MS: i64 = 60_000;

fn video_store(name: &str) -> AppStateStore {
    let dir = test_storage_dir(name);
    AppStateStore::new(Some(dir.to_string_lossy().as_ref())).expect("store")
}

fn video_now() -> i64 {
    crate::numeric::u64_to_i64_saturating(now_ms())
}

fn video(id: u8, revision: u32) -> r3akt_video::VideoStart {
    r3akt_video::VideoStart {
        stream_id: [id; 8],
        revision,
        started_at: 1_700_000_000 + u64::from(id),
        valid_for_minutes: 30,
        name: Some(format!("Drone {id}")),
        object_id: None,
    }
}

fn started(id: u8, revision: u32) -> r3akt_video::VideoAnnouncement {
    r3akt_video::VideoAnnouncement::Start(video(id, revision))
}

fn ended(id: u8, revision: u32) -> r3akt_video::VideoAnnouncement {
    r3akt_video::VideoAnnouncement::End(r3akt_video::VideoEnd { stream_id: [id; 8], revision })
}

fn video_names(store: &AppStateStore) -> Vec<String> {
    let videos = store.live_videos(VIDEO_HUB, video_now()).expect("videos");
    videos.into_iter().filter_map(|video| video.name).collect()
}

#[test]
fn videos_come_and_go_with_their_announcements_newest_first() {
    let store = video_store("videos-announced");
    let now = video_now();
    assert!(store.apply_video_announcement(VIDEO_HUB, &started(1, 1), now).expect("start"));
    assert!(store.apply_video_announcement(VIDEO_HUB, &started(2, 1), now).expect("start"));
    assert_eq!(video_names(&store), ["Drone 2", "Drone 1"]);
    assert!(store.apply_video_announcement(VIDEO_HUB, &ended(2, 2), now).expect("end"));
    assert_eq!(video_names(&store), ["Drone 1"]);
}

#[test]
fn a_late_or_repeated_announcement_does_not_bring_a_video_back() {
    let store = video_store("videos-order");
    let now = video_now();
    // The end can arrive before the start that it ends.
    store.apply_video_announcement(VIDEO_HUB, &ended(1, 2), now).expect("end");
    assert!(!store.apply_video_announcement(VIDEO_HUB, &started(1, 1), now).expect("late start"));
    assert!(!store.apply_video_announcement(VIDEO_HUB, &started(1, 2), now).expect("same revision"));
    assert!(video_names(&store).is_empty());
    assert!(store.apply_video_announcement(VIDEO_HUB, &started(1, 3), now).expect("new start"));
    assert!(!store.apply_video_announcement(VIDEO_HUB, &ended(1, 2), now).expect("late end"));
    assert_eq!(video_names(&store), ["Drone 1"]);
}

#[test]
fn a_video_without_fresh_word_is_unconfirmed_and_later_forgotten() {
    let store = video_store("videos-unconfirmed");
    let now = video_now();
    let half_hour_ago = now - 31 * VIDEO_MINUTE_MS;
    store.apply_video_announcement(VIDEO_HUB, &started(1, 1), half_hour_ago).expect("start");
    store.apply_video_announcement(VIDEO_HUB, &started(2, 1), now).expect("start");
    let confirmed: Vec<bool> = store
        .live_videos(VIDEO_HUB, now)
        .expect("videos")
        .iter()
        .map(|video| video.confirmed)
        .collect();
    assert_eq!(confirmed, [true, false]);
    let tomorrow = now + 24 * 60 * VIDEO_MINUTE_MS;
    assert_eq!(store.live_videos(VIDEO_HUB, tomorrow).expect("videos").len(), 1);
}

#[test]
fn the_hub_s_list_confirms_ends_and_restores_videos() {
    let store = video_store("videos-list");
    let now = video_now();
    let asked = now - 1_000;
    store.apply_video_announcement(VIDEO_HUB, &started(1, 1), now - 40 * VIDEO_MINUTE_MS).expect("start");
    store.apply_video_announcement(VIDEO_HUB, &started(2, 1), now - 40 * VIDEO_MINUTE_MS).expect("start");
    store.apply_video_announcement(VIDEO_HUB, &ended(3, 4), now - 40 * VIDEO_MINUTE_MS).expect("end");
    // Announced after REM asked, so the answer can't know it.
    store.apply_video_announcement(VIDEO_HUB, &started(4, 1), now).expect("start");

    assert!(!store.apply_video_list(VIDEO_HUB, "never-asked", &[], true, now).expect("unasked"));
    store.start_video_request("list-1", VideoRequestKind::List, asked).expect("ask");
    let listed = [video(1, 1), video(3, 4)];
    assert!(store.apply_video_list(VIDEO_HUB, "list-1", &listed, true, now).expect("list"));

    assert_eq!(video_names(&store), ["Drone 4", "Drone 3", "Drone 1"]);
    assert!(store.live_videos(VIDEO_HUB, now).expect("videos").iter().all(|video| video.confirmed));
    assert_eq!(
        store.latest_video_list_request(now).expect("request"),
        Some((VideoRequestState::Answered { answer: String::new() }, asked))
    );
}

#[test]
fn a_shortened_list_ends_nothing() {
    let store = video_store("videos-short-list");
    let now = video_now();
    store.apply_video_announcement(VIDEO_HUB, &started(1, 1), now - VIDEO_MINUTE_MS).expect("start");
    store.start_video_request("list-1", VideoRequestKind::List, now).expect("ask");
    store.apply_video_list(VIDEO_HUB, "list-1", &[video(2, 1)], false, now).expect("list");
    assert_eq!(video_names(&store), ["Drone 2", "Drone 1"]);
}

#[test]
fn another_hub_s_videos_are_neither_shown_nor_kept() {
    let store = video_store("videos-other-hub");
    let other = "f".repeat(32);
    let now = video_now();
    store.apply_video_announcement(&other, &started(1, 9), now).expect("start");
    assert!(video_names(&store).is_empty());
    assert!(store.apply_video_announcement(VIDEO_HUB, &started(1, 1), now).expect("start"));
    assert_eq!(video_names(&store), ["Drone 1"]);
}

#[test]
fn a_watch_answer_is_given_once_and_a_late_one_is_lost() {
    let store = video_store("videos-play");
    let ask = |id: &str| store.start_video_request(id, VideoRequestKind::Play, 1_000).expect("ask");
    let take = |id: &str, now: i64| store.take_video_request(id, VideoRequestKind::Play, now).expect("take");

    ask("play-1");
    assert_eq!(take("play-1", 2_000), VideoRequestState::Waiting);
    let answer = VideoRequestState::Answered { answer: "v=0".into() };
    assert!(store.finish_video_request("play-1", &answer).expect("answer"));
    assert!(!store.finish_video_request("play-1", &VideoRequestState::Unsent).expect("late failure"));
    assert_eq!(take("play-1", 3_000), answer);
    assert_eq!(take("play-1", 3_000), VideoRequestState::Lost);

    ask("play-2");
    let refused = VideoRequestState::Refused { reason: "not_live".into() };
    store.finish_video_request("play-2", &refused).expect("refusal");
    assert_eq!(take("play-2", 2_000), refused);

    ask("play-3");
    assert_eq!(take("play-3", 1_000 + VIDEO_PLAY_DEADLINE_MS + 1), VideoRequestState::Lost);
    assert!(!store.finish_video_request("play-3", &answer).expect("too late"));
}
