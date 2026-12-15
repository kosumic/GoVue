import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { MEDIA_BRIDGE } from '../src/youtube/mediaBridge.js';

const videoId = 'abcdefghijk';
const otherVideoId = '0123456789a';

function setup({ bound = true, requestFrame } = {}) {
  const dom = new JSDOM('<!doctype html><div id="movie_player"><video></video></div><section id="comments"></section>', {
    url: `https://m.youtube.com/watch?v=${videoId}`, runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const { window } = dom;
  const messages = [];
  const player = window.document.getElementById('movie_player');
  const comments = window.document.getElementById('comments');
  const rect = { left: 0, top: 48, width: 400, height: 225 };
  let occluded = false;
  Object.defineProperties(window, { innerWidth: { value: 400 }, innerHeight: { value: 700 } });
  const transport = { postMessage: raw => messages.push(JSON.parse(raw)) };
  if (bound) window.__govuePageTransport = transport;
  window.fetch = async () => { throw Error('Layout tracking must not request media'); };
  window.HTMLMediaElement.prototype.pause = () => {};
  if (requestFrame) window.HTMLVideoElement.prototype.requestVideoFrameCallback = requestFrame;
  player.pauseVideo = () => {};
  player.getPlayerResponse = () => ({ videoDetails: { videoId } });
  player.getBoundingClientRect = () => rect;
  window.document.elementFromPoint = () => occluded ? comments : player;
  window.eval(MEDIA_BRIDGE);
  return { window, player, rect, messages, bind: () => { window.__govuePageTransport = transport; },
    occlude: value => { occluded = value; },
    layout: () => messages.filter(m => m.type === 'playerLayout').at(-1), close: () => window.close() };
}

test('watch startup shows the selected thumbnail until the first frame, only once', () => {
  let present;
  const env = setup({ requestFrame: callback => { present = callback; return 1; } });
  try {
    const { player, window } = env;
    const video = player.querySelector('video');
    const loading = () => player.querySelector('[role="status"]');
    const style = window.getComputedStyle(loading());
    assert.ok(style.backgroundImage.includes('/vi/' + videoId + '/'));
    assert.equal(style.pointerEvents, 'none');
    video.dispatchEvent(new window.Event('loadeddata'));
    assert.ok(loading(), 'a decoded frame has not necessarily been presented');
    present();
    assert.equal(loading(), null);
    video.dispatchEvent(new window.Event('waiting'));
    window.__govueMedia.configure({});
    assert.equal(loading(), null, 'buffering must not cover a playing video again');
  } finally { env.close(); }
});

test('a delayed frame from the previous watch page cannot dismiss the next thumbnail', () => {
  const frames = [];
  const env = setup({ requestFrame: callback => frames.push(callback) });
  try {
    const { player, window } = env;
    const loading = () => player.querySelector('[role="status"]');
    window.history.pushState({}, '', '/watch?v=' + otherVideoId);
    window.dispatchEvent(new window.Event('govueDocumentChanged'));
    frames[0]();
    assert.ok(loading().style.backgroundImage.includes('/vi/' + otherVideoId + '/'));
    player.querySelector('video').dispatchEvent(new window.Event('error'));
    assert.equal(loading(), null);
    window.__govueMedia.configure({});
    assert.equal(loading(), null);
  } finally { env.close(); }
});

test('startup yields to native playback and falls back to loaded data without frame callbacks', () => {
  const env = setup();
  try {
    const { player, window } = env;
    const loading = () => player.querySelector('[role="status"]');
    window.__govueMedia.native(videoId, true);
    assert.equal(loading(), null);
    window.__govueMedia.native(videoId, false);
    assert.ok(loading());
    player.querySelector('video').dispatchEvent(new window.Event('loadeddata'));
    assert.equal(loading(), null);
  } finally { env.close(); }
});

test('reports the current video as soon as the transport binds or its metadata arrives', () => {
  const env = setup({ bound: false });
  const ready = () => env.messages.filter(message => message.type === 'mediaReady');
  try {
    assert.deepEqual(ready(), []);
    env.bind();
    env.window.__govueMedia.configure({});
    assert.deepEqual(ready(), [{ type: 'mediaReady', videoId }]);

    env.window.history.pushState({}, '', `/watch?v=${otherVideoId}`);
    const video = env.player.querySelector('video');
    video.dispatchEvent(new env.window.Event('durationchange'));
    assert.equal(ready().length, 1, 'the previous player cannot report readiness for this URL');
    env.player.getPlayerResponse = () => ({ videoDetails: { videoId: otherVideoId } });
    video.dispatchEvent(new env.window.Event('loadedmetadata'));
    assert.deepEqual(ready().at(-1), { type: 'mediaReady', videoId: otherVideoId });
  } finally { env.close(); }
});

test('same-video navigation refreshes PiP bounds even if the page keeps its video element', () => {
  const env = setup();
  try {
    const previous = env.layout();
    env.messages.length = 0;
    env.window.history.replaceState({}, '', '/watch?v=' + videoId + '&t=42');
    env.window.dispatchEvent(new env.window.Event('govueDocumentChanged'));
    assert.deepEqual(env.layout(), previous);
    assert.ok(env.messages.some(message => message.type === 'mediaReady' && message.videoId === videoId));
  } finally { env.close(); }
});

test('the web reader gets video bounds without hiding or pausing YouTube', () => {
  const env = setup({ bound: false });
  try {
    const video = env.player.querySelector('video');
    Object.defineProperty(video, 'paused', { value: false });
    video.pause = env.player.pauseVideo = () => assert.fail('web video was paused');
    env.bind();
    env.window.__govueMedia.configure({ adBlock: true, autoPip: true, backgroundPlayback: true });
    assert.notEqual(env.window.getComputedStyle(env.player).opacity, '0');
    assert.equal(env.layout().videoId, videoId);
    assert.equal(env.layout().layout.top + env.layout().layout.height, 273);
  } finally { env.close(); }
});

test('reports the inline video slot and follows scrolling without resizing the page player', async () => {
  const env = setup();
  try {
    assert.equal(env.window.__govueMedia.resolve, undefined, 'page media extraction is retired');
    env.window.__govueMedia.native(videoId, true);
    assert.deepEqual(env.layout(), { type: 'playerLayout', videoId, layout: { ...env.rect, viewportWidth: 400, viewportHeight: 700, visible: true } });
    assert.equal(env.window.getComputedStyle(env.player).opacity, '0');
    env.rect.top = -60;
    env.window.dispatchEvent(new env.window.Event('scroll'));
    await new Promise(resolve => env.window.requestAnimationFrame(resolve));
    assert.equal(env.layout().layout.top, -60);
    assert.equal(env.layout().layout.visible, true);
    assert.equal(env.player.getBoundingClientRect().height, 225);
    env.rect.top = -300;
    env.window.__govueMedia.configure({});
    assert.equal(env.layout().layout.visible, false);
  } finally { env.close(); }
});

test('yields the native surface to an overlapping comments panel and restores it on dismissal', () => {
  const env = setup();
  try {
    env.window.__govueMedia.native(videoId, true);
    env.occlude(true); env.window.__govueMedia.configure({});
    assert.equal(env.layout().layout.visible, false);
    env.occlude(false); env.window.__govueMedia.configure({});
    assert.equal(env.layout().layout.visible, true);
    env.window.__govueMedia.native(videoId, false);
    assert.equal(env.window.document.documentElement.dataset.govueNativePlayer, 'false');
    assert.notEqual(env.window.getComputedStyle(env.player).opacity, '0');
  } finally { env.close(); }
});

test('releases the old video slot on in-page navigation and ignores stale native ownership', () => {
  const env = setup();
  try {
    env.window.__govueMedia.native(videoId, true);
    env.window.history.pushState({}, '', `/watch?v=${otherVideoId}`);
    env.window.__govueMedia.configure({});
    env.window.__govueMedia.native(videoId, true);
    assert.equal(env.window.document.documentElement.dataset.govueNativePlayer, 'false');
    env.window.__govueMedia.native(otherVideoId, true);
    assert.equal(env.layout().videoId, otherVideoId);
    assert.equal(env.window.document.documentElement.dataset.govueNativePlayer, 'true');
  } finally { env.close(); }
});

function signedInPage(env) {
  const active = { videoDetails: { videoId }, playabilityStatus: { status: 'OK' } };
  env.window.document.cookie = 'SAPISID=session-fixture; Secure';
  Object.defineProperty(env.window.crypto, 'subtle', { value: globalThis.crypto.subtle });
  env.window.TextEncoder = TextEncoder;
  env.player.getPlayerResponse = () => active;
  env.window.ytcfg = { get: key => ({
    LOGGED_IN: true, PLAYER_JS_URL: '/s/player/1234abcd/base.js', STS: 20501, INNERTUBE_CONTEXT: { client: { visitorData: 'document-only' } },
  })[key] };
  return active;
}

const profile = { clientId: '7', client: { clientName: 'TVHTML5', clientVersion: '5.20260707' } };

test('a cancelled or navigated playback request cannot deliver a late player response', async () => {
  for (const action of ['cancel', 'navigate']) {
    const env = setup();
    try {
      const active = signedInPage(env);
      const bridge = env.window.__govueMedia;
      const response = Promise.withResolvers();
      const started = Promise.withResolvers();
      let signal;
      env.window.fetch = (_, options) => {
        signal = options.signal;
        started.resolve();
        return response.promise;
      };
      const pending = bridge.requestPlayback('attempt', videoId, profile);
      await Promise.race([started.promise, pending]);
      if (action === 'cancel') bridge.cancelPlayback('attempt');
      else {
        env.window.history.pushState({}, '', '/watch?v=' + otherVideoId);
        bridge.configure({});
      }
      response.resolve({ ok: true, json: async () => active });
      await pending;
      assert.ok(signal.aborted);
      assert.equal(env.messages.some(message => message.type === 'sessionMedia'), false);
    } finally { env.close(); }
  }
});

test('signed-in native playback keeps authentication and unrelated page data inside YouTube', async () => {
  const env = setup();
  try {
    const active = signedInPage(env);
    active.captions = { playerCaptionsTracklistRenderer: { captionTracks: [
      { vssId: '.en', languageCode: 'en', baseUrl: 'private-caption-url' },
    ] } };
    let request;
    const stream = { itag: 140, url: 'https://r1.googlevideo.com/videoplayback?n=example' };
    env.window.fetch = async (url, options) => {
      request = { url, ...options };
      return { ok: true, json: async () => ({ ...active, trackingParams: 'tracking-only',
        streamingData: { adaptiveFormats: [stream, { ...stream, drmFamilies: ['protected'] }] } }) };
    };
    await env.window.__govueMedia.requestPlayback('attempt', videoId, profile);
    assert.equal(request.url, '/youtubei/v1/player?prettyPrint=false');
    assert.equal(request.credentials, 'same-origin');
    assert.equal(request.mode, 'same-origin');
    assert.equal(request.redirect, 'error');
    assert.equal(JSON.parse(request.body).videoId, videoId);
    assert.ok(request.headers.Authorization);
    const response = env.messages.find(message => message.type === 'sessionMedia');
    assert.equal(response.requestId, 'attempt');
    assert.equal(response.videoId, videoId);
    assert.deepEqual(response.player.streamingData.adaptiveFormats, [stream]);
    assert.doesNotMatch(JSON.stringify(response), /session-fixture|document-only|tracking-only|private-caption-url|SAPISIDHASH/);
  } finally { env.close(); }
});

test('the page must authorize this video before an account request can start', async () => {
  for (const reason of ['different video', 'login required', 'signed out']) {
    const env = setup();
    try {
      const active = signedInPage(env);
      if (reason === 'different video') active.videoDetails.videoId = otherVideoId;
      if (reason === 'login required') active.playabilityStatus.status = 'LOGIN_REQUIRED';
      if (reason === 'signed out') env.window.ytcfg.get = () => false;
      let fetched = false;
      env.window.fetch = async () => { fetched = true; };
      await env.window.__govueMedia.requestPlayback('attempt', videoId, profile);
      assert.equal(fetched, false, reason);
      assert.equal(env.messages.at(-1).player, undefined);
    } finally { env.close(); }
  }
});
