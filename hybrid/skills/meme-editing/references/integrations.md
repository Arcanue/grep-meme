# Placing memes in common editing stacks

Snippets for placing a fetched meme. The paths come from `fetch_meme` / `prepare_meme` results.

## Remotion

Fetch into `public/memes/` (`dest_dir: "<project>/public/memes"`) and reference it with `staticFile`.

```tsx
import { AbsoluteFill, Audio, OffthreadVideo, Sequence, staticFile, useVideoConfig } from 'remotion';

export const PunchlineReaction: React.FC<{ at: number }> = ({ at }) => {
  const { fps } = useVideoConfig();
  return (
    <>
      {/* SFX lands 2 frames before the visual it accents */}
      <Sequence from={at - 2} durationInFrames={Math.round(0.8 * fps)}>
        <Audio src={staticFile('memes/vine-boom.mp3')} volume={0.9} />
      </Sequence>

      {/* Full-frame reaction clip, cut right on the beat */}
      <Sequence from={at} durationInFrames={Math.round(2.2 * fps)}>
        <AbsoluteFill>
          <OffthreadVideo src={staticFile('memes/kuch-toh-gadbad-hai-daya.mp4')} />
        </AbsoluteFill>
      </Sequence>

      {/* Transparent sticker/green-screen overlay (webm VP9 alpha from prepare_meme chroma_key) */}
      <Sequence from={at + 10} durationInFrames={Math.round(3 * fps)}>
        <AbsoluteFill style={{ justifyContent: 'flex-start', alignItems: 'flex-end', padding: '8%' }}>
          <OffthreadVideo src={staticFile('memes/tbc-alpha.webm')} transparent style={{ width: '45%' }} />
        </AbsoluteFill>
      </Sequence>
    </>
  );
};
```

- `OffthreadVideo` needs `transparent` to keep the alpha channel of VP9 webm files.
- Duck the main track while meme audio plays. Use a `volume` callback on the main `<Audio>`/`<OffthreadVideo>`, e.g. `volume={(f) => (f >= at && f < at + dur ? 0.3 : 1)}`, or interpolate for smooth 4–6 frame ramps.
- A punch-in zoom is `transform: scale(interpolate(frame, [at, at + 3, at + 12, at + 15], [1, 1.2, 1.2, 1]))` on the speaker layer.
- Use the `duration` from `fetch_meme` to set `durationInFrames = Math.round(duration * fps)`.

## HyperFrames (HTML → video)

Copy the file into the composition's assets with `dest_dir`. Add it as a timed `<video>`/`<audio>` element following the HyperFrames skill's clip-timing contract. Transparent webm works as a `<video>` overlay in Chromium-based renderers.

## Plain ffmpeg

Overlay a transparent meme in the top-right from t=5s to t=8s, mix its audio and duck the main audio:

```bash
ffmpeg -i main.mp4 -c:v libvpx-vp9 -i meme.webm -filter_complex "
  [1:v]scale=iw*0.45:-1,setpts=PTS-STARTPTS+5/TB[m];
  [0:v][m]overlay=x=W-w-W*0.08:y=H*0.08:enable='between(t,5,8)':eof_action=pass[v];
  [1:a]adelay=5000|5000,volume=0.9[ma];
  [0:a]volume='if(between(t,5,8),0.3,1)':eval=frame[da];
  [da][ma]amix=inputs=2:duration=first:normalize=0[a]" \
  -map "[v]" -map "[a]" -c:v libx264 -crf 18 -pix_fmt yuv420p -c:a aac out.mp4
```

(`-c:v libvpx-vp9` before the webm input keeps its alpha channel.)

A hard cut to a full-frame reaction clip between two segments: normalise both clips to the same size, fps and audio rate (`prepare_meme` with `aspect`, `fps`, `loudnorm`), then use the concat demuxer.

## Premiere Pro / Final Cut / DaVinci Resolve

- These NLEs don't import VP9 alpha webm reliably. Use `prepare_meme` with `chroma_key: "auto", format: "mov"` to get ProRes 4444 with alpha.
- Normalise loudness with `loudnorm: true` so meme audio sits near −16 LUFS like most dialogue mixes.
