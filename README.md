<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo/name-on-dark.svg">
    <img src="docs/logo/name-on-light.svg" alt="grep-meme" width="420">
  </picture>
</h1>

**Open-source meme tooling for AI video editing.** Give Claude Code, Codex, Cursor or any MCP client a video, or let it make one, and it finds the moments that deserve a reaction, casts memes for them, and places them to the frame. Reaction clips with audio, GIFs, transparent stickers, meme sounds and templates, from any country and in any language. It runs locally with no account, no watermarks and no caps.

https://github.com/user-attachments/assets/962edce8-ca4f-4a12-9678-625089b89e39

This repo is a Claude Code plugin marketplace with two plugins:

| Plugin | Folder | Approach |
|---|---|---|
| **grep-meme** | [`hybrid/`](hybrid) | Reads your video, then casts and places memes in it. Searches a community **index of meme recipes** (no media in the repo), your installed packs and free APIs (KLIPY, YouTube, Myinstants, Freesound, Imgflip). Exports to Remotion, HyperFrames, mp4 or a cue sheet. |
| **grep-meme-packs** | [`packs/`](packs) | Self-hosted, versioned **media packs** you install and search offline: clips with audio, GIFs, transparent stickers, SFX and templates, with sha256 checks and a takedown blocklist. See [packs/README.md](packs/README.md). |

## Quick start (Claude Code)

```
/plugin marketplace add arcanue/grep-meme
/plugin install grep-meme@grep-meme
```

Then ask: *"add a couple of well-timed memes to this Remotion video"*, or *"find me a reaction clip for 'something is fishy'"*.

Setup for other agents (Codex, Cursor, Gemini CLI, VS Code), all tools, the CLI and configuration: see **[hybrid/README.md](hybrid/README.md)**.

## How it works

The agent makes the jokes. The tools do the arithmetic.

![The workflow in seven steps: read, write, cast, pick, place, check, ask. All steps share one plan file.](docs/workflow/after.png)

1. **Read.** `read_video` writes down what is said and when, on your machine, in any language. It measures every pause and finds cuts and loud moments. The film doesn't have to exist yet: a script, a voice-over or the scenes of a film made in code work too.
2. **Write.** The agent picks the few lines that deserve a reaction, and says what each reaction should mean. This is the only step where taste matters, so it gets the attention.
3. **Cast.** `cast_memes` searches every source for all moments at once and ranks the results together: how well they fit, the language, what worked before and what you used recently.
4. **Pick.** `pick_memes` downloads each choice, cuts it to its best moment, fits it to your video and measures its loudness. The agent looks at real frames. Right clips are confirmed. Wrong ones are replaced and don't come back.
5. **Place.** `place_memes` works out the exact frame, volume and position. If a clip with sound doesn't fit into a pause, the video waits for it, so two voices never have to compete.
6. **Check.** The agent sees each meme just before, on its first and last frame, and just after, and changes what is off.
7. **Ask.** Before the final render, you get the draft and a line per meme, and one question: keep all, change some, or remove some? Say "just do it" and it skips this.

The only other thing it may ask, at the start, is whether the video is an ad and who will watch it, and only if it can't tell.

Everything lives in one file, `meme-plan.json`. Memes are tied to lines rather than seconds, so they move along when you record the script or re-cut the video.

For a quick voice-over covered in pictures, as in news and explainer videos, there is a style of its own, `narrated`: a meme every few seconds, silent, on the word, and the voice never stops. Still pictures lose their background and can carry a label, and the skill has a short guide for everything on screen that isn't a meme.

That makes it work while a film is being made. An agent building one in HyperFrames or Remotion can cast the memes with the script, place them once the voice-over or the scene times exist, and render everything together.

<details>
<summary>How it worked before (0.1)</summary>

![The old workflow: seven steps by hand, repeated for every meme.](docs/workflow/before.png)

The older tools are still there. They are the quick way to find a single meme.

</details>

The pictures are made from [`docs/workflow/`](docs/workflow) with `render.sh`.

## Contributing

Adding a meme takes one YAML file. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Code: MIT. Index metadata: CC0. No media is stored in this repository; see [Content & legal](hybrid/README.md#content--legal).

The film at the top uses clips from films published before 1931, which are in the public domain in the United States, and CC0 music by Loyalty Freak Music.
