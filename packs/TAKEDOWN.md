# Takedown policy

grep-meme-packs is an open format and a client. Packs are made and hosted by many different
people. The project prefers packs that are original, creator-contributed or openly licensed
(CC0 / CC-BY), but community packs can contain material whose rights nobody has checked. Every
pack and item says so in its `rights` field, and the default is `unverified`.

If you own the rights to something in a pack listed in our registry and want it removed, we will
remove it. You don't need a lawyer or a formal notice.

## How to request removal

Open an issue at <https://github.com/arcanue/grep-meme/issues/new> titled `Takedown: <pack>/<item>`
or, if you'd rather not post publicly, email the maintainers at the address listed in the
repository's security/contact settings. Include:

1. The item id(s), e.g. `pack:desi-reactions/some-clip`. `get_clip` or `grep-meme-packs get <id>`
   shows them, and the dataset page lists every file.
2. Your connection to the work, e.g. "I'm the creator" or "I represent the studio".
3. Optional: a link to the original.

For formal DMCA notices, also include the standard statement of good-faith belief and accuracy,
plus your contact details and signature.

## What happens

Within **72 hours** of a credible request, maintainers:

1. **Add a blocklist entry** to [`registry/blocklist.json`](registry/blocklist.json) with
   `grep-meme-packs block <pack>/<item> --reason "…" --ref <issue-url>`. Entries can match a whole
   pack, a single item, or a file's **sha256**, so re-uploads of the same file under another name
   or in another pack are blocked too.
2. **Ask the pack host to delete it**: the Hugging Face dataset owner, or the GitHub release
   owner if that's us.
3. **Publish a new pack version** without the item when we control the pack.

Clients refresh the blocklist (every few hours, and on `update_packs` / `grep-meme-packs update`).
Blocked items then:

- disappear from search, trending and similar results,
- can't be fetched, previewed or prepared,
- are **deleted from local libraries** on the next refresh, verify or update,
- are skipped by future installs from any mirror.

## Counter-notices

If you believe an item was removed by mistake (for example, it's your own original work), open an
issue with the details. We restore items when the requester withdraws or the claim is clearly
mistaken.

## For pack authors

- Declare `license` and `rights` honestly. Use `unverified` unless you know better.
- Prefer original, creator-contributed, CC0 and CC-BY media, and credit CC-BY sources in `attribution`.
- Keep packs mirrorable: per-file hosting with sha256 hashes. One host going away
  doesn't remove a pack from users who have other mirrors configured. Takedowns still apply
  everywhere, because the blocklist matches hashes, not hosts.
- Don't include pornography, content that sexualises minors, doxxing, or targeted harassment.
  These are removed immediately and the pack is delisted.
