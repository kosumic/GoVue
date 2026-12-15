// Installed in the same document as the page bridge. Only an active Android
// watch tab gets a subscription, and a new navigation retires its controls.
(() => {
  if (window.__govueWeb || !window.__govue || location.protocol !== 'https:' ||
      !['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(location.hostname)) return;
  let session = null;
  let active = true;

  function current() {
    if (!session || session.address !== location.href) return null;
    const player = document.getElementById('movie_player');
    const details = player?.getPlayerResponse?.()?.videoDetails;
    if ((player?.getVideoData?.()?.video_id || details?.videoId) !== session.id) return null;
    const video = player.querySelector('video');
    return video && { player, video, details };
  }

  function pip(video) {
    if (session?.pipVideo === video && (!video || session.ancestors.every(node => node.contains(video)))) return;
    session?.style?.remove();
    for (const node of session?.ancestors || []) node.removeAttribute('data-govue-pip');
    if (!session) return;
    session.pipVideo = video;
    session.ancestors = [];
    if (!video) return;
    for (let node = video; node && node !== document.body; node = node.parentElement) {
      session.ancestors.push(node);
      node.setAttribute('data-govue-pip', '');
    }
    const style = document.createElement('style');
    style.textContent = `
      html, body { background:black!important; overflow:hidden!important; margin:0!important; }
      body *:not([data-govue-pip]) { display:none!important; }
      body [data-govue-pip] {
        display:block!important; position:fixed!important; inset:0!important;
        width:100vw!important; height:100vh!important; max-width:none!important; max-height:none!important;
        padding:0!important; margin:0!important; transform:none!important; visibility:visible!important;
        opacity:1!important; object-fit:contain!important; pointer-events:none!important;
      }`;
    document.head.appendChild(style);
    session.style = style;
  }

  function report(event) {
    const media = current();
    if (!media || (event && event.target !== media.video)) return;
    const { video, player, details } = media;
    // The mobile player can start muted. Only change it on the first real
    // playback of this watch session, leaving later user volume choices alone.
    if (!session.started && active && !session.hidden && !video.paused && !video.ended &&
        video.readyState >= 2 && !player.classList.contains('ad-showing') &&
        !player.classList.contains('ad-interrupting')) {
      session.started = true;
      try {
        if (video.muted || player.isMuted?.()) player.unMute?.();
      } catch {}
      if (video.muted) video.muted = false;
    }
    if (session.pip) pip(video);
    if (event?.type === 'timeupdate' && performance.now() - session.sent < 2000) return;
    session.sent = performance.now();
    if (video.ended || (!session.hidden && video.paused)) session.resume = false;
    window.__govuePageTransport?.postMessage(JSON.stringify({
      type: 'webPlayback', requestId: String(session.owner), videoId: session.id,
      seconds: video.currentTime, playing: !video.paused && !video.ended, ended: video.ended,
      duration: Number.isFinite(video.duration) ? video.duration : null,
      rate: video.playbackRate, seeking: video.seeking, buffering: video.readyState < 3,
      title: String(details?.title || document.title).slice(0, 240),
      author: String(details?.author || '').slice(0, 160),
    }));
  }

  function play({ video, player }) {
    if (player.playVideo) player.playVideo();
    else video.play()?.catch(() => {});
  }

  function control(owner, action, seconds) {
    if (!session || session.owner !== owner) return;
    if (!active && action !== 'pause' && action !== 'inline') return;
    if (action === 'inline') {
      session.pip = false;
      pip(null);
      return;
    }
    const media = current();
    if (!media) return;
    const { video, player } = media;
    switch (action) {
      case 'pip':
        session.pip = true;
        pip(video);
        break;
      case 'play':
        session.resume = false;
        play(media);
        break;
      case 'pause':
        session.resume = false;
        if (player.pauseVideo) player.pauseVideo();
        else video.pause();
        break;
      case 'replay':
        window.__govue.seek(session.id, 0);
        break;
      case 'seek':
        if (Number.isFinite(seconds) && seconds >= 0 && seconds <= video.duration) {
          if (player.seekTo) player.seekTo(seconds, true);
          else video.currentTime = seconds;
        }
        break;
    }
  }

  const events = ['playing', 'pause', 'waiting', 'ended', 'timeupdate', 'seeked', 'ratechange', 'loadedmetadata'];
  function stop() {
    if (!session) return;
    for (const type of events) document.removeEventListener(type, report, true);
    pip(null);
    session = null;
  }

  window.__govueWeb = {
    control,
    stop,
    cancelResume() { if (session) session.resume = false; },
    watch(owner, id) {
      if (session?.owner !== owner || session?.address !== location.href) {
        stop();
        session = { owner, id, address: location.href, sent: 0, hidden: false, resume: false };
        for (const type of events) document.addEventListener(type, report, true);
      }
      report();
    },
    visibility(owner, hidden, allowed) {
      if (!session || session.owner !== owner) return;
      const media = current();
      session.hidden = hidden;
      session.resume = active && hidden && allowed && media && !media.video.paused && !media.video.ended;
      if (hidden && !allowed) control(owner, 'pause');
    },
    recover(owner) {
      if (!session || session.owner !== owner || !session.hidden || !session.resume) return;
      session.resume = false;
      const media = current();
      if (media?.video.paused && !media.video.ended && !media.video.seeking && !media.video.error) play(media);
    },
  };
  window.addEventListener('pagehide', stop);
  window.addEventListener('govueDocumentChanged', () => {
    if (session && session.address !== location.href) stop();
  });
  window.addEventListener('tabVisibilityChanged', event => {
    active = event.detail?.active === true;
    if (session && !active) control(session.owner, 'pause');
  });
})();
