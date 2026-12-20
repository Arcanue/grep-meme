# grep-meme

**Open-source meme tooling for AI video editing.** Give Claude Code, Codex, Cursor or any MCP client a meme library: reaction clips with audio, GIFs, transparent stickers, meme sounds and templates, including Indian, regional and anime memes. It runs locally with no account, no watermarks and no caps.

This repo is a Claude Code plugin marketplace with two plugins:

| Plugin | Folder | Approach |
|---|---|---|
| **grep-meme** | [`hybrid/`](hybrid) | A community **index of meme recipes** (no media in the repo) plus free APIs (KLIPY, YouTube, Myinstants, Freesound, Imgflip). Fetched and trimmed locally with yt-dlp and ffmpeg, with offline semantic search and edit-ready prep (green-screen keying, 9:16, loudness). |
| **grep-meme-packs** | [`packs/`](packs) | Self-hosted, versioned **media packs** you install and search offline: clips with audio, GIFs, transparent stickers, SFX and templates, with sha256 checks and a takedown blocklist. See [packs/README.md](packs/README.md). |

## Quick start (Claude Code)

```
/plugin marketplace add cyvenus/grep-meme
/plugin install grep-meme@grep-meme
```

Then ask: *"add a couple of well-timed memes to this Remotion video"*, or *"find me an Indian reaction clip for 'something is fishy'"*.

Setup for other agents (Codex, Cursor, Gemini CLI, VS Code), all tools, the CLI and configuration: see **[hybrid/README.md](hybrid/README.md)**.

## Contributing

Adding a meme takes one YAML file. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Code: MIT. Index metadata: CC0. No media is stored in this repository; see [Content & legal](hybrid/README.md#content--legal).
