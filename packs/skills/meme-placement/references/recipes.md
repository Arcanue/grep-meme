# Meme placement recipes

## HyperFrames / plain HTML

`fetch_clip` returns a `hyperframes` snippet with the path relative to the server's cwd.

```html
<!-- reaction cutaway at 12.4 s for 2 s -->
<video src="assets/memes/wait-what-dramatic-zoom.mp4" data-start="12.4" data-duration="2" playsinline></video>
<!-- transparent sticker overlay (VP9 alpha webm plays with alpha in Chromium) -->
<video class="sticker" src="assets/memes/arre-bhai-sticker.webm" data-start="13.0" data-duration="1.6" muted playsinline
       style="position:absolute; top:8%; right:8%; width:34%;"></video>
<audio src="assets/memes/dhol-beat-drop.mp3" data-start="12.9"></audio>
```

Safari doesn't play VP9 alpha. For Safari or Apple tooling export `mov` (ProRes 4444) or HEVC with alpha.

## ffmpeg only

Overlay a keyed sticker at 30 % of a 1920-wide frame (576 px) on the top-right, 8 % from the edges, from 3.0 to 4.5 s, with its sound 50 ms early:

```bash
ffmpeg -i main.mp4 -c:v libvpx-vp9 -i public/memes/bruh-sticker.webm -i public/memes/ba-dum-tss.mp3 \
  -filter_complex "[1:v]scale=576:-1,setpts=PTS+3/TB[s];\
[0:v][s]overlay=W-w-W*0.08:H*0.08:enable='between(t,3,4.5)':eof_action=pass[v];\
[2:a]adelay=2950|2950,volume=0.8[sfx];[0:a]volume='if(between(t,3,4.5),0.35,1)':eval=frame[vo];\
[vo][sfx]amix=inputs=2:normalize=0[a]" \
  -map "[v]" -map "[a]" -c:v libx264 -crf 18 -c:a aac out.mp4
```

Notes: put `-c:v libvpx-vp9` **before** `-i` for webm inputs, or the alpha channel is dropped.
`amix normalize=0` keeps levels predictable; the volume expression ducks the original audio.

Insert a full-screen reaction cutaway (hard cut in and out) at 10 s:

```bash
ffmpeg -i main.mp4 -i public/memes/plot-twist-scratch.mp4 -filter_complex \
"[0:v]trim=0:10,setpts=PTS-STARTPTS[a];[1:v]scale=1920:1080,setsar=1[m];[0:v]trim=10,setpts=PTS-STARTPTS[b];\
[0:a]atrim=0:10,asetpts=PTS-STARTPTS[aa];[1:a]aresample=48000[ma];[0:a]atrim=10,asetpts=PTS-STARTPTS[ba];\
[a][aa][m][ma][b][ba]concat=n=3:v=1:a=1[v][au]" -map "[v]" -map "[au]" out.mp4
```

## Timing cheat-sheet

| Asset | Typical hold | Enters | Exits |
| --- | --- | --- | --- |
| Reaction clip (cutaway) | 0.8–2.5 s | hard cut, 0–4 frames after the line | hard cut / whoosh |
| Sticker overlay | 1–2 s | scale pop over ~6 frames | fade 4–6 frames |
| Text card | ≥ 1 s per 3 words | hard cut | hard cut |
| SFX sting | its natural length | 1–2 frames before the impact | — (leave 300 ms of air) |

## Picking between near-duplicates

- Prefer items with audio for cutaways (`audio: true`), and transparent ones for overlays.
- Prefer shorter clips: trimming down is easy, padding isn't.
- Prefer higher-cleared rights when the video is commercial (`rights` field).
- When language matters (Hindi/Hinglish audiences), filter `language: "hi"` and preview: the
  text on screen must be readable at the final size.
