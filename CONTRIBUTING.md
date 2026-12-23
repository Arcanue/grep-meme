# Contributing to grep-meme

## Add a meme

Most wanted: memes that everyone in your country or language knows and nobody else has added yet. The index has plenty of global and Indian ones; the rest of the world is wide open.

Each meme is one YAML file in `hybrid/index/<clips|sfx>/<id>.yaml`. The index stores **recipes**: how to find the meme (a YouTube search query and/or a pinned URL with start/end seconds). It never stores the media itself.

The easy ways:

- In Claude Code with the plugin installed: *"add the 'ye kya ho raha hai' meme to grep-meme, repo is at ~/code/grep-meme"*. The `add-meme` skill handles it.
- CLI:
  ```bash
  cd hybrid
  node src/cli.ts add --title "Ye kya ho raha hai" --kind clip --lang hi --region IN \
    --description "Confused reaction to chaos. Use when things spiral out of control." \
    --tags confused,chaos --emotions confused --search "ye kya ho raha hai meme template" --verify --repo ..
  ```

Then `node src/cli.ts validate` and open a PR.

### Pin the right video

An entry with only a search can fetch the wrong upload, so give clips and sounds an exact video with `url`, `start` and `end`. Watch the clip and listen to it first: a wrong pin is worse than none. If you confirmed clips while editing, share them: `node src/cli.ts pins --repo ..` writes the exact video and trim into the entries, and keeps the search as a fallback.

### What makes a good entry

- **`description`**: say what happens, then *"Use when/for …"* with the situations an editor would use it in. Semantic search reads this.
- **`source.search`**: a query that reliably finds a **short** upload (template, green screen, under 30 s). Always include it, even with a pinned `url`, so dead links heal themselves.
- **Pictures** (`kind: image`): `source.url` is the direct link of a clean template without captions, ending in `.png`, `.jpg` or `.webp`. No `search` needed. Open it first: titles on template sites are often wrong.
- `quote` in the original wording, the way people type it, plus `language`, `region`, `emotions` (1–4 moods), and `origin` (leave `name`/`year` out if unsure).
- `green_screen: true` for green-screen templates.

### Not accepted

Hate, slurs, sexual content, harassment or mocking of private individuals, and compilations or full episodes.

## Code

```bash
cd hybrid
npm install
npm run typecheck && npm test   # runs the search-quality eval too (downloads a ~34 MB model once)
node src/cli.ts doctor          # Node runs the TypeScript sources directly
```

- Node 22.18+. Imports use `.ts` extensions; only erasable TypeScript syntax is allowed (no enums or parameter properties).
- MCP stdout is the protocol channel. Log only to stderr (`log()` in `src/util.ts`).
- If you change search, keep `test/search-eval.test.ts` green, and add eval queries for new kinds of memes.
- Everything that decides how a meme is timed, mixed, sized or spaced is in `src/edit/rules.ts`. `src/edit/place.ts` turns a plan into frames and is pure, so test changes there. Every exporter reads its result and must not do timing of its own.
- `test/workflow.test.ts` runs the whole workflow offline on generated media.
- A new live source implements `Provider` (`src/types.ts`) and is registered in `src/engine.ts`.

## Takedowns

Rights holders: open an issue titled `takedown: <entry id>` (or email the maintainers). Entries are removed promptly. The project stores no media.
