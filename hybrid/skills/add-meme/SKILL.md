---
name: add-meme
description: Add a meme to the grep-meme community index, for personal use or as a pull request to the open-source repo. Use when the user wants to save, add, request or contribute a meme, reaction clip or meme sound that grep-meme couldn't find, to share the videos they confirmed while editing, or to curate memes in bulk (e.g. "add these 10 Brazilian memes").
argument-hint: "[meme name, quote or link]"
---

# Add a meme to the grep-meme index

The index stores **recipes, not media**: a title, the quote, a description of when to use it, tags and moods, plus how to get it. "How to get it" is a YouTube search query, a pinned URL, or both, with optional start/end seconds. grep-meme fetches it locally with yt-dlp.

## Steps

1. **Identify the meme.** Get the exact quote (in the original language; the way people type it is fine, e.g. romanised Hindi), where it's from (film, show or viral, plus year if known), and what moment it's used for. Ask the user if it's unclear. Don't guess the origin; leave `origin.name` out if you're unsure.
2. **Find a good source:**
   - `search_memes {query, sources: ["youtube"]}` for "<quote> meme template". Short uploads (under 20 s) titled "template", "green screen" or "no copyright" are ideal.
   - `fetch_meme` the best candidate, then `preview_meme {path}` on the downloaded file to confirm it's the right moment. Previewing a YouTube result by `id` only shows its thumbnail.
   - If the clip sits inside a longer video, note the `start`/`end` seconds.
3. **Write a self-healing source.** Always include `search` (a query that reliably finds a short upload). Add `url` plus `start`/`end` only when you've confirmed a specific upload. If that URL dies, search takes over. For a still picture (`kind: "image"`), `url` is the direct link of a blank template (`.png`, `.jpg`, `.webp`) and `search` isn't needed.
4. **Save it** with `add_meme_to_index`:
   - `title`: the meme's common name. `quote`: the exact line.
   - `description`: what happens, then **"Use when/for …"**. This drives semantic search, so describe the *situations* an editor would use it in.
   - `tags`: show/film, characters, actor, language words. `emotions`: 1–4 moods (shocked, suspicious, sad…).
   - `language` (`en`, `es`, `hi`, `ta`…), `region` (`GLOBAL`, or the country whose audience knows it: `BR`, `IN`, `US`…), `origin {type, name?, year?}`.
   - `green_screen: true` if the source is a green-screen template.
   - `verify: true` to see which video the source resolves to. `ok: true` only means something was found, so read `detail`: if the title it picked isn't this meme, or it says WEAK MATCH, fix `search` in the saved YAML and re-check with `npx grep-meme check-links <index dir> --only <id>`.

   With no `repo_dir`, it goes to the user's personal index (`~/.grep-meme/index`) and is searchable immediately.
5. **Contribute upstream (optional):** pass `repo_dir` pointing at a clone of the grep-meme repo. Then run `npx grep-meme validate <repo_dir>/hybrid/index` (without a folder it checks the bundled index, not your clone) and open a PR, using the commands the tool prints. The PR check validates the schema and duplicates automatically.

## Share the videos you confirmed

Every index meme confirmed with `pick_memes` has a known-good video and trim. Pinning them in the index means nobody else gets the wrong one:

```bash
npx grep-meme pins                   # what you have confirmed
npx grep-meme pins --repo <clone>    # write url, start and end into the entries
```

The `search` stays in the entry as the fallback. Read `git diff`, validate, and open a pull request only if the user wants one.

## Quality bar

- One meme = one entry. No compilations, full episodes or 10-minute videos (set `max_duration` to 15–40 s for clips and 5–15 s for SFX; left out, the limits are 90 s and 30 s).
- No hate, slurs, sexual content or harassment of private individuals. Mark anything borderline `nsfw: true`.
- Don't add memes that exist only to mock a real private person.
- Keep descriptions factual and useful. Don't paste copyrighted lyrics or scripts beyond the meme quote itself.

## Example

```yaml
id: cid-kuch-toh-gadbad-hai
title: Kuch toh gadbad hai, Daya
kind: clip
quote: Daya, kuch toh gadbad hai
description: ACP Pradyuman narrows his eyes and senses something is off. Use when something looks suspicious, numbers don't add up or a plan smells fishy.
tags: [cid, acp pradyuman, daya, detective, investigation]
emotions: [suspicious, thinking]
language: hi
region: IN
origin: { type: tv, name: CID, year: 1998 }
source:
  search: kuch toh gadbad hai daya meme template
  max_duration: 30
```
