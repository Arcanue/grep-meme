---
name: meme-placement
description: Place memes well in video edits using the grep-meme-packs MCP tools — finding the right reaction clip, sticker, GIF or meme sound from offline packs, fetching it into a Remotion / HyperFrames / ffmpeg project, keying green screens, and timing, sizing and mixing it so it lands. Use when a video, short, reel, explainer or launch film needs a meme, reaction, sound effect or sticker, or when the user asks for "add a meme", "reaction clip", "vine boom", "bruh sound" or meme SFX, in any language.
---

# Placing memes from grep-meme-packs

A meme is a punchline. One well-timed meme beats five random ones. Your job is to pick the
moment, pick the asset, and make it land: on the beat, at the right size, at the right loudness.

**If the `grep-meme` plugin is installed too** (you have `read_video` and `place_memes`), use its
`meme-editing` skill for memes in a video. It searches the packs installed here (sources `packs`) and
works out timing, levels and positions itself. Use this skill for installing packs, and for placing
memes by hand when those tools are missing.

## 1. Find the moment first

Read the script, transcript or timeline and list candidate beats before searching:

- **Payoff beats** — right after a punchline, a reveal, a fail, an absurd claim.
- **Contrast beats** — expectation vs. reality, "confident → wrong".
- **Silence beats** — a pause where nothing happens (crickets, awkward stare).

Budget by style: shorts and reels take a meme every 3–8 s if the style is chaotic, otherwise 1–2 per
short. Long-form takes one per 30–90 s. Never put two back to back. In serious or brand content,
prefer subtle SFX over clips.

A quick voice-over covered in pictures (news, explainers, nobody on camera) is the exception: a
meme every 6–12 s, muted, on the word, over the voice, which never stops for it. Two in a row are
fine there. Put it in the empty side of the shot, and leave shots alone that people have to read.

## 2. Find the asset

```
search_clips  { query: "awkward silence", kinds: ["clip","sfx"], length: "short" }
semantic_search { query: "when nobody laughs at your joke" }
trending_clips { region: "BR" }          # curated picks for one country; leave out for all
similar_clips { id: "pack:starter/crickets" }
```

- Query with a **quote, moment or vibe in 2–6 words**. Any language works, typed the way people type it.
- Start with `search_clips`: it matches words and meaning. Switch to `semantic_search` when it latches
  onto a literal word in a *situation* you described.
- Filters: `kinds` (clip/gif/sticker/sfx/image), `length` (short <5 s, medium 5–15 s, long),
  `language: "es"`, `region: "MX"` (only when the video targets one audience), `transparent: true` for overlays, `has_audio`.
- **Always `preview_clip` before using** a visual asset: you get a contact sheet
  (stickers over a checkerboard, so you can see the alpha) or a waveform for sounds.
- Nothing installed? `list_packs` then `install_pack { name: "starter" }`.
  Use `lazy: true` for big packs: clips download on first `fetch_clip`.

## 3. Fetch it into the project

```
fetch_clip { id, dest_dir: "public/memes" }                  # Remotion
fetch_clip { id, dest_dir: "assets/memes", format: "webm" }  # HyperFrames / web
fetch_clip { id, dest_dir: "public/memes", start: 0.4, end: 2.1, loudnorm: true }
```

The result has the `path`, `duration`, `has_alpha`/`has_audio`, the **license/rights/attribution**,
and a ready-made `remotion` or `hyperframes` snippet. The pack library is read-only: always
work on the copy in `dest_dir`.

Use `prepare_clip` for real edits:

| Need | Call |
| --- | --- |
| Green-screen reaction over your footage | `prepare_clip { id, chroma_key: "auto", format: "webm", output: "public/memes/x.webm" }` (`mov` = ProRes 4444 for Premiere/Final Cut/DaVinci) |
| Vertical short | `aspect: "9:16"` (`fit: "contain"` keeps the whole frame, transparent padding when keyed) |
| Trim to the moment | `start`, `end` (seconds) |
| Consistent loudness | `loudnorm: true` (-16 LUFS) or `volume_db: -6` |
| Soft in/out | `fade_in: 0.1, fade_out: 0.2` |

