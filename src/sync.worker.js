import { onsetEnvelope, autoSync } from './sync.js';

self.onmessage = (e) => {
  const { samples, sampleRate, timeline } = e.data;
  try {
    const env = onsetEnvelope(samples, sampleRate, (p) => self.postMessage({ progress: p * 0.8 }));
    self.postMessage({ progress: 0.85 });
    const result = autoSync(timeline, env);
    self.postMessage({ result });
  } catch (err) {
    self.postMessage({ error: String(err?.message || err) });
  }
};
