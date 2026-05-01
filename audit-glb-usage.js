#!/usr/bin/env node
/* eslint-disable no-console */
const fs = require('fs');
const path = require('path');

const root = process.cwd();
const publicDir = path.join(root, 'public');
const searchDirs = ['src', 'public', 'wordpress-plugin'].map((dir) => path.join(root, dir));
const textExtensions = new Set([
  '.js', '.jsx', '.ts', '.tsx', '.json', '.md', '.txt', '.php', '.html', '.css', '.env',
]);

function walk(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'build') continue;
      walk(full, predicate, out);
      continue;
    }
    if (predicate(full)) out.push(full);
  }
  return out;
}

function readSafe(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    return '';
  }
}

const modelFiles = walk(
  publicDir,
  (file) => ['.glb', '.gltf'].includes(path.extname(file).toLowerCase())
);

const textFiles = [];
for (const dir of searchDirs) {
  walk(
    dir,
    (file) => textExtensions.has(path.extname(file).toLowerCase()),
    textFiles
  );
}

const textContents = textFiles.map((file) => ({
  file,
  content: readSafe(file),
}));

const report = modelFiles.map((modelPath) => {
  const relFromRoot = path.relative(root, modelPath).replace(/\\/g, '/');
  const relFromPublic = path.relative(publicDir, modelPath).replace(/\\/g, '/');
  const basename = path.basename(modelPath);
  const candidates = [
    relFromRoot,
    `/${relFromPublic}`,
    relFromPublic,
    basename,
  ];

  const matches = [];
  for (const entry of textContents) {
    const hit = candidates.some((needle) => needle && entry.content.includes(needle));
    if (hit) {
      matches.push(path.relative(root, entry.file).replace(/\\/g, '/'));
    }
  }

  return {
    file: relFromRoot,
    references: matches,
    used: matches.length > 0,
  };
});

const used = report.filter((item) => item.used);
const unused = report.filter((item) => !item.used);

const asJson = process.argv.includes('--json');
if (asJson) {
  console.log(JSON.stringify({ total: report.length, used: used.length, unused: unused.length, report }, null, 2));
  process.exit(0);
}

console.log('\nGLB/GLTF usage audit');
console.log(`Total models: ${report.length}`);
console.log(`Used: ${used.length}`);
console.log(`Unused candidates: ${unused.length}`);

if (unused.length > 0) {
  console.log('\nUnused candidates (safe-review list):');
  for (const item of unused) console.log(`- ${item.file}`);
}

if (used.length > 0) {
  console.log('\nUsed models (with first reference):');
  for (const item of used) {
    const firstRef = item.references[0] || 'unknown';
    console.log(`- ${item.file}  <-  ${firstRef}`);
  }
}

console.log('\nNote: This is a conservative text-reference scan.');
console.log('Before deleting files, also verify WordPress posts/meta still needed.');
