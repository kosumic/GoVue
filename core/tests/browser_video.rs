#![cfg(test)]

use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};

fn call(root: &str, command: Value) -> Value {
    serde_json::from_str(&govue_core::execute(command.to_string(), root.into())).unwrap()
}
fn ok(root: &str, command: Value) -> Value {
    let result = call(root, command);
    assert_eq!(result["ok"], true, "{result}");
    result["value"].clone()
}

#[test]
fn mini_player_keeps_the_watch_page_until_expanded_or_closed() {
    let root = format!(
        "browser-mini-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let open = |url: &str| {
        ok(
            &root,
            json!({"op":"browser_open","url":url,"suspendWatch":true}),
        )
    };
    let back = || ok(&root, json!({"op":"browser_back","suspendWatch":true}));
    let feed = open("https://m.youtube.com/feed/subscriptions");
    let video = open("https://m.youtube.com/watch?v=abcdefghijk");
    let mini = back();
    assert_eq!(mini["activeId"], feed["activeId"]);
    assert_eq!(mini["suspendedWatchId"], video["activeId"]);

    let channel = open("https://m.youtube.com/@example");
    assert_eq!(channel["suspendedWatchId"], video["activeId"]);
    let expanded = ok(&root, json!({"op":"browser_restore_watch"}));
    assert_eq!(expanded["activeId"], video["activeId"]);
    assert!(expanded["suspendedWatchId"].is_null());
    assert_eq!(back()["activeId"], channel["activeId"]);

    let closed = ok(&root, json!({"op":"browser_drop_watch"}));
    assert!(closed["suspendedWatchId"].is_null());
    assert_eq!(closed["activeId"], channel["activeId"]);
    assert_eq!(back()["activeId"], feed["activeId"]);
    let reopened = open("https://m.youtube.com/watch?v=abcdefghijk");
    assert_ne!(reopened["activeId"], video["activeId"]);
}

#[test]
fn chat_video_navigation_reuses_the_document_and_opens_missing_videos() {
    let root = format!(
        "browser-video-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let original = "https://m.youtube.com/watch?v=abcdefghijk&t=12s&list=PLexample";
    let opened = ok(&root, json!({"op":"browser_open","url":original}));
    let id = opened["activeId"].clone();
    let document = opened["tabs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tab| tab["id"] == id)
        .unwrap()
        .clone();
    ok(
        &root,
        json!({"op":"browser_open","url":"https://m.youtube.com/","suspendWatch":true}),
    );
    let restored = ok(&root, json!({"op":"browser_open","videoId":"abcdefghijk"}));
    assert_eq!(restored["activeId"], id);
    assert_eq!(restored["target"]["url"], original);
    assert_eq!(restored["target"]["load"], false);
    assert_eq!(restored["tabs"].as_array().unwrap().len(), 2);
    assert_eq!(
        restored["tabs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|tab| tab["id"] == id)
            .unwrap(),
        &document
    );

    let missing = ok(&root, json!({"op":"browser_open","videoId":"0123456789a"}));
    assert_eq!(
        missing["target"]["url"],
        "https://m.youtube.com/watch?v=0123456789a"
    );
    assert_eq!(missing["target"]["load"], true);
    assert_eq!(missing["tabs"].as_array().unwrap().len(), 2);
    let external = ok(
        &root,
        json!({"op":"browser_open","url":"https://youtube.com.evil.test/watch?v=abcdefghijk"}),
    );
    let safe = ok(&root, json!({"op":"browser_open","videoId":"abcdefghijk"}));
    assert_ne!(safe["activeId"], external["activeId"]);
    assert_eq!(
        safe["target"]["url"],
        "https://m.youtube.com/watch?v=abcdefghijk"
    );
    assert_eq!(safe["target"]["load"], true);
    let before = ok(&root, json!({"op":"browser_state"}));
    for invalid in [
        json!("../unsafe"),
        json!("abcdefghijk&other=value"),
        Value::Null,
        json!(123),
    ] {
        assert_eq!(
            call(&root, json!({"op":"browser_open","videoId":invalid}))["ok"],
            false
        );
        assert_eq!(ok(&root, json!({"op":"browser_state"})), before);
    }
}

#[test]
fn practice_source_timestamps_are_validated_and_reuse_the_watch_tab() {
    let root = format!(
        "browser-practice-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let first = ok(&root, json!({"op":"browser_open","videoId":"abcdefghijk"}));
    let source = ok(
        &root,
        json!({"op":"browser_open","videoId":"abcdefghijk","start":12.75}),
    );
    assert_eq!(source["activeId"], first["activeId"]);
    assert_eq!(
        source["tabs"].as_array().unwrap().len(),
        first["tabs"].as_array().unwrap().len()
    );
    assert_eq!(
        source["target"]["url"],
        "https://m.youtube.com/watch?v=abcdefghijk&t=12s"
    );
    assert_eq!(source["target"]["load"], true);
    let retained = ok(&root, json!({"op":"browser_open","videoId":"abcdefghijk"}));
    assert_eq!(retained["target"]["url"], source["target"]["url"]);
    assert_eq!(retained["target"]["load"], false);
    let before = ok(&root, json!({"op":"browser_state"}));
    for invalid in [
        json!(-1),
        json!(31_536_001),
        json!("12&other=value"),
        Value::Null,
    ] {
        assert_eq!(
            call(
                &root,
                json!({"op":"browser_open","videoId":"abcdefghijk","start":invalid})
            )["ok"],
            false
        );
        assert_eq!(ok(&root, json!({"op":"browser_state"})), before);
    }
}
