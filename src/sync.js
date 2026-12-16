// Auto-sync engine: aligns the bars of a tab to a real recording.
//
// 1. buildTimeline(): plays the score through alphaTab's MIDI generator (repeats
//    unrolled) to get every bar occurrence and every note onset in "tab time".
// 2. onsetEnvelope(): turns the recording into a 100 Hz "something was struck
//    here" curve (log spectral flux).
// 3. autoSync(): finds the start offset and tempo ratio that best line the tab's
//    note onsets up with that curve, then walks bar by bar, letting the tempo
//    drift so it follows a live band. The result is one sync point per bar.
//
// Pure JS with no DOM, so it can run in Node for testing or in a Web Worker.

const PPQ = 960;

/** Returns { bars: [{index, occurrence, startMs, endMs, onsets:[{ms, w}]}], durationMs } */
export function buildTimeline(alphaTab, score) {
  const noteTicks = new Map();
  const tempos = [];
  const handler = new Proxy(
    {
      addNote(_track, start) { noteTicks.set(start, (noteTicks.get(start) || 0) + 1); },
      addTempo(tick, bpm) { tempos.push([tick, bpm]); },
    },
    { get: (o, k) => o[k] ?? (() => {}) },
  );
  const settings = new alphaTab.Settings();
  const gen = new alphaTab.midi.MidiFileGenerator(score, settings, handler);
  gen.generate();

  tempos.sort((a, b) => a[0] - b[0]);
  if (!tempos.length || tempos[0][0] > 0) tempos.unshift([0, score.tempo || 120]);
  // Precompute ms at each tempo change.
  const segs = [];
  let ms = 0;
  for (let i = 0; i < tempos.length; i++) {
    const [tick, bpm] = tempos[i];
    if (i > 0) {
      const [pt, pb] = tempos[i - 1];
      ms += ((tick - pt) / PPQ) * (60000 / pb);
    }
    segs.push({ tick, bpm, ms });
  }
  const tickToMs = (tick) => {
    let s = segs[0];
    for (let i = 1; i < segs.length && segs[i].tick <= tick; i++) s = segs[i];
    return s.ms + ((tick - s.tick) / PPQ) * (60000 / s.bpm);
  };

  const sortedTicks = [...noteTicks.keys()].sort((a, b) => a - b);
  const occ = new Map();
  const bars = [];
  let ni = 0;
  for (const mb of gen.tickLookup.masterBars) {
    const index = mb.masterBar.index;
    const occurrence = occ.get(index) || 0;
    occ.set(index, occurrence + 1);
    const startMs = tickToMs(mb.start);
    const endMs = tickToMs(mb.end);
    const onsets = [];
    while (ni < sortedTicks.length && sortedTicks[ni] < mb.start) ni++;
    for (let j = ni; j < sortedTicks.length && sortedTicks[j] < mb.end; j++) {
      const t = sortedTicks[j];
      onsets.push({ ms: tickToMs(t), w: Math.sqrt(noteTicks.get(t)) * (t === mb.start ? 1.5 : 1) });
    }
    bars.push({ index, occurrence, startMs, endMs, onsets });
  }
  return { bars, durationMs: bars.length ? bars[bars.length - 1].endMs : 0 };
}

// ---------------------------------------------------------------- audio analysis

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

/**
 * @param {Float32Array} mono  audio samples
 * @param {number} sampleRate
 * @returns {{env: Float32Array, rate: number}} onset strength at `rate` frames/second
 */
