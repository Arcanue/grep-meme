# grep-meme-packs

**Offline meme media packs for coding agents that edit video.** A free, local, open alternative
to hosted reaction-clip libraries. It's a Claude Code plugin and a stdio MCP server that works with
any MCP client (Claude Code, Codex, Cursor…). It gives agents building with Remotion,
HyperFrames or ffmpeg real downloadable media:

- reaction **clips** with audio
- **GIFs**
- transparent **stickers** (VP9-alpha WebM / PNG / ProRes 4444)
- meme **sound effects**
- meme **image templates**

It has **strong Indian / Hinglish coverage**.

- **Free and local**: no account, no watermark, no daily cap. Media lives in `~/.grep-meme/packs`.
- **Open pack format**: a `pack.json` plus files with sha256 hashes. Host on Hugging Face,
  GitHub Releases, any static server or a USB stick. See [PACK_FORMAT.md](PACK_FORMAT.md).
- **Offline search**: keyword and semantic search with a small local embedding model,
  fused with reciprocal-rank fusion.
- **Edit-ready**: chroma key to alpha, 9:16 crop, trim, loudnorm, fades, format conversion.
  Paste-ready Remotion / HyperFrames snippets.
- **Licensing built in**: per-pack and per-item `license` and `rights` (default `unverified`), a
  [takedown process](TAKEDOWN.md), a hash-based blocklist that clients honor, and mirrors so one
  takedown or outage doesn't break everything.

This is the self-hosted half of [grep-meme](../). Its sibling plugin
[`grep-meme`](../hybrid) stores no media: it searches live APIs and a recipe index, then fetches with
yt-dlp. Results from both use the same shape (`MemeResult`). Ids here look like
`pack:<pack>/<item>`.

## Install

Claude Code (from the grep-meme marketplace):

```
/plugin marketplace add arcanue/grep-meme
/plugin install grep-meme-packs@grep-meme
```

Any other MCP client:

```json
{ "mcpServers": { "grep-meme-packs": { "command": "npx", "args": ["-y", "grep-meme-packs@0.1.1", "mcp"] } } }
```

Requires Node ≥ 22.18 and **ffmpeg** for previews, prep and building (`brew install ffmpeg`).

Then install a pack:

```bash
npx grep-meme-packs list               # installed + available packs
npx grep-meme-packs install starter    # or ask the agent: install_pack {name: "starter"}
```

## MCP tools

| tool | what it does |
| --- | --- |
| `search_clips` | keyword + semantic search. Filters: kind, length (short/medium/long), language, region, tags, pack, audio, transparent. With no query it browses by filter. |
| `semantic_search` | describe a situation: "when the code finally compiles" |
| `similar_clips` | nearest neighbours of an item |
| `trending_clips` | curated picks (pack maintainers' `featured` ranks), region-aware |
| `get_clip` | every rendition, hash, license, origin |
| `preview_clip` | contact-sheet image (alpha over a checkerboard), still, or waveform for sounds |
| `fetch_clip` | lazy-download plus verify, copy into `dest_dir` (e.g. `public/memes`), optional conversion or trim. mp4 results are H.264/AAC, so they play in default players; other formats (e.g. webm stickers with alpha) are kept unless you convert. Videos with sound also come with an audio-only mp3 (`audio_path`; `audio:false` to skip). Returns a Remotion/HyperFrames snippet and the credit line. |
| `prepare_clip` | ffmpeg: chroma key → webm alpha / mov ProRes 4444, crop/fit aspect, trim, speed, fades, loudnorm, volume |
| `list_packs` / `install_pack` / `update_packs` / `remove_pack` | manage the local library (install from registry names, `hf:org/repo`, `gh:owner/repo#tag`, URLs, folders or archives; `lazy` installs) |

The bundled **`meme-placement` skill** teaches agents timing, sparing use, audio ducking and
Remotion `<OffthreadVideo>` / `<Audio>` with `staticFile`.

## CLI

```bash
grep-meme-packs search "arre bhai" --kind sticker
grep-meme-packs search --kind sfx --length short          # browse
grep-meme-packs fetch pack:starter/jugaad-safal --dest public/memes
grep-meme-packs prep pack:starter/wow-pop-greenscreen --key auto --format webm --out public/memes/wow.webm
grep-meme-packs preview pack:starter/bruh-sticker --out bruh.jpg
grep-meme-packs install hf:some-org/desi-reactions --lazy
grep-meme-packs update && grep-meme-packs verify --repair
```

Pack authors: `build`, `validate`, `archive`, `publish --hf org/repo --github owner/repo`,
`registry-entry`, and for maintainers `block`. See [PACK_FORMAT.md](PACK_FORMAT.md).

## The starter pack

[`starter/pack`](starter/pack) has 31 items: 8 clips, 3 GIFs, 6 stickers, 11 SFX and 3 templates, in
English and Hindi. All of it is **original synthetic media, CC0**: sounds synthesized from ffmpeg
expressions, visuals rendered from SVG text. It contains no third-party footage. Regenerate it with
`npm run starter` (needs ffmpeg + `rsvg-convert`). It's what the test suite runs against.

## Configuration

| env | default | |
| --- | --- | --- |
| `GREP_MEME_HOME` | `~/.grep-meme` | shared with `grep-meme` (models are reused) |
| `GREP_MEME_PACKS_DIR` | `$GREP_MEME_HOME/packs` | the library |
| `GREP_MEME_PACKS_REGISTRY` | canonical GitHub registry | comma-separated URLs/paths; the bundled copy is the offline fallback |
| `GREP_MEME_PACKS_MIRRORS` | | extra `<base>/<pack>/<version>/` mirrors |
| `GREP_MEME_PACKS_BLOCKLIST` | canonical blocklist | |
| `GREP_MEME_PACKS_MIN_RIGHTS` | `unverified` (show all) | e.g. `open-license` for commercial work |
| `GREP_MEME_PACKS_OFFLINE` | off | never touch the network |
| `GREP_MEME_SEMANTIC` / `GREP_MEME_WARM` | on | local embeddings (`Xenova/all-MiniLM-L6-v2`, q8) |
| `GREP_MEME_SAFE` | on | hide NSFW |
| `GREP_MEME_FFMPEG` | PATH | path to ffmpeg |
| `HF_TOKEN` | | private datasets and publishing |

## Development

```bash
npm install
npm test            # end-to-end tests: local HTTP mirror, tamper checks, blocklist, updates, MCP
npm run typecheck
npm run build       # tsup → dist/cli.js
node src/cli.ts …   # Node runs the TypeScript directly
npm run schemas     # regenerate JSON Schemas from the zod definitions
```

MIT licensed (code). Each pack carries its own license.
