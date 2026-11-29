# Lathe

An audio editor and mastering suite for Mac and Windows, in the spirit of Steinberg WaveLab: edit files sample by sample, repair them, master them through a Master Section with true-peak limiting and EBU R128 metering, assemble albums in a montage, and render everything to WAV, AIFF or MP3. It sits alongside Reel Studio, Orbit, Spiders, Kiln and Unsheen and shares their effects.

Lathe is written from scratch (Electron + JavaScript, no native code). It is not affiliated with Steinberg and contains none of WaveLab's code.

## What it does

**Audio Editor**
- Open WAV, AIFF, MP3, FLAC, OGG and M4A at their own sample rate and bit depth; several files in tabs; drop files anywhere.
- Overview, zoom from the whole file down to single samples, waveform or spectrum or both, taller waveform with Alt-scroll.
- Select across both channels, or one channel (start the drag near the top of the left channel or the bottom of the right). Snap to zero crossings.
- Cut, copy, paste, paste-mix, delete, crop, silence, insert silence, selection to a new file; pencil tool to redraw samples. Undo / redo for every edit.
- **Spectral editing**: drag a time × frequency box in the spectrum and turn it down, remove it, boost it, or heal it from the sound around it.
- **Markers**: generic, CD track start / end, regions and loops; drag them on the ruler; CD markers from silence. Saved in WAV files as cue points with names.

**Processes** (on the selection or the whole file): gain, normalize (peak, true peak, RMS), loudness normalize (LUFS with a true-peak ceiling), fades with five curves, level envelope, DC offset removal, invert, reverse, swap / convert channels (mono, M/S), time stretch (keep pitch or tape), pitch shift, high-quality resampling, trim silence, apply the Master Section.

**Restoration**: error correction finds clicks and clipped runs and rebuilds them by linear prediction from both sides; noise reduction with a learned noise print; hum removal (50 / 60 Hz and harmonics).

**Master Section**: effect slots that play live and render exactly as heard, with automatic latency compensation: Brickwall Limiter (look-ahead, 8× true-peak detection), Multiband Compressor (phase-matched Linkwitz-Riley crossovers), Stereo Imager (width, mono bass), De-esser, Utility, plus the shared EQ, compressor, saturation, filter, reverb, echo, modulation, distortion, gate and vocoder. Presets (and your own), master level, dither on render (TPDF or noise-shaped). **Smart bypass** compares with the unprocessed sound at matched loudness; a **reference track** A/B is level-matched too.

**Meters**: level (peak, true peak, RMS, hold, clip), loudness (momentary, short-term, integrated, loudness range, true-peak max, with streaming targets and a 60-second history), spectroscope and phasescope with correlation.

**Analysis**: Global Analysis (true peak, LUFS, LRA, PLR, RMS, DC, clipping, with jump-to buttons) and a Loudness Report comparing source and master, and what each streaming service would do to it.

**Audio Montage**: tracks of clips with gain, fades and crossfades (automatic on overlap), clip effects, mute / solo, snap and ripple; CD track list with titles, ISRC and pauses; level every track to the loudness target; render the album as one file plus a cue sheet, or one file per track. Montages save as `.lathemon` files that link to the audio (relative and absolute paths).

**Batch Processor**: DC removal, trim, channel conversion, the Master Section, loudness or peak normalization, fades and resampling on any number of files, into a folder.

**Record** from a microphone or interface into a new file.

## Keys

| | |
|---|---|
| Space / Shift Space | play from the cursor / play the selection |
| L | loop |
| B | smart bypass |
| R | reference A/B |
| M · Shift M · ⌘M | marker · CD track start · region |
| 1 / 2 / 3 | waveform / spectrum / both |
| P | pencil |
| ⌘ scroll | zoom |
| ⌘X ⌘C ⌘V ⌫ ⌘T | cut, copy, paste, delete, crop |
| ⌘G · ⌘⇧L · ⌘⇧G | gain · normalize · global analysis |
| ⌘R · ⌘⇧B | render · batch processor |

## Building

GitHub Actions builds the apps on every push (no Xcode needed): open the latest run under **Actions** and download **Lathe-mac** (a DMG for Apple Silicon and one for Intel) or **Lathe-win**. Pushing a tag such as `v1.0.0` also creates a release.

The Mac app is not notarised, so the first time you open it macOS will block it: go to **System Settings → Privacy & Security** and choose **Open Anyway**.

```
npm install
npm start        # run it
npm test         # check the DSP: loudness, true peak, resampling, stretch, repair, spectral editing, dither
```

## Code

- `src/js/dsp.js`: offline DSP (loudness, true peak, analysis, resampling, WSOLA, linear-prediction repair, STFT spectral editing, noise reduction, dither). Runs in the window and in background workers (`jobs.js`).
- `src/js/worklets.js`: AudioWorklets for the limiter, the meter tap and recording.
- `src/js/engine.js`: playback, the Master Section graph, smart bypass, reference track and offline rendering with latency compensation.
- `src/js/doc.js` (audio files, splice undo, peaks), `waveview.js` (editor), `montage.js`, `meters.js`, `master.js`, `dialogs.js`, `audiofile.js`, `app.js`.
- `src/js/effects.js`, `knob.js` and `fxui.js` come from Spiders / Kiln; `masterfx.js` adds the mastering effects (and removes the hidden make-up gain of the browser's compressor).
