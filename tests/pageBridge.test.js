import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';

const YOUTUBE_BRIDGE = readFileSync(new URL('../src/youtube/pageBridge.js', import.meta.url), 'utf8');

const WEB_PLAYBACK = readFileSync(new URL('../src/youtube/webPlayback.js', import.meta.url), 'utf8');

const videoId = 'abcdefghijk';
const otherVideoId = '0123456789a';
const track = { vssId: '.en', name: { simpleText: 'English' }, languageCode: 'en', baseUrl: `https://www.youtube.com/api/timedtext?v=${videoId}&signature=keep-me` };

function setup(fetch, { url = `https://www.youtube.com/watch?v=${videoId}`, tracks = [track], context = true } = {}) {
  const dom = new JSDOM('<!doctype html><title>Example - YouTube</title><video></video>', { url, runScripts: 'outside-only' });
  const { window } = dom;
  // Speed up page-readiness deadlines while keeping asynchronous DOM hydration.
  const now = window.Date.now.bind(window.Date);
  const epoch = now();
  window.Date.now = () => epoch + (now() - epoch) * 20;
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    const hidden = this.hidden || this.closest('[hidden]');
    return { width: hidden ? 0 : 100, height: hidden ? 0 : 44 };
  };
  const watch = window.document.createElement('ytd-watch-flexy');
  watch.data = {};
  window.document.body.append(watch);
  const messages = [];
  const requests = [];
  window.__govuePageTransport = { postMessage: raw => messages.push(JSON.parse(raw)) };
  window.ytInitialPlayerResponse = { videoDetails: { videoId, title: 'Example' }, captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } } };
  window.ytcfg = { get: key => context && key === 'INNERTUBE_CONTEXT' ? { client: { clientName: 'WEB', clientVersion: 'fixture' } } : null };
  window.fetch = async (url, options) => {
    requests.push({ url, options });
    return fetch(url, options);
  };
  const response = (data, ok = true) => ({ ok, json: async () => data, text: async () => typeof data === 'string' ? data : JSON.stringify(data), clone: () => response(data, ok) });
  return { dom, window, messages, requests, response, close: () => window.close() };
}

test('bridge is idempotent, stays off other origins, and seeks only the current video', () => {
  const env = setup(async () => env.response({}));
  const other = setup(async () => other.response({}), { url: 'https://youtube.com.evil.test/watch?v=abcdefghijk' });
  try {
    const fetch = env.window.fetch;
    const open = env.window.XMLHttpRequest.prototype.open;
    env.window.eval(YOUTUBE_BRIDGE);
    const bridge = env.window.__govue;
    assert.equal(bridge.extract, undefined);
    assert.equal(env.window.fetch, fetch, 'playback bridge must not capture caption requests');
    assert.equal(env.window.XMLHttpRequest.prototype.open, open);
    env.window.eval(YOUTUBE_BRIDGE);
    assert.equal(env.window.__govue, bridge);
    let plays = 0;
    env.window.document.querySelector('video').play = () => { plays++; return Promise.resolve(); };
    env.window.__govue.seek(videoId, 42.5);
    assert.equal(env.window.document.querySelector('video').currentTime, 42.5);
    assert.equal(plays, 1);
    env.window.__govue.seek(otherVideoId, 10);
    assert.equal(env.window.document.querySelector('video').currentTime, 42.5);
    assert.equal(plays, 1);
    other.window.eval(YOUTUBE_BRIDGE);
    other.window.eval(WEB_PLAYBACK);
    assert.equal(other.window.__govue, undefined);
    assert.equal(other.window.__govueWeb, undefined);
  } finally { env.close(); other.close(); }
});

function webPlayer({ muted = false, paused = false } = {}) {
  const env = setup();
  const { window } = env;
  const video = window.document.querySelector('video');
  const player = window.document.createElement('div');
  player.id = 'movie_player';
  window.document.body.append(player);
  player.append(video);
  player.getPlayerResponse = () => window.ytInitialPlayerResponse;
  video.muted = muted;
  Object.defineProperties(video, {
    paused: { get: () => paused },
    duration: { value: 240 },
    readyState: { value: 4 },
  });
  video.pause = () => { paused = true; video.dispatchEvent(new window.Event('pause')); };
  video.play = () => {
    paused = false;
    video.dispatchEvent(new window.Event('playing'));
    return Promise.resolve();
  };
  window.eval(YOUTUBE_BRIDGE);
  window.eval(WEB_PLAYBACK);
  const controls = window.__govueWeb;
  controls.watch(1, videoId);
  return { ...env, controls, video };
}