export function onsetEnvelope(mono, sampleRate, onProgress) {
  const rate = 100;
  const hop = sampleRate / rate;
  const N = sampleRate > 32000 ? 2048 : 1024;
  const bins = N / 2;
  // Frame f is centred on time f / rate, so onset times are not biased early.
  const frames = Math.max(0, Math.floor(mono.length / hop));
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const re = new Float64Array(N), im = new Float64Array(N);
  let prev = new Float32Array(bins), cur = new Float32Array(bins);
  const flux = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const off = Math.round(f * hop) - N / 2;
    for (let i = 0; i < N; i++) { re[i] = (mono[off + i] || 0) * win[i]; im[i] = 0; }
    fft(re, im);
    let sum = 0;
    for (let k = 1; k < bins; k++) {
      const m = Math.log1p(100 * Math.hypot(re[k], im[k]));
      cur[k] = m;
      const d = m - prev[k];
      if (d > 0) sum += d;
    }
    flux[f] = sum;
    [prev, cur] = [cur, prev];
    if (onProgress && f % 2000 === 0) onProgress(f / frames);
  }
  // Remove slowly varying loudness (0.5 s moving average), keep positive peaks.
  const W = 25;
  const env = new Float32Array(frames);
  let acc = 0;
  for (let i = 0; i < frames + W; i++) {
    if (i < frames) acc += flux[i];
    if (i - 2 * W - 1 >= 0) acc -= flux[i - 2 * W - 1];
    const c = i - W;
    if (c >= 0 && c < frames) {
      const n = Math.min(frames, c + W + 1) - Math.max(0, c - W);
      env[c] = Math.max(0, flux[c] - acc / n);
    }
  }
  // Smooth with a ~20 ms gaussian so slightly early/late notes still score.
  const sm = new Float32Array(frames);
  const kern = [0.06, 0.24, 0.4, 0.24, 0.06];
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let k = -2; k <= 2; k++) { const j = i + k; if (j >= 0 && j < frames) s += env[j] * kern[k + 2]; }
    sm[i] = s;
  }
  // Normalise by the 98th percentile so scores are comparable between songs.
  const sorted = Float32Array.from(sm).sort();
  const p = sorted[Math.floor(sorted.length * 0.98)] || 1;
  for (let i = 0; i < frames; i++) sm[i] = Math.min(sm[i] / p, 1.5);
  return { env: sm, rate };
}

// ---------------------------------------------------------------- alignment

function makeLookup(env, rate) {
  const n = env.length;
  const k = rate / 1000;
  return (ms) => {
    const i = Math.round(ms * k);
    return i >= 0 && i < n ? env[i] : 0;
  };
}

/**
 * @param {{bars:any[]}} timeline from buildTimeline
 * @param {{env: Float32Array, rate: number}} onset from onsetEnvelope
 * @returns {{points: Array<{barIndex,barOccurence,barPosition,millisecondOffset}>, offsetMs, rate, confidence}}
 */
