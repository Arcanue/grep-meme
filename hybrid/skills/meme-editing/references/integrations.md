# Working with the tool that makes the video

grep-meme adds the memes; something else usually makes the film. Whichever it is, the order is the same:

1. The film gets a script, a voice-over or a draft render.
2. `read_video` reads that. Its times are the film's times.
3. Beats are cast, picked and confirmed.
4. `place_memes` writes the result in the film's own format.
5. The film is rendered with its own tool, and `place_memes {review_file}` checks the outcome.

Read the film again if its timing changes. Beats stay attached to their lines, not to seconds, so they move with it.

## Remotion

- `dir`: `<project>/public/memes`. `video`: a draft render of the composition, not the raw recording. Memes are levelled against what you read, and Remotion plays mono recordings 3 dB quieter than other players do.
- `place_memes {export: ["remotion"]}` writes `src/MemeTrack.tsx` (or into `code_dir`). Wrap the finished composition in it:

```tsx
import { MEME_TRACK_FRAMES, MemeTrack } from './MemeTrack';

const WithMemes: React.FC = () => (
  <MemeTrack>
    <MyVideo />
  </MemeTrack>
);

<Composition id="with-memes" component={WithMemes} durationInFrames={MEME_TRACK_FRAMES} fps={30} width={1080} height={1920} />;
```

- `MemeTrack` holds the film while a clip plays, zooms, and lays clips, stickers and sounds on top. Nothing inside `MyVideo` has to move.
- So that memes playing over speech can be heard, give the film's own sound the exported volume: call `const duck = useMemeDuck()` in the component that plays it and set `<OffthreadVideo volume={duck} … />` or `<Audio volume={duck} … />`. If it already has a volume, multiply the two.
- `fps` must be the same as in the plan.

## HyperFrames

- `dir`: `<project>/assets/memes`. `video`: a draft render.
- `place_memes {export: ["hyperframes"]}` writes `memes.html` in the same folder: timed `<video>` and `<audio>` clips to paste into the root composition.
- Comments at the top give the new `data-duration`, and say from which point everything else moves later when the film pauses for a clip. If the film is one piece of footage, the split version is there to copy.
- Punch-ins come as timeline lines. They scale a wrapper inside the clip, not the clip itself.
- Run the HyperFrames check after pasting.

## A video file

`place_memes {render: "draft"}`, look, then `render: "final"`. The result is `<video>.memes.mp4` next to the original, which is never changed.

## Premiere, Final Cut, DaVinci Resolve

`cues.md` lists every cue with timecodes, files, levels and positions. These editors don't read transparent webm reliably: convert overlays with `prepare_meme {input, format: "mov"}` (ProRes 4444).

## Anything else

Any tool that can place a file at a time can use `cues.md`. For a single clip without a plan, `fetch_meme` and `prepare_meme` give a finished file and its length.
