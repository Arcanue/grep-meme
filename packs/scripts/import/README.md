# Pack importers

Bulk builders that turn sources needing no sign-up into packs. Each importer downloads into
`~/.grep-meme/pack-src/<pack>/` (override with `GREP_MEME_PACK_SRC`), writes `pack.yaml` and
`items.yaml`, then builds and installs the pack into the local library. Re-running an importer
reuses files already downloaded, so a re-run fills any gaps left by failed downloads.

| script | pack(s) | items | source | license | publishable |
| --- | --- | --- | --- | --- | --- |
| `npm run import:sfx` | `meme-sfx-reactions`, `-crowd`, `-impacts`, `-cartoon`, `-alerts`, `-animals` | ~12k | [FSD50K](https://zenodo.org/records/4060432) on Hugging Face (Freesound clips) | CC0 or CC-BY per item; NC and Sampling+ skipped | yes, credit CC-BY items |
| `npm run import:emoji` | `noto-animated-emoji` | ~880 | Noto Animated Emoji (fonts.gstatic.com) | reportedly CC-BY-4.0 (rights `unverified`) | after confirming the license |
| `npm run import:phrases` | `desi-phrase-stickers` | ~690 | generated here | CC0 | yes |
| `npm run import:templates-local` | `meme-templates-local` | 100 | Imgflip's public template list | third-party | **no** |
| `npm run import:classics-local` | `desi-meme-classics-local` | ~110 | the hybrid index, fetched with yt-dlp | third-party | **no** |

Packs whose name ends in `-local`, or whose license is `LicenseRef-third-party-*`, are
**local-only**. `publish` and `registry-entry` refuse them.
