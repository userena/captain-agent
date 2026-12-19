// Run with node artwork/active-pet.mjs. The current Dot portrait stays private.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import sharp from 'sharp';

const local = file => new URL('../.local/' + file, import.meta.url);
const hash = data => createHash('sha256').update(data).digest('hex');
const hd=process.argv.includes('--hd');
const base=hd?'avatar-hd':'avatar';
const original = await readFile(local(hd?'pangpang-hd-original.png':'pangpang-original.png'));

async function decode(data) {
  const image = sharp(data, { ignoreIcc: true });
  const m = await image.metadata();
  if (m.depth !== 'uchar' || m.space !== 'srgb' || (m.pages ?? 1) !== 1) {
    throw new Error('Expected a single 8-bit RGB or RGBA sheet');
  }
  const rgba = await image.ensureAlpha().raw().toBuffer();
  const alpha = Buffer.alloc(m.width * m.height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[4 * i + 3];
  const info = {
    format: m.format, bytes: data.length, sha256: hash(data),
    width: m.width, height: m.height, orientation: m.orientation ?? null,
    space: m.space, iccSha256: m.icc ? hash(m.icc) : null, hasAlpha: m.hasAlpha,
    rgbaSha256: hash(rgba), alphaSha256: hash(alpha),
  };
  return { info, rgba, alpha };
}

const source = await decode(original);
if (source.info.format !== 'png') throw new Error('Expected a PNG original');
function matches({ info, rgba, alpha }) {
  return ['width', 'height', 'space', 'iccSha256', 'orientation', 'hasAlpha']
    .every(key => info[key] === source.info[key])
    && rgba.equals(source.rgba) && alpha.equals(source.alpha);
}

let best = { data: original, info: source.info };
const candidates = [];
for (const [format, options] of [
  ['png', { compressionLevel: 9, adaptiveFiltering: true, palette: false }],
  ['png', { compressionLevel: 9, adaptiveFiltering: false, palette: false }],
  // Preserve RGB even beneath fully transparent pixels.
  ['webp', { lossless: true, exact: true, effort: 6, quality: 100 }],
  ['webp', { lossless: true, exact: true, effort: 6, quality: 80 }],
]) {
  const encoder = sharp(original).keepIccProfile();
  if (source.info.orientation !== null) encoder.keepExif();
  const data = await encoder[format](options).toBuffer();
  const decoded = await decode(data);
  const verifiedLossless = matches(decoded);
  candidates.push({ options, ...decoded.info, verifiedLossless });
  if (verifiedLossless && data.length < best.data.length) best = { data, info: decoded.info };
}

const file = base+'.' + best.info.format;
await writeFile(local(file), best.data);
const saved = await readFile(local(file));
if (!best.data.equals(saved) || !matches(await decode(saved))) throw new Error('Delivery mismatch');
const report = {
  sharp: sharp.versions.sharp, original: source.info, candidates,
  delivery: { file, ...best.info, verifiedLossless: true, bytesSaved: original.length - saved.length },
};
await writeFile(local(base+'-verification.json'), JSON.stringify(report, null, 2) + '\n');
console.log(report.delivery);