test('web playback starts with sound and keeps a manual mute across play and layout changes', () => {
  const { controls, video, close } = webPlayer({ muted: true });
  try {
    assert.equal(video.muted, false);
    video.muted = true;
    controls.watch(1, videoId);
    controls.control(1, 'pause');
    controls.control(1, 'play');
    controls.control(1, 'pip');
    controls.control(1, 'inline');
    assert.equal(video.muted, true);
  } finally { close(); }
});

test('startup audio waits for the selected content and leaves ads and paused media alone', () => {
  const { window, controls, video, close } = webPlayer({ muted: true, paused: true });
  try {
    const player = window.document.getElementById('movie_player');
    let playerMuted = true;
    player.isMuted = () => playerMuted;
    player.unMute = () => { playerMuted = false; };
    assert.equal(video.muted, true);
    player.classList.add('ad-showing');
    controls.control(1, 'play');
    assert.equal(video.muted, true);
    assert.equal(playerMuted, true);
    player.classList.remove('ad-showing');
    player.getVideoData = () => ({ video_id: otherVideoId });
    video.dispatchEvent(new window.Event('playing'));
    assert.equal(video.muted, true);
    player.getVideoData = () => ({ video_id: videoId });
    video.dispatchEvent(new window.Event('playing'));
    assert.equal(playerMuted, false);
    assert.equal(video.muted, false);
  } finally { close(); }
});

test('Android controls follow the playing web video and retire on navigation', () => {
  const { window, controls, video, messages, close } = webPlayer();
  try {
    const status = () => messages.filter(message => message.type === 'webPlayback').at(-1);
    assert.equal(status().playing, true);
    assert.equal(status().videoId, videoId);
    assert.equal(status().title, 'Example');
    controls.control(1, 'pause');
    assert.equal(status().playing, false);
    controls.control(1, 'seek', 70);
    controls.control(1, 'seek', 241);
    assert.equal(video.currentTime, 70);
    assert.equal(video.paused, true, 'seeking must preserve a lock-screen pause');
    controls.watch(2, videoId);
    controls.control(1, 'play');
    assert.equal(video.paused, true);
    controls.control(2, 'play');
    assert.equal(status().requestId, '2');
    assert.equal(status().playing, true);
    assert.equal(status().seconds, 70);
    window.history.pushState({}, '', '/watch?v=' + otherVideoId);
    controls.control(2, 'pause');
    assert.equal(video.paused, false, 'old controls must stop as soon as the URL changes');
    const last = status();
    video.pause();
    assert.equal(status(), last);
  } finally { close(); }
});

test('a background interruption gets one recovery attempt, respecting pauses and disabled playback', () => {
  const { controls, video, window, close } = webPlayer();
  try {
    controls.visibility(1, true, true);
    video.pause();
    controls.recover(1);
    assert.equal(video.paused, false);
    video.pause();
    controls.recover(1);
    assert.equal(video.paused, true, 'do not repeatedly restart the video');
    controls.visibility(1, false, true);
    controls.visibility(1, true, true);
    controls.recover(1);
    assert.equal(video.paused, true, 'do not resume a video paused before leaving the app');
    for (const action of ['pause', 'disable', 'switch tabs']) {
      controls.visibility(1, false, true);
      controls.control(1, 'play');
      assert.equal(video.paused, false);
      controls.visibility(1, true, action !== 'disable');
      if (action === 'pause') controls.control(1, 'pause');
      if (action === 'switch tabs') {
        window.dispatchEvent(new window.CustomEvent('tabVisibilityChanged', { detail: { active: false } }));
        controls.control(1, 'play');
      }
      controls.recover(1);
      assert.equal(video.paused, true, action);
    }
  } finally { close(); }
});

