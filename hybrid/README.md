# grep-meme

**Memes for AI video editing.** A local MCP server and Claude Code plugin that finds reaction clips (with audio), GIFs, transparent stickers, meme sound effects and meme templates. It also fetches them, trims them and makes them edit-ready on your own machine. It includes a curated **Indian meme index** (CID, Hera Pheri, Jethalal, Pushpa, Rasode…), plus global and anime memes.

It's a free, open-source alternative to hosted meme-clip services. There are no watermarks, no daily caps and no account. It works with Claude Code, Codex, Cursor, Gemini CLI, VS Code and any other MCP client.

```
you › add memes to this reel, it feels too AI
claude › search_memes "something is fishy" → preview_meme → fetch_meme → prepare_meme (9:16, loudnorm)
        ✔ public/memes/kuch-toh-gadbad-hai-daya.mp4 at 00:07.4, vine boom at 00:12.1, moye moye on the fail at 00:21
```

## What's inside

| | |
|---|---|
| **Community index** | Curated YAML entries with quote, description, moods, language and region. They hold **recipes, not media**: a YouTube search query and/or a pinned URL with start/end. |
| **Semantic search** | Offline embeddings (`gte-small`, about 34 MB, downloaded once) fused with keyword search. Ask for a *vibe* ("awkward silence after a bad joke") or a quote ("utha le re baba"). |
| **Live sources** | KLIPY (GIFs, stickers, clips, memes; free key), YouTube via yt-dlp, Myinstants (meme soundboard incl. India), Freesound (CC sounds; free key), Imgflip (templates). GIPHY and Tenor are opt-in. |
| **Fetch** | yt-dlp with exact `start`/`end` trims, direct API downloads and a local cache. Copies straight into your project (`public/memes`). |
| **Prepare** | ffmpeg: auto green/blue-screen keying → webm VP9 alpha or ProRes 4444 mov, black-bar removal, 9:16/1:1/16:9 crop, loudness (−16 LUFS), speed, fades, gif/mp3 export. |
| **Preview** | Contact-sheet images so the agent can *see* a meme before using it. |
| **Skills** | `meme-editing` teaches timing, density, ducking and Remotion/ffmpeg/NLE placement. `add-meme` handles contributing. |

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
claude mcp add --transport stdio grep-meme --env KLIPY_API_KEY=your_key -- npx -y grep-meme@0.1.0 mcp
```

### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.grep-meme]
command = "npx"
args = ["-y", "grep-meme@0.1.0", "mcp"]
env = { KLIPY_API_KEY = "your_key" }
```

### Cursor / VS Code / Gemini CLI / others

```json
{
  "mcpServers": {
    "grep-meme": { "command": "npx", "args": ["-y", "grep-meme@0.1.0", "mcp"], "env": { "KLIPY_API_KEY": "your_key" } }
  }
}
```

## MCP tools

| Tool | What it does |
|---|---|
| `search_memes` | Search all sources. Filters: `kinds` (clip, gif, sticker, sfx, image), `language`, `region`, `sources`, `limit`, `safe`, `mode`. |
| `trending_memes` | What's hot now (region-aware), plus a curated sample. |
| `get_meme` | Full details: renditions, recipe, attribution. |
| `preview_meme` | Returns an image (4-frame contact sheet or thumbnail) for an id or a local file. |
| `fetch_meme` | Download to cache and copy into `dest_dir`. Supports `format`, `start`/`end` and `max_height`. Video results are always H.264/AAC mp4 (plays in any default player; other codecs are re-encoded) and come with an audio-only `.mp3` next to them (`audioPath`; pass `audio: false` to skip). Also accepts any `url` yt-dlp supports. |
| `prepare_meme` | ffmpeg pipeline: `chroma_key`, `auto_crop`, `aspect`/`fit`, `start`/`end`, `speed`, `loudnorm`, `volume_db`, `mute`, `fade_in`/`fade_out`, `format`. |
| `list_sources` | Which sources are on, how to enable the rest, and binary status. |
| `add_meme_to_index` | Save a recipe to your personal index, or to a repo clone for a PR. |

## CLI

The same engine is available from your terminal:

```bash
npx grep-meme search "kuch toh gadbad" --lang hi
npx grep-meme search "bruh" --kind sfx
npx grep-meme trending --region IN --kind sfx
npx grep-meme fetch index:hera-pheri-utha-le-re-baba --dest ./public/memes
npx grep-meme fetch "https://www.youtube.com/shorts/…" --start 2 --end 5.5
npx grep-meme prep ./public/memes/to-be-continued.mp4 --key auto --format mov
npx grep-meme prep clip.mp4 --aspect 9:16 --crop --loudnorm
npx grep-meme doctor
```

## Configuration

| Env var | Default | |
|---|---|---|
| `KLIPY_API_KEY` | – | GIFs, stickers, clips, static memes ([free](https://partner.klipy.com/api-keys)) |
| `FREESOUND_API_KEY` | – | CC sound effects ([free](https://freesound.org/apiv2/apply)) |
| `GIPHY_API_KEY` | – | Opt-in. Read GIPHY's API terms; they forbid storing their media. |
| `TENOR_API_KEY` | – | Legacy keys only. Google stopped new sign-ups in Jan 2026. |
| `GREP_MEME_HOME` | `~/.grep-meme` | Cache, models, personal index |
| `GREP_MEME_SOURCES` | all available | e.g. `index,youtube,myinstants` |
| `GREP_MEME_REGION` | `in` | Region for trending lists |
| `GREP_MEME_SEMANTIC` | `1` | `0` = keyword search only (no model download) |
| `GREP_MEME_EMBED_MODEL` | `Xenova/gte-small` | Any transformers.js feature-extraction model |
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
- Memes are usually third-party copyrighted material. Using short clips for commentary, criticism and parody is common practice and often fair use or fair dealing, but that depends on your use and country. **You are responsible** for how you use what you fetch. For commercial or ad use, get clearance or use CC-licensed sounds (Freesound shows each sound's license).
- Downloading from some platforms may be against their terms of service. Respect them and the creators: credit the `attribution` returned by the tools.
- Rights holders who want an entry removed from the index can open an issue and it will be removed.

## License

MIT for the code. Index metadata is CC0.
