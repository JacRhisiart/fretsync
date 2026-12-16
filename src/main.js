import * as alphaTab from '@coderline/alphatab';
import './style.css';
import { listSongs, getSong, putSong, deleteSong, newId } from './store.js';
import { audioFileMedia, youTubeMedia, parseYouTubeId, decodeForAnalysis } from './media.js';
import { buildTimeline, linearSync, tapSync } from './sync.js';

const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmt = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const TAB_ACCEPT = '.gp,.gp3,.gp4,.gp5,.gpx,.gp7,.xml,.musicxml,.mxl,.cap,.tex,.alphatex';

function parseScore(bytes, name) {
  const settings = new alphaTab.Settings();
  if (/\.(alpha)?tex$|\.txt$/i.test(name)) {
    return alphaTab.importer.ScoreLoader.loadAlphaTex(new TextDecoder().decode(bytes), settings);
  }
  return alphaTab.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(bytes), settings);
}

// ------------------------------------------------------------------ router
let cleanup = null;
async function route() {
  cleanup?.();
  cleanup = null;
  const m = location.hash.match(/^#\/song\/(.+)$/);
  if (m) await showPlayer(decodeURIComponent(m[1]));
  else await showLibrary();
}
window.addEventListener('hashchange', route);

// ------------------------------------------------------------------ library
async function showLibrary() {
  document.title = 'FretSync';
  $('#song-head').innerHTML = '';
  const songs = await listSongs();
  view.className = 'library';
  view.innerHTML = `
    <section class="hero">
      <h1>Learn your parts with the real recording.</h1>
      <p>Load a tab and the song's audio or YouTube video. FretSync lines every bar up with the music, so the tab scrolls along as the band plays. No ads, no accounts. Everything stays in your browser.</p>
      <div class="hero-actions">
        <button class="btn primary" id="add-song">＋ Add a song</button>
        <button class="btn" id="try-demo">▶ Try the demo</button>
      </div>
    </section>
    <section>
      <h2>Your songs</h2>
      ${songs.length ? '' : '<p class="muted">No songs yet. Add a Guitar Pro, MusicXML or alphaTex tab to get started.</p>'}
      <ul class="song-grid">
        ${songs.map((s) => `
          <li class="song-card">
            <a href="#/song/${encodeURIComponent(s.id)}">
              <strong>${esc(s.title || 'Untitled')}</strong>
              <span class="muted">${esc(s.artist || '')}</span>
              <span class="badges">
                <span class="badge">${s.youtubeId ? 'YouTube' : s.audio ? 'Audio file' : 'Tab only'}</span>
                <span class="badge ${s.sync ? 'ok' : ''}">${s.sync ? 'Synced' : 'Not synced'}</span>
              </span>
            </a>
            <button class="icon-btn del" data-id="${esc(s.id)}" title="Remove from library" aria-label="Remove ${esc(s.title)}">✕</button>
          </li>`).join('')}
      </ul>
    </section>`;
  $('#add-song').onclick = openAddDialog;
  $('#try-demo').onclick = loadDemo;
  view.querySelectorAll('.del').forEach((b) => (b.onclick = async () => {
    if (confirm('Remove this song from your library?')) { await deleteSong(b.dataset.id); route(); }
  }));
}

async function loadDemo() {
  const [tab, wav] = await Promise.all([
    fetch(`${import.meta.env.BASE_URL}demo/midnight-engine.alphatex`).then((r) => r.arrayBuffer()),
    fetch(`${import.meta.env.BASE_URL}demo/midnight-engine.wav`).then((r) => r.blob()),
  ]);
  const existing = await getSong('demo');
  await putSong({
    id: 'demo', title: 'Midnight Engine', artist: 'FretSync Demo Band',
    tabName: 'midnight-engine.alphatex', tab, audio: wav, audioName: 'midnight-engine.wav',
    sync: existing?.sync ?? null, trackIndex: existing?.trackIndex ?? 0, created: Date.now(),
  });
  location.hash = '#/song/demo';
}

function openAddDialog() {
  const dlg = $('#add-dialog');
  const form = $('form', dlg);
  form.reset();
  $('#add-error').textContent = '';
  const toggle = () => {
    const yt = form.source.value === 'youtube';
    $('#src-audio').hidden = yt;
    $('#src-youtube').hidden = !yt;
  };
  form.source.forEach((r) => (r.onchange = toggle));
  toggle();
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (e.submitter?.value === 'cancel') return dlg.close();
    const err = $('#add-error');
    err.textContent = '';
    const tabFile = form.tab.files[0];
    if (!tabFile) return (err.textContent = 'Choose a tab file.');
    const tab = await tabFile.arrayBuffer();
    let score;
    try {
      score = parseScore(tab, tabFile.name);
    } catch (ex) {
      return (err.textContent = `Couldn't read that tab file: ${ex.message}`);
    }
    const song = {
      id: newId(), title: score.title || tabFile.name.replace(/\.[^.]+$/, ''), artist: score.artist || '',
      tabName: tabFile.name, tab, sync: null, trackIndex: 0, created: Date.now(),
    };
    if (form.source.value === 'youtube') {
      const id = parseYouTubeId(form.youtube.value);
      if (!id) return (err.textContent = "That doesn't look like a YouTube link.");
      song.youtubeId = id;
    } else if (form.audio.files[0]) {
      song.audio = form.audio.files[0];
      song.audioName = form.audio.files[0].name;
    }
    await putSong(song);
    dlg.close();
    // Sync automatically on first open when there's an audio file to analyse.
    sessionStorage.setItem('autosync', song.audio ? song.id : '');
    location.hash = `#/song/${encodeURIComponent(song.id)}`;
  };
  dlg.showModal();
}