test('PiP shows only the original video and restores the watch page on exit or navigation', () => {
  const { window, controls, video, close } = webPlayer();
  try {
    const page = window.document.querySelector('ytd-watch-flexy');
    const display = element => window.getComputedStyle(element).display;
    const before = display(page);
    video.currentTime = 77;
    controls.control(1, 'pip');
    assert.equal(display(page), 'none');
    assert.notEqual(display(video), 'none');
    assert.equal(window.document.querySelector('video'), video);
    controls.control(1, 'inline');
    assert.equal(display(page), before);
    assert.equal(video.currentTime, 77);
    assert.equal(video.paused, false);
    controls.control(1, 'pip');
    window.history.pushState({}, '', '/watch?v=' + otherVideoId);
    window.dispatchEvent(new window.Event('govueDocumentChanged'));
    assert.equal(display(page), before);
  } finally { close(); }
});

test('caption taps seek and resume through the current YouTube player, rejecting stale or invalid targets', () => {
  const env = setup(async () => env.response({}));
  try {
    const player = env.window.document.createElement('div');
    player.id = 'movie_player';
    const actions = [];
    player.seekTo = (seconds, allowSeekAhead) => actions.push(['seek', seconds, allowSeekAhead]);
    player.playVideo = () => actions.push(['play']);
    env.window.document.body.append(player);
    env.window.eval(YOUTUBE_BRIDGE);
    env.window.__govue.seek(videoId, 24.8);
    assert.deepEqual(actions, [['seek', 24.8, true], ['play']]);
    assert.equal(env.window.document.querySelector('video').currentTime, 0);
    for (const seconds of [-1, NaN, Infinity]) env.window.__govue.seek(videoId, seconds);
    env.window.__govue.seek(otherVideoId, 10);
    player.classList.add('ad-showing');
    env.window.__govue.seek(videoId, 10);
    player.classList.remove('ad-showing');
    env.window.history.pushState({}, '', `/watch?v=${otherVideoId}`);
    player.getVideoData = () => ({ video_id: videoId });
    env.window.__govue.seek(otherVideoId, 10);
    env.window.__govue.seek(videoId, 10);
    assert.equal(actions.length, 2);
  } finally { env.close(); }
});

test('playback positions follow the web video across seeks and retain request correlation', () => {
  const env = setup(async () => env.response({}));
  try {
    const video = env.window.document.querySelector('video');
    env.window.eval(YOUTUBE_BRIDGE);
    video.currentTime = 42.5;
    env.window.__govue.position('position:1', videoId);
    assert.deepEqual(env.messages.at(-1), { type: 'playbackPosition', requestId: 'position:1', videoId, seconds: 42.5 });
    video.currentTime = 3;
    env.window.__govue.position('position:2', videoId);
    assert.deepEqual(env.messages.at(-1), { type: 'playbackPosition', requestId: 'position:2', videoId, seconds: 3 });
    const count = env.messages.length;
    env.window.__govue.position('stale', otherVideoId);
    assert.equal(env.messages.length, count);
    const quoted = 'quote"\nrequest';
    env.window.__govue.position(quoted, videoId);
    assert.equal(env.messages.at(-1).requestId, quoted);
  } finally { env.close(); }
});