export function autoSync(timeline, onset, opts = {}) {
  const E = makeLookup(onset.env, onset.rate);
  const audioMs = (onset.env.length / onset.rate) * 1000;
  const bars = timeline.bars;
  if (!bars.length) return { points: [], offsetMs: 0, rate: 1, confidence: 0 };

  // ---- 1. Global fit on the opening of the song: audio = offset + rate * tabTime
  const head = [];
  for (const b of bars) {
    if (b.startMs > 30000 && head.length > 40) break;
    // Early notes count more: they pin down where the tab starts.
    for (const o of b.onsets) head.push({ ms: o.ms, w: o.w * (1 + 2 * Math.exp(-o.ms / 8000)) });
  }
  const headW = head.reduce((s, o) => s + o.w, 0) || 1;
  const maxOffset = Math.min(opts.maxOffsetMs ?? 90000, Math.max(0, audioMs - 5000));
  const scoreAt = (off, r) => {
    let s = 0;
    // Log score: a tab note that lands on silence costs a lot, which separates the
    // true start from alignments shifted by a beat or a bar.
    for (let i = 0; i < head.length; i++) s += head[i].w * Math.log(0.05 + E(off + r * head[i].ms));
    return Math.exp(s / headW);
  };
  // Best tempo ratio for every candidate offset.
  const tabEnd = timeline.durationMs;
  const cand = [];
  for (let off = -500; off <= maxOffset; off += 20) {
    let c = { s: -1, off, r: 1 };
    for (let r = 0.8; r <= 1.25; r += 0.005) {
      // The whole tab must (roughly) fit inside the recording.
      if (off + r * tabEnd > audioMs + 8000) break;
      const s = scoreAt(off, r);
      if (s > c.s) c = { s, off, r };
    }
    if (c.s >= 0) cand.push(c);
  }
  if (!cand.length) cand.push({ s: 0, off: 0, r: 1 });
  // Songs repeat themselves, so a later section can fit as well as the intro.
  // The tab starts at the start of the song, so take the earliest strong match.
  const top = cand.reduce((a, c) => (c.s > a.s ? c : a));
  let best = cand.find((c, i) => c.s >= 0.97 * top.s &&
    c.s >= (cand[i - 1]?.s ?? 0) && c.s >= (cand[i + 1]?.s ?? 0)) || top;
  // Refine.
  for (let r = best.r - 0.006; r <= best.r + 0.006; r += 0.001) {
    for (let off = best.off - 30; off <= best.off + 30; off += 5) {
      const s = scoreAt(off, r);
      if (s > best.s) best = { s, off, r };
    }
  }

  // ---- 2. Walk bar by bar, following tempo drift.
  const points = [];
  let start = best.off + best.r * bars[0].startMs;
  let r = best.r;
  let total = 0, totalW = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    // Score this bar plus the next one so a single sparse bar can't derail us.
    const win = [...b.onsets, ...(bars[i + 1]?.onsets || [])];
    const winW = win.reduce((s, o) => s + o.w, 0);
    let chosen = { d: 0, r, s: 0 };
    if (winW > 0 && i > 0) {
      let bs = -Infinity;
      for (let d = -80; d <= 80; d += 10) {
        for (let rr = r * 0.95; rr <= r * 1.05; rr += r * 0.005) {
          let s = 0;
          for (const o of win) s += o.w * E(start + d + rr * (o.ms - b.startMs));
          s /= winW;
          // Prefer staying on course unless the audio clearly says otherwise.
          s -= 0.15 * Math.abs(d) / 80 + 1.5 * Math.abs(rr / r - 1);
          if (s > bs) { bs = s; chosen = { d, r: rr, s }; }
        }
      }
    } else if (winW > 0) {
      chosen.s = win.reduce((s, o) => s + o.w * E(start + r * (o.ms - b.startMs)), 0) / winW;
    }
    start += chosen.d;
    r = 0.6 * r + 0.4 * chosen.r; // damp tempo changes
    if (winW > 0) { total += chosen.s * winW; totalW += winW; }
    points.push({ barIndex: b.index, barOccurence: b.occurrence, barPosition: 0, millisecondOffset: Math.round(start) });
    start += r * (b.endMs - b.startMs);
  }
  return { points, offsetMs: best.off, rate: best.r, confidence: totalW ? total / totalW : 0 };
}

/** Sync points for an audio that matches the tab tempo exactly, starting at offsetMs. */
export function linearSync(timeline, offsetMs = 0, rate = 1) {
  return timeline.bars.map((b) => ({
    barIndex: b.index, barOccurence: b.occurrence, barPosition: 0,
    millisecondOffset: Math.round(offsetMs + rate * b.startMs),
  }));
}

/** Given tapped downbeat times (ms) for the first N bars, fill the rest by extrapolating the tempo. */
export function tapSync(timeline, taps) {
  const bars = timeline.bars;
  if (!taps.length) return null;
  const pts = [];
  let r = 1;
  for (let i = 0; i < bars.length; i++) {
    let t;
    if (i < taps.length) {
      t = taps[i];
      if (i > 0) r = (taps[i] - taps[i - 1]) / Math.max(1, bars[i - 1].endMs - bars[i - 1].startMs);
    } else {
      t = pts[i - 1].millisecondOffset + r * (bars[i - 1].endMs - bars[i - 1].startMs);
    }
    pts.push({ barIndex: bars[i].index, barOccurence: bars[i].occurrence, barPosition: 0, millisecondOffset: Math.round(t) });
  }
  return pts;
}
