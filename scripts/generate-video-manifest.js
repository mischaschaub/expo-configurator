/**
 * Erzeugt public/video/manifest.json aus allen Videodateien unter public/video/.
 * Analog zu textures/manifest.json — beim Build automatisch via prebuild.
 *
 * Unterstützte Endungen: .mp4, .webm, .mov, .m4v, .ogv
 *
 * Platzierung: npm run build (prebuild) oder: npm run videos:manifest
 */

const fs = require('fs');
const path = require('path');

const VIDEO_ROOT = path.join(__dirname, '..', 'public', 'video');
const MANIFEST_OUT = path.join(VIDEO_ROOT, 'manifest.json');

const IGNORE_NAME = new Set(['manifest.json', '.ds_store']);

const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogv']);

function posix(p) {
  return p.split(path.sep).join('/');
}

function safeCatalogId(relPosix) {
  const slug = posix(relPosix)
    .replace(/\.[^.]+$/, '')
    .replace(/\//g, '__')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 180);
  return slug ? `video__${slug}` : `video__${Math.random().toString(36).slice(2, 10)}`;
}

function humanName(relPosix) {
  const base = path.basename(relPosix);
  const noExt = base.replace(/\.[^.]+$/, '');
  return noExt.replace(/_/g, ' ').trim() || base;
}

function walkFiles(dir, acc, relBase = '') {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const abs = path.join(dir, ent.name);
    const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
    if (IGNORE_NAME.has(ent.name.toLowerCase())) continue;
    if (ent.isDirectory()) {
      walkFiles(abs, acc, rel);
      continue;
    }
    const ext = path.extname(ent.name).toLowerCase();
    if (!VIDEO_EXT.has(ext)) continue;
    acc.push(posix(rel));
  }
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function main() {
  ensureDir(VIDEO_ROOT);

  const files = [];
  walkFiles(VIDEO_ROOT, files);
  const sorted = [...new Set(files)]
    .filter((f) => !IGNORE_NAME.has((f.split('/').pop() || '').toLowerCase()))
    .sort((a, b) => a.localeCompare(b, 'de'));

  /** `src`: relativ zur Web-Root (public/), ohne leading slash — passt zu publicAsset/CenteredVideoMaterial */
  const videos = sorted.map((relPath) => {
    const posixRel = posix(relPath);
    return {
      id: safeCatalogId(posixRel),
      filename: posixRel.split('/').pop() || posixRel,
      name: humanName(posixRel),
      category: posixRel.includes('/') ? posixRel.split('/')[0] : 'Video',
      src: `video/${posixRel}`,
    };
  });

  const payload = {
    videos,
    _generated: true,
    _note:
      'Auto-generiert von scripts/generate-video-manifest.js — nicht von Hand pflegen wenn ihr prebuild nutzt.',
  };

  fs.writeFileSync(MANIFEST_OUT, JSON.stringify(payload, null, 2), 'utf8');
  const relOut = posix(path.relative(path.join(__dirname, '..'), MANIFEST_OUT));
  console.log(`[videos:manifest] ${videos.length} Video(s) → ${relOut}`);
}

main();