test('playback positions reject a stale SPA player and hide ad or unavailable timelines', () => {
  const env = setup(async () => env.response({}));
  try {
    const player = env.window.document.createElement('div');
    player.id = 'movie_player';
    player.getVideoData = () => ({ video_id: videoId });
    env.window.document.body.append(player);
    const video = env.window.document.querySelector('video');
    player.append(video);
    video.currentTime = 12;
    env.window.eval(YOUTUBE_BRIDGE);
    player.classList.add('ad-showing');
    env.window.__govue.position('position:1', videoId);
    assert.equal(env.messages.at(-1).seconds, null);
    player.classList.remove('ad-showing');
    env.window.__govue.position('position:1', videoId);
    assert.equal(env.messages.at(-1).seconds, 12);
    video.remove();
    player.getCurrentTime = () => NaN;
    env.window.__govue.position('position:1', videoId);
    assert.equal(env.messages.at(-1).seconds, null);
    player.getCurrentTime = () => 31.25;
    env.window.__govue.position('position:1', videoId);
    assert.equal(env.messages.at(-1).seconds, 31.25);
    env.window.history.pushState({}, '', `/watch?v=${otherVideoId}`);
    env.window.ytInitialPlayerResponse.videoDetails.videoId = otherVideoId;
    const count = env.messages.length;
    env.window.__govue.position('position:2', otherVideoId);
    assert.equal(env.messages.length, count, 'The URL changed but the old player still owns the video');
    player.getVideoData = () => ({ video_id: otherVideoId });
    env.window.__govue.position('position:2', otherVideoId);
    assert.equal(env.messages.at(-1).videoId, otherVideoId);
    assert.equal(env.messages.at(-1).seconds, 31.25);
  } finally { env.close(); }
});

test('line pauses require the current request, player, and timeline and can be cancelled', () => {
  const env = setup(async () => env.response({}));
  try {
    const player = env.window.document.createElement('div');
    player.id = 'movie_player';
    let owner = videoId;
    player.getVideoData = () => ({ video_id: owner });
    let pauses = 0;
    player.pauseVideo = () => { pauses++; };
    env.window.document.body.append(player);
    const video = env.window.document.querySelector('video');
    player.append(video);
    video.currentTime = 2;
    video.playbackRate = 1.5;
    Object.defineProperty(video, 'paused', { value: false });
    env.window.eval(YOUTUBE_BRIDGE);
    env.window.__govue.position('current', videoId, true);
    assert.deepEqual(env.messages.at(-1), { type: 'playbackPosition', requestId: 'current', videoId,
      seconds: 2, playing: true, seeking: false, rate: 1.5 });
    env.window.__govue.pause('old', videoId, 2);
    env.window.__govue.pause('current', otherVideoId, 2);
    env.window.__govue.pause('current', videoId, 20);
    player.classList.add('ad-showing');
    env.window.__govue.pause('current', videoId, 2);
    player.classList.remove('ad-showing');
    owner = otherVideoId;
    env.window.__govue.pause('current', videoId, 2);
    owner = videoId;
    assert.equal(pauses, 0);
    env.window.__govue.pause('current', videoId, 2);
    assert.equal(pauses, 1);
    env.window.__govue.cancelPosition('current');
    env.window.__govue.pause('current', videoId, 2);
    assert.equal(pauses, 1, 'closing the reader cancels queued pauses');
    env.window.__govue.position('next', videoId, true);
    Object.defineProperty(video, 'seeking', { value: true });
    env.window.__govue.pause('next', videoId, 2);
    assert.equal(pauses, 1, 'a seek invalidates the sampled timeline');
  } finally { env.close(); }
});

test('preloaded startup waits for the selected video to finish seeking', { timeout: 2000 }, async () => {
  const env = setup(async () => env.response({}));
  try {
    const { window } = env;
    const player = window.document.createElement('div');
    player.id = 'movie_player';
    let owner = otherVideoId;
    player.getVideoData = () => ({ video_id: owner });
    const video = window.document.querySelector('video');
    player.append(video);
    window.document.body.append(player);
    let seeking = true;
    Object.defineProperties(video, {
      readyState: { value: 1 },
      seeking: { get: () => seeking },
    });
    video.currentTime = 91.5;
    window.eval(YOUTUBE_BRIDGE);
    const positions = [];
    const position = new Promise(resolve => {
      window.__govuePageTransport.postMessage = raw => {
        const message = JSON.parse(raw);
        if (message.type === 'playbackPosition') {
          positions.push(message);
          resolve(message);
        }
      };
    });
    window.__govue.probeStart('startup', videoId);
    owner = videoId;
    await new Promise(resolve => window.setTimeout(resolve, 65));
    assert.deepEqual(positions, []);
    seeking = false;
    assert.deepEqual(await position, {
      type: 'playbackPosition', requestId: 'startup', videoId,
      seconds: 91.5, playing: false, seeking: false, rate: 1,
    });
  } finally { env.close(); }
});
