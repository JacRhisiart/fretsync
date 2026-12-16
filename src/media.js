// A common interface over the two kinds of "official music" a song can use:
// an audio file you own, or a YouTube video. alphaTab follows whichever one plays.
//
// media = { kind, durationMs, currentMs, playing, play(), pause(), seek(ms),
//           rate (get/set), volume (get/set), onState(cb), destroy() }

export function audioFileMedia(blob, mountEl) {
  const el = document.createElement('audio');
  el.src = URL.createObjectURL(blob);
  el.preload = 'auto';
  el.preservesPitch = true; // slow down without dropping the pitch
  mountEl.append(el);
  const listeners = new Set();
  const emit = () => listeners.forEach((cb) => cb());
  for (const ev of ['play', 'pause', 'ended', 'loadedmetadata', 'seeked']) el.addEventListener(ev, emit);
  return {
    kind: 'audio',
    get durationMs() { return Number.isFinite(el.duration) ? el.duration * 1000 : 0; },
    get currentMs() { return el.currentTime * 1000; },
    get playing() { return !el.paused && !el.ended; },
    play() { return el.play().catch(() => {}); },
    pause() { el.pause(); },
    seek(ms) { el.currentTime = Math.max(0, ms / 1000); },
    get rate() { return el.playbackRate; },
    set rate(v) { el.playbackRate = v; },
    get volume() { return el.volume; },
    set volume(v) { el.volume = v; },
    ready: new Promise((r) => (el.readyState >= 1 ? r() : el.addEventListener('loadedmetadata', r, { once: true }))),
    onState(cb) { listeners.add(cb); },
    destroy() { el.pause(); URL.revokeObjectURL(el.src); el.remove(); listeners.clear(); },
  };
}

let ytApi;
function loadYouTubeApi() {
  if (!ytApi) {
    ytApi = new Promise((resolve, reject) => {
      if (window.YT?.Player) return resolve(window.YT);
      window.onYouTubeIframeAPIReady = () => resolve(window.YT);
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => { ytApi = null; reject(new Error('Could not load YouTube')); };
      document.head.append(s);
    });
  }
  return ytApi;
}

export function parseYouTubeId(input) {
  if (!input) return null;
  const s = input.trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.hostname.includes('youtu.be')) return u.pathname.slice(1, 12) || null;
    if (u.searchParams.get('v')) return u.searchParams.get('v').slice(0, 11);
    const m = u.pathname.match(/\/(embed|shorts|live)\/([\w-]{11})/);
    return m ? m[2] : null;
  } catch {
    return null;
  }
}

export async function youTubeMedia(videoId, mountEl) {
  const YT = await loadYouTubeApi();
  const host = document.createElement('div');
  mountEl.append(host);
  const listeners = new Set();
  const emit = () => listeners.forEach((cb) => cb());
  let player;
  // getCurrentTime() only updates every few frames; interpolate between reports so
  // the tab cursor moves smoothly.
  let lastReported = 0, lastAt = 0, rate = 1, playing = false;
  await new Promise((resolve, reject) => {
    player = new YT.Player(host, {
      videoId,
      playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
      events: {
        onReady: resolve,
        onError: (e) => reject(new Error(`YouTube error ${e.data}`)),
        onStateChange: (e) => {
          playing = e.data === YT.PlayerState.PLAYING;
          lastReported = player.getCurrentTime() * 1000;
          lastAt = performance.now();
          emit();
        },
        onPlaybackRateChange: (e) => { rate = e.data; },
      },
    });
  });
  return {
    kind: 'youtube',
    get durationMs() { return player.getDuration() * 1000; },
    get currentMs() {
      const reported = player.getCurrentTime() * 1000;
      const now = performance.now();
      if (reported !== lastReported) { lastReported = reported; lastAt = now; }
      return playing ? lastReported + (now - lastAt) * rate : reported;
    },
    get playing() { return playing; },
    play() { player.playVideo(); },
    pause() { player.pauseVideo(); },
    seek(ms) { player.seekTo(Math.max(0, ms / 1000), true); lastReported = ms; lastAt = performance.now(); },
    get rate() { return rate; },
    set rate(v) {
      // YouTube only supports certain speeds; pick the closest one it offers.
      const rates = player.getAvailablePlaybackRates?.() || [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
      const best = rates.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a), 1);
      rate = best;
      player.setPlaybackRate(best);
    },
    get volume() { return player.getVolume() / 100; },
    set volume(v) { player.setVolume(Math.round(v * 100)); },
    ready: Promise.resolve(),
    onState(cb) { listeners.add(cb); },
    destroy() { try { player.destroy(); } catch {} host.remove(); listeners.clear(); },
  };
}

/** Decode an audio file and resample it to 22.05 kHz mono for analysis. */
export async function decodeForAnalysis(blob) {
  const buf = await blob.arrayBuffer();
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  let decoded;
  try {
    decoded = await ctx.decodeAudioData(buf);
  } finally {
    ctx.close();
  }
  const sr = 22050;
  const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * sr), sr);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  return { samples: rendered.getChannelData(0), sampleRate: sr };
}
