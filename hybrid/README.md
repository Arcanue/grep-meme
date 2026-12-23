# grep-meme

**Memes for AI video editing.** A local MCP server and Claude Code plugin that reads your video (or the script, voice-over or scenes of one you are still making), finds memes for the moments that deserve one, and places them to the frame: reaction clips (with audio), GIFs, transparent stickers, cut-out pictures with labels, meme sounds and punch-ins. It follows the language of your video. The curated index has global, anime and Indian memes so far, and [grows by pull request](#contributing-memes).

It's a free, open-source alternative to hosted meme-clip services. There are no watermarks, no daily caps and no account. It works with Claude Code, Codex, Cursor, Gemini CLI, VS Code and any other MCP client.

```
you › add memes to this reel
claude › read_video     7 lines, 19.7 s, room for 1 to 2 memes
         cast_memes     after "Nobody had a backup.": Directed by Robert B. Weide, Mission failed, …
         pick_memes     looks at the frames, confirms
         place_memes    clip at 00:11.7, video waits 2.5 s for it → MemeTrack.tsx
```

## How it works

![The workflow in seven steps: read, write, cast, pick, place, check, ask. All steps share one plan file.](../docs/workflow/after.png)

The [main README](../README.md#how-it-works) goes through it step by step.

## What's inside

| | |
|---|---|
| **Reads video** | Offline speech recognition in any language (Whisper base, about 80 MB, downloaded once), snapped to measured pauses. Or your own SRT, VTT or JSON transcript. |
| **Places memes** | Frame-exact timing, levels matched to the voice, ducking, safe areas, a limit on how many, and a check for mistakes. Exports to Remotion, HyperFrames, mp4 or a cue sheet. |
| **Cuts out and labels** | Still pictures lose their background on your machine: drawings by arithmetic, photos with a small model (about 45 MB, downloaded once). Labels work in any script. |
| **Remembers** | Clips you rejected never come back for that meme. Clips you confirmed are reused. |
| **Community index** | Curated YAML entries with quote, description, moods, language and region. They hold **recipes, not media**: a YouTube search query and/or a pinned URL with start/end, or the link of a picture. |
| **Semantic search** | Offline embeddings (`gte-small`, about 34 MB, downloaded once) fused with keyword search. Ask for a *vibe* ("awkward silence after a bad joke") or a quote ("here we go again"). |
| **Media packs** | Anything installed with [grep-meme-packs](../packs) is searched too, with its license and takedowns. |
| **Live sources** | KLIPY (GIFs, stickers, clips, memes; free key), YouTube via yt-dlp, Myinstants (meme soundboard), Freesound (CC sounds; free key), Imgflip (templates). GIPHY and Tenor are opt-in. |
| **Fetch** | yt-dlp with exact `start`/`end` trims, direct API downloads and a local cache. Copies straight into your project (`public/memes`). |
| **Prepare** | ffmpeg: auto green/blue-screen keying → webm VP9 alpha or ProRes 4444 mov, still-picture cut-outs, labels, black-bar removal, 9:16/1:1/16:9 crop, loudness (−16 LUFS), speed, fades, gif/mp3 export. |
| **Preview** | Contact-sheet images so the agent can *see* a meme before using it. |
| **Skills** | `meme-editing` teaches which moments deserve a meme and how to work alongside a video skill. `add-meme` handles contributing. |

## Install

Requirements: Node 22.18+ and **ffmpeg** (`brew install ffmpeg` / `sudo apt install ffmpeg` / `winget install Gyan.FFmpeg`). yt-dlp is used from your PATH or auto-downloaded on first use.

### Claude Code (plugin: MCP server + skills)

```
/plugin marketplace add cyvenus/grep-meme
/plugin install grep-meme@grep-meme
```

You'll be asked for optional API keys. Leave them blank, or add a free [KLIPY key](https://partner.klipy.com/api-keys) for GIFs and stickers.

### Claude Code (MCP only)

```bash
claude mcp add --transport stdio grep-meme --env KLIPY_API_KEY=your_key -- npx -y grep-meme@0.2.0 mcp
```

### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.grep-meme]
command = "npx"
args = ["-y", "grep-meme@0.2.0", "mcp"]
env = { KLIPY_API_KEY = "your_key" }
```

### Cursor / VS Code / Gemini CLI / others

```json
{
  "mcpServers": {
    "grep-meme": { "command": "npx", "args": ["-y", "grep-meme@0.2.0", "mcp"], "env": { "KLIPY_API_KEY": "your_key" } }
  }
}
```

## MCP tools

For memes in a video. All four share the plan in `dir`:

| Tool | What it does |
|---|---|
| `read_video` | Lines with times, the quiet after each, cuts, loud moments, loudness, a filmstrip, and how many memes fit. Before there is a video, takes a `script`, a voice-over or `scenes`. Also takes `transcript`, `language`, `region`, `style` (dry, balanced, chaotic, or narrated for a quick voice-over covered in pictures) and `purpose` (`commercial` offers only cleared memes). |
| `cast_memes` | Candidates for every beat in one call, with reasons and a picture. |
| `pick_memes` | Prepares choices and shows their frames. Then `confirm` or `reject`. Also takes your own `file` or a `url`, a `label` to draw on the meme, and `cutout`. |
| `place_memes` | Checks the plan, writes `cues.md`, `export`s to Remotion or HyperFrames, or `render`s an mp4 next to the original. |

For a single meme:

| Tool | What it does |
|---|---|
| `search_memes` | Search all sources. Filters: `kinds` (clip, gif, sticker, sfx, image), `language`, `region`, `sources`, `limit`, `safe`, `mode`. |
| `trending_memes` | What's hot now, worldwide or in one `region`, plus a curated sample. |
| `get_meme` | Full details: renditions, recipe, attribution. |
| `preview_meme` | Returns an image (4-frame contact sheet or thumbnail) for an id or a local file. |
| `fetch_meme` | Download to cache and copy into `dest_dir`. Supports `format`, `start`/`end` and `max_height`. Video results are always H.264/AAC mp4 (plays in any default player; other codecs are re-encoded) and come with an audio-only `.mp3` next to them (`audioPath`; pass `audio: false` to skip). Also accepts any `url` yt-dlp supports. |
| `find_moment` | For long templates (title cards, speech, promo end cards): returns the best short `{start, end, score, reason}` moments from loudness, onsets, motion, scene cuts and static cards. `cue: "wow"` finds a spoken word when a whisper CLI (`whisper-ctranslate2` or `whisper`, or `GREP_MEME_WHISPER`) is installed. |
| `prepare_meme` | ffmpeg pipeline: `chroma_key` (+ `crop: "subject"`), `delogo` (`"auto"` or `{x,y,w,h}`) to remove a watermark, `cutout`, `label`, `auto_crop`, `aspect`/`fit` (cover, contain, blur), `start`/`end`, `speed`, `loudnorm` (two-pass, 48 kHz), `volume_db`, `mute`, `fade_in`/`fade_out`, `format`. |
| `list_sources` | Which sources are on, how to enable the rest, and binary status. |
| `add_meme_to_index` | Save a recipe to your personal index, or to a repo clone for a PR. |

## CLI

The same engine is available from your terminal:

```bash
npx grep-meme read ./memes talk.mp4 --style balanced
npx grep-meme read ./memes --transcript script.txt --size 1080x1920@30   # nothing recorded yet
npx grep-meme cast ./memes --from beats.json
npx grep-meme pick ./memes --from picks.json
npx grep-meme place ./memes --render draft
npx grep-meme pins                        # videos you confirmed, ready to share

npx grep-meme search "something is fishy"
npx grep-meme search "bruh" --kind sfx
npx grep-meme trending --region BR --kind sfx
npx grep-meme fetch index:hera-pheri-utha-le-re-baba --dest ./public/memes
npx grep-meme fetch "https://www.youtube.com/shorts/…" --start 2 --end 5.5
npx grep-meme prep ./public/memes/to-be-continued.mp4 --key auto --format mov
npx grep-meme prep clip.mp4 --aspect 9:16 --crop --loudnorm
npx grep-meme prep face.jpg --cutout --label "THE INTERN" --format png
npx grep-meme find-moment template.mp4 --cue wow          # → start/end for prep
npx grep-meme prep template.mp4 --start 1 --end 2.6 --key auto --crop-subject
npx grep-meme prep template.mp4 --delogo auto             # or --delogo 720,562,220,30
npx grep-meme doctor
```

## Configuration

| Env var | Default | |
|---|---|---|
| `KLIPY_API_KEY` | – | GIFs, stickers, clips, static memes ([free](https://partner.klipy.com/api-keys)) |
| `FREESOUND_API_KEY` | – | CC sound effects ([free](https://freesound.org/apiv2/apply)) |
| `GIPHY_API_KEY` | – | Opt-in. Read GIPHY's API terms; they forbid storing their media. |
| `TENOR_API_KEY` | – | Legacy keys only. Google stopped new sign-ups in Jan 2026. |
| `GREP_MEME_HOME` | `~/.grep-meme` | Cache, models, personal index, memory of confirmed and rejected clips |
| `GREP_MEME_SOURCES` | all available | e.g. `index,packs,youtube` |
| `GREP_MEME_REGION` | – | Country to prefer, e.g. `in` or `br`. Unset means worldwide. |
| `GREP_MEME_ASR` | `1` | `0` = no speech recognition (no model download); pass a transcript instead |
| `GREP_MEME_ASR_MODEL` | `onnx-community/whisper-base_timestamped` | A larger Whisper with word timestamps is slower and more accurate |
| `GREP_MEME_SEMANTIC` | `1` | `0` = keyword search only (no model download) |
| `GREP_MEME_EMBED_MODEL` | `Xenova/gte-small` | Any transformers.js feature-extraction model |
| `GREP_MEME_CUTOUT` | `1` | `0` = no cut-out model; drawings on a plain background still work |
| `GREP_MEME_CUTOUT_MODEL` / `_DTYPE` | `onnx-community/ormbg-ONNX` / `uint8` | `onnx-community/BiRefNet_lite-ONNX` with `fp16` cuts finer, but takes about 10x longer and several GB of memory |
| `GREP_MEME_INDEX_DIRS` | – | Extra index folders (team or private collections) |
| `GREP_MEME_YTDLP` / `GREP_MEME_FFMPEG` | auto | Binary paths |

## Contributing memes

The index lives in [`index/`](index), with one YAML file per meme. Add one with the `add-meme` skill or the `add_meme_to_index` tool, or from the CLI:

```bash
npx grep-meme add --title "Ye kya ho raha hai" --kind clip --lang hi --region IN \
  --description "Confused reaction to chaos. Use when things spiral out of control." \
  --tags confused,chaos --search "ye kya ho raha hai meme template" --verify --repo .
```

CI validates the schema, ids and duplicates on every PR, and a weekly job checks that every source still resolves. Each entry's `search` fallback lets dead links heal themselves. See [CONTRIBUTING.md](../CONTRIBUTING.md).

## Content & legal

- **The repository contains no media.** It holds metadata and search recipes. Media is fetched by *you*, on *your* machine, from the original platforms.
- Memes are usually third-party copyrighted material. Using short clips for commentary, criticism and parody is common practice and often fair use or fair dealing, but that depends on your use and country. **You are responsible** for how you use what you fetch. For commercial or ad use, get clearance, or set `purpose: "commercial"` to be offered only memes that carry a license for it.
- Downloading from some platforms may be against their terms of service. Respect them and the creators: credit the `attribution` returned by the tools.
- Rights holders who want an entry removed from the index can open an issue and it will be removed.

## License

MIT for the code. Index metadata is CC0.
