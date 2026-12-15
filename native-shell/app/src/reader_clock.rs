use std::rc::Rc;
use std::time::{Duration, Instant};

use govue_shell_runtime::{Core, TranscriptReader, WatchPlayback};
use nsh_core::prelude::*;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Clone)]
pub struct ReaderClock {
    watch: WatchPlayback,
    enabled: Memo<bool>,
    change: Rc<dyn Fn(bool)>,
    reset: Signal<u64>,
    web_time: Signal<Option<(String, f64)>>,
}

#[derive(Deserialize)]
struct Step {
    pause: bool,
    cursor: Value,
}

impl ReaderClock {
    pub fn new(
        core: Core,
        reader: TranscriptReader,
        watch: WatchPlayback,
        enabled: impl Fn() -> bool + 'static,
        change: impl Fn(bool) + 'static,
    ) -> Self {
        let clock = Self {
            watch,
            enabled: computed(enabled),
            change: Rc::new(change),
            reset: signal(0),
            web_time: signal(None),
        };
        let target = computed({
            let clock = clock.clone();
            move || {
                if !reader.visible()
                    || clock.watch.preparing()
                    || lifecycle() != nsh_core::platform::Lifecycle::Active
                {
                    return None;
                }
                let snapshot = reader.snapshot()?;
                let document = snapshot.document(0)?;
                let native = clock.watch.video();
                let pause = clock.enabled.get();
                if native
                    .as_ref()
                    .is_some_and(|current| !pause || current.video_id != snapshot.video_id)
                {
                    return None;
                }
                Some((
                    snapshot.video_id.clone(),
                    document.data.track_id.clone(),
                    native.map(|video| video.generation),
                    pause,
                ))
            }
        });
        effect({
            let clock = clock.clone();
            move || {
                let _ = clock.reset.get();
                clock.watch.stop_reader_probe();
                clock.web_time.set(None);
                if let Some((video, track, native, pause)) = target.get() {
                    let clock = clock.clone();
                    let core = core.clone();
                    spawn(async move {
                        clock.follow(core, &video, &track, native, pause).await;
                    });
                }
            }
        });
        clock
    }

    pub fn position(&self, video: &str) -> Option<f64> {
        if let Some(current) = self.watch.video() {
            return self
                .watch
                .status()
                .filter(|_| current.video_id == video)
                .map(|status| status.position);
        }
        self.web_time.with(|sample| {
            sample
                .as_ref()
                .filter(|(id, _)| id == video)
                .map(|(_, position)| *position)
        })
    }

    pub fn paused_after_line(&self) -> bool {
        self.enabled.get()
    }

    pub fn toggle(&self) {
        (self.change)(!self.enabled.get_untracked());
    }

    pub fn seek(&self, id: &str, time: f64) {
        self.reset.update(|revision| *revision += 1);
        if let Some(video) = self.watch.video() {
            if video.video_id == id {
                self.watch.seek(video.generation, time);
                self.watch.player().play(video.generation);
            }
        } else {
            self.watch.seek_web(id, time);
        }
    }

    async fn follow(self, core: Core, video: &str, track: &str, native: Option<u64>, pause: bool) {
        let mut cursor = Value::Null;
        let mut last = None;
        let mut generation = None;
        loop {
            let web = if native.is_none() {
                let sample = self.watch.reader_position(video).await;
                self.web_time.set(
                    sample
                        .as_ref()
                        .map(|sample| (video.to_owned(), sample.position)),
                );
                sample
            } else {
                None
            };
            let sample = web
                .as_ref()
                .map(|sample| {
                    (
                        sample.generation,
                        sample.position,
                        sample.playing,
                        sample.seeking,
                        sample.rate,
                    )
                })
                .or_else(|| {
                    native.zip(self.watch.status()).map(|(id, status)| {
                        (id, status.position, status.playing, false, status.rate)
                    })
                });
            if pause && let Some((id, position, playing, seeking, rate)) = sample {
                if generation != Some(id) {
                    generation = Some(id);
                    cursor = Value::Null;
                    last = None;
                }
                let now = Instant::now();
                let elapsed = last
                    .replace(now)
                    .map_or(0.0, |previous| now.duration_since(previous).as_secs_f64());
                let step = core
                    .execute::<Step>(json!({"op":"transcript_playback","videoId":video,
                    "trackId":track,"position":position,"playing":playing,"seeking":seeking,
                    "rate":rate,"elapsed":elapsed,"cursor":cursor}))
                    .await;
                if let Ok(step) = step {
                    cursor = step.cursor;
                    if step.pause {
                        if let Some(web) = &web {
                            self.watch.pause_web(video, web);
                        } else if let Some(generation) = native {
                            self.watch.player().pause(generation);
                        }
                    }
                }
            }
            timer(Duration::from_millis(200)).await;
        }
    }
}
