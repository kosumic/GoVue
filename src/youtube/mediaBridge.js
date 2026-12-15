// Runs in YouTube's page runtime. Keep helpers inside this literal.
export const MEDIA_BRIDGE = String.raw`
(() => {
  if (window.__govueMedia || location.protocol !== 'https:' || !['youtube.com','www.youtube.com','m.youtube.com','music.youtube.com'].includes(location.hostname)) return;
  const id = () => {
    const url = new URL(location.href);
    const value = url.pathname === '/watch' ? url.searchParams.get('v') : url.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{11})/)?.[1];
    return /^[\w-]{11}$/.test(value || '') ? value : null;
  };
  const player = () => document.getElementById('movie_player');
  const post = value => window.__govuePageTransport?.postMessage(JSON.stringify(value));
  let settings = { adBlock:true, sponsorBlock:true, categories:['sponsor','selfpromo','interaction'] };
  let owner = id();
  let segments = [];
  let nativeOwner = null;
  let sessionRequest;
  let cover = null;
  let startupDone = false;

  function removeCover() {
    if (!cover) return;
    clearTimeout(cover.timeout);
    if (cover.frame != null) cover.video.cancelVideoFrameCallback?.(cover.frame);
    cover.node.remove();
    cover = null;
  }
  function showStartup(videoId, p, video) {
    if (startupDone) return;
    if (cover && (cover.video !== video || cover.node.parentNode !== p)) removeCover();
    if (!videoId || !video || location.pathname !== '/watch' || settings.nativePlayback ||
        nativeOwner === videoId || p.matches('.ad-showing,.ad-interrupting,[data-govue-pip]')) {
      removeCover();
      return;
    }
    const currentId = p.getVideoData?.()?.video_id;
    if (currentId && currentId !== videoId) {
      removeCover();
      return;
    }
    if (video.error || p.classList.contains('ytp-error') || (!cover && video.readyState >= 2)) {
      startupDone = true;
      removeCover();
      return;
    }
    if (cover) return;
    const node = document.createElement('div');
    node.setAttribute('role', 'status');
    node.setAttribute('aria-label', 'Loading video');
    node.className = 'govue-video-startup';
    node.style.backgroundImage = 'url("https://i.ytimg.com/vi/' + videoId + '/hqdefault.jpg")';
    p.appendChild(node);
    const entry = { video, node };
    cover = entry;
    const finish = () => {
      if (cover !== entry) return;
      startupDone = true;
      removeCover();
    };
    // Keep the thumbnail until the first frame reaches the compositor.
    entry.frame = video.requestVideoFrameCallback?.(finish);
    entry.timeout = setTimeout(finish, 12000);
  }
  function startupEvent(event) {
    if (event.type === 'loadstart') {
      if (event.target === player()?.querySelector('video')) tick();
    } else if (event.target === cover?.video && (event.type === 'error' || cover.frame == null)) {
      startupDone = true;
      removeCover();
    }
  }
  // YouTube's first-party player API also expects an origin-bound signature.
  // It is created and used in this document, never sent to the native bridge.
  async function playerHeaders() {
    const cookie = name => document.cookie.split(/;\s*/).find(pair => pair.startsWith(name + '='))?.slice(name.length + 1);
    const sid = cookie('SAPISID') || cookie('__Secure-3PAPISID');
    if (!sid || !window.crypto?.subtle) return null;
    const timestamp = Math.floor(Date.now() / 1000);
    const input = new TextEncoder().encode([timestamp, sid, location.origin].join(' '));
    const digest = await window.crypto.subtle.digest('SHA-1', input);
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,'0')).join('');
    const session = String(window.ytcfg.get('SESSION_INDEX') ?? '0');
    if (!/^\d{1,3}$/.test(session)) return null;
    return {Authorization:'SAPISIDHASH ' + timestamp + '_' + hash, 'X-Origin':location.origin, 'X-Goog-AuthUser':session};
  }
  function cancelPlayback(requestId) {
    if (!sessionRequest || sessionRequest.id !== requestId) return;
    sessionRequest.controller.abort();
    sessionRequest = null;
  }
  // Only an explicit native request can use this document's YouTube session.
  // Keep cookies, visitor context, tracking data and proof material in the page.
  async function requestPlayback(requestId, videoId, profile) {
    if (id() !== videoId || !videoId || sessionRequest?.id === requestId) return;
    cancelPlayback(sessionRequest?.id);
    const controller = new AbortController();
    const request = { id:requestId, controller };
    sessionRequest = request;
    const current = () => sessionRequest === request && id() === videoId;
    const timeout = setTimeout(() => controller.abort(), 10000);
    const reply = { type:'sessionMedia', requestId, videoId };
    try {
      const active = player()?.getPlayerResponse?.();
      const matches = data => data?.videoDetails?.videoId === videoId && data.playabilityStatus?.status === 'OK';
      if (!matches(active) || !window.ytcfg?.get?.('LOGGED_IN')) return;
      const config = window.ytcfg;
      const context = config.get('INNERTUBE_CONTEXT');
      const script = config.get('PLAYER_JS_URL') || Array.from(document.scripts, node => node.src)
        .find(src => src.includes('/s/player/'));
      reply.playerId = script?.match(/\/s\/player\/([0-9a-f]{8})\//i)?.[1];
      const sts = String(config.get('STS') || '').slice(0,5);
      if (!context?.client || !reply.playerId || !/^\d{5}$/.test(sts)) return;
      const headers = await playerHeaders();
      if (!current() || !headers) return;
      const {hl, gl, visitorData} = context.client;
      const response = await fetch('/youtubei/v1/player?prettyPrint=false', {
        method:'POST', credentials:'same-origin', mode:'same-origin', redirect:'error', cache:'no-store',
        signal:controller.signal,
        headers:{...headers,'Content-Type':'application/json','X-Youtube-Client-Name':profile.clientId,
          'X-Youtube-Bootstrap-Logged-In':'true','X-Youtube-Client-Version':profile.client.clientVersion},
        body:JSON.stringify({videoId, context:{client:{hl, gl, visitorData, ...profile.client}},
          playbackContext:{contentPlaybackContext:{signatureTimestamp:Number(sts+'001'),html5Preference:'HTML5_PREF_WANTS'}}}),
      });
      if (!response.ok || !current()) return;
      const data = await response.json();
      if (!matches(data) || !current() || !matches(player()?.getPlayerResponse?.())) return;
      const formats = (data.streamingData?.adaptiveFormats || []).slice(0,500)
        .filter(format => format.url && !format.drmFamilies)
        .map(({itag,url,mimeType,width,height,fps,contentLength,bitrate,qualityLabel,initRange,indexRange,
          audioTrack,audioSampleRate,audioChannels}) => ({itag,url,mimeType,width,height,fps,contentLength,
          bitrate,qualityLabel,initRange,indexRange,audioTrack,audioSampleRate,audioChannels}));
      const { title, author, lengthSeconds, isLive } = data.videoDetails;
      const tracks = active.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      reply.player = {
        playabilityStatus:{status:'OK'}, videoDetails:{videoId,title,author,lengthSeconds,isLive},
        streamingData:{adaptiveFormats:formats, hlsManifestUrl:data.streamingData?.hlsManifestUrl},
        captions:{playerCaptionsTracklistRenderer:{captionTracks:tracks.slice(0,200).map(
          ({vssId, name, languageCode, kind, isTranslatable}) => ({vssId, name, languageCode, kind, isTranslatable}))}},
      };
    } catch {
      // Never forward page exceptions, which can contain signed addresses.
    } finally {
      clearTimeout(timeout);
      if (current()) {
        sessionRequest = null;
        post(reply);
      }
    }
  }
  let lastSkip = '';
  let lastSkipAt = 0;
  let lastReady = null;
  let lastLayout = '';
  let layoutTransport;
  let layoutFrame = 0;
  let observedPlayer = null;
  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleLayout) : null;
  function reportLayout() {
    const videoId = id();
    const transport = window.__govuePageTransport;
    if (!videoId || !transport || document.visibilityState === 'hidden') return;
    const p = player();
    if (p !== observedPlayer) { resizeObserver?.disconnect(); if (p) resizeObserver?.observe(p); observedPlayer = p; }
    const viewport = window.visualViewport;
    const viewportWidth = viewport?.width || window.innerWidth;
    const viewportHeight = viewport?.height || window.innerHeight;
    const offsetLeft = viewport?.offsetLeft || 0;
    const offsetTop = viewport?.offsetTop || 0;
    const rect = p?.getBoundingClientRect();
    const left = rect ? rect.left - offsetLeft : 0;
    const top = rect ? rect.top - offsetTop : 0;
    const width = rect?.width || 0;
    const height = rect?.height || 0;
    const x1 = Math.max(0, left), y1 = Math.max(0, top);
    const x2 = Math.min(viewportWidth, left + width), y2 = Math.min(viewportHeight, top + height);
    let visible = x2 > x1 && y2 > y1;
    // A native view cannot be covered by a page drawer. Yield its touches and
    // surface when a YouTube comment panel/menu overlaps the video's slot.
    if (nativeOwner === videoId && visible && document.elementFromPoint) {
      const dx = Math.min(12, (x2 - x1) / 4), dy = Math.min(12, (y2 - y1) / 4);
      const points = [[(x1+x2)/2,(y1+y2)/2],[x1+dx,y1+dy],[x2-dx,y1+dy],[x1+dx,y2-dy],[x2-dx,y2-dy]];
      visible = points.every(([x,y]) => {
        const hit = document.elementFromPoint(x + offsetLeft, y + offsetTop);
        return !hit || p.contains(hit) || hit.contains(p);
      });
    }
    const layout = { left, top, width, height, viewportWidth, viewportHeight, visible };
    const key = JSON.stringify(layout);
    if (key !== lastLayout || transport !== layoutTransport) {
      layoutTransport = transport;
      lastLayout = key;
      post({type:'playerLayout',videoId,layout});
    }
  }
  function scheduleLayout() {
    if (!layoutFrame) layoutFrame = requestAnimationFrame(() => { layoutFrame = 0; reportLayout(); });
  }
  const blocked = address => {
    if (!settings.adBlock) return false;
    try {
      const url = new URL(address, location.href);
      return ['doubleclick.net','googleadservices.com','googlesyndication.com'].some(host => url.hostname === host || url.hostname.endsWith('.'+host)) ||
        (url.hostname.endsWith('youtube.com') && /^\/(?:api\/stats\/ads|pagead\/|ptracking)/.test(url.pathname));
    } catch { return false; }
  };
  const originalFetch = window.fetch;
  window.fetch = async function (...args) {
    const address = typeof args[0] === 'string' ? args[0] : args[0]?.url || String(args[0]);
    if (blocked(address)) return new Response(null, {status:204});
    return Reflect.apply(originalFetch, this, args);
  };
  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  const requests = new WeakMap();
  XMLHttpRequest.prototype.open = function(method,address,...rest) {
    requests.set(this, {address:String(address)});
    return Reflect.apply(open,this,[method,address,...rest]);
  };
  XMLHttpRequest.prototype.send = function(...args) {
    if (blocked(requests.get(this)?.address)) { this.abort(); return; }
    return Reflect.apply(send,this,args);
  };
  const adStyle = 'html[data-govue-adblock="true"] :is(#masthead-ad,#player-ads,ytd-ad-slot-renderer,ytm-ad-slot-renderer,ad-slot-renderer,ytd-display-ad-renderer,ytd-promoted-sparkles-web-renderer,ytm-promoted-sparkles-web-renderer,ytm-companion-ad-renderer,ytm-app-promo-renderer,ytm-app-install-ad-renderer,yt-mealbar-promo-renderer,ytm-open-in-app-renderer,.ytp-ad-overlay-container,.video-ads.ytp-ad-module,[data-govue-app-promo]){display:none!important}';
  const startupStyle = [
    '.govue-video-startup{position:absolute;inset:0;z-index:1;pointer-events:none;background:center/cover no-repeat black;display:grid;place-items:center}',
    '.govue-video-startup::before{content:"";position:absolute;inset:0;background:rgb(0 0 0 / 30%)}',
    '.govue-video-startup::after{content:"";position:relative;width:28px;height:28px;border:3px solid rgb(255 255 255 / 40%);border-top-color:white;border-radius:50%;animation:govue-spin 1s linear infinite}',
    '@keyframes govue-spin{to{transform:rotate(1turn)}}',
    '@media(prefers-reduced-motion:reduce){.govue-video-startup::after{animation:none}}',
  ].join('');
  function reportReady(videoId, p) {
    const transport = window.__govuePageTransport;
    if (!videoId || typeof transport?.postMessage !== 'function') return;
    const now = performance.now();
    if (lastReady?.id === videoId && lastReady.transport === transport && now - lastReady.at < 1000) return;
    if (p.getPlayerResponse?.()?.videoDetails?.videoId !== videoId) return;
    transport.postMessage(JSON.stringify({type:'mediaReady',videoId}));
    lastReady = {id:videoId, transport, at:now};
  }
  function reportMediaChange(event) {
    const p = player();
    if (p && event.target === p.querySelector('video')) reportReady(id(), p);
  }
  function tick() {
    const videoId = id();
    if (owner !== videoId) {
      removeCover();
      startupDone = false;
      cancelPlayback(sessionRequest?.id);
      owner = videoId; segments = []; nativeOwner = null; lastSkip = ''; lastLayout = '';
      if (lastReady?.id !== videoId) lastReady = null;
    }
    const root = document.documentElement;
    if (root) {
      root.dataset.govueAdblock = String(settings.adBlock);
      root.dataset.govueNativePlayer = String(!!videoId && nativeOwner === videoId);
      if (!document.getElementById('govue-ad-rules')) {
        const style = document.createElement('style'); style.id = 'govue-ad-rules'; style.textContent = adStyle + startupStyle + '\nhtml[data-govue-native-player="true"] #movie_player{opacity:0!important}'; root.appendChild(style);
      }
      for (const control of document.querySelectorAll('ytm-mobile-topbar-renderer :is(a,button,[role="button"]),ytm-mobile-topbar :is(a,button,[role="button"]),ytm-mobile-app-bar :is(a,button,[role="button"])')) {
        const label=(control.getAttribute('aria-label')||control.textContent||'').trim().toLowerCase();
        const app=['open app','open in app','open in the app','打开应用','在应用中打开','開啟應用程式'].includes(label);
        if(app) control.setAttribute('data-govue-app-promo',''); else control.removeAttribute('data-govue-app-promo');
      }
    }
    const p = player();
    const video = p?.querySelector('video');
    showStartup(videoId, p, video);
    reportLayout();
    if (!p || !video) return;
    reportReady(videoId, p);
    if (videoId && nativeOwner === videoId) { if (!video.paused) { p.pauseVideo?.(); video.pause(); } return; }
    const adPlayer = document.querySelector('.ad-showing,.ad-interrupting');
    const advertising = !!adPlayer;
    if (settings.adBlock && advertising) {
      document.querySelector('.ytp-ad-skip-button,.ytp-skip-ad-button,.ytp-ad-skip-button-modern')?.click();
      const advert=adPlayer.querySelector('video')||video;
      if (Number.isFinite(advert.duration) && advert.duration > 0 && advert.currentTime < advert.duration - 0.05) advert.currentTime = advert.duration;
      return;
    }
    if (settings.sponsorBlock && !advertising && !video.paused) {
      const segment = segments.find(s => settings.categories.includes(s.category) && video.currentTime >= s.start && video.currentTime < s.end - 0.05);
      if (segment) {
        const key = videoId+':'+segment.start+':'+segment.end;
        if (key === lastSkip && Date.now()-lastSkipAt < 1500) return;
        lastSkip=key; lastSkipAt=Date.now();
        if (p.seekTo) p.seekTo(segment.end,true); else video.currentTime=segment.end;
        post({type:'sponsorSkipped',videoId,start:segment.start,end:segment.end,category:segment.category});
      }
    }
  }
  window.__govueMedia = {
    requestPlayback, cancelPlayback,
    configure(value) { settings = {...settings,...value}; tick(); },
    sponsors(videoId,value) { if (videoId===id()) segments=value; },
    native(videoId,enabled) {
      if (videoId!==id()) return;
      nativeOwner=enabled?videoId:null; lastLayout='';
      if(enabled) { player()?.pauseVideo?.(); player()?.querySelector('video')?.pause(); }
      tick();
    },
  };
  setInterval(tick,250);
  window.addEventListener('scroll',scheduleLayout,{capture:true,passive:true});
  window.addEventListener('resize',scheduleLayout,{passive:true});
  window.visualViewport?.addEventListener('resize',scheduleLayout,{passive:true});
  window.visualViewport?.addEventListener('scroll',scheduleLayout,{passive:true});
  document.addEventListener('loadedmetadata',reportMediaChange,true);
  document.addEventListener('durationchange',reportMediaChange,true);
  for (const event of ['loadstart','loadeddata','playing','error']) document.addEventListener(event,startupEvent,true);
  window.addEventListener('pagehide',removeCover);
  // An in-page URL update can retire the native document even when YouTube
  // keeps the same video and bounds. Republish both for the new document.
  window.addEventListener('govueDocumentChanged', () => { lastLayout = ''; lastReady = null; tick(); });
  document.addEventListener('yt-navigate-finish', () => { lastLayout = ''; tick(); });
  tick();
})();
true;
`;

export const mediaSettingsScript = settings => `${MEDIA_BRIDGE}\nwindow.__govueMedia?.configure(${JSON.stringify(settings)}); true;`;
export const mediaNativeScript = (videoId, enabled) => `window.__govueMedia?.native(${JSON.stringify(videoId)},${JSON.stringify(enabled)}); true;`;
export const mediaSponsorsScript = (videoId, segments) => `window.__govueMedia?.sponsors(${JSON.stringify(videoId)},${JSON.stringify(segments)}); true;`;
