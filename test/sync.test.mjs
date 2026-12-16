import * as at from '@coderline/alphatab';
import { buildTimeline, onsetEnvelope, autoSync } from '../src/sync.js';

// 40-bar score with a repeat and mixed rhythms.
const pats = [':4 0.6 2.5 2.4 0.3', ':8 0.6 0.6 3.5 3.5 :4 2.4 0.3', ':4 3.6 :8 2.5 0.4 :4 0.3 r', ':16 0.6 0.6 0.6 0.6 :4 2.4 :8 3.3 3.3 :4 5.5'];
let body = '';
for (let i = 0; i < 36; i++) body += (i === 4 ? '\\ro ' : i === 7 ? '\\rc 2 ' : '') + pats[(i * 7) % 4] + ' | ';
const tex = `\\title "T" \\tempo 110 . \\track "G" \\staff {tabs} ${body.slice(0, -3)}`;
const score = at.importer.ScoreLoader.loadAlphaTex(tex, new at.Settings());
const tl = buildTimeline(at, score);
console.log('bar occurrences', tl.bars.length, 'tab duration', (tl.durationMs / 1000).toFixed(1), 's');

// "Performance": audio time = warp(tabTime)
const OFFSET = 3200;
const warp = (ms) => OFFSET + 1.03 * ms + 900 * Math.sin(ms / 20000); // slower + drifting
const sr = 22050, len = Math.ceil((warp(tl.durationMs) + 3000) / 1000 * sr);
const audio = new Float32Array(len);
let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
for (let i = 0; i < len; i++) audio[i] = (rnd() - 0.5) * 0.05; // noise floor
for (const b of tl.bars) for (const o of b.onsets) {
  const t0 = Math.round(((warp(o.ms) + (rnd() - 0.5) * 30) / 1000) * sr); // ±15 ms human jitter
  const f = 110 * 2 ** Math.floor(rnd() * 24 / 12);
  for (let i = 0; i < sr * 0.4 && t0 + i < len; i++) audio[t0 + i] += 0.3 * Math.exp(-i / (sr * 0.12)) * Math.sin(2 * Math.PI * f * i / sr) * (1 + 0.5 * Math.sin(2 * Math.PI * 3 * f * i / sr));
}

let t = performance.now();
const env = onsetEnvelope(audio, sr);
const res = autoSync(tl, env);
console.log('analysis took', (performance.now() - t).toFixed(0), 'ms; offset', res.offsetMs, 'rate', res.rate.toFixed(3), 'confidence', res.confidence.toFixed(2));
const errs = res.points.map((p, i) => Math.abs(p.millisecondOffset - warp(tl.bars[i].startMs)));
const mean = errs.reduce((a, b) => a + b) / errs.length, max = Math.max(...errs);
console.log('bar start error: mean', mean.toFixed(1), 'ms, max', max.toFixed(1), 'ms');
if (mean > 15 || max > 50) { console.error('FAIL'); process.exit(1); }
console.log('PASS');
