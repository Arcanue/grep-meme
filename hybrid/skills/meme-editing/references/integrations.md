# Working with the tool that makes the video

grep-meme adds the memes; something else usually makes the film. They work side by side from the first draft of the script:

1. **Script.** `read_video {script, canvas}`, then write the beats, cast and pick. Knowing the memes this early lets the film leave room for them.
2. **Voice-over, or scene times.** Read again with the audio file as `video`, or with `scenes`. Now the times are real, so `place_memes` can write the code.
3. **Build** the film around that, in its own tool.
4. **Draft render, without memes.** Read it. Pick green-screen clips again, and they stand in the film's own picture. Place.
5. **Draft with memes.** `place_memes {review_file}` shows every meme just before, on its first and last frame, and just after. When it looks right, show the draft or the preview to the user and ask: keep all, change some, or remove some? If the film needs their approval too, make it one question.
6. **Final render** with its own tool.

Start wherever the film is: a finished video starts at 4. Read again whenever the timing changes; beats belong to lines, not to seconds.

A clip that needs room pauses the film. When you are still building it, treat that pause as a scene of its own.

## Remotion

- `dir`: `<project>/public/memes`.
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

- `dir`: `<project>/assets/memes`.
- `place_memes {export: ["hyperframes"]}` writes `memes.html` in the same folder: timed `<video>` and `<audio>` clips to paste into the root composition.
- Comments at the top give the new `data-duration`. When the film pauses for a clip, they also give the new start time of every later line or scene, and the voice-over or footage already split in two, ready to copy.
- A scene that is on screen when the pause comes is split the same way: end it at the pause and continue it after.
- Punch-ins come as timeline lines that scale `#film-wrap`. Put that wrapper around the film's scenes, or inside a single footage clip.
- Run the HyperFrames check after pasting.

## A video file

`place_memes {render: "draft"}`, look, show it to the user and ask, then `render: "final"`. The result is `<video>.memes.mp4` next to the original, which is never changed.

## Premiere, Final Cut, DaVinci Resolve

`cues.md` lists every cue with timecodes, files, levels and positions. These editors don't read transparent webm reliably: convert overlays with `prepare_meme {input, format: "mov"}` (ProRes 4444).

## Anything else

Any tool that can place a file at a time can use `cues.md`. For a single clip without a plan, `fetch_meme` and `prepare_meme` give a finished file and its length.
