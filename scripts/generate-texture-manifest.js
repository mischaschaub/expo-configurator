/**
 * Erzeugt public/textures/manifest.json automatisch aus allen Bildern unter public/textures.
 * Ohne Liste kennt eine statisch gehostete App nicht, welche Dateien es gibt — der Browser kann
 * keinen Ordner einlesen. Dieses Skript ersetzt manuelles Pflegen der Kacheln.
 *
 * Layout: Pro direktem Unterordner von public/textures/ eine Kategorie (Name = Ordnername).
 * Dateien direkt unter public/textures/ landen in der Kategorie "Stamm".
 *
 * npm run build ruft das via prebuild auf. Nach dem Kopieren großer Ordner: npm run build
 * (oder einmalig: npm run textures:manifest).
 */

const fs = require('fs');
const path = require('path');

const TEXTURES_ROOT = path.join(__dirname, '..', 'public', 'textures');
const MANIFEST_OUT = path.join(TEXTURES_ROOT, 'manifest.json');

/** Relativ zu public/textures — diese werden nicht als Material-Kacheln aufgeführt */
const IGNORE_NAME = new Set(['manifest.json', 'voxel-build-menu.png']);

function isIgnoredTextureFile(relPosix) {
  const base = relPosix.split('/').pop() || '';
  if (IGNORE_NAME.has(base.toLowerCase())) return true;
  if (/^assembly-thumb-/i.test(base)) return true;
  return false;
}

const IMG_EXT = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
  '.tif',
  '.tiff',
  '.svg',
  '.heic',
  '.heif',
]);

function posix(p) {
  return p.split(path.sep).join('/');
}

function safeId(relPosix, ext) {
  const base = relPosix.replace(/\.[^.]+$/, '').replace(/\//g, '__');
  const raw = `tex_${base}${ext}`;
  return raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 220);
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
    if (ent.name === '.DS_Store' || IGNORE_NAME.has(ent.name.toLowerCase())) continue;
    if (ent.isDirectory()) {
      walkFiles(abs, acc, rel);
      continue;
    }
    const ext = path.extname(ent.name).toLowerCase();
    if (!IMG_EXT.has(ext)) continue;
    acc.push(posix(rel));
  }
}

function main() {
  if (!fs.existsSync(TEXTURES_ROOT)) {
    console.warn('[textures:manifest] public/textures fehlt — überspringe.');
    process.exit(0);
  }

  const files = [];
  walkFiles(TEXTURES_ROOT, files);
  const relative = files
    .filter((f) => !isIgnoredTextureFile(f))
    .sort((a, b) => a.localeCompare(b, 'de'));

  const byCategory = new Map();

  for (const relPath of relative) {
    const parts = relPath.split('/');
    let catSlug;
    let catLabel;
    if (parts.length === 1) {
      catSlug = 'stamm';
      catLabel = 'Stamm';
    } else {
      catSlug = parts[0].replace(/[^\w.-]+/g, '_').slice(0, 80) || 'ordner';
      catLabel = parts[0];
    }
    if (!byCategory.has(catSlug)) {
      byCategory.set(catSlug, { id: catSlug, name: catLabel, items: [] });
    }
    const id = safeId(relPath, path.posix.extname(relPath));
    byCategory.get(catSlug).items.push({
      id,
      name: '',
      path: relPath,
    });
  }

  const categories = Array.from(byCategory.values()).sort((a, b) =>
    String(a.name).localeCompare(String(b.name), 'de'),
  );

  const payload = {
    categories,
    _generated: true,
    _note:
      'Auto-generiert von scripts/generate-texture-manifest.js — nicht von Hand pflegen wenn ihr prebuild nutzt.',
  };

  fs.writeFileSync(MANIFEST_OUT, JSON.stringify(payload, null, 2), 'utf8');
  const n = relative.length;
  console.log(`[textures:manifest] ${n} Bild(er) → ${posix(path.relative(path.join(__dirname, '..'), MANIFEST_OUT))}`);
}

main();
