export const KINDS = ['clip', 'gif', 'sticker', 'sfx', 'image'] as const;
export type Kind = (typeof KINDS)[number];

export const SOURCES = ['index', 'packs', 'youtube', 'klipy', 'giphy', 'tenor', 'freesound', 'myinstants', 'imgflip'] as const;
export type SourceName = (typeof SOURCES)[number];

/** A directly downloadable rendition of a meme. */
export interface MediaVariant {
  url: string;
  /** File format: mp4, webm, gif, webp, mp3, ogg, png, jpg … */
  format: string;
  width?: number;
  height?: number;
  size?: number;
  /** hd > md > sm > xs > preview */
  quality?: string;
  transparent?: boolean;
}

/**
 * How to obtain media that isn't a direct file URL (YouTube etc). Resolved locally with yt-dlp.
 * Either a pinned `url` or a `search` query (or both: url first, search as link-rot fallback).
 */
export interface SourceRecipe {
  url?: string;
  search?: string;
  /** Reject candidates longer than this (seconds). */
  maxDuration?: number;
  /** Trim window inside the source video (seconds). */
  start?: number;
  end?: number;
  greenScreen?: boolean;
}

/** How cleared a pack item is, least to most. Same order as grep-meme-packs. */
export const RIGHTS: readonly string[] = ['unverified', 'creator-contributed', 'open-license', 'original', 'public-domain'];

export interface MemeResult {
  /** Globally unique id: `<source>:<...>` e.g. `index:cid-kuch-toh-gadbad-hai`, `klipy:gif:hello-hi-662`. */
  id: string;
  source: SourceName;
  kind: Kind;
  title: string;
  quote?: string;
  description?: string;
  tags: string[];
  emotions?: string[];
  language?: string;
  region?: string;
  duration?: number;
  width?: number;
  height?: number;
  hasAudio?: boolean;
  transparent?: boolean;
  greenScreen?: boolean;
  previewUrl?: string;
  pageUrl?: string;
  media: MediaVariant[];
  recipe?: SourceRecipe;
  attribution?: string;
  license?: string;
  /** How cleared a pack item is: unverified, creator-contributed, open-license, original or public-domain. */
  rights?: string;
  nsfw?: boolean;
  score?: number;
  /** Index hits only: 'high' = clearly matches the query; 'low' = best guess. */
  confidence?: 'high' | 'low';
}

export interface SearchQuery {
  query: string;
  kinds?: Kind[];
  language?: string;
  region?: string;
  limit: number;
  safe: boolean;
}

export interface Provider {
  name: SourceName;
  kinds: readonly Kind[];
  /** Short human description shown by list_sources / doctor. */
  about: string;
  available(): { ok: boolean; reason?: string };
  search(q: SearchQuery): Promise<MemeResult[]>;
  trending?(q: Omit<SearchQuery, 'query'>): Promise<MemeResult[]>;
}
