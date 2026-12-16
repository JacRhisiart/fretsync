# FretSync

An ad-free, in-browser practice site: load a tab and the song's real recording (an audio file or a
YouTube video), and FretSync lines every bar of the tab up with the music, so the cursor follows the band.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static site in dist/; pushes to main deploy to GitHub Pages automatically
npm test           # auto-sync accuracy tests
```

Open the site and click **Try the demo** to see auto-sync on an original demo song.

## Features

- **Tabs**: Guitar Pro (.gp, .gp3–.gp7, .gpx), MusicXML, Capella and alphaTex, rendered by
  [alphaTab](https://alphatab.net). Pick your part, choose tab, notation or both, and zoom.
- **The real music**: an audio file you own (MP3/M4A/WAV/FLAC/OGG), or a YouTube video (shown in a
  floating player). The tab cursor follows it.
- **Auto-sync**: analyses the recording in a Web Worker (log spectral-flux onset detection). It finds
  where the music starts and its tempo, then follows tempo drift bar by bar. The result is one sync point per bar,
  repeats included.
- **Fine-tune**: shift by ±10/100 ms or by a whole beat. **Tap sync**: tap `T` on each downbeat.
- **Practice tools**: speed 25–125% (pitch preserved for audio files), drag across bars to loop a section,
  click a note to jump there, `Space` to play or pause.
- **Tab playback mode**: built-in synth with your part muted (play along) or soloed, plus a click track.
- **Library**: songs, chosen part and sync are saved in the browser (IndexedDB). Nothing is uploaded.
  Sync points can be exported and imported as JSON.

## Notes and limits

- YouTube doesn't let websites read its audio, so for YouTube songs auto-sync asks for an audio file of
  the same recording, which is analysed locally and not stored. If the video has a different intro, use the
  ±100 ms buttons.
- Auto-sync assumes the tab starts where the song starts and follows the recording's form. Live versions
  with extra bars or a different structure need tap sync or manual fine-tuning.
- Recordings and tabs are copyrighted by their owners. This app only plays files you supply, from your own device.

## Code map

| File | What it does |
| --- | --- |
| `src/sync.js` | Bar timeline from the score, onset detection, alignment, tap sync |
| `src/sync.worker.js` | Runs the analysis off the main thread |
| `src/media.js` | Audio file and YouTube players behind one interface; audio decoding |
| `src/main.js` | Library, add-song dialog, player, sync panel |
| `src/store.js` | IndexedDB song library |
| `scripts/make-demo.mjs` | Generates the demo tab and its drifting "band recording" |
| `test/` | Accuracy tests against known bar times |
