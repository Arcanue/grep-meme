---
name: meme-editing
description: Add memes to video edits the way a good human editor would. Covers reaction clips with audio, GIFs, transparent stickers, meme sound effects (vine boom, bruh, Indian SFX) and meme templates, including Indian/Hinglish memes (CID, Hera Pheri, Jethalal, Pushpa…). Use when making or editing a video, reel, short, explainer or motion graphic (Remotion, HyperFrames, ffmpeg, Premiere/DaVinci) that should feel funny, human or less AI-generated, or when the user asks for memes, reaction clips, meme sounds or GIFs.
when_to_use: The user is editing or generating a video and wants humour, reactions, meme moments, sound effects, "make it less AI slop", or names a specific meme. Also when asked to find a meme/GIF/sticker/sound for a moment.
---

# Meme editing with grep-meme

You have the `grep-meme` MCP tools. They find memes in a curated community index (with quotes, moods and usage notes) and in live sources (KLIPY, YouTube, Myinstants, Freesound, Imgflip). Everything is fetched to the user's machine, ready to drop into the edit.

## Workflow

1. **Find the moments first, then the memes.** Read the script or transcript, or watch the edit. Mark 1–3 beats per minute that deserve a reaction, such as a punchline, a fail, a reveal or an awkward pause. Not every line needs a meme.
2. **Search per moment** with `search_memes`. Use a short query of 2–6 words that describes the *moment or vibe*, not the topic:
   - "awkward silence after joke", "something is fishy", "same bug again", "epic fail ending", "who did this"
   - Direct quotes and names also work: "kuch toh gadbad hai", "utha le re baba", "vine boom", "emotional damage"
   - Filters:
     - `kinds: ["clip"]` for reaction video with audio, `["sfx"]` for sounds, `["sticker"]` for transparent overlays, `["gif"]`, or `["image"]` for templates.
     - `language: "hi"` / `region: "IN"` for an Indian audience. Match the audience's language: Hinglish creators → Indian memes; global audience → global memes.
3. **Look before you use.** Call `preview_meme {id}` on the top 1–3 candidates; it returns frames you can see. Check that it's the right moment, that there's no watermark or burned-in channel logo you don't want, and that the aspect ratio fits. Index results include `quote`, `mood` and `description`, so prefer them when they match.
4. **Fetch into the project** with `fetch_meme {id, dest_dir}`:
   - Remotion: `dest_dir: "<project>/public/memes"`, then reference it with `staticFile("memes/<file>")`.
   - Other projects: their assets folder. Use `start`/`end` to trim long sources to the exact beat.
   - Defaults: clip/gif → mp4, sticker → webm with alpha, sfx → mp3, image → original format.
5. **Prepare** with `prepare_meme` when needed:
   - Green-screen template (`green_screen: true`): `chroma_key: "auto"`. This gives webm (VP9 alpha) for web/Remotion, or `format: "mov"` for ProRes 4444 in Premiere, Final Cut or DaVinci.
   - Letterboxed or black bars: `auto_crop: true`.
   - Vertical video: `aspect: "9:16"` (`fit: "cover"` fills, `"contain"` pads).
   - Loudness: `loudnorm: true` so the meme doesn't blast or vanish. Use `volume_db` for taste.
   - Trim and pace: `start`/`end`, `speed`, `fade_in`/`fade_out`.
6. **Place it** using the timing rules below and the integration notes in [references/integrations.md](references/integrations.md).
7. **Credit** the `attribution` the tools return in the description or credits when publishing, and remind the user that meme clips are third-party media (commentary and parody use).

## Timing rules that make memes land

- **Cut on the beat, not after it.** A reaction clip starts within 0–4 frames after the punchline ends. A slow cut kills the joke.
- **SFX hit 1–2 frames *before* the visual** they accent (a vine boom on a stare, a bonk on an impact). Audio arriving slightly early reads as "in sync".
- **Short is funny.** Reaction clips run 1–3 seconds and SFX under 1 second. Trim to the exact syllable or face with `start`/`end`.
- **Punch-in + boom.** The classic emphasis is a 110–130% zoom on the speaker's face plus a vine boom or taco bell bong for 8–15 frames, then snap back.
- **Freeze frame + record scratch** ("yep, that's me") opens a story. **To Be Continued** or **Directed by Robert B. Weide** closes a fail. These are endings, so cut out right after.
- **Duck the main audio** by 8–12 dB while meme audio plays. Never let two voices talk over each other.
- **Density:** shorts and reels take a meme every 3–8 seconds if the style is chaotic, otherwise 1–2 per short. For long-form, 1 per 30–90 seconds. Vary the types (clip → SFX → sticker) so it doesn't feel formulaic.
- **Never cover captions or the speaker's face** with stickers. Use the lower-third corners and keep 5% safe margins.
- **Don't explain the joke.** No text that restates what the meme already says.
- If a joke is weak, a meme won't save it. Skip that spot.

## Picking the right meme

| Moment | Try |
|---|---|
| Suspicious / doesn't add up | `cid-kuch-toh-gadbad-hai`, "among us sus", side-eye |
| Fail / it broke | "directed by robert b weide", "coffin dance", "mission failed", "moye moye", "windows xp error" |
| Awkward pause | "crickets", "jim looks at camera", "ight imma head out" |
| Shock / reveal | "vine boom", "dun dun dun", "indian serial dramatic zoom", "jethalal shocked", "are baap re" |
| Too good to be true / scam | "25 din mein paisa double" |
| Frustration | "utha le re baba", "control uday control", "ye dukh kahe khatam nahi hota" |
| Win / flex | "crab rave", "leonardo dicaprio cheers", "gigachad", "pushpa jhukega nahi" |
| Same problem again | "ah shit here we go again" |
| Let's start / lock in | "jesse we need to cook", "daya darwaza tod do" |

These are starting points: `search_memes` with the vibe will surface more, including live trending results (`trending_memes` with `region: "IN"` for what's hot in India right now).

## Troubleshooting

- **Nothing found:** shorten the query, describe the emotion instead of the content, or drop the filters. `list_sources` shows which sources are on. A free KLIPY key adds GIFs, stickers and clips.
- **Wrong video picked for an index meme:** preview it. Fetch a specific `youtube:<id>` result from `search_memes` with `sources: ["youtube"]`, or pass `url` with `start`/`end`.
- **Green fringe after keying:** raise `similarity` to 0.18–0.25. If edges look chewed, lower `blend`.
- **Found a great meme that isn't in the index?** `add_meme_to_index` saves it for next time. See the `add-meme` skill to contribute it upstream.
