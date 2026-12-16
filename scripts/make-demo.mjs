// Generates an original demo song: a two-track alphaTex tab plus a "band recording"
// WAV of it that starts after an intro and drifts in tempo, like a real band would.
import * as at from '@coderline/alphatab';
import fs from 'node:fs';

const A = '(0.5 2.4 2.3).8'; // A5-ish power chord shapes on the A string
const riff1 = ':8 0.6 0.6 3.6 0.6 5.6 0.6 3.6 2.6';
const riff2 = ':8 0.6 0.6 3.6 0.6 :4 (5.5 7.4).4 (3.5 5.4).4';
const chorusA = ':4 (0.6 2.5 2.4).4 (0.6 2.5 2.4).8 (0.6 2.5 2.4).8 (3.6 5.5 5.4).4 (3.6 5.5 5.4).4';
const chorusB = ':4 (5.6 7.5 7.4).4 (5.6 7.5 7.4).8 (5.6 7.5 7.4).8 (2.6 4.5 4.4).2';
const lead = ':16 12.2 10.2 8.2 10.2 12.2 10.2 8.2 7.2 :8 8.3 7.3 5.3 7.3';
const ending = ':1 (0.6 2.5 2.4 1.3 0.2 0.1).1';

const gtr = [
  `\\ro ${riff1}`, riff2, riff1, `${riff2}`,
  chorusA, chorusB, chorusA, `\\rc 2 ${chorusB}`,
  lead, lead, riff1, riff2, ending,
].join(' | ');
const bassRiff = ':8 0.4 0.4 3.4 0.4 5.4 0.4 3.4 2.4';
const bass = [
  `\\ro ${bassRiff}`, ':8 0.4 0.4 3.4 0.4 :4 5.3 3.3', bassRiff, ':8 0.4 0.4 3.4 0.4 :4 5.3 3.3',
  ':8 0.4 0.4 0.4 0.4 3.4 3.4 3.4 3.4', ':8 5.4 5.4 5.4 5.4 :2 2.4', ':8 0.4 0.4 0.4 0.4 3.4 3.4 3.4 3.4', '\\rc 2 :8 5.4 5.4 5.4 5.4 :2 2.4',
  ':8 0.4 0.4 0.4 0.4 0.4 0.4 0.4 0.4', ':8 0.4 0.4 0.4 0.4 0.4 0.4 0.4 0.4', bassRiff, ':8 0.4 0.4 3.4 0.4 :4 5.3 3.3', ':1 0.4',
].join(' | ');

const tex = `\\title "Midnight Engine" \\artist "FretSync Demo Band" \\tempo 100
.
\\track "Rhythm Guitar" \\staff {tabs score} \\instrument 30
${gtr}
\\track "Bass" \\staff {tabs} \\tuning (E2 A1 D1 G1) \\instrument 33
${bass}
`;
fs.writeFileSync('public/demo/midnight-engine.alphatex', tex);

const settings = new at.Settings();
const score = at.importer.ScoreLoader.loadAlphaTex(tex, settings);
console.log('tracks', score.tracks.map((t) => t.name), 'bars', score.masterBars.length);

const notes = [], tempos = [];
const h = new Proxy({ addNote(track, start, length, key, vel) { notes.push({ track, start, length, key, vel }); }, addTempo(t, b) { tempos.push([t, b]); } },
  { get: (o, k) => o[k] ?? (() => {}) });
const gen = new at.midi.MidiFileGenerator(score, settings, h);
gen.generate();
const bpm = tempos[0]?.[1] ?? 100;
const tickMs = (t) => (t / 960) * (60000 / bpm);
const totalTicks = gen.tickLookup.masterBars.at(-1).end;

// Performance: 2.5 s intro, ~4% slower, gently drifting.
const warp = (ms) => 2500 + 1.04 * ms + 600 * Math.sin(ms / 15000);
const sr = 22050;
const len = Math.ceil(((warp(tickMs(totalTicks)) + 4000) / 1000) * sr);
const out = new Float32Array(len);
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const jitter = () => (rnd() - 0.5) * 24;

function pluck(t0ms, freq, durMs, amp, bright) { // Karplus-Strong string
  const p = Math.max(2, Math.round(sr / freq));
  const buf = new Float32Array(p).map(() => rnd() * 2 - 1);
  const start = Math.round((t0ms / 1000) * sr), n = Math.round(((durMs + 250) / 1000) * sr);
  let idx = 0;
  for (let i = 0; i < n && start + i < len; i++) {
    const nxt = (idx + 1) % p;
    const v = buf[idx];
    buf[idx] = (bright * v + (1 - bright) * buf[nxt]) * 0.996;
    idx = nxt;
    const rel = i > n - sr * 0.25 ? (n - i) / (sr * 0.25) : 1;
    out[start + i] += v * amp * rel;
  }
}
for (const nt of notes) {
  const f = 440 * 2 ** ((nt.key - 69) / 12);
  const t = warp(tickMs(nt.start)) + jitter();
  pluck(t, f, tickMs(nt.length) * 1.04, nt.track === 0 ? 0.22 : 0.4, nt.track === 0 ? 0.62 : 0.5);
}
// Drums: kick on 1 & 3, snare on 2 & 4, hats on eighths.
for (let tick = 0; tick < totalTicks; tick += 480) {
  const t0 = Math.round(((warp(tickMs(tick)) + jitter()) / 1000) * sr);
  const beat = (tick / 960) % 4;
  if (beat === 0 || beat === 2) for (let i = 0; i < sr * 0.15 && t0 + i < len; i++) out[t0 + i] += 0.6 * Math.exp(-i / (sr * 0.04)) * Math.sin(2 * Math.PI * (50 + 60 * Math.exp(-i / (sr * 0.01))) * i / sr);
  if (beat === 1 || beat === 3) for (let i = 0; i < sr * 0.2 && t0 + i < len; i++) out[t0 + i] += 0.25 * Math.exp(-i / (sr * 0.05)) * (rnd() * 2 - 1);
  for (let i = 0; i < sr * 0.05 && t0 + i < len; i++) out[t0 + i] += 0.06 * Math.exp(-i / (sr * 0.01)) * (rnd() * 2 - 1);
}
// Room tone so the intro isn't digital silence.
for (let i = 0; i < len; i++) out[i] += (rnd() - 0.5) * 0.01;
let peak = 0; for (const v of out) peak = Math.max(peak, Math.abs(v));
const wav = Buffer.alloc(44 + len * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + len * 2, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(sr, 24);
wav.writeUInt32LE(sr * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(len * 2, 40);
for (let i = 0; i < len; i++) wav.writeInt16LE(Math.round((out[i] / peak) * 0.9 * 32767), 44 + i * 2);
fs.writeFileSync('public/demo/midnight-engine.wav', wav);
// Ground truth for tests.
const bars = []; const occ = new Map();
for (const mb of gen.tickLookup.masterBars) { const o = occ.get(mb.masterBar.index) || 0; occ.set(mb.masterBar.index, o + 1); bars.push({ barIndex: mb.masterBar.index, barOccurence: o, ms: Math.round(warp(tickMs(mb.start))) }); }
fs.writeFileSync('test/demo-truth.json', JSON.stringify(bars));
console.log('wav seconds', (len / sr).toFixed(1), 'bar occurrences', bars.length);
