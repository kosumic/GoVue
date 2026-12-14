//! Playback-only responses from the currently selected, signed-in watch page.
//! Never put these streams in the guest cache or the download pipeline.
use crate::{Result, json, media};
use serde_json::Value;
use std::io::Read;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use url::Url;

pub(super) const LOGIN_REQUIRED: &str = "YouTube requires sign-in or verification for this video. Standalone extraction cannot access it yet.";
const TV_AGENT: &str = "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version";

/// This web client supports the browser's first-party authentication.
pub fn session_player_request(error: &str) -> Option<Value> {
    (error == LOGIN_REQUIRED).then(|| {
        json!({"clientId":"7", "client":{
            "clientName":"TVHTML5","clientVersion":"5.20260707","userAgent":TV_AGENT
        }})
    })
}

pub struct SessionMedia {
    id: String,
    origin: String,
    data: Value,
    challenge: Option<String>,
    player: String,
}

impl SessionMedia {
    pub fn parse(
        raw: &str,
        origin: &str,
        id: &str,
        request: &str,
    ) -> std::result::Result<Self, String> {
        if !crate::video_id(id)
            || !crate::trusted_origin(origin, id)
            || request.is_empty()
            || raw.len() > 2_000_000
        {
            return Err("Untrusted playback response.".into());
        }
        let mut reply: Value =
            serde_json::from_str(raw).map_err(|_| "Unreadable playback response.")?;
        let data = reply.get_mut("player").map(Value::take).unwrap_or_default();
        if reply["type"] != "sessionMedia"
            || reply["requestId"] != request
            || reply["videoId"] != id
        {
            return Err("The playback request changed.".into());
        }
        if data["videoDetails"]["videoId"] != id || data["playabilityStatus"]["status"] != "OK" {
            return Err("YouTube did not authorize native playback for this video.".into());
        }
        let challenge = data["streamingData"]["adaptiveFormats"]
            .as_array()
            .into_iter()
            .flatten()
            .take(500)
            .filter_map(|format| media::media_url(format["url"].as_str()?))
            .find_map(|address| {
                let url = Url::parse(&address).ok()?;
                url.query_pairs()
                    .find(|(k, v)| k == "n" && valid_signature(v))
                    .map(|(_, v)| v.into_owned())
            });
        let player = reply["playerId"].as_str().unwrap_or_default();
        if challenge.is_some()
            && (player.len() != 8 || !player.bytes().all(|c| c.is_ascii_hexdigit()))
        {
            return Err("YouTube's player version is unavailable.".into());
        }
        Ok(Self {
            id: id.into(),
            origin: origin.into(),
            data,
            challenge,
            player: player.into(),
        })
    }

    /// Only the public player script and one challenge enter the isolated renderer.
    pub fn signature_input(&self) -> std::result::Result<Option<String>, String> {
        let Some(n) = &self.challenge else {
            return Ok(None);
        };
        let script = player_script(&self.player).map_err(|e| e.to_string())?;
        Ok(Some(
            json!({"type":"player","player":script.as_ref(),"requests":[{"type":"n","challenges":[n]}]})
                .to_string(),
        ))
    }

    pub fn catalog(self, answer: Option<&str>) -> std::result::Result<Value, String> {
        let signature = match self.challenge.as_deref() {
            None => None,
            Some(n) => Some((
                n,
                answer
                    .filter(|s| {
                        valid_signature(s)
                            && *s != n
                            && !s.starts_with("enhanced_except_")
                            && !s.starts_with("_w8_")
                    })
                    .ok_or("YouTube's playback signature was invalid.")?,
            )),
        };
        super::direct_catalog(&self.id, &self.data, &[], &self.origin, TV_AGENT, signature)
            .map_err(|e| e.to_string())
    }
}

fn valid_signature(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 512
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
}

// Preserve all other signed query bytes, including their escaping and order.
pub(super) fn signed_address(address: String, signature: Option<(&str, &str)>) -> Option<String> {
    let url = Url::parse(&address).ok()?;
    let mut params = url.query_pairs().filter(|(k, _)| k == "n");
    let Some((_, value)) = params.next() else {
        return Some(address);
    };
    let (expected, answer) = signature?;
    if value != expected || params.next().is_some() {
        return None;
    }
    let (base, query) = address.split_once('?')?;
    let mut pairs: Vec<_> = query.split('&').collect();
    let replaced = format!("n={answer}");
    let pair = pairs.iter_mut().find(|s| s.starts_with("n="))?;
    *pair = &replaced;
    Some(format!("{base}?{}", pairs.join("&")))
}

fn player_script(player: &str) -> Result<Arc<str>> {
    // YouTube versions these public assets by revision. Keep just the latest
    // script, never a signature, page response or account-specific input.
    static SCRIPT: Mutex<Option<(String, Arc<str>)>> = Mutex::new(None);
    const LIMIT: usize = 5_000_000;
    if let Ok(cached) = SCRIPT.lock()
        && let Some((revision, script)) = cached.as_ref()
        && revision == player
    {
        return Ok(Arc::clone(script));
    }
    let url =
        format!("https://www.youtube.com/s/player/{player}/player_ias_tcl.vflset/en_US/base.js");
    let agent = ureq::Agent::config_builder()
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(12)))
        .build()
        .new_agent();
    let response = agent
        .get(url)
        .call()
        .map_err(|_| "YouTube's player script was unavailable.")?;
    if response.status() != 200 {
        return Err("YouTube's player script was unavailable.".into());
    }
    let mut source = String::new();
    response
        .into_body()
        .into_reader()
        .take((LIMIT + 1) as u64)
        .read_to_string(&mut source)
        .map_err(|_| "Could not read YouTube's player script.")?;
    if source.is_empty() || source.len() > LIMIT {
        return Err("Unexpected YouTube player script size.".into());
    }
    let script = Arc::from(source);
    if let Ok(mut cached) = SCRIPT.lock() {
        *cached = Some((player.to_owned(), Arc::clone(&script)));
    }
    Ok(script)
}