Check the result with `preview_clip { path }`. If green fringes remain, raise `similarity` (0.13 → 0.2).

## 4. Make it land

**Timing**
- Cut the meme in **on the beat right after the line** (0–4 frames late feels natural; early kills it).
- Hold reaction clips 0.8–2.5 s; stickers 1–2 s; text cards ≥ 1 s per 3 words.
- Start SFX 1–2 frames *before* the visual they accent (the cut, the zoom peak, the text pop).
  Audio arriving slightly early reads as in sync.
- After a meme, return to content with a hard cut or quick whoosh, not a slow fade.

**Framing**
- Full-screen cutaway for reaction clips (a mini scene change); stickers as overlays at
  25–40 % of frame width, away from faces and captions (safe area: keep 8 % from edges, and on
  9:16 avoid the bottom 20 % where platform UI sits).
- A quick scale pop (0.6 → 1.05 → 1.0 over ~6 frames) sells a sticker entrance.

**Audio**
- Meme audio peaks are loud: normalise (`loudnorm`) and then sit it 2–4 dB *under* the voice
  peak, or duck the voice-over/music 8–12 dB under the meme for its duration.
- Muting the clip's audio and adding one SFX is often cleaner than its original track.
- Never stack two meme sounds; leave 300 ms of air after a sting before speech resumes.

## 5. Remotion

```tsx
import { AbsoluteFill, Audio, OffthreadVideo, Sequence, interpolate, staticFile, useVideoConfig } from 'remotion';

export const MemeBeat: React.FC<{ at: number }> = ({ at }) => {
  const { fps } = useVideoConfig();
  const from = Math.round(at * fps);
  return (
    <>
      {/* full-screen reaction cutaway */}
      <Sequence from={from} durationInFrames={Math.round(2.2 * fps)}>
        <OffthreadVideo src={staticFile('memes/jugaad-safal.mp4')} volume={0.8} />
      </Sequence>
      {/* transparent sticker overlay (VP9 alpha webm needs `transparent`) */}
      <Sequence from={from + 10} durationInFrames={Math.round(1.5 * fps)}>
        <AbsoluteFill style={{ alignItems: 'flex-end', justifyContent: 'flex-start', padding: '8%' }}>
          <OffthreadVideo src={staticFile('memes/bruh-sticker.webm')} transparent muted style={{ width: '35%' }} />
        </AbsoluteFill>
      </Sequence>
      {/* SFX starts 2 frames before the cut it accents */}
      <Sequence from={from - 2}>
        <Audio src={staticFile('memes/ba-dum-tss.mp3')} volume={0.9} />
      </Sequence>
    </>
  );
};
```

- Seconds → frames: `Math.round(seconds * fps)`. Keep `durationInFrames` ≤ the clip length.
- Duck the voice-over during a meme with a volume callback, e.g.
  `volume={(f) => interpolate(f, [from - 3, from, from + dur, from + dur + 6], [1, 0.3, 0.3, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })}`.
- GIFs: prefer `fetch_clip { format: "mp4" }` (smaller, smoother) or `@remotion/gif`'s `<Gif>`.
- See `references/recipes.md` for HyperFrames, plain ffmpeg overlays and more patterns.

## 6. Show the draft and ask

Before the final render, show the user a draft with one line per meme (time, what it is, why it's
there), and mark the sounds to listen to and the clips nobody has cleared. Ask once: keep all, change
some, or remove some? Timing, volume and position are your job, so don't ask about those. Skip the stop
if the user asked for no questions, and tell them afterwards what you chose.

## 7. Licensing etiquette

Every result carries `license` and `rights`:

- `original` / `public-domain` / `open-license` (CC0, CC-BY…) — fine to use; **credit CC-BY**
  items with their `attribution` in the description or end card.
- `creator-contributed` — use per the pack's license.
- `unverified` — community uploads whose rights nobody has checked (often film/TV moments).
  OK for personal or parody edits; **tell the user before commercial or sponsored use**.

Set `GREP_MEME_PACKS_MIN_RIGHTS=open-license` to hide anything less cleared. Never strip
watermarks or credits from pack media.
