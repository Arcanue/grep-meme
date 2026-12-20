/**
 * Result types. These deliberately mirror `grep-meme` (hybrid) `MemeResult` so results from both
 * plugins interoperate (same field names; `source` is "pack", ids are `pack:<pack>/<item>`).
 */
export const KINDS = ['clip', 'gif', 'sticker', 'sfx', 'image'] as const;
export type Kind = (typeof KINDS)[number];

export interface MediaVariant {
  /** file:// URL of the local copy when installed, else the remote URL it will be fetched from. */
  url: string;
  format: string;
  width?: number;
  height?: number;
  size?: number;
  quality?: string;
  transparent?: boolean;
}

export interface MemeResult {
  /** `pack:<pack>/<item>` */
  id: string;
  source: 'pack';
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
  attribution?: string;
  license?: string;
  nsfw?: boolean;
  score?: number;
  // ---- pack-specific extras
  pack: string;
  packVersion: string;
  rights: string;
  /** True when every media file of the item is on disk (lazy installs fetch on demand). */
  downloaded: boolean;
}

export interface SearchFilters {
  kinds?: Kind[];
  language?: string;
  region?: string;
  packs?: string[];
  tags?: string[];
  /** under-5s | 5-15s | 15s+ (clipkaboom-compatible) */
  length?: 'short' | 'medium' | 'long';
  hasAudio?: boolean;
  transparent?: boolean;
  limit: number;
  safe: boolean;
}

export const LENGTHS: Record<NonNullable<SearchFilters['length']>, [number, number]> = {
  short: [0, 5],
  medium: [5, 15],
  long: [15, Infinity],
};

export function packItemId(pack: string, item: string): string {
  return `pack:${pack}/${item}`;
}

export function parsePackItemId(id: string): { pack: string; item: string } | undefined {
  const m = /^(?:pack:)?([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)$/.exec(id.trim());
  return m ? { pack: m[1]!, item: m[2]! } : undefined;
}
