//! Android's media session and PiP control the retained page, never a second player.
use super::{PlaybackStatus, WatchDocument, WatchPlayback};
use serde_json::{Value, json};
use std::rc::Rc;
use std::sync::atomic::{AtomicU64, Ordering};

/// Separate generations from native loads, including rapid handoffs on the same video.
static NEXT_WEB: AtomicU64 = AtomicU64::new(1 << 40);

#[derive(Clone, PartialEq)]
pub struct MediaVideo {
    pub video_id: String,
    pub generation: u64,
    pub title: String,
    pub author: String,
    pub offline: bool,
}

#[derive(PartialEq)]
pub(super) struct WebMedia {
    video: MediaVideo,
    status: Rc<PlaybackStatus>,
}

impl WatchPlayback {
    pub(super) fn observe_web(&self, watch: &WatchDocument) {
        if !cfg!(target_os = "android")
            || self.web_document(&watch.video_id).is_none()
            || self.error.with_untracked(Option::is_some)
        {
            return;
        }
        let mut page = self.page.borrow_mut();
        if page.web_generation.is_none() {
            let owner = NEXT_WEB.fetch_add(1, Ordering::Relaxed);
            page.web_generation = Some(owner);
            watch.tab.web_playback(
                &watch.document,
                &watch.video_id,
                owner,
                self.background_allowed(),
            );
        }
    }

    fn background_allowed(&self) -> bool {
        self.settings.with_untracked(|prefs| {
            prefs.as_ref().and_then(|s| s.get("backgroundPlayback")) == Some(&Value::Bool(true))
        })
    }

    pub(super) fn configure_web(&self) {
        let page = self.page.borrow();
        if let (Some(watch), Some(owner)) = (&page.watch, page.web_generation) {
            watch.tab.web_playback(
                &watch.document,
                &watch.video_id,
                owner,
                self.background_allowed(),
            );
        }
    }

    pub(super) fn stop_web(&self) {
        let mut page = self.page.borrow_mut();
        if page.web_generation.take().is_some() {
            if let Some(watch) = &page.watch {
                watch
                    .tab
                    .web_playback(&watch.document, &watch.video_id, 0, false);
            }
            drop(page);
            self.web_media.set(None);
        }
    }

    pub(super) fn receive_web(&self, watch: &WatchDocument, message: Value) {
        let Some(generation) = self.page.borrow().web_generation else {
            return;
        };
        let Ok(Some(sample)) = self.core.state::<Option<Value>>(json!({
            "op":"browser_position", "origin":watch.origin, "videoId":watch.video_id,
            "requestId":generation.to_string(), "message":message, "playback":true
        })) else {
            return;
        };
        let Some(position) = sample["position"].as_f64().filter(|p| *p <= 604800.0) else {
            return;
        };
        let playing = sample["playing"] == true;
        if !playing && self.web_media.with_untracked(Option::is_none) {
            return;
        }
        let text = |key: &str| {
            message[key]
                .as_str()
                .unwrap_or_default()
                .chars()
                .filter(|c| !c.is_control())
                .take(240)
                .collect()
        };
        let state = if message["ended"] == true {
            "ended"
        } else if playing && message["buffering"] == true {
            "buffering"
        } else {
            "ready"
        };
        let media = WebMedia {
            video: MediaVideo {
                video_id: watch.video_id.clone(),
                title: text("title"),
                author: text("author"),
                generation,
                offline: false,
            },
            status: Rc::new(PlaybackStatus {
                state: state.into(),
                position,
                buffered_position: position,
                duration: message["duration"]
                    .as_f64()
                    .filter(|d| *d > 0.0 && *d <= 604800.0),
                playing,
                rate: sample["rate"].as_f64().unwrap_or(1.0),
                error_code: None,
                live_offset: None,
                diagnostics: Value::Null,
            }),
        };
        self.web_media.set(Some(Rc::new(media)));
    }

    /// Only OS playback controls include web sessions. The native surface and
    /// extraction lifecycle deliberately continue to use video() and status().
    pub fn media_video(&self) -> Option<MediaVideo> {
        self.video()
            .map(|v| MediaVideo {
                video_id: v.video_id,
                generation: v.generation,
                title: v.title,
                author: v.author,
                offline: v.offline,
            })
            .or_else(|| self.web_media.with(|m| m.as_ref().map(|m| m.video.clone())))
    }

    pub fn media_status(&self) -> Option<Rc<PlaybackStatus>> {
        self.status().or_else(|| {
            self.web_media
                .with(|m| m.as_ref().map(|m| m.status.clone()))
        })
    }

    pub fn web_owner(&self) -> Option<u64> {
        self.web_media
            .with(|m| m.as_ref().map(|m| m.video.generation))
    }

    pub fn web_control(&self, generation: u64, action: &str, seconds: f64) {
        let page = self.page.borrow();
        if let Some(watch) = &page.watch
            && page.web_generation == Some(generation)
        {
            watch.inject(&format!(
                "window.__govueWeb?.control({},{},{});",
                json!(generation),
                json!(action),
                json!(seconds)
            ));
        }
    }

    pub fn pip_frame(&self, width: f32) -> crate::EmbeddedVideoFrame {
        if self.web_owner().is_some() {
            if let Some(frame) = self.presentation.get() {
                return frame;
            }
            if let Some(layout) = self.layout.get() {
                return layout.frame(width);
            }
        }
        self.frame(width)
    }
}
