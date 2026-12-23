---
name: meme-editing
description: Put memes into a video the way a good human editor would, in any language or culture, whether the video is finished, half built in code or only a script. Finds the moments that deserve a reaction, casts reaction clips, stickers, GIFs, cut-out and labelled pictures, meme sounds and punch-ins, checks them by eye, and places them to the frame in Remotion, HyperFrames, ffmpeg, Premiere, Final Cut or DaVinci. Use when planning, making or editing a video, reel, short, explainer or launch film that should be funny or have memes in it, or when the user asks for memes, reaction clips, meme sounds or GIFs.
when_to_use: The user is planning, editing or generating a video and wants humour, reactions, meme moments or meme sound effects, or names a specific meme. Also when asked to find a meme, GIF, sticker or sound for a moment. Use it as soon as that is clear, also in the middle of building a film with another skill; there is no need to finish or render the film first. Not for a request that only says a video feels generic or AI-made, with no mention of memes or humour.
---

# Meme editing with grep-meme

You make the jokes; the tools do the arithmetic. They measure the video, search, download, trim, level, time and position. What they can't do is know what is funny, so that is where your effort goes.

Two jobs come up:

- **Memes in a video**, finished or still being made: the seven steps below.
- **Just find one meme**: `search_memes` → `fetch_meme {id, dest_dir}` → `preview_meme {path}` to see that it's the right one → `prepare_meme` if it needs keying, cropping or trimming. Stop there.

If another skill is making the video (HyperFrames, Remotion, a launch film, an explainer), it stays in charge of the film, and you work alongside it: write the beats while the script is being written, so the film can leave room for them, and hand the result back in its format. See [references/integrations.md](references/integrations.md).

## The seven steps

One folder, `dir`, holds the plan (`meme-plan.json`) and the finished clips. Use `<project>/public/memes` for Remotion, `<project>/assets/memes` for HyperFrames, and any folder next to the video otherwise.

### 1. Read: `read_video {dir, ...}`

Pass what exists. You don't have to wait for the film:

| So far there is | Pass | You can |
|---|---|---|
| a script | `script`, `canvas` | write, cast and pick (times are estimates) |
| a voice-over | `video`: the audio file | do everything, and build the film to fit |
| a film in code, nobody talking | `scenes`, `canvas` | do everything; scenes act as lines |
| a render or a recording | `video` | do everything, and render an mp4 |

Call it again at each stage. Beats find their lines again even if the wording or the numbering changed, and the notes say which ones moved or lost their line. You get numbered lines with times, the quiet after each, cuts, loud moments, frames, and how many memes a video of this length can carry.

- Pass `transcript` if there is one (SRT, VTT, Whisper, ElevenLabs or Remotion JSON). It beats speech recognition, above all for names, slang and mixed languages. Hindi in particular may be transcribed in Urdu script.
- When you read a render, use one without memes in it.
- Set `style: "narrated"` when a quick voice-over runs over pictures and nobody is on camera (news, explainers), and read [references/fast-narration.md](references/fast-narration.md). The voice never waits for a meme there, memes come much more often, and the page covers what to show between them.
- Set `purpose: "commercial"` for ads, sponsored and brand videos: most famous memes are clips from films and shows that nobody has cleared.
- If the request, the project and the lines don't tell you whether it is an ad or who will watch it, ask the user both in one short question before you cast. If they do tell you, don't ask.

### 2. Write the beats

This step has no tool. Read the lines as an audience would, and write down the few moments where they would react. For each one: what just happened, and what the reaction says about it.

A beat is worth a meme when the meme **adds** something: it says what the speaker is too polite to say, deflates a boast, or gives the audience a second to enjoy a fail. Look for

- a claim the audience doesn't believe,
- a plan that is about to go wrong, or just did,
- a pause that is already awkward,
- a number, reveal or name that deserves a hit.

Skip a line when the meme would only illustrate it (someone says "money", money rains), when the line is already the joke, or when the subject is somebody's pain. If nothing in the video earns a meme, say so.

Then give each beat the lightest role that works:

| Role | What it does | Good for |
|---|---|---|
| `zoom` | punch in on the video itself | emphasis; no clip, no rights question. With text near the edges, use a smaller `size` such as 1.08 |
| `sound` | one hit under the picture | stings, booms, small fails |
| `overlay` | sticker, GIF or cut-out picture on top | a comment while the talk goes on |
| `cutaway` | a clip fills the screen | the one or two biggest laughs |

Vary them. A `zoom` and a `sound` on the same word count as one moment, and that is the cheapest strong joke there is. Never two cutaways in a row. (In style narrated, overlays carry most of it and two cutaways in a row are fine.)

The first and the last clip can be memes too. Give a cutaway `place: "opening"` or `place: "ending"` instead of a line. The film waits while it plays with its sound, and it doesn't count towards the number of memes. Up to 4 seconds in front and 10 at the end it plays in full; a longer clip is cut to its best part.