// ------------------------------------------------------------------ player
async function showPlayer(id) {
  const song = await getSong(id);
  if (!song) { location.hash = '#/'; return; }
  document.title = `${song.title} · FretSync`;
  $('#song-head').innerHTML = `<span class="now"><strong>${esc(song.title)}</strong> <span class="muted">${esc(song.artist)}</span></span>`;
  view.className = 'player';
  view.innerHTML = `
    <div class="toolbar">
      <label>Part <select id="track"></select></label>
      <label>View <select id="stave">
        <option value="tab">Tab</option><option value="both">Tab + notation</option><option value="score">Notation</option>
      </select></label>
      <label>Zoom <select id="zoom">
        <option value="0.8">80%</option><option value="1" selected>100%</option><option value="1.2">120%</option><option value="1.5">150%</option>
      </select></label>
      <span class="spacer"></span>
      <span id="sync-status" class="badge"></span>
      <button class="btn" id="sync-toggle" aria-expanded="false">Sync ▾</button>
    </div>
    <div class="stage">
      <div class="viewport" id="viewport"><div id="at"></div><div class="loading" id="loading">Loading tab…</div></div>
      <aside class="sync-panel" id="sync-panel" hidden>
        <h3>Sync tab to the music</h3>
        <section>
          <p class="muted" id="auto-hint"></p>
          <button class="btn primary" id="auto-sync">Auto-sync</button>
          <input type="file" id="analysis-file" accept="audio/*" hidden>
          <div class="progress" id="progress" hidden><div></div></div>
          <p id="auto-result" class="small"></p>
        </section>
        <section>
          <h4>Fine-tune</h4>
          <p class="muted small">Cursor ahead of the music? Move it later. Behind? Move it earlier.</p>
          <div class="nudge">
            <button class="btn" data-nudge="-100">−100 ms</button><button class="btn" data-nudge="-10">−10</button>
            <button class="btn" data-nudge="10">+10</button><button class="btn" data-nudge="100">+100 ms</button>
          </div>
          <div class="nudge">
            <button class="btn" data-beat="-1">◀ 1 beat earlier</button><button class="btn" data-beat="1">1 beat later ▶</button>
          </div>
        </section>
        <section>
          <h4>Tap sync</h4>
          <p class="muted small">Plays from the top. Press <kbd>T</kbd> on beat one of each bar. After a few bars press <kbd>Enter</kbd>, and the rest is filled in from your tempo. <kbd>Esc</kbd> cancels.</p>
          <button class="btn" id="tap-start">Start tap sync</button>
          <p id="tap-status" class="small"></p>
        </section>
        <section class="row">
          <button class="btn" id="sync-export">Export</button>
          <label class="btn">Import<input type="file" id="sync-import" accept=".json,application/json" hidden></label>
          <button class="btn" id="sync-reset">Reset</button>
        </section>
      </aside>
      <div class="video-float" id="video" hidden></div>
    </div>
    <footer class="transport">
      <button class="play" id="play" aria-label="Play">▶</button>
      <button class="icon-btn" id="stop" title="Back to start" aria-label="Back to start">⏮</button>
      <span class="time" id="time">0:00 / 0:00</span>
      <input type="range" id="seek" min="0" max="1000" value="0" aria-label="Position">
      <label>Speed <select id="speed">
        ${[0.25, 0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1, 1.1, 1.25].map((v) => `<option value="${v}" ${v === 1 ? 'selected' : ''}>${Math.round(v * 100)}%</option>`).join('')}
      </select></label>
      <label class="check" title="Drag across bars in the tab to choose a section"><input type="checkbox" id="loop"> Loop selection</label>
      <label>Sound <select id="source">
        <option value="media">Recording</option>
        <option value="synth">Tab playback</option>
      </select></label>
      <span id="synth-opts" hidden>
        <label>My part <select id="mypart"><option value="normal">Normal</option><option value="mute">Muted</option><option value="solo">Solo</option></select></label>
        <label class="check"><input type="checkbox" id="metro"> Click</label>
      </span>
    </footer>`;

  const viewport = $('#viewport');
  const api = new alphaTab.AlphaTabApi($('#at'), {
    core: { fontDirectory: `${import.meta.env.BASE_URL}font/` },
    display: { scale: 1, staveProfile: alphaTab.StaveProfile.Tab, layoutMode: alphaTab.LayoutMode.Page },
    player: {
      playerMode: alphaTab.PlayerMode.EnabledExternalMedia,
      soundFont: `${import.meta.env.BASE_URL}soundfont/sonivox.sf2`,
      scrollElement: viewport,
      enableCursor: true,
      enableAnimatedBeatCursor: true,
      enableUserInteraction: true,
      scrollOffsetY: -40,
    },
  });

  let score;
  try {
    score = parseScore(song.tab, song.tabName);
  } catch (ex) {
    $('#loading').textContent = `Couldn't read this tab: ${ex.message}`;
    return;
  }
  const timeline = buildTimeline(alphaTab, score);
  let syncPoints = song.sync?.points ?? linearSync(timeline, 0);
  let trackIndex = Math.min(song.trackIndex ?? 0, score.tracks.length - 1);

  // ---- music source (audio file or YouTube)
  let media = null;
  const videoBox = $('#video');
  if (song.youtubeId) {
    videoBox.hidden = false;
    try {
      media = await youTubeMedia(song.youtubeId, videoBox);
    } catch (ex) {
      videoBox.innerHTML = `<p class="small">Couldn't load the YouTube video (${esc(ex.message)}).</p>`;
    }
  } else if (song.audio) {
    media = audioFileMedia(song.audio, videoBox);
  }
  if (!media) $('#source').value = 'synth';

  // ---- alphaTab ⇄ media wiring
  const handler = {
    get backingTrackDuration() { return media?.durationMs ?? 0; },
    get playbackRate() { return media?.rate ?? 1; },
    set playbackRate(v) { if (media) media.rate = v; },
    get masterVolume() { return media?.volume ?? 1; },
    set masterVolume(v) { if (media) media.volume = v; },
    seekTo(ms) { media?.seek(ms); },
    play() { media?.play(); },
    pause() { media?.pause(); },
  };
  const hookOutput = () => {
    const out = api.player?.output;
    if (out && 'handler' in out) out.handler = handler;
  };
  const isExternal = () => api.settings.player.playerMode === alphaTab.PlayerMode.EnabledExternalMedia;
  api.playerReady.on(hookOutput);
  hookOutput();

  // If the user drives the media itself (e.g. YouTube's own controls), follow it.
  media?.onState(() => {
    if (!isExternal()) return;
    const atPlaying = api.playerState === alphaTab.synth.PlayerState.Playing;
    if (media.playing && !atPlaying) api.play();
    else if (!media.playing && atPlaying) api.pause();
  });

  let raf = 0;
  const tick = () => {
    raf = requestAnimationFrame(tick);
    if (media && isExternal()) {
      const out = api.player?.output;
      out?.updatePosition?.(media.currentMs);
    }
    updateTransport();
  };
  raf = requestAnimationFrame(tick);

  function applySync(points, save = true, meta = {}) {
    syncPoints = points;
    for (const mb of score.masterBars) mb.syncPoints = undefined;
    score.applyFlatSyncPoints(points);
    api.updateSyncPoints();
    if (save) {
      song.sync = { points, ...meta, method: meta.method ?? song.sync?.method ?? 'manual' };
      putSong(song);
    }
    renderSyncStatus();
  }
  function renderSyncStatus() {
    const el = $('#sync-status');
    if (!media) { el.textContent = 'Tab only'; el.className = 'badge'; return; }
    el.textContent = song.sync ? `Synced (${song.sync.method})` : 'Not synced';
    el.className = `badge ${song.sync ? 'ok' : 'warn'}`;
  }

  // ---- load and render
  api.scoreLoaded.on(() => {
    const sel = $('#track');
    sel.innerHTML = score.tracks.map((t, i) => `<option value="${i}" ${i === trackIndex ? 'selected' : ''}>${esc(t.name || `Track ${i + 1}`)}</option>`).join('');
  });
  api.renderFinished.on(() => ($('#loading').hidden = true));
  api.playerStateChanged.on((e) => {
    const playing = e.state === alphaTab.synth.PlayerState.Playing;
    $('#play').textContent = playing ? '❚❚' : '▶';
    $('#play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  });
  for (const mb of score.masterBars) mb.syncPoints = undefined;
  score.applyFlatSyncPoints(syncPoints);
  api.renderScore(score, [trackIndex]);
  renderSyncStatus();

  // ---- toolbar
  $('#track').onchange = (e) => {
    trackIndex = +e.target.value;
    song.trackIndex = trackIndex;
    putSong(song);
    api.renderScore(score, [trackIndex]);
    applyPartMode();
  };
  $('#stave').onchange = (e) => {
    const P = alphaTab.StaveProfile;
    api.settings.display.staveProfile = { tab: P.Tab, both: P.ScoreTab, score: P.Score }[e.target.value];
    api.updateSettings();
    api.render();
  };
  $('#zoom').onchange = (e) => {
    api.settings.display.scale = +e.target.value;
    api.updateSettings();
    api.render();
  };
  const panel = $('#sync-panel');
  $('#sync-toggle').onclick = () => {
    panel.hidden = !panel.hidden;
    $('#sync-toggle').setAttribute('aria-expanded', String(!panel.hidden));
  };

  // ---- transport
  $('#play').onclick = () => api.playPause();
  $('#stop').onclick = () => { api.stop(); if (isExternal()) media?.seek(0); };
  const seek = $('#seek');
  let seeking = false;
  seek.onchange = () => (seeking = false);
  function updateTransport() {
    let cur, dur;
    if (media && isExternal()) { cur = media.currentMs; dur = media.durationMs; }
    else { cur = api.timePosition; dur = synthDuration; }
    $('#time').textContent = `${fmt(cur)} / ${fmt(dur)}`;
    if (!seeking && dur) seek.value = Math.round((cur / dur) * 1000);
  }
  let synthDuration = 0;
  api.playerPositionChanged.on((e) => { if (!isExternal()) synthDuration = e.endTime; });
  // Seek bar in synth mode uses alphaTab's own time.
  seek.oninput = () => {
    seeking = true;
    if (isExternal() && media) media.seek((seek.value / 1000) * media.durationMs);
    else api.timePosition = (seek.value / 1000) * synthDuration;
  };

  $('#speed').onchange = (e) => (api.playbackSpeed = +e.target.value);
  $('#loop').onchange = (e) => (api.isLooping = e.target.checked);
  $('#source').onchange = (e) => setSource(e.target.value);
  $('#mypart').onchange = applyPartMode;
  $('#metro').onchange = (e) => (api.metronomeVolume = e.target.checked ? 1 : 0);

  function setSource(kind) {
    api.pause();
    media?.pause();
    const ext = kind === 'media' && media;
    api.settings.player.playerMode = ext ? alphaTab.PlayerMode.EnabledExternalMedia : alphaTab.PlayerMode.EnabledSynthesizer;
    api.updateSettings();
    api.loadMidiForScore();
    $('#synth-opts').hidden = !!ext;
    if (!ext) applyPartMode();
  }
  function applyPartMode() {
    const mode = $('#mypart').value;
    const mine = score.tracks[trackIndex];
    api.changeTrackMute(score.tracks, false);
    api.changeTrackSolo(score.tracks, false);
    if (mode === 'mute') api.changeTrackMute([mine], true);
    if (mode === 'solo') api.changeTrackSolo([mine], true);
  }
  if (!media) setSource('synth');

  // ---- auto-sync
  const autoBtn = $('#auto-sync');
  const hint = $('#auto-hint');
  if (song.audio) hint.textContent = 'Analyses your audio file and lines every bar up with it. Takes a few seconds and runs entirely in your browser.';
  else if (song.youtubeId) {
    hint.textContent = "YouTube doesn't let websites analyse its audio. Choose an audio file of the same recording. It's only analysed here, never stored or uploaded. Then fine-tune if the video has a different intro.";
    autoBtn.textContent = 'Auto-sync from an audio file…';
  } else {
    hint.textContent = 'This song has no recording attached, so it plays with the built-in tab sound.';
    autoBtn.disabled = true;
  }
  autoBtn.onclick = () => (song.audio ? runAutoSync(song.audio) : $('#analysis-file').click());
  $('#analysis-file').onchange = (e) => e.target.files[0] && runAutoSync(e.target.files[0]);

  async function runAutoSync(blob) {
    const prog = $('#progress');
    const bar = prog.firstElementChild;
    const out = $('#auto-result');
    autoBtn.disabled = true;
    prog.hidden = false;
    bar.style.width = '5%';
    out.textContent = 'Decoding audio…';
    try {
      const { samples, sampleRate } = await decodeForAnalysis(blob);
      out.textContent = 'Listening for notes and beats…';
      const worker = new Worker(new URL('./sync.worker.js', import.meta.url), { type: 'module' });
      const result = await new Promise((resolve, reject) => {
        worker.onmessage = (e) => {
          if (e.data.progress != null) bar.style.width = `${10 + e.data.progress * 90}%`;
          if (e.data.result) resolve(e.data.result);
          if (e.data.error) reject(new Error(e.data.error));
        };
        worker.onerror = (e) => reject(new Error(e.message));
        worker.postMessage({ samples, sampleRate, timeline }, [samples.buffer]);
      });
      worker.terminate();
      const pct = Math.round(result.confidence * 100);
      applySync(result.points, true, { method: 'auto', confidence: result.confidence });
      const tempo = Math.round((score.tempo || 120) / result.rate);
      out.innerHTML = `Done. The music starts at <strong>${(result.offsetMs / 1000).toFixed(2)} s</strong>, about <strong>${tempo} BPM</strong>. Match quality: <strong>${pct}%</strong>${pct < 45 ? ". That's low: check that the tab and recording are the same arrangement, then fine-tune or use tap sync." : '.'}`;
    } catch (ex) {
      out.textContent = `Auto-sync failed: ${ex.message}`;
    } finally {
      autoBtn.disabled = false;
      bar.style.width = '100%';
      setTimeout(() => (prog.hidden = true), 600);
    }
  }
  if (sessionStorage.getItem('autosync') === song.id) {
    sessionStorage.removeItem('autosync');
    panel.hidden = false;
    media?.ready.then(() => runAutoSync(song.audio));
  }

  // ---- fine-tune
  panel.querySelectorAll('[data-nudge]').forEach((b) => (b.onclick = () => {
    const d = +b.dataset.nudge;
    applySync(syncPoints.map((p) => ({ ...p, millisecondOffset: p.millisecondOffset + d })), true, { method: song.sync?.method });
  }));
  panel.querySelectorAll('[data-beat]').forEach((b) => (b.onclick = () => {
    // One beat at the tempo of the opening bars of the recording.
    const b0 = timeline.bars[0];
    const ts = score.masterBars[b0.index];
    const beatsInBar = ts.timeSignatureNumerator * (4 / ts.timeSignatureDenominator);
    const barAudio = (syncPoints[1]?.millisecondOffset ?? 0) - (syncPoints[0]?.millisecondOffset ?? 0);
    const beat = barAudio > 0 ? barAudio / beatsInBar : 500;
    const d = Math.round(+b.dataset.beat * beat);
    applySync(syncPoints.map((p) => ({ ...p, millisecondOffset: p.millisecondOffset + d })), true, { method: song.sync?.method });
  }));

  // ---- tap sync
  let taps = null;
  const tapStatus = $('#tap-status');
  $('#tap-start').onclick = () => {
    if (!media) return;
    if (!isExternal()) { $('#source').value = 'media'; setSource('media'); }
    taps = [];
    media.seek(0);
    api.play();
    tapStatus.textContent = 'Listening… press T on beat one of bar 1.';
  };
  const onKey = (e) => {
    if (e.target.closest('input, select, textarea')) return;
    if (taps) {
      if (e.key === 't' || e.key === 'T') {
        taps.push(media.currentMs - 30); // ~30 ms average key-press latency
        tapStatus.textContent = `Tapped ${taps.length} bar${taps.length > 1 ? 's' : ''}. Press Enter when done.`;
        e.preventDefault();
        return;
      }
      if (e.key === 'Enter') {
        if (taps.length >= 2) {
          applySync(tapSync(timeline, taps), true, { method: 'tap' });
          tapStatus.textContent = `Synced from ${taps.length} taps.`;
        } else tapStatus.textContent = 'Need at least 2 taps.';
        taps = null;
        api.pause();
        e.preventDefault();
        return;
      }
      if (e.key === 'Escape') { taps = null; api.pause(); tapStatus.textContent = 'Cancelled.'; return; }
    }
    if (e.code === 'Space') { e.preventDefault(); api.playPause(); }
  };
  document.addEventListener('keydown', onKey);

  // ---- export / import / reset
  $('#sync-export').onclick = () => {
    const blob = new Blob([JSON.stringify({ app: 'fretsync', version: 1, title: song.title, artist: song.artist, youtubeId: song.youtubeId, points: syncPoints }, null, 2)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${song.title || 'song'}.sync.json` });
    a.click();
    URL.revokeObjectURL(a.href);
  };
  $('#sync-import').onchange = async (e) => {
    try {
      const data = JSON.parse(await e.target.files[0].text());
      if (!Array.isArray(data.points)) throw new Error('no sync points in file');
      applySync(data.points, true, { method: 'imported' });
    } catch (ex) { alert(`Couldn't import: ${ex.message}`); }
  };
  $('#sync-reset').onclick = () => {
    song.sync = null;
    putSong(song);
    applySync(linearSync(timeline, 0), false);
    $('#auto-result').textContent = '';
  };

  cleanup = () => {
    cancelAnimationFrame(raf);
    document.removeEventListener('keydown', onKey);
    media?.destroy();
    api.destroy();
  };
}

route();
