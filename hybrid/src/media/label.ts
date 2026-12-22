import { join } from 'node:path';
import type { Sharp } from 'sharp';
import { PKG_ROOT } from '../config.ts';

const FONT_FILE = join(PKG_ROOT, 'assets', 'fonts', 'ArchivoBlack-Regular.ttf');
/** Heavy faces that come with Mac and Windows, then the bundled one for machines without fonts. */
const FONTS = 'Arial Black,Archivo Black,Noto Sans,Sans Heavy';

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Text for a meme: white with a black outline, readable on anything. As large as fits the box, in any script.
 */
export async function labelImage(text: string, box: { width: number; height: number }): Promise<{ png: Buffer; width: number; height: number }> {
  const sharp = (await import('sharp')).default as unknown as (input?: Buffer | object, o?: object) => Sharp;
  // The outline needs room on every side.
  const line = Math.max(2, Math.round(Math.min(box.height * 0.055, box.width * 0.02)));
  const inner = { width: Math.max(8, Math.round(box.width - 2 * line)), height: Math.max(8, Math.round(box.height - 2 * line)) };
  const face = await sharp({ text: { text: `<span foreground="white">${escape(text.trim())}</span>`, font: FONTS, fontfile: FONT_FILE, ...inner, rgba: true, align: 'centre' } })
    .extend({ top: line, bottom: line, left: line, right: line, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = face.info;
  // The outline is the same text in black, stamped around in a circle.
  const solid = await sharp(face.data).extractChannel('alpha').raw().toBuffer();
  const black = await sharp({ create: { width, height, channels: 3, background: '#000' } }).joinChannel(solid, { raw: { width, height, channels: 1 } }).raw().toBuffer();
  const ring = Array.from({ length: 24 }, (_, i) => ({ x: Math.round(line * Math.cos((i * Math.PI) / 12)), y: Math.round(line * Math.sin((i * Math.PI) / 12)) }));
  const canvas = { width: width + 2 * line, height: height + 2 * line };
  const stamped = await sharp({ create: { ...canvas, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([...ring.map(({ x, y }) => ({ input: black, raw: { width, height, channels: 4 as const }, left: line + x, top: line + y })), { input: face.data, left: line, top: line }])
    .png()
    .toBuffer();
  const png = await sharp(stamped).extract({ left: line, top: line, width, height }).png().toBuffer();
  return { png, width, height };
}