- **Opening:** only when it sets up what the video is about, or asks the question the video answers. People decide in the first seconds whether to stay, so keep it to one to three seconds. A random funny clip in front delays the video.
- **Ending:** the best reaction to the whole story, and the strongest clip you have. Nothing comes after it.
- Skip either one if the film already opens or closes well. They should not be the same meme, unless the repeat is the joke.

### 3. Cast: `cast_memes {dir, beats}`

Send every beat in one call. `moment` is what candidates are judged against, so write the situation and the attitude: "she calls the outage a feature; nobody believes her", not "funny outage". In `queries`, try different angles: a quote, a named meme, a feeling.

Match the memes to the people watching. The tool follows the video's language; you know more than that. A quote only lands with people who know where it's from, so for a mixed or unknown audience choose faces, sounds and situations over dialogue. Set `region` when the video is for one country.

A `label` draws a few words on the meme and ties a picture everybody knows to this story: "THE INTERN" on a crying face. Name who it stands for; if the joke needs explaining, pick another.

Choose by how well the clip answers the moment. The score is a hint, and a `pack:` or confirmed clip is a safer bet than an equal one from a search.

### 4. Pick and look: `pick_memes {dir, picks}`

Everything is downloaded, cut to its strongest moment (a short opening or ending stays whole) and fitted to the video. **Look at the frames.** Index entries and searches describe a meme; the video behind them can be a parody, another scene or a talking head explaining it. For each clip ask:

- Is this the moment you meant, starting where it should?
- Is it free of watermarks, channel logos and captions that fight with the video?
- Does it read in two seconds at this size?
- For a still picture: is the person or drawing cut out cleanly? If not, or if the background is part of the joke (the burning house, the room on fire), `cutout: false` keeps the picture whole.
- Does the label leave the face free? `label_at` moves it.

Then `confirm` or `reject` with a reason. Rejections are remembered and replaced; confirmations are kept for the next video. You can't hear, so for sounds and spoken clips go by the title, the length and what speech recognition heard, and tell the user which ones they should listen to.

### 5. Place: `place_memes {dir, export, render}`

`export: ["remotion"]` or `["hyperframes"]` when the film is made in code; `render: "draft"` for a plain video file, then `"final"`. Errors stop it. Warnings are your call: fix them, or keep the choice and tell the user why.

### 6. Check the frames

Look at the review picture. Each row is a beat: just before, its first frame, its last frame, just after. If the picture underneath changes in between, look at both. The reaction should not be on screen before the line it reacts to has finished, and nothing should cover a face or a caption. If you rendered the film elsewhere, pass that file as `review_file` and check it the same way.

Move a beat with `offset` in `pick_memes`, or send it to `cast_memes` with another anchor and the same moment and queries; it keeps its clip as it was cut. The opening and the ending take no `offset`, and a clip that moves to or from one of them is picked again to get the right length. Then place again. Generated files are overwritten, so never edit them by hand.

### 7. Show the draft and ask

Stop here once, before the final render. What is funny is the user's call, and you can't hear the sounds. Show them a draft with the memes in it (open it, or give its full path; for a film made in code, its preview is fine too) and one line per meme: the time, what it is, why it's there. Mark the ones they should listen to and the clips nobody has cleared. Then ask one question and wait for the answer: **keep all, change some, or remove some?**

- Timing, volume, position and which of three similar clips to use are your job. Don't ask about them.
- They don't like the joke: take it out with `cast_memes {remove}`, or cast that beat again. Use `reject` only when the clip itself is wrong, because it is never offered for that meme again.
- After changes, show only what changed.
- If the skill making the film also wants a draft approved, ask once for both.
- Skip the stop if the user asked for no questions ("just do it") or nobody is there to answer. Finish the video and tell them what you chose, and that you took it for a personal video if you couldn't ask about ads.

## Handing over

Tell the user where each meme lands and why it's there, in a line each. Pass on the credits from `cues.md`. Say plainly which clips are third-party material, and what you could not check by ear.

## When something goes wrong

- **Nothing fits:** describe the feeling instead of the content, or change the role. A `zoom` or `sound` often does the job of the clip you can't find.
- **Right meme, wrong part:** `fetch_meme` it and look at it with `preview_meme {path}`, which gives the time of every frame. Then pick again with `start` and `end`, in seconds of the source.
- **Right meme, bad upload:** reject it, or pass a better `url`.
- **Green edges:** `prepare_meme` with `similarity` 0.18–0.25, then pick the result with `file`.
- **Too many memes:** remove the weakest with `cast_memes {dir, remove: [...]}`. That usually makes the others funnier.
- **Few results at all:** `list_sources` shows what is switched on. A free KLIPY key adds GIFs, stickers and clips.
- **A great meme is missing from the index:** the `add-meme` skill saves it.
