import React, { useState, useMemo, Suspense, useEffect, useRef, useCallback } from 'react';
import { flushSync } from 'react-dom';
import { Canvas, useThree, useFrame } from '@react-three/fiber';
import { OrbitControls, ContactShadows, Billboard, Text, useGLTF, useTexture, useVideoTexture, PerspectiveCamera, OrthographicCamera, Environment, Grid, Line, TransformControls, Edges } from '@react-three/drei';
import * as THREE from 'three';
import { USDZExporter } from 'three/examples/jsm/exporters/USDZExporter';
import { Folder, Palette, Armchair, Package, UserRound, Lamp, Anchor, WandSparkles, Scissors, FileDown, Link2, Layers, X, Images, Camera, Download } from 'lucide-react';
import { jsPDF } from "jspdf";

import { detectIphoneStudio } from '../utils/detectIphoneStudio';
import Mannikin from '../components/props/Mannikin';
import StudioLight from '../components/props/StudioLight';
import PackagedPallet from '../components/props/PackagedPallet';
import PartLibrary from '../components/PartLibrary';
import FabetsMenuEntityEditor from '../components/FabetsMenuEntityEditor';
import { NavCubeGizmoHost } from '../components/NavCubeGizmo';
import FabetsAdminSweeper from '../components/FabetsAdminSweeper';
import LibraryPart from '../components/LibraryPart';
import { studioUi } from '../studio/studioUiClasses';
import { useFabetsTheme } from '../theme/FabetsThemeProvider';

const CAD_SCALE = 1; 
const VOXEL_SIZE = 0.075;     
const GRID = 0.075;
/** Halblänge der X/Z-Hilfslinien auf dem Bodenraster (in m, an Infinite-Grid Fade angelehnt) */
const GROUND_AXIS_HALF_EXTENT = 50;
/** Nominal 1″ Rohr (Außendurchmesser): 25,4 mm → Außenradius in Metern */
const PIPE_ONE_INCH_RADIUS_M = 0.0127;
/** Wanddicke fürs FEM-Hohlprofil (Stützrohr zwischen zwei Anschlusspunkten) */
const PIPE_WALL_THICKNESS_M = 0.002;
/** Voxel nahe der Rohrachse: Faktor auf die Biege-Kennzahl (Stütz-/Versteifungsidee, heuristisch). */
const PIPE_FEM_SUPPORT_BEND_FACTOR = 0.48;
const VOXEL_FACE_NORMALS = [
  [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
];
const posKey4 = (position) => position.map((n) => Number(Number(n).toFixed(4))).join(',');

const VIEW_CUBE_ISO = { yaw: -34, pitch: 22 };
const VIEW_CUBE_DRAG_THRESHOLD_PX = 8;

/** Raycaster folgt der aktiven R3F-Kamera (z. B. nach Perspektive/Orthogonaler Umschaltung). */
function ActiveCameraSync({ targetRef }) {
  useFrame((state) => {
    targetRef.current = state.camera;
  });
  return null;
}
const mirrorWorldPositionXZ = (position, mirrorX, mirrorZ) => {
  const [x, y, z] = position;
  return [mirrorX ? -x : x, y, mirrorZ ? -z : z];
};
const mirroredFaceIndexXZ = (faceIndex, mirrorX, mirrorZ) => {
  let [nx, ny, nz] = VOXEL_FACE_NORMALS[faceIndex] || [1, 0, 0];
  if (mirrorX) nx = -nx;
  if (mirrorZ) nz = -nz;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < 6; i++) {
    const [fx, fy, fz] = VOXEL_FACE_NORMALS[i];
    const d = Math.abs(fx - nx) + Math.abs(fy - ny) + Math.abs(fz - nz);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
};
/** YZ- und XZ-Spiegelebenen durch den Ursprung: alle Kombinationen (Dihedralgruppe). */
const expandSymmetricWorldPositions = (position, mirrorXActive, mirrorZActive) => {
  const transforms = [[false, false]];
  if (mirrorXActive) transforms.push([true, false]);
  if (mirrorZActive) transforms.push([false, true]);
  if (mirrorXActive && mirrorZActive) transforms.push([true, true]);
  const seen = new Set();
  const out = [];
  for (const [mx, mz] of transforms) {
    const p = mirrorWorldPositionXZ(position, mx, mz);
    const k = posKey4(p);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out;
};
const mirrorPaintTransformPairs = (mirrorXActive, mirrorZActive) => {
  const pairs = [];
  if (mirrorXActive) pairs.push([true, false]);
  if (mirrorZActive) pairs.push([false, true]);
  if (mirrorXActive && mirrorZActive) pairs.push([true, true]);
  return pairs;
};
/** Spiegelt die Orientierung am YZ- und/oder XZ-Ebenen-Spiegel (Diagonalmatrix ±1), passend zu mirrorWorldPositionXZ. */
const mirrorQuaternionXZ = (qArr, mirrorX, mirrorZ) => {
  if (!mirrorX && !mirrorZ) {
    return [qArr[0], qArr[1], qArr[2], qArr[3]].map((n) => Number(Number(n).toFixed(6)));
  }
  const sx = mirrorX ? -1 : 1;
  const sy = 1;
  const sz = mirrorZ ? -1 : 1;
  const q = new THREE.Quaternion(qArr[0], qArr[1], qArr[2], qArr[3]);
  const m = new THREE.Matrix4().makeRotationFromQuaternion(q);
  const e = m.elements;
  const out = new THREE.Matrix4();
  const o = out.elements;
  for (let col = 0; col < 3; col++) {
    const sj = col === 0 ? sx : col === 1 ? sy : sz;
    for (let row = 0; row < 3; row++) {
      const si = row === 0 ? sx : row === 1 ? sy : sz;
      o[row + col * 4] = si * e[row + col * 4] * sj;
    }
  }
  o[3] = 0; o[7] = 0; o[11] = 0; o[15] = 1;
  const nq = new THREE.Quaternion().setFromRotationMatrix(out);
  return [nq.x, nq.y, nq.z, nq.w].map((n) => Number(Number(n).toFixed(6)));
};

/** Quaternion der „Lead“-Seite eines gespiegelten Menü-Props (Ausgangslage eines Klons ist mirror(lead)). */
function menuPartMirrorPrimaryQuaternionFromMember(model) {
  const qArr = Array.isArray(model?.quaternion) ? model.quaternion : [0, 0, 0, 1];
  let q = new THREE.Quaternion(Number(qArr[0]), Number(qArr[1]), Number(qArr[2]), Number(qArr[3]));
  if (!Number.isFinite(q.w) || q.lengthSq() < 1e-10) q.identity();
  q.normalize();
  if (!model?.mirrorMenuPartGroupId || model.mirrorMenuPartLead) return q;
  const [nx, ny, nz, nw] = mirrorQuaternionXZ([q.x, q.y, q.z, q.w], !!model.mirrorMenuPartMx, !!model.mirrorMenuPartMz);
  const out = new THREE.Quaternion(nx, ny, nz, nw);
  if (!Number.isFinite(out.w) || out.lengthSq() < 1e-10) return q;
  out.normalize();
  return out;
}

function sceneModelApplyAxisStepQuaternion(q, direction, axis) {
  const ax =
    axis === 'x'
      ? new THREE.Vector3(1, 0, 0)
      : axis === 'z'
        ? new THREE.Vector3(0, 0, 1)
        : new THREE.Vector3(0, 1, 0);
  const delta = new THREE.Quaternion().setFromAxisAngle(ax, direction * (Math.PI / 2));
  const out = q.clone();
  out.normalize();
  out.premultiply(delta);
  return out.normalize();
}
const snapToGrid = (val) => Math.round(val / GRID) * GRID;
const MODULE_PRICES_BY_SCALE = { 1: 5, 2: 10, 4: 20 };
const CHROME_COLOR = '#cccccc';
const PAINT_CLEAR = '__paint_clear__';
const PAINT_COLORS = ['#808080', '#ffffff', CHROME_COLOR, '#111827', '#2563eb', '#22c55e', '#ef4444'];
const PAINT_SWATCHES = [...PAINT_COLORS.map((color) => ({ id: color, color, type: 'color' })), { id: PAINT_CLEAR, type: 'clear', label: 'Entfärben' }];
const PANEL_SIZE = 0.073;     
const PANEL_THICKNESS = 0.0025;

/**
 * CRA bakes `PUBLIC_URL` at build time. Auf WordPress/Embed kann der Deploy-Pfad abweichen —
 * sonst sind `/textures/`, `/video/` und Manifest-URLs falsch (404 → kein PNG/MP4-Mapping).
 *
 * Reihenfolge Override: `window.__FABETS_PUBLIC_ROOT__` (String) oder
 * `<meta name="fabets-public-root" content="…/expo-configurator">` dann Build-Env
 * `REACT_APP_FABETS_PUBLIC_ROOT`, dann Heuristik anhand geladener `script src`/`link href`
 * vor `/static/js/` bzw. `/static/css/` (CRA), Fallback `PUBLIC_URL`.
 */
function readFabetsPublicRootFromMeta() {
  if (typeof document === 'undefined') return '';
  const m = document.querySelector('meta[name="fabets-public-root"]');
  return (m?.getAttribute('content') || '').trim().replace(/\/+$/, '');
}

/** CRA `PUBLIC_URL` oder Meta ohne führenden Slash → Browser löst relativ → `…/screen.mp4` statt Unterordner-Asset-Pfad. */
function sanitizeFabetsPublicRoot(root) {
  const s = String(root || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return s.startsWith('/') ? s : `/${s}`;
}

function getRuntimePublicRoot() {
  const fallbackPublicUrl = sanitizeFabetsPublicRoot(String(process.env.PUBLIC_URL || ''));
  const envRoot = sanitizeFabetsPublicRoot(String(process.env.REACT_APP_FABETS_PUBLIC_ROOT || '').trim());
  if (typeof window === 'undefined') return envRoot || fallbackPublicUrl;

  try {
    const fromGlobal = sanitizeFabetsPublicRoot(
      typeof window.__FABETS_PUBLIC_ROOT__ === 'string' ? String(window.__FABETS_PUBLIC_ROOT__).trim() : '',
    );
    if (fromGlobal) return fromGlobal;
    const fromMeta = sanitizeFabetsPublicRoot(readFabetsPublicRootFromMeta());
    if (fromMeta) return fromMeta;
    if (envRoot) return envRoot;

    const markers = ['/static/js/', '/static/css/'];

    const toAbsHref = (raw) => {
      if (!raw || String(raw).startsWith('data:')) return '';
      try {
        return /^https?:\/\//i.test(raw) ? raw : new URL(raw, window.location.href).href;
      } catch (_) {
        return '';
      }
    };

    const baseFromMarkedUrl = (abs) => {
      if (!abs) return '';
      for (const marker of markers) {
        const ix = abs.indexOf(marker);
        if (ix !== -1) {
          const base = sanitizeFabetsPublicRoot(abs.slice(0, ix));
          if (base) return base;
        }
      }
      return '';
    };

    const scripts = document.getElementsByTagName('script');
    for (let i = scripts.length - 1; i >= 0; i--) {
      const base = baseFromMarkedUrl(toAbsHref(scripts[i].getAttribute('src')));
      if (base) return base;
    }
    const links = document.getElementsByTagName('link');
    for (let i = links.length - 1; i >= 0; i--) {
      const base = baseFromMarkedUrl(toAbsHref(links[i].getAttribute('href')));
      if (base) return base;
    }

    for (let i = scripts.length - 1; i >= 0; i--) {
      const abs = toAbsHref(scripts[i].getAttribute('src'));
      if (!abs || !/\/main\.[a-z0-9]+\.js(\?|$)/i.test(abs)) continue;
      const parent = sanitizeFabetsPublicRoot(abs.replace(/\/[^/]+$/, ''));
      if (parent) return parent;
    }
  } catch (_) {
    /* ignore */
  }
  return fallbackPublicUrl;
}

/** Gleiche Origin wie diese Seite — WordPress gibt die Basis per Plugin-<meta name="fabets-wp-rest-base"> aus. */
function readFabetsWpRestBaseFromMeta() {
  if (typeof document === 'undefined') return '';
  const m = document.querySelector('meta[name="fabets-wp-rest-base"]');
  return (m?.getAttribute('content') || '').trim();
}

/**
 * WordPress-Standard: `<link rel="https://api.w.org/" href="…/wp-json/">` (oft zuverlässiger als Nur-Origin wenn WP im Unterordner liegt).
 */
function readFabetsWpDiscoveryRestBaseFromDom() {
  if (typeof document === 'undefined') return '';
  const selectors = ['link[rel="https://api.w.org/"]', 'link[rel="https://api.w.org"]'];
  for (let i = 0; i < selectors.length; i++) {
    const link = document.querySelector(selectors[i]);
    const href = (link?.getAttribute('href') || '').trim().replace(/\/+$/, '');
    if (href) return href;
  }
  return '';
}

const fabetsWpConsoleWarnOnceMarks = {};

/** Einmal-Hinweise (bei React 18 StrictMode kein Spam aus doppelten Effektläufen mit gleicher Logik möglichst vermeiden). */
function fabetsWpWarnOnce(key, ...args) {
  if (fabetsWpConsoleWarnOnceMarks[key]) return;
  fabetsWpConsoleWarnOnceMarks[key] = true;
  console.warn('[Fabets WP]', ...args);
}

/** Für Texturen/Video: gleiche Origin wie die eingebettete App (kein CORS-Zwang). */
function isFabetsAssetSamePageOrigin(textureUrlHref) {
  if (typeof window === 'undefined' || !textureUrlHref) return false;
  try {
    return new URL(textureUrlHref, window.location.href).origin === window.location.origin;
  } catch (_) {
    return false;
  }
}

/** three TextureLoader: `anonymous` erzwingt CORS-Antworten — viele WP-Hosts senden keine → lieber nur bei Fremdorigin. */
function textureLoaderCrossOriginForUrl(texUrlHref) {
  return isFabetsAssetSamePageOrigin(texUrlHref) ? undefined : 'anonymous';
}

/** Basis + relativer Pfad ohne doppelte „//“ (außer nach https://). */
function joinFabetsPublicBaseAndRelative(root, relativePath) {
  const r = String(root || '').trim().replace(/\/+$/, '');
  const p = String(relativePath || '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!p) return r || '';
  if (!r) return `/${p}`;
  return `${r}/${p}`;
}

/**
 * Kommas, Leerzeichen, nicht-ASCII in `public/`-Pfaden: unbearbeitet liefern manche Hosts 404.
 * Pro URL-Segment encodieren (vermeidet Doppel-Encoding mittels decodeURIComponent).
 */
function encodeFabetsPublicPathSegments(relativeSlashPath) {
  const raw = String(relativeSlashPath || '').replace(/^\/+/, '');
  if (!raw) return '';
  return raw
    .split('/')
    .filter((seg) => seg.length > 0)
    .map((seg) => {
      try {
        return encodeURIComponent(decodeURIComponent(seg));
      } catch (_) {
        return encodeURIComponent(seg);
      }
    })
    .join('/');
}

/** Statische Assets unter `public/` (ohne führenden Slash im Argument). */
function publicAsset(relativePath) {
  const p = encodeFabetsPublicPathSegments(String(relativePath || '').replace(/^\/+/, ''));
  const root = getRuntimePublicRoot();
  if (!p) return root || '';
  return joinFabetsPublicBaseAndRelative(root, p);
}

/** Videodateien liegen unter `public/video/`; Katalog-Altwerte wie `/screen.mp4` ohne Ordnerprefix. */
function resolveFabetsVideoSrc(path) {
  const value = String(path || '').trim();
  if (!value) return '';
  if (/^(blob:|data:|https?:\/\/)/i.test(value)) return value;
  const rel = value.replace(/^\/+/, '');
  if (!rel.includes('/')) return publicAsset(`video/${rel}`);
  return publicAsset(rel);
}

/** `REACT_APP_WP_URL` ohne `/wp-json` → korrekte REST-Basis wie `origin` + optional Subdir + `/wp-json`. */
function normalizeFabetsWpRestBase(raw) {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withProto);
    const marker = '/wp-json';
    const p = u.pathname || '';
    const ix = p.indexOf(marker);
    if (ix >= 0) {
      const basePath = p.slice(0, ix + marker.length).replace(/\/{2,}/g, '/');
      return `${u.origin}${basePath}`.replace(/\/+$/, '');
    }
    const pathPrefix = p.replace(/\/+$/, '');
    const joined = `${pathPrefix}/wp-json`.replace(/\/{2,}/g, '/');
    return `${u.origin}${joined}`.replace(/\/+$/, '');
  } catch (_) {
    return trimmed;
  }
}

/**
 * CRA + setupProxy (`/wp-json-proxy`): gibt es nur bei `npm start`, nicht beim gehosteten `build/`.
 * In Production darf diese Build-Variable die echte Basis (meta / Discovery / Absolute URL) nicht überschreiben.
 */
function isWpJsonProxyDevStubOnly(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return s === '/wp-json-proxy' || s.startsWith('/wp-json-proxy/');
}

const resolveTextureSrc = (path) => {
  const value = String(path || '').trim();
  if (!value) return '';
  if (/^(blob:|data:|https?:\/\/)/i.test(value)) return value;
  const base = value.includes('/') ? value.slice(value.lastIndexOf('/') + 1) : value;
  const mapped = LEGACY_TEXTURE_FILE_ALIASES[value] || LEGACY_TEXTURE_FILE_ALIASES[base] || value;
  return publicAsset(`textures/${mapped}`);
};

/** Menükachel „Basis-Träger (Voxel)“ – statisches Bild unter public/textures/ */
const VOXEL_BUILD_MENU_THUMB = 'voxel-build-menu.png';

/** Kurzinfos für Szene-Overlay (nur bei Klick auf „i“ an den Props-Kacheln). */
const PROPS_SCENE_INFO = {
  voxelBuild: {
    title: '75mm Voxel-Rahmen',
    body: 'Neue Zellen im 75mm-Raster: Auf eine Voxelfläche klicken, dann ziehen, um einen Zug entlang der Flächennormale zu ziehen. Mit aktiven Spiegelebenen (unten im Props-Tab) werden neue Zellen symmetrisch gespiegelt. Innenliegende Geometrie: 3D-Bauteile oder eigenes GLB per Voxel-Snap platzieren.',
  },
  pipeRun: {
    title: 'Rohr 1″ (Bibliothek)',
    body: 'Zwei bereits platzierte Teile aus „3D-Bauteile“ oder „Lokale Props“ nacheinander antippen (orange Hervorhebung), dann „Verbinden“. Nicht für rein platzierte Symbol-Props ohne Bibliotheks-Herkunft gedacht.',
  },
  mannikin: {
    title: '1,80m Mannikin',
    body: 'Referenzfigur in Lebensgröße. Auf den Boden in der Szene klicken zum Setzen; mit Spiegelebenen entstehen ggf. symmetrische Kopien.',
  },
  tripod: {
    title: 'Studio Spot',
    body: 'Zusätzliche Lichtquelle. Auf den Boden klicken zum Platzieren; Lage in der Szene nachträglich anpassen oder das Prop löschen.',
  },
  weight: {
    title: 'Prüfgewicht (Statik)',
    body: 'Testmasse für die statische Ansicht. Schaltet den Statik-Modus ein; das Gewicht am gesetzten Prüfgewicht per Schieberegler anpassbar.',
  },
  pallet: {
    title: 'Euro-Palette',
    body: 'Packaging-Referenz zur Logistik-Ansicht; nutzt Schätzungen zu Gewicht und Volumen aus der aktuellen Szene. Auf den Boden klicken zum Platzieren.',
  },
  aiBrace: {
    title: 'KI-Verstärkung',
    body: 'Experimentell: schlägt Diagonal-Streben vor. Ergebnis fachlich prüfen – kein Ersatz für Statik oder Normen.',
  },
  aiOpt: {
    title: 'KI-Materialoptimierung',
    body: 'Entfernt heuristisch redundante Voxel. Bitte Ergebnis prüfen; nicht ohne ingenieurtechnische Bewertung einsetzen.',
  },
};

/** Menükachel „Voxel-Rahmen“: Titel, Infotext, Vorschaubild (Pfad wie bei /textures/ oder https…). */
const DEFAULT_VOXEL_BUILD_MENU = {
  title: PROPS_SCENE_INFO.voxelBuild.title,
  body: PROPS_SCENE_INFO.voxelBuild.body,
  thumb: VOXEL_BUILD_MENU_THUMB,
};
const VOXEL_BUILD_MENU_STORAGE_KEY = 'fabets_voxel_build_menu_v1';
/** Admin: linker Bereich mit Überschriften & Erläuterungstexten (Einsteiger) vs. kompakt. */
const LEFT_PANEL_SHOW_TUTORIAL_STORAGE_KEY = 'fabets_left_panel_show_tutorial_v1';

function LeftPanelBeginnerChrome({ show, children }) {
  return show ? children : null;
}

function PropInfoBadge({ onOpen, compact = false }) {
  const dim = compact ? 'h-4 w-4 min-h-[1rem] min-w-[1rem] text-[8px]' : 'h-5 w-5 min-h-[1.25rem] min-w-[1.25rem] text-[10px]';
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpen?.();
      }}
      className={`absolute top-1 right-1 z-10 flex ${dim} items-center justify-center rounded-full border border-slate-500/85 bg-white font-serif font-bold leading-none text-slate-800 shadow-sm hover:border-sky-500 hover:bg-sky-50 hover:text-sky-900`}
      title="Info"
      aria-label="Information in der Szene anzeigen"
    >
      i
    </button>
  );
}

const formatPropInfoText = (meta = {}) => {
  const description = String(meta.description || '').trim();
  const source = String(meta.source || '').trim();
  const price = String(meta.price || '').trim();
  const currency = String(meta.currency || '').trim() || 'CHF';
  const link = String(meta.link || '').trim();
  const lines = [];
  if (description) lines.push(`Beschreibung: ${description}`);
  if (source) lines.push(`Bezug: ${source}`);
  if (price) lines.push(`Preis: ${price} ${currency}`.trim());
  if (link) lines.push(`Link: ${link}`);
  return lines.join('\n');
};

const FABETS_CUSTOM_PARTS_DB = 'fabets-studio-v1';
const FABETS_CUSTOM_PARTS_STORE = 'customLibraryParts';
const SUBGROUP_CATEGORIES_STORE = 'subgroupCategories';
const SUBGROUP_MODULES_STORE = 'subgroupModules';
const SCENE_RENDER_GALLERY_IDB_STORE = 'sceneRenderGallery';
const MENU_EDITOR_NAMES_STORE = 'fabetsMenuEditorNames';
const MENU_EDITOR_NAMES_DOC_ID = 'menuLabels';
const FABETS_STUDIO_DB_VERSION = 4;

/** Pro Seiten-Reload nur einmal (Strict-Mode-sicher): eingebettete Demo-Baugruppen nachladen */
let pitchDemoAssembliesHydrated = false;
let pitchDemoRenderGalleryHydrated = false;

function idbGetAllFromStore(db, storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

function idbReplaceStoreContents(db, storeName, rows) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.clear();
    for (const row of rows) store.put(row);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** Neue UUIDs + gemalte Flächen/Keys für Einfügen in die Szene */
function remapSubgroupSnapshot(snapshot) {
  const idMap = new Map();
  const newVoxels = (snapshot.voxels || []).map((v) => {
    const nid = THREE.MathUtils.generateUUID();
    idMap.set(v.id, nid);
    return { ...v, id: nid };
  });
  const newFaces = {};
  for (const [k, val] of Object.entries(snapshot.paintedFaces || {})) {
    let newKey = k;
    for (const [oid, nid] of idMap) {
      if (k.startsWith(`${oid}-`)) {
        newKey = `${nid}-${k.slice(oid.length + 1)}`;
        break;
      }
    }
    newFaces[newKey] = val;
  }
  return { voxels: newVoxels, paintedFaces: newFaces };
}

/** Rand zur automatischen Erfassung von Gewichten/GLBs/Rohren um die Voxelauswahl */
const BAUGRUPPE_SCENE_MARGIN = Math.max(VOXEL_SIZE * 12, 0.5);

function axisBoundsFromVoxels(voxelRows, voxelIdSet) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const v of voxelRows) {
    if (!voxelIdSet.has(v.id)) continue;
    const p = v.position;
    if (!Array.isArray(p) || p.length < 3) continue;
    const s = v.scale || 1;
    const h = (VOXEL_SIZE * s) / 2;
    minX = Math.min(minX, p[0] - h); maxX = Math.max(maxX, p[0] + h);
    minY = Math.min(minY, p[1] - h); maxY = Math.max(maxY, p[1] + h);
    minZ = Math.min(minZ, p[2] - h); maxZ = Math.max(maxZ, p[2] + h);
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function expandAxisBounds(b, margin) {
  return {
    minX: b.minX - margin, minY: b.minY - margin, minZ: b.minZ - margin,
    maxX: b.maxX + margin, maxY: b.maxY + margin, maxZ: b.maxZ + margin,
  };
}

function pointInAxisBounds(p, b) {
  if (!b || !Array.isArray(p) || p.length < 3) return false;
  return p[0] >= b.minX && p[0] <= b.maxX && p[1] >= b.minY && p[1] <= b.maxY && p[2] >= b.minZ && p[2] <= b.maxZ;
}

/** Modelle in/nah der Box; Scharniere: fehlende Master nachziehen */
function collectSceneModelsForBaugruppe(allModels, bounds) {
  const included = new Set();
  for (const m of allModels) {
    if (!m?.position || m.position.length < 3) continue;
    if (pointInAxisBounds(m.position, bounds)) included.add(m.id);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const m of allModels) {
      if (!included.has(m.id)) continue;
      const mid = m.hingeLink?.masterId;
      if (mid == null || included.has(mid)) continue;
      const master = allModels.find((x) => x.id === mid);
      if (master) {
        included.add(mid);
        grew = true;
      }
    }
  }
  return allModels.filter((m) => included.has(m.id)).map((m) => JSON.parse(JSON.stringify(m)));
}

function collectScenePropsForBaugruppe(allProps, bounds) {
  const excludesStudioRefs = new Set(['mannikin', 'tripod', 'pallet']);
  return allProps
    .filter(
      (p) =>
        !excludesStudioRefs.has(p?.type) &&
        p?.position &&
        p.position.length >= 3 &&
        pointInAxisBounds(p.position, bounds)
    )
    .map((p) => JSON.parse(JSON.stringify(p)));
}

function collectPipeRunsForBaugruppe(allRuns, bounds) {
  return allRuns
    .filter((r) => Array.isArray(r.a) && r.a.length >= 3 && Array.isArray(r.b) && r.b.length >= 3
      && pointInAxisBounds(r.a, bounds) && pointInAxisBounds(r.b, bounds))
    .map((r) => JSON.parse(JSON.stringify(r)));
}

/** Voxelauswahl + Umfeld-Rand wie beim Modul-Speichern — für lineares Duplizieren ohne DB */
function buildBaugruppeSnapshotFromSelectionIds(voxelRows, voxelIdsArray, paintedFacesAll, sceneModelsAll, scenePropsAll, pipeRunsAll) {
  const idSet = new Set(voxelIdsArray);
  const snapVoxels = voxelRows.filter((v) => idSet.has(v.id)).map((v) => JSON.parse(JSON.stringify(v)));
  if (!snapVoxels.length) return null;
  const faces = {};
  for (const vid of idSet) {
    const prefix = `${vid}-`;
    for (const [k, val] of Object.entries(paintedFacesAll)) {
      if (k.startsWith(prefix)) faces[k] = JSON.parse(JSON.stringify(val));
    }
  }
  const bbox0 = axisBoundsFromVoxels(voxelRows, idSet);
  const bounds = bbox0 ? expandAxisBounds(bbox0, BAUGRUPPE_SCENE_MARGIN) : null;
  const snapSceneModels = bounds ? collectSceneModelsForBaugruppe(sceneModelsAll, bounds) : [];
  const snapSceneProps = bounds ? collectScenePropsForBaugruppe(scenePropsAll, bounds) : [];
  const snapPipeRuns = bounds ? collectPipeRunsForBaugruppe(pipeRunsAll, bounds) : [];
  return {
    voxels: snapVoxels,
    paintedFaces: faces,
    sceneModels: snapSceneModels,
    sceneProps: snapSceneProps,
    pipeRuns: snapPipeRuns,
  };
}

function roundPositionsVec3(arr) {
  if (!Array.isArray(arr) || arr.length < 3) return arr;
  return [Number(Number(arr[0]).toFixed(4)), Number(Number(arr[1]).toFixed(4)), Number(Number(arr[2]).toFixed(4))];
}

/** Verschiebt Snapshot (gleiche IDs) — vor remapBaugruppeForInsert mehrfach anwenden */
function translateBaugruppeSnapshot(snapshot, dx, dy, dz) {
  const out = {
    voxels: (snapshot.voxels || []).map((v) => ({
      ...v,
      position: roundPositionsVec3([v.position[0] + dx, v.position[1] + dy, v.position[2] + dz]),
    })),
    paintedFaces: JSON.parse(JSON.stringify(snapshot.paintedFaces || {})),
    sceneModels: (snapshot.sceneModels || []).map((m) => ({
      ...m,
      position: Array.isArray(m.position) ? roundPositionsVec3([m.position[0] + dx, m.position[1] + dy, m.position[2] + dz]) : m.position,
    })),
    sceneProps: (snapshot.sceneProps || []).map((p) => ({
      ...p,
      position: Array.isArray(p.position) ? roundPositionsVec3([p.position[0] + dx, p.position[1] + dy, p.position[2] + dz]) : p.position,
    })),
    pipeRuns: (snapshot.pipeRuns || []).map((r) => ({
      ...r,
      a: Array.isArray(r.a) ? roundPositionsVec3([r.a[0] + dx, r.a[1] + dy, r.a[2] + dz]) : r.a,
      b: Array.isArray(r.b) ? roundPositionsVec3([r.b[0] + dx, r.b[1] + dy, r.b[2] + dz]) : r.b,
    })),
  };
  return out;
}

/** Äußerer Abstand der Auswahl entlang Weltachse — für kopienfreies Stapeln ohne Überlappung */
function baugruppeSpanAlongAxisChar(bounds, axisChar) {
  if (!bounds) return GRID;
  if (axisChar === 'x') return Math.max(bounds.maxX - bounds.minX, GRID * 0.01);
  if (axisChar === 'y') return Math.max(bounds.maxY - bounds.minY, GRID * 0.01);
  return Math.max(bounds.maxZ - bounds.minZ, GRID * 0.01);
}

/** Voxel-Gesichtsfelder + 3D-Modelle + Szene-Props + Rohre mit neuen IDs */
function remapBaugruppeForInsert(snapshot) {
  const vox = remapSubgroupSnapshot(snapshot);
  const modelIdMap = new Map();
  for (const m of snapshot.sceneModels || []) {
    modelIdMap.set(m.id, THREE.MathUtils.generateUUID());
  }
  const newModels = (snapshot.sceneModels || []).map((m) => {
    const nid = modelIdMap.get(m.id);
    const copy = JSON.parse(JSON.stringify(m));
    copy.id = nid;
    const hl = copy.hingeLink;
    if (hl && hl.masterId != null) {
      const nm = modelIdMap.get(hl.masterId);
      if (nm) copy.hingeLink = { ...hl, masterId: nm };
      else delete copy.hingeLink;
    }
    delete copy.placementMode;
    delete copy.mirrorMenuPartGroupId;
    delete copy.mirrorMenuPartLead;
    delete copy.mirrorMenuPartMx;
    delete copy.mirrorMenuPartMz;
    return copy;
  });
  const propIdMap = new Map();
  for (const p of snapshot.sceneProps || []) {
    propIdMap.set(p.id, THREE.MathUtils.generateUUID());
  }
  const newProps = (snapshot.sceneProps || []).map((p) => {
    const copy = JSON.parse(JSON.stringify(p));
    copy.id = propIdMap.get(p.id);
    return copy;
  });
  const newPipes = (snapshot.pipeRuns || []).map((r) => {
    const copy = JSON.parse(JSON.stringify(r));
    copy.id = THREE.MathUtils.generateUUID();
    return copy;
  });
  return {
    voxels: vox.voxels,
    paintedFaces: vox.paintedFaces,
    sceneModels: newModels,
    sceneProps: newProps,
    pipeRuns: newPipes,
  };
}

function openFabetsStudioIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(FABETS_CUSTOM_PARTS_DB, FABETS_STUDIO_DB_VERSION);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(FABETS_CUSTOM_PARTS_STORE)) {
        db.createObjectStore(FABETS_CUSTOM_PARTS_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(SUBGROUP_CATEGORIES_STORE)) {
        db.createObjectStore(SUBGROUP_CATEGORIES_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(SUBGROUP_MODULES_STORE)) {
        db.createObjectStore(SUBGROUP_MODULES_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(SCENE_RENDER_GALLERY_IDB_STORE)) {
        db.createObjectStore(SCENE_RENDER_GALLERY_IDB_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(MENU_EDITOR_NAMES_STORE)) {
        db.createObjectStore(MENU_EDITOR_NAMES_STORE, { keyPath: 'id' });
      }
    };
  });
}

function mergeSceneRenderGalleryById(a, b) {
  const map = new Map();
  for (const x of a || []) {
    if (x && typeof x.id === 'string') map.set(x.id, x);
  }
  for (const y of b || []) {
    if (!y || typeof y.id !== 'string') continue;
    const cur = map.get(y.id);
    const yT = typeof y.createdAt === 'number' ? y.createdAt : 0;
    const cT = cur && typeof cur.createdAt === 'number' ? cur.createdAt : 0;
    if (!cur || yT >= cT) map.set(y.id, y);
  }
  return [...map.values()].sort((u, v) => (v.createdAt || 0) - (u.createdAt || 0));
}

async function loadSceneRenderGalleryFromIdb() {
  const db = await openFabetsStudioIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SCENE_RENDER_GALLERY_IDB_STORE, 'readonly');
    const req = tx.objectStore(SCENE_RENDER_GALLERY_IDB_STORE).getAll();
    req.onsuccess = () => {
      const rows = req.result || [];
      const out = [];
      for (const entry of rows) {
        if (!entry || typeof entry.id !== 'string' || typeof entry.image !== 'string') continue;
        if (!String(entry.image).startsWith('data:image/')) continue;
        const hasAlpha = entry.hasAlpha === true || String(entry.image).startsWith('data:image/png');
        out.push({
          id: entry.id,
          image: entry.image,
          createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : Date.now(),
          hasAlpha: !!hasAlpha,
        });
      }
      resolve(out);
    };
    req.onerror = () => reject(req.error);
  });
}

async function persistSceneRenderGalleryToIdb(items) {
  const db = await openFabetsStudioIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SCENE_RENDER_GALLERY_IDB_STORE, 'readwrite');
    const store = tx.objectStore(SCENE_RENDER_GALLERY_IDB_STORE);
    store.clear();
    for (const it of items) {
      if (!it?.id || typeof it.image !== 'string' || !String(it.image).startsWith('data:image/')) continue;
      store.put({
        id: it.id,
        image: it.image,
        createdAt: typeof it.createdAt === 'number' ? it.createdAt : Date.now(),
        hasAlpha: !!it.hasAlpha,
      });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function emptyMenuEditorNameMaps() {
  return { catalogMaterialNames: {}, textureNames: {} };
}

async function loadMenuEditorNamesFromIdb() {
  const db = await openFabetsStudioIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MENU_EDITOR_NAMES_STORE, 'readonly');
    const req = tx.objectStore(MENU_EDITOR_NAMES_STORE).get(MENU_EDITOR_NAMES_DOC_ID);
    req.onsuccess = () => {
      const row = req.result;
      if (!row || typeof row !== 'object') {
        resolve(emptyMenuEditorNameMaps());
        return;
      }
      resolve({
        catalogMaterialNames:
          row.catalogMaterialNames && typeof row.catalogMaterialNames === 'object' ? { ...row.catalogMaterialNames } : {},
        textureNames: row.textureNames && typeof row.textureNames === 'object' ? { ...row.textureNames } : {},
      });
    };
    req.onerror = () => reject(req.error);
  });
}

async function persistMenuEditorNamesToIdb(names) {
  const db = await openFabetsStudioIdb();
  const payload = emptyMenuEditorNameMaps();
  if (names && typeof names === 'object') {
    if (names.catalogMaterialNames && typeof names.catalogMaterialNames === 'object') {
      payload.catalogMaterialNames = { ...names.catalogMaterialNames };
    }
    if (names.textureNames && typeof names.textureNames === 'object') {
      payload.textureNames = { ...names.textureNames };
    }
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MENU_EDITOR_NAMES_STORE, 'readwrite');
    tx.objectStore(MENU_EDITOR_NAMES_STORE).put({
      id: MENU_EDITOR_NAMES_DOC_ID,
      catalogMaterialNames: payload.catalogMaterialNames,
      textureNames: payload.textureNames,
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function parseStudioConfigGetResponse(payload) {
  if (!payload || !payload.ok || !payload.menuLabels || typeof payload.menuLabels !== 'object') return null;
  const ml = payload.menuLabels;
  return {
    maps: {
      catalogMaterialNames:
        ml.catalogMaterialNames && typeof ml.catalogMaterialNames === 'object' ? { ...ml.catalogMaterialNames } : {},
      textureNames: ml.textureNames && typeof ml.textureNames === 'object' ? { ...ml.textureNames } : {},
    },
    updatedAt: typeof payload.updatedAt === 'number' ? payload.updatedAt : 0,
  };
}

async function fabetsRestPutStudioConfig(endpoint, apiKey, menuLabels) {
  const body = JSON.stringify({
    menuLabels: {
      catalogMaterialNames: menuLabels.catalogMaterialNames || {},
      textureNames: menuLabels.textureNames || {},
    },
  });
  const headers = {
    'Content-Type': 'application/json',
    'X-Fabets-Key': apiKey,
  };
  let res = await fetch(endpoint, { method: 'PUT', headers, body });
  if (res.status === 405 || res.status === 501) {
    res = await fetch(`${endpoint.replace(/\/+$/, '')}/update`, { method: 'POST', headers, body });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function mergeCatalogMaterialDisplayNames(materials, nameById) {
  if (!Array.isArray(materials) || !nameById || !Object.keys(nameById).length) return materials || [];
  return materials.map((mat) => {
    const nm = nameById[mat.id];
    if (nm == null || String(nm).trim() === '') return mat;
    return { ...mat, name: String(nm).trim() };
  });
}

function mergeTextureCatalogDisplayNames(texCat, nameById) {
  if (!texCat?.categories || !nameById || !Object.keys(nameById).length) return texCat;
  return {
    ...texCat,
    categories: texCat.categories.map((c) => ({
      ...c,
      items: (c.items || []).map((it) => {
        const nm = nameById[it.id];
        if (nm == null || String(nm).trim() === '') return it;
        return { ...it, name: String(nm).trim() };
      }),
    })),
  };
}

async function persistCustomLibraryPartsToIdb(parts) {
  const serialized = [];
  for (const p of parts) {
    if (!p?.local || !(p.glbFile instanceof File)) continue;
    const glbBuffer = await p.glbFile.arrayBuffer();
    serialized.push({
      id: p.id,
      name: p.name || 'Prop',
      fileName: p.glbFile.name || 'model.glb',
      mimeType: p.glbFile.type || 'model/gltf-binary',
      glbBuffer,
      thumbnail: typeof p.thumbnail === 'string' ? p.thumbnail : '',
      infoText: p.infoText || '',
      infoMeta: p.infoMeta && typeof p.infoMeta === 'object' ? p.infoMeta : {},
      sourceMenuId: p.sourceMenuId != null ? String(p.sourceMenuId) : String(p.id),
    });
  }
  const db = await openFabetsStudioIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FABETS_CUSTOM_PARTS_STORE, 'readwrite');
    const store = tx.objectStore(FABETS_CUSTOM_PARTS_STORE);
    store.clear();
    for (const row of serialized) store.put(row);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function loadCustomLibraryPartsFromIdb() {
  const db = await openFabetsStudioIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(FABETS_CUSTOM_PARTS_STORE, 'readonly');
    const req = tx.objectStore(FABETS_CUSTOM_PARTS_STORE).getAll();
    req.onsuccess = () => {
      const rows = req.result || [];
      resolve(
        rows.map((r) => ({
          id: r.id,
          name: r.name,
          thumbnail: r.thumbnail || '/default-part.jpg',
          infoText: r.infoText || '',
          infoMeta: r.infoMeta || {},
          sourceMenuId: r.sourceMenuId || r.id,
          local: true,
          glbFile: new File([r.glbBuffer], r.fileName || 'model.glb', {
            type: r.mimeType || 'model/gltf-binary',
          }),
          glbUrl: null,
        }))
      );
    };
    req.onerror = () => reject(req.error);
  });
}

const PipeRunMesh = React.memo(function PipeRunMesh({ pipeId, a, b, radius, color, onPipeRightClick, onPipePaintClick, getClientPoint, pipeTouchHoldDisabled }) {
  const layout = useMemo(() => {
    const ax = a[0];
    const ay = a[1];
    const az = a[2];
    const bx = b[0];
    const by = b[1];
    const bz = b[2];
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (len < 1e-6) return null;
    const mid = new THREE.Vector3((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
    const dir = new THREE.Vector3(dx / len, dy / len, dz / len);
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    return { mid, quat, len };
  }, [a, b]);

  const hold = useTouchHoldDelete(
    getClientPoint,
    (e) => {
      if (typeof onPipeRightClick === 'function') onPipeRightClick(e, pipeId);
    },
    { disabled: !!pipeTouchHoldDisabled }
  );

  if (!layout) return null;

  return (
    <mesh
      position={layout.mid}
      quaternion={layout.quat}
      userData={{ pipeRunId: pipeId }}
      castShadow
      receiveShadow
      onPointerDown={(e) => {
        hold.onPointerDown(e);
        if (typeof onPipePaintClick === 'function') onPipePaintClick(e, pipeId);
      }}
      onPointerMove={(e) => hold.onPointerMove(e)}
      onPointerUp={(e) => hold.onPointerUp(e)}
      onPointerCancel={hold.onPointerCancel}
      onContextMenu={(e) => {
        e.stopPropagation();
        if (typeof onPipeRightClick === 'function') onPipeRightClick(e, pipeId);
      }}
    >
      <cylinderGeometry args={[radius, radius, layout.len, 28]} />
      <meshStandardMaterial color={color || '#78716c'} roughness={0.42} metalness={0.4} />
    </mesh>
  );
});

/** Rohr nur zwischen Teilen aus der Parts-Bibliothek (WP / lokales Menü), nicht Voxel/Mannikin/… */
function isPipeEligibleLibrarySceneModel(model) {
  if (!model || model.type === 'TEST_WEIGHT' || !model.url) return false;
  return model.partLibrarySourceId != null && String(model.partLibrarySourceId).length > 0;
}

function resolveLibraryPartSceneModelCenter(modelIdStr, sceneModels) {
  const m = sceneModels.find((x) => String(x.id) === String(modelIdStr));
  if (!isPipeEligibleLibrarySceneModel(m)) return null;
  if (!m.position || m.position.length < 3) return null;
  return m.position.map((n) => Number(Number(n).toFixed(4)));
}

const TABS = { PROJECTS: 'projects', GROUPS: 'groups', MATERIALS: 'materials', PROPS: 'props' };
const APP_MODES = { STRUCTURE: 'structure', PROPS: 'props', PAINT: 'paint' };
const FEM_SUPPORT_TYPES = { GROUND: 'ground', ROLLERS: 'rollers' };

const TOUCH_HOLD_DELETE_MS = 550;
const TOUCH_HOLD_MOVE_CANCEL_PX2 = 14 * 14;

/** Tablet/Touch: kein zuverlässiger Rechtsklick auf dem Canvas — langer Druck löst dieselbe Logik wie das Kontextmenü (z. B. Löschen, Farbe entfernen). */
function useTouchHoldDelete(getClientPoint, onHold, { disabled = false } = {}) {
  const timerRef = useRef(null);
  const startRef = useRef(null);
  const ptrIdRef = useRef(null);
  const holdEventRef = useRef(null);
  const onHoldRef = useRef(onHold);
  const disabledRef = useRef(disabled);
  const getCpRef = useRef(getClientPoint);
  onHoldRef.current = onHold;
  disabledRef.current = disabled;
  getCpRef.current = getClientPoint;

  const clear = useCallback(() => {
    if (timerRef.current != null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startRef.current = null;
    ptrIdRef.current = null;
    holdEventRef.current = null;
  }, []);

  const armIfTouch = useCallback((e) => {
    const getCp = getCpRef.current;
    if (disabledRef.current || typeof getCp !== 'function') return;
    const coarse =
      e.pointerType === 'touch' ||
      e.pointerType === 'pen' ||
      (typeof window !== 'undefined' &&
        window.matchMedia &&
        window.matchMedia('(pointer: coarse)').matches);
    if (!coarse) return;
    const p = getCp(e);
    if (!p) return;
    clear();
    ptrIdRef.current = e.pointerId;
    holdEventRef.current = e;
    startRef.current = { x: p.clientX, y: p.clientY };
    timerRef.current = setTimeout(() => {
      const held = holdEventRef.current;
      timerRef.current = null;
      startRef.current = null;
      ptrIdRef.current = null;
      holdEventRef.current = null;
      if (held) onHoldRef.current(held);
    }, TOUCH_HOLD_DELETE_MS);
  }, [clear]);

  const onPointerMove = useCallback(
    (e) => {
      const getCp = getCpRef.current;
      if (timerRef.current == null || ptrIdRef.current !== e.pointerId || !startRef.current || typeof getCp !== 'function') {
        return;
      }
      const p = getCp(e);
      if (!p) return;
      const dx = p.clientX - startRef.current.x;
      const dy = p.clientY - startRef.current.y;
      if (dx * dx + dy * dy > TOUCH_HOLD_MOVE_CANCEL_PX2) clear();
    },
    [clear]
  );

  return useMemo(
    () => ({
      onPointerDown: armIfTouch,
      onPointerMove,
      onPointerUp: clear,
      onPointerCancel: clear,
    }),
    [armIfTouch, clear, onPointerMove]
  );
}

function TouchHoldMesh({
  getClientPoint,
  onContextMenu: ctxMenu,
  holdDisabled,
  onClick,
  children,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  ...rest
}) {
  const hold = useTouchHoldDelete(getClientPoint, (e) => ctxMenu?.(e), { disabled: holdDisabled || !ctxMenu });
  return (
    <mesh
      {...rest}
      onContextMenu={ctxMenu}
      onClick={onClick}
      onPointerDown={(e) => {
        hold.onPointerDown(e);
        onPointerDown?.(e);
      }}
      onPointerMove={(e) => {
        hold.onPointerMove(e);
        onPointerMove?.(e);
      }}
      onPointerUp={(e) => {
        hold.onPointerUp(e);
        onPointerUp?.(e);
      }}
      onPointerCancel={hold.onPointerCancel}
    >
      {children}
    </mesh>
  );
}

function TouchHoldGroup({
  getClientPoint,
  onContextMenu: ctxMenu,
  holdDisabled,
  onClick,
  children,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  ...rest
}) {
  const hold = useTouchHoldDelete(getClientPoint, (e) => ctxMenu?.(e), { disabled: holdDisabled || !ctxMenu });
  return (
    <group
      {...rest}
      onContextMenu={ctxMenu}
      onClick={onClick}
      onPointerDown={(e) => {
        hold.onPointerDown(e);
        onPointerDown?.(e);
      }}
      onPointerMove={(e) => {
        hold.onPointerMove(e);
        onPointerMove?.(e);
      }}
      onPointerUp={(e) => {
        hold.onPointerUp(e);
        onPointerUp?.(e);
      }}
      onPointerCancel={hold.onPointerCancel}
    >
      {children}
    </group>
  );
}
/** Kommunikations-Referenz für Präsentationen / UI (kein normierter Lastfall). */
const FEM_REFERENCE_SCENARIO = {
  tableLongFabets: 30,
  tableWideFabets: 15,
  legFabets: 10,
  personMassKg: 120,
  voxelEdgeMm: 75,
};

const femStressIndexToColor = (finalStress) => {
  if (finalStress <= 2.0) return '#22c55e';
  if (finalStress <= 6.0) return '#84cc16';
  if (finalStress <= 15.0) return '#eab308';
  if (finalStress <= 35.0) return '#f59e0b';
  if (finalStress <= 70.0) return '#ef4444';
  return '#991b1b';
};

const femStressIndexTierLabel = (finalStress) => {
  if (finalStress <= 2.0) return 'niedrig';
  if (finalStress <= 6.0) return 'leicht erhöht';
  if (finalStress <= 15.0) return 'moderat';
  if (finalStress <= 35.0) return 'erhöht';
  if (finalStress <= 70.0) return 'hoch';
  return 'sehr hoch';
};

const TOOLS = { 
  BUILD: 'build', CORE: 'core', MOVE: 'move', SHAPE_PANEL: 'shape_panel', SHAPE_PILLOW: 'shape_pillow',
  PAINT_LED: 'led', PAINT_ACOUSTIC: 'acoustic', PAINT_WOOD: 'wood', PAINT_MESH: 'mesh', PAINT_CERAMIC: 'ceramic',
  PLACE_MANNNIKIN: 'mannikin', PLACE_TRIPOD: 'tripod', PLACE_PALLET: 'pallet', PLACE_WEIGHT: 'PLACE_WEIGHT', PLACE_PART: 'place_part',
  PIPE_RUN: 'pipe_run'
};

/**
 * Vormals Platzhalter-*.jpg — die gibt es nicht mehr im Repo (`prebuild` + manifest nutzen nur public/textures/**.png`).
 * Für erste Frames, fehlgeschlagene Manifest-Ladung und alte gespeicherte Szenen: echte Dateien unter public/textures/.
 */
const DEFAULT_TEX_STRUKT = {
  wood: 'Strukturen/02aeec35-fac4-4c8f-80cf-860cd475437e.png',
  mesh: 'Strukturen/04c9279d-ed73-4faa-83fa-0ce9a654bdeb.png',
  ceramic: 'Strukturen/07d50173-224b-401b-8472-f825916ee3f2.png',
  acoustic: 'Strukturen/0d22c660-3e91-4ff9-b2f0-7305ab2cbe31.png',
  led: 'Strukturen/162bcd3d-2eee-4615-a779-4507c3cbfc2f.png',
};

const LEGACY_TEXTURE_FILE_ALIASES = {
  'wood.jpg': DEFAULT_TEX_STRUKT.wood,
  'mesh.jpg': DEFAULT_TEX_STRUKT.mesh,
  'ceramic.jpg': DEFAULT_TEX_STRUKT.ceramic,
  'acoustic.jpg': DEFAULT_TEX_STRUKT.acoustic,
  'led.jpg': DEFAULT_TEX_STRUKT.led,
};

const DEFAULT_CATALOG = {
  structure: [],
  panelForms: [
    { id: 'panel_flat', name: 'Flat Panel', category: 'panelForm', shape: 'flat', glb: '/onevoxel.glb', price: 0, description: 'Standardfläche ohne Polster', tags: ['panel', 'shape'] },
    { id: 'panel_pillow', name: 'Pillow Soft', category: 'panelForm', shape: 'pillow', glb: '/kissen.glb', price: 8, description: 'Weiches Kissen-Panel', tags: ['panel', 'shape', 'soft'] }
  ],
  materials: [
    { id: 'oak_veneer', name: 'Oak Veneer', type: 'standard', category: 'Holz & Natur', color: '#8b5a2b', texture: DEFAULT_TEX_STRUKT.wood, roughness: 0.8, metalness: 0.0, thumb: DEFAULT_TEX_STRUKT.wood, price: 18.0, unit: 'm2', tags: ['wood', 'natural'] },
    { id: 'mesh_metal', name: 'Metal Mesh', type: 'standard', category: 'Metall & Industrial', color: '#666666', texture: DEFAULT_TEX_STRUKT.mesh, roughness: 0.4, metalness: 0.8, transparent: true, opacity: 0.6, thumb: DEFAULT_TEX_STRUKT.mesh, price: 12.0, unit: 'm2', tags: ['mesh', 'industrial'] },
    { id: 'ceramic_matte', name: 'Ceramic Matte', type: 'standard', category: 'Mineralisch', color: '#f5fff3', texture: DEFAULT_TEX_STRUKT.ceramic, roughness: 0.1, metalness: 0.1, thumb: DEFAULT_TEX_STRUKT.ceramic, price: 14.0, unit: 'm2', tags: ['ceramic', 'matte'] },
    { id: 'acoustic_felt', name: 'Acoustic Felt', type: 'standard', category: 'Stoff & Akustik', color: '#131313', texture: DEFAULT_TEX_STRUKT.acoustic, roughness: 0.9, thumb: DEFAULT_TEX_STRUKT.acoustic, price: 16.0, unit: 'm2', tags: ['acoustic', 'soft'] },
    { id: 'smart_led', name: 'Smart LED', type: 'standard', category: 'Licht & Effekt', color: '#00eeff', emissive: '#00eeff', emissiveIntensity: 1, thumb: DEFAULT_TEX_STRUKT.led, price: 22.0, unit: 'm2', tags: ['led', 'light'] },
    { id: 'screen_1', name: 'Test Screen', type: 'video', category: 'Video Textures', src: 'video/screen.mp4', thumb: DEFAULT_TEX_STRUKT.led, price: 150.0, unit: 'Stk', tags: ['video', 'screen'] }
  ],
  props: [
    { id: 'panel_flat_prop', name: 'Flat Panel', category: 'prop', type: 'panel', glb: '/onevoxel.glb', price: 0, dimensions: { x: 0.075, y: 0.075, z: 0.0025 }, tags: ['panel', 'flat'] },
    { id: 'mannikin', name: 'Mannikin', category: 'prop', type: 'furniture', glb: '/models/mannikin.glb', price: 25.0, dimensions: { x: 0.2, y: 1.8, z: 0.2 }, tags: ['figure', 'prop'] }
  ]
};

const DEFAULT_TEXTURE_CATALOG = {
  categories: [
    { id: 'holz', name: 'Holz', items: [{ id: 'tex_fallback_wood', name: 'Struktur', path: DEFAULT_TEX_STRUKT.wood }] },
    { id: 'metal', name: 'Metall', items: [{ id: 'tex_fallback_mesh', name: 'Struktur', path: DEFAULT_TEX_STRUKT.mesh }] },
    { id: 'keramik', name: 'Keramik', items: [{ id: 'tex_fallback_ceramic', name: 'Struktur', path: DEFAULT_TEX_STRUKT.ceramic }] },
    { id: 'akustik', name: 'Akustik', items: [{ id: 'tex_fallback_acoustic', name: 'Struktur', path: DEFAULT_TEX_STRUKT.acoustic }] }
  ]
};
/** Katalog-Altwerte: `/screen.mp4` oder nur `screen.mp4` → Datei liegt unter `public/video/`. */
function sanitizeLegacyCatalogVideoMaterial(mat) {
  if (!mat || mat.type !== 'video' || mat._fabetsVideoManifest) return mat;
  const raw = String(mat.src || '').trim();
  if (!raw || /^https?:|^blob:|^data:/i.test(raw)) return mat;
  const rel = raw.replace(/^\/+/, '');
  if (rel.includes('/')) return { ...mat, src: rel };
  return { ...mat, src: `video/${rel}` };
}

/** Entfernt zuvor eingemischte Build-Zeit-Video-Materialien und hängt aktuelle aus video/manifest.json an. */
function mergeVideoManifestIntoMaterials(materials, manifestVideos) {
  const base = Array.isArray(materials)
    ? materials.filter((m) => m && !m._fabetsVideoManifest).map(sanitizeLegacyCatalogVideoMaterial)
    : [];
  if (!Array.isArray(manifestVideos) || manifestVideos.length === 0) return [...base];
  const extras = manifestVideos.map((v) => {
    const src = String(v.src || '').replace(/^\/+/, '');
    const rawId = String(v.id || '').replace(/^fabets_auto_vid__/, '');
    return {
      id: `fabets_auto_vid__${rawId || 'vid'}`,
      name: String(v.name || v.filename || 'Video'),
      type: 'video',
      category: String(v.category || 'Video'),
      src,
      /* Kein gemeinsamer PNG-Thumbnail — Tiles zeigen echtes Preview-Video über item.src */
      thumb: null,
      price: 0,
      unit: 'Stk',
      tags: ['video', 'manifest'],
      _fabetsVideoManifest: true,
    };
  });
  return [...base, ...extras];
}

/** Stabiler Pseudozufalls-Faktor pro id (gleiche Vorschau-Zeit bei Remount/Re-Renders). */
function fabetsStableUnitFromString(id) {
  const s = String(id ?? '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

/** Linkes Materials-Menü: ein stehender Videoframe statt autoplay-Schleifen (GPU/Decode). */
function FabetsVideoMaterialMenuPreview({ srcRelative, previewKey }) {
  const url = resolveFabetsVideoSrc(srcRelative);
  return (
    <video
      src={url}
      muted
      playsInline
      preload="metadata"
      className="h-full w-full object-cover pointer-events-none"
      aria-hidden
      onLoadedMetadata={(e) => {
        const v = e.currentTarget;
        const d = v.duration;
        if (!Number.isFinite(d) || d <= 0.15) return;
        const u = fabetsStableUnitFromString(previewKey);
        try {
          v.currentTime = Math.min(Math.max(u * d, 0.05), d - 0.05);
        } catch {
          /* ignore */
        }
      }}
      onSeeked={(e) => {
        e.currentTarget.pause();
      }}
    />
  );
}

const DEMO_PROJECTS_STORAGE_KEY = 'fabets_demo_projects_v1';
/** Optional: gleicher Wert wie `REACT_APP_USDZ_MAIL_API_KEY`, nur für diese Browser-Registerkarte (nicht persistent über Tabs). */
const FABETS_SESSION_API_KEY_STORAGE = 'fabets_session_api_key_v1';

function readFabetsSessionOrEnvApiKey(trimmedEnvKey) {
  if (typeof sessionStorage !== 'undefined') {
    try {
      const raw = sessionStorage.getItem(FABETS_SESSION_API_KEY_STORAGE);
      if (raw != null && String(raw).trim() !== '') return String(raw).trim();
    } catch (_) {
      /* ignore */
    }
  }
  return trimmedEnvKey || '';
}

const MAX_DEMO_PROJECTS = 12;
const SCENE_RENDER_GALLERY_STORAGE_KEY = 'fabets_scene_render_gallery_v1';
const MAX_SCENE_RENDER_GALLERY_ITEMS = 48;

function parseSceneRenderGalleryFromStorage() {
  try {
    const raw = localStorage.getItem(SCENE_RENDER_GALLERY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      if (typeof entry.id !== 'string' || typeof entry.image !== 'string') continue;
      if (!String(entry.image).startsWith('data:image/')) continue;
      const hasAlpha = entry.hasAlpha === true || String(entry.image).startsWith('data:image/png');
      out.push({
        id: entry.id,
        image: entry.image,
        createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : Date.now(),
        hasAlpha: !!hasAlpha,
      });
    }
    return out.slice(0, MAX_SCENE_RENDER_GALLERY_ITEMS);
  } catch (_) {
    return [];
  }
}

function isProbablyImageFile(file) {
  if (!file || typeof file !== 'object') return false;
  const t = String(file.type || '');
  if (t.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|bmp|tif{1,2}|svg|heic|heif)$/i.test(String(file.name || ''));
}

/**
 * Props-Suchervorschau: Ziel‑Größe in „Szene-Einheiten“ nach Fit (losgelöst von Voxel/75mm —
 * sonst bleiben in mm/cm modellierte GLBs trotz max. Zoom mikroskopisch klein).
 */
const USER_MODEL_PREVIEW_TARGET_EXTENT = 1.45;
const USER_MODEL_PREVIEW_SCALE_MIN = 1e-6;
const USER_MODEL_PREVIEW_SCALE_MAX = 1e7;

const UserModelPreviewContent = ({ modelUrl, isCapturing = false, transformMode = 'translate', previewLight = 1, previewLightYaw = 35 }) => {
  const gltf = useGLTF(modelUrl);
  const { scene } = gltf;
  const controlsRef = useRef();
  const orbitRef = useRef();
  const modelRef = useRef();
  const { camera, size } = useThree();
  const lightFactor = THREE.MathUtils.clamp(Number(previewLight) || 1, 0.4, 2.5);
  const yawRad = THREE.MathUtils.degToRad(Number(previewLightYaw) || 35);
  const lightPos = useMemo(
    () => [Math.cos(yawRad) * 10, 8, Math.sin(yawRad) * 10],
    [yawRad]
  );

  useEffect(() => {
    if (!modelRef.current || !scene || !camera) return;
    try {
      // Sucher: Orthogonalkamera — Mausrad skaliert die Ansicht gleichmäßig (kein perspektivisches „Weitwinkel“-Aufreißen).
      const rawBox = new THREE.Box3().setFromObject(modelRef.current);
      if (rawBox.isEmpty()) return;
      const rawSize = rawBox.getSize(new THREE.Vector3());
      const maxRawDim = Math.max(rawSize.x, rawSize.y, rawSize.z);
      if (!Number.isFinite(maxRawDim) || maxRawDim <= 0) return;

      const fitScale = THREE.MathUtils.clamp(
        USER_MODEL_PREVIEW_TARGET_EXTENT / maxRawDim,
        USER_MODEL_PREVIEW_SCALE_MIN,
        USER_MODEL_PREVIEW_SCALE_MAX,
      );
      modelRef.current.scale.setScalar(fitScale);

      const fitBox = new THREE.Box3().setFromObject(modelRef.current);
      const fitCenter = fitBox.getCenter(new THREE.Vector3());
      modelRef.current.position.set(-fitCenter.x, -fitCenter.y, -fitCenter.z);

      const fitSize = fitBox.getSize(new THREE.Vector3());
      const maxDim = Math.max(fitSize.x, fitSize.y, fitSize.z, 1e-6);
      const aspect = Math.max(size.width, 1) / Math.max(size.height, 1);
      const viewHalf = Math.max(maxDim * 0.62, USER_MODEL_PREVIEW_TARGET_EXTENT * 0.35, 0.02);

      if (camera.isOrthographicCamera) {
        camera.left = -viewHalf * aspect;
        camera.right = viewHalf * aspect;
        camera.top = viewHalf;
        camera.bottom = -viewHalf;
        camera.zoom = 1;
        const depth = Math.max(maxDim * 3.5, USER_MODEL_PREVIEW_TARGET_EXTENT * 2);
        camera.position.set(0, 0, depth);
        camera.near = 0.001;
        camera.far = Math.max(80, depth * 12);
        camera.updateProjectionMatrix();
        camera.lookAt(0, 0, 0);
      } else {
        const fov = THREE.MathUtils.degToRad(camera.fov || 50);
        const distance = Math.max((maxDim / (2 * Math.tan(fov / 2))) * 2.4, USER_MODEL_PREVIEW_TARGET_EXTENT * 2);
        camera.position.set(0, 0, distance);
        camera.near = 0.01;
        camera.far = Math.max(10, distance * 12);
        camera.lookAt(0, 0, 0);
        camera.updateProjectionMatrix();
      }

      if (orbitRef.current) {
        orbitRef.current.target.set(0, 0, 0);
        orbitRef.current.update();
      }
    } catch (err) {}
  }, [scene, camera, size.width, size.height]);

  useEffect(() => {
    if (!scene) return;
    try {
      sanitizeGlbScene(scene);
      scene.traverse((child) => {
        if (child && child.isMesh && child.material) {
          try { child.castShadow = true; child.receiveShadow = true; } catch (err) {}
        }
      });
    } catch (err) {}
  }, [scene]);

  return (
    <>
      <TransformControls ref={controlsRef} mode={transformMode} translationSnap={0.075} rotationSnap={Math.PI / 2} scaleSnap={0.05} size={0.8} showX={!isCapturing} showY={!isCapturing} showZ={!isCapturing} enabled={!isCapturing}>
        <primitive ref={modelRef} object={scene} position={[0, 0, 0]} />
      </TransformControls>
      <OrbitControls
        ref={orbitRef}
        enabled={!isCapturing}
        enableDamping
        dampingFactor={0.08}
        minZoom={0.06}
        maxZoom={120}
        minPolarAngle={0.15}
        maxPolarAngle={Math.PI - 0.15}
        zoomSpeed={0.55}
      />
      <ambientLight intensity={0.9 * lightFactor} />
      <hemisphereLight args={['#ffffff', '#dbeafe', 0.5 * lightFactor]} />
      <directionalLight position={lightPos} intensity={0.9 * lightFactor} castShadow />
      <ContactShadows position={[0, -2, 0]} opacity={0.22} scale={10} blur={1.8} />
    </>
  );
};

const UserModelPreview = ({ modelUrl, isCapturing = false, transformMode = 'translate', previewLight = 1, previewLightYaw = 35 }) => {
  if (!modelUrl) return null;
  return <UserModelPreviewContent modelUrl={modelUrl} isCapturing={isCapturing} transformMode={transformMode} previewLight={previewLight} previewLightYaw={previewLightYaw} />;
};

const sanitizeGlbScene = (root) => {
  if (!root || typeof root.traverse !== 'function') return root;
  try {
    /** Sichtbare Geometrie: Meshes plus Linien/Punkte (CAD-GLBs), Gruppen als Container — sonst oft leeres Sucherbild */
    const isRenderableGlbNode = (o) =>
      !!o &&
      typeof o.raycast === 'function' &&
      (o.isMesh === true ||
        o.isSkinnedMesh === true ||
        o.isInstancedMesh === true ||
        o.isBatchedMesh === true ||
        o.isLine === true ||
        o.isLineSegments === true ||
        o.isLineLoop === true ||
        o.isPoints === true ||
        o.isSprite === true ||
        o.isGroup === true);
    root.traverse((child) => {
      if (!child) return;
      const childName = typeof child.name === 'string' ? child.name.toLowerCase() : '';
      if (!isRenderableGlbNode(child)) child.visible = false;
      if (childName.includes('socket')) {
        child.visible = true;
        child.scale.set(Math.max(child.scale?.x ?? 1, 1.2), Math.max(child.scale?.y ?? 1, 1.2), Math.max(child.scale?.z ?? 1, 1.2));
        if (child.isMesh) child.material = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
        child.userData = { ...(child.userData || {}), isPropSocket: true };
      }
    });
  } catch (error) {}
  return root;
};

/** Meshes, die im Tab „Materials“ eine Kachel-Textur aus dem Katalog erhalten (Blender: Objektname z. B. „FabetsUV_Panel“ oder Custom Property fabets_uv_paint). Beispiel-Asset: public/panel.glb */
const isFabetsUvPaintMesh = (child) => {
  if (!child?.isMesh || child.userData?.isPropSocket) return false;
  if (Array.isArray(child.material)) return false;
  const n = String(child.name || '');
  if (/^FabetsUV/i.test(n)) return true;
  const ud = child.userData || {};
  if (ud.fabetsUvPaint === true || ud.fabets_uv_paint === true) return true;
  return false;
};

/**
 * Gleiches Kachel-Material ohne UV-Unwrap: planare Projektion entlang zweier lokaler Achsen (Bounding-Box 0–1).
 * Blender: Objektname z. B. FabetsPlanar_Deck oder userData fabets_planar_map / fabets_planar.
 * Achse optional: userData fabets_planar_axes: 'xz' | 'xy' | 'yz' (Standard xz = horizontale Deckflaeche bei Y nach oben).
 */
const isFabetsPlanarPaintMesh = (child) => {
  if (!child?.isMesh || child.userData?.isPropSocket) return false;
  if (Array.isArray(child.material)) return false;
  const n = String(child.name || '');
  if (/^FabetsPlanar/i.test(n)) return true;
  const ud = child.userData || {};
  if (ud.fabets_planar_map === true || ud.fabetsPlanarMap === true || ud.fabets_planar === true) return true;
  return false;
};

const fabetsPlanarAxesMode = (mesh) => {
  const raw = mesh.userData?.fabets_planar_axes ?? mesh.userData?.fabetsPlanarAxes ?? 'xz';
  const a = String(raw).toLowerCase();
  if (a === 'xy') return 1;
  if (a === 'yz') return 2;
  return 0;
};

/**
 * @param {THREE.MeshStandardMaterial} material
 * @param {THREE.Mesh} mesh
 * @param {THREE.Texture|null} sourceMap cloned internally for clamp; may be null (no-op)
 * @param {number} [rotSteps] 0–3: Viertelumläufe gegen den Uhrzeigersinn um Texturenmitte (0,5)
 */
const attachFabetsPlanarMapProjection = (material, mesh, sourceMap, rotSteps = 0) => {
  if (!material || !mesh?.geometry || !sourceMap?.isTexture) return;
  const geom = mesh.geometry;
  if (!geom.boundingBox) geom.computeBoundingBox();
  const bb = geom.boundingBox;
  if (!bb) return;
  const minV = new THREE.Vector3(bb.min.x, bb.min.y, bb.min.z);
  const sizeV = new THREE.Vector3(
    Math.max(bb.max.x - bb.min.x, 1e-6),
    Math.max(bb.max.y - bb.min.y, 1e-6),
    Math.max(bb.max.z - bb.min.z, 1e-6),
  );
  const mode = fabetsPlanarAxesMode(mesh);
  const rotNorm = ((((Number(rotSteps) || 0) % 4) + 4) % 4);
  /** Eine Textur auf die ganze Bounding-Box; Kanten ohne Kachel-Wiederholung */
  const mapClone = sourceMap.clone();
  mapClone.wrapS = THREE.ClampToEdgeWrapping;
  mapClone.wrapT = THREE.ClampToEdgeWrapping;
  mapClone.needsUpdate = true;
  material.map = mapClone;
  if (typeof sourceMap?.isVideoTexture === 'boolean' && sourceMap.isVideoTexture) {
    material.toneMapped = false;
    material.defines = { ...(material.defines || {}), DECODE_VIDEO_TEXTURE: '' };
  }
  const cacheKey =
    `${mode}_${rotNorm}_${minV.x.toFixed(6)}_${minV.y.toFixed(6)}_${minV.z.toFixed(6)}_` +
    `${sizeV.x.toFixed(6)}_${sizeV.y.toFixed(6)}_${sizeV.z.toFixed(6)}`;
  material.customProgramCacheKey = () => `fabetsPlanar:${cacheKey}`;
  material.userData.fabetsPlanarProjection = true;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uFabetsPlanarMin = { value: minV.clone() };
    shader.uniforms.uFabetsPlanarSize = { value: sizeV.clone() };
    shader.uniforms.uFabetsPlanarMode = { value: mode };
    shader.uniforms.uFabetsPlanarRotSteps = { value: rotNorm };
    shader.vertexShader = shader.vertexShader.replace(
      '#include <project_vertex>',
      'vFabetsPlanarLocal = transformed;\n#include <project_vertex>',
    );
    shader.vertexShader = 'varying vec3 vFabetsPlanarLocal;\n' + shader.vertexShader;
    shader.fragmentShader =
      `
varying vec3 vFabetsPlanarLocal;
uniform vec3 uFabetsPlanarMin;
uniform vec3 uFabetsPlanarSize;
uniform int uFabetsPlanarMode;
uniform int uFabetsPlanarRotSteps;
`.trim() +
      '\n' +
      shader.fragmentShader;
    /** three@0.164: map_fragment nutzt vMapUv — komplett durch planare UV ersetzen */
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `
#ifdef USE_MAP
	vec2 fabetsPlanarUv;
	vec3 fabetsLp = vFabetsPlanarLocal - uFabetsPlanarMin;
	if ( uFabetsPlanarMode == 0 ) {
		fabetsPlanarUv = vec2( fabetsLp.x / uFabetsPlanarSize.x, fabetsLp.z / uFabetsPlanarSize.z );
	} else if ( uFabetsPlanarMode == 1 ) {
		fabetsPlanarUv = vec2( fabetsLp.x / uFabetsPlanarSize.x, fabetsLp.y / uFabetsPlanarSize.y );
	} else {
		fabetsPlanarUv = vec2( fabetsLp.y / uFabetsPlanarSize.y, fabetsLp.z / uFabetsPlanarSize.z );
	}
	{
		float fabetsA = float( uFabetsPlanarRotSteps ) * 1.57079632679;
		vec2 fabetsCtr = vec2( 0.5 );
		vec2 fabetsP = fabetsPlanarUv - fabetsCtr;
		float fabetsC = cos( fabetsA );
		float fabetsS = sin( fabetsA );
		fabetsPlanarUv = vec2( fabetsC * fabetsP.x - fabetsS * fabetsP.y, fabetsS * fabetsP.x + fabetsC * fabetsP.y ) + fabetsCtr;
	}
	vec4 sampledDiffuseColor = texture2D( map, fabetsPlanarUv );
	#ifdef DECODE_VIDEO_TEXTURE
		sampledDiffuseColor = vec4( mix( pow( sampledDiffuseColor.rgb * 0.9478672986 + vec3( 0.0521327014 ), vec3( 2.4 ) ), sampledDiffuseColor.rgb * 0.0773993808, vec3( lessThanEqual( sampledDiffuseColor.rgb, vec3( 0.04045 ) ) ) ), sampledDiffuseColor.w );
	#endif
	diffuseColor *= sampledDiffuseColor;
#endif
`.trim(),
    );
  };
  material.needsUpdate = true;
};

/**
 * Farbe (PAINT) + optional Katalog-Material auf FabetsUV- (klassische UV) oder FabetsPlanar-Meshes; andere Meshes wie applyModelColor.
 * @param {THREE.Texture|null} loadedMap — nur bei surfaceMatDef.texture
 */
const applySceneModelDerivedMaterials = (object, { color, surfaceMatDef, loadedMap, planarRotationSteps = 0 }) => {
  if (!object) return;
  object.traverse((child) => {
    if (!child?.isMesh || !child.material) return;
    if (child.userData?.isPropSocket) return;
    if (!child.userData.__baseMaterial) {
      child.userData.__baseMaterial = Array.isArray(child.material) ? child.material.map((m) => m.clone()) : child.material.clone();
    }
    const baseMaterials = Array.isArray(child.userData.__baseMaterial) ? child.userData.__baseMaterial : [child.userData.__baseMaterial];
    const planar = isFabetsPlanarPaintMesh(child);
    const uv = isFabetsUvPaintMesh(child);
    const usePlanarVideo =
      planar && surfaceMatDef && surfaceMatDef.type === 'video' && !Array.isArray(child.material);
    const usePlanarCatalog =
      planar && surfaceMatDef && surfaceMatDef.type !== 'video' && !Array.isArray(child.material);
    const useUvCatalog =
      uv && surfaceMatDef && surfaceMatDef.type !== 'video' && !Array.isArray(child.material);

    if (usePlanarVideo) {
      const hasMap = !!(loadedMap && loadedMap.isTexture);
      const baseTint = hasMap ? '#ffffff' : '#888888';
      const mat = new THREE.MeshStandardMaterial({
        color: baseTint,
        map: null,
        roughness: surfaceMatDef.roughness ?? 0.8,
        metalness: surfaceMatDef.metalness ?? 0,
        emissive: surfaceMatDef.emissive || '#000000',
        emissiveIntensity: surfaceMatDef.emissiveIntensity || 0,
        transparent: !!surfaceMatDef.transparent,
        opacity: surfaceMatDef.transparent ? surfaceMatDef.opacity ?? 1 : 1,
      });
      mat.toneMapped = false;
      if (hasMap && loadedMap) {
        if (!loadedMap.isVideoTexture) loadedMap.colorSpace = THREE.SRGBColorSpace;
        attachFabetsPlanarMapProjection(mat, child, loadedMap, planarRotationSteps);
      }
      child.material = mat;
      child.castShadow = true;
      child.receiveShadow = true;
      return;
    }

    if (usePlanarCatalog) {
      const hasMap = !!(surfaceMatDef.texture && loadedMap);
      const baseTint = surfaceMatDef.color || (hasMap ? '#ffffff' : '#888888');
      const isChrome = !hasMap && baseTint === CHROME_COLOR;
      const mat = new THREE.MeshStandardMaterial({
        color: baseTint,
        map: null,
        roughness: surfaceMatDef.roughness ?? 0.8,
        metalness: hasMap ? surfaceMatDef.metalness ?? 0 : isChrome ? 1 : surfaceMatDef.metalness ?? 0,
        emissive: surfaceMatDef.emissive || '#000000',
        emissiveIntensity: surfaceMatDef.emissiveIntensity || 0,
        transparent: !!surfaceMatDef.transparent,
        opacity: surfaceMatDef.transparent ? surfaceMatDef.opacity ?? 1 : 1,
      });
      if (hasMap && loadedMap) {
        loadedMap.colorSpace = THREE.SRGBColorSpace;
        attachFabetsPlanarMapProjection(mat, child, loadedMap, planarRotationSteps);
      }
      child.material = mat;
      child.castShadow = true;
      child.receiveShadow = true;
      return;
    }

    if (useUvCatalog) {
      const hasMap = !!(surfaceMatDef.texture && loadedMap);
      const baseTint = surfaceMatDef.color || (hasMap ? '#ffffff' : '#888888');
      const isChrome = !hasMap && baseTint === CHROME_COLOR;
      const mat = new THREE.MeshStandardMaterial({
        color: baseTint,
        map: hasMap ? loadedMap : null,
        roughness: surfaceMatDef.roughness ?? 0.8,
        metalness: hasMap ? surfaceMatDef.metalness ?? 0 : isChrome ? 1 : surfaceMatDef.metalness ?? 0,
        emissive: surfaceMatDef.emissive || '#000000',
        emissiveIntensity: surfaceMatDef.emissiveIntensity || 0,
        transparent: !!surfaceMatDef.transparent,
        opacity: surfaceMatDef.transparent ? surfaceMatDef.opacity ?? 1 : 1,
      });
      if (hasMap && loadedMap) loadedMap.colorSpace = THREE.SRGBColorSpace;
      child.material = mat;
      child.castShadow = true;
      child.receiveShadow = true;
      return;
    }

    if (!color) {
      const resetMaterials = baseMaterials.map((m) => m.clone());
      child.material = Array.isArray(child.material) ? resetMaterials : resetMaterials[0];
    } else {
      const isChrome = color === CHROME_COLOR;
      const nextMaterials = baseMaterials.map((m) => {
        const nextMaterial = m.clone();
        if (nextMaterial?.color) nextMaterial.color.set(color);
        if ('metalness' in nextMaterial) nextMaterial.metalness = isChrome ? 1 : 0;
        if ('roughness' in nextMaterial) nextMaterial.roughness = isChrome ? 0.1 : 0.8;
        return nextMaterial;
      });
      child.material = Array.isArray(child.material) ? nextMaterials : nextMaterials[0];
    }
    child.castShadow = true;
    child.receiveShadow = true;
  });
};

const sanitizeVoxelScene = (root) => { return sanitizeGlbScene(root); };

const getMeshScore = (mesh) => {
  const geometry = mesh?.geometry;
  if (!geometry) return 0;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  if (geometry.boundingBox) {
    const size = geometry.boundingBox.getSize(new THREE.Vector3());
    const volume = size.x * size.y * size.z;
    if (Number.isFinite(volume) && volume > 0) return volume;
  }
  return geometry?.attributes?.position?.count || 0;
};

const extractMainAndSocketMeshes = (nodes) => {
  const meshEntries = Object.entries(nodes || {}).map(([name, node]) => ({ name, node })).filter(({ node }) => node?.isMesh && node?.geometry);
  if (meshEntries.length === 0) return { mainMesh: null, socketMeshes: [] };
  const socketMeshes = meshEntries.filter(({ name }) => String(name || '').toLowerCase().includes('socket'));
  const nonSocketMeshes = meshEntries.filter(({ name }) => !String(name || '').toLowerCase().includes('socket'));
  const mainPool = nonSocketMeshes.length > 0 ? nonSocketMeshes : meshEntries;
  const mainMeshEntry = mainPool.reduce((best, current) => (!best ? current : (getMeshScore(current.node) > getMeshScore(best.node) ? current : best)), null);
  return { mainMesh: mainMeshEntry?.node || null, socketMeshes: socketMeshes.map(({ node }) => node) };
};

const cloneTintMaterial = (sourceMaterial, color) => {
  if (!sourceMaterial) return null;
  const isChrome = color === CHROME_COLOR;
  const tint = (material) => {
    const nextMaterial = material.clone();
    if (color && nextMaterial?.color) nextMaterial.color.set(color);
    if (color && 'metalness' in nextMaterial) nextMaterial.metalness = isChrome ? 1 : 0;
    if (color && 'roughness' in nextMaterial) nextMaterial.roughness = isChrome ? 0.1 : 0.8;
    return nextMaterial;
  };
  return Array.isArray(sourceMaterial) ? sourceMaterial.map(tint) : tint(sourceMaterial);
};

const applyModelColor = (object, color) => {
  if (!object) return;
  object.traverse((child) => {
    if (!child?.isMesh || !child.material) return;
    if (!child.userData.__baseMaterial) {
      child.userData.__baseMaterial = Array.isArray(child.material) ? child.material.map((m) => m.clone()) : child.material.clone();
    }
    const baseMaterials = Array.isArray(child.userData.__baseMaterial) ? child.userData.__baseMaterial : [child.userData.__baseMaterial];
    if (!color) {
      const resetMaterials = baseMaterials.map((m) => m.clone());
      child.material = Array.isArray(child.material) ? resetMaterials : resetMaterials[0];
      child.castShadow = true; child.receiveShadow = true;
      return;
    }
    const isChrome = color === CHROME_COLOR;
    const nextMaterials = baseMaterials.map((m) => {
      const nextMaterial = m.clone();
      if (nextMaterial?.color) nextMaterial.color.set(color);
      if ('metalness' in nextMaterial) nextMaterial.metalness = isChrome ? 1 : 0;
      if ('roughness' in nextMaterial) nextMaterial.roughness = isChrome ? 0.1 : 0.8;
      return nextMaterial;
    });
    child.material = Array.isArray(child.material) ? nextMaterials : nextMaterials[0];
    child.castShadow = true; child.receiveShadow = true;
  });
};

/** Bitmap-/PNG-Kachel auf GLB; Video-Kacheln nutzen eigenen Drei-Hook siehe unterhalb. */
const SceneModelSurfaceBitmapLoader = ({ clonedScene, model, surfaceMatDef }) => {
  useEffect(() => {
    if (!clonedScene) return undefined;
    let cancelled = false;
    let disposableTex = null;

    const applyNow = (map) => {
      if (cancelled) {
        map?.dispose();
        return;
      }
      applySceneModelDerivedMaterials(clonedScene, {
        color: model.color,
        surfaceMatDef,
        loadedMap: map ?? null,
        planarRotationSteps: model.librarySurfacePlanarRotationSteps ?? 0,
      });
    };

    if (!surfaceMatDef || surfaceMatDef.type === 'video' || !surfaceMatDef.texture) {
      applyNow(null);
      return () => {
        cancelled = true;
      };
    }

    const loader = new THREE.TextureLoader();
    const texUrlResolved = resolveTextureSrc(surfaceMatDef.texture);
    const co = textureLoaderCrossOriginForUrl(texUrlResolved);
    if (co) loader.setCrossOrigin(co);
    loader.load(
      texUrlResolved,
      (tex) => {
        disposableTex = tex;
        tex.colorSpace = THREE.SRGBColorSpace;
        applyNow(tex);
      },
      undefined,
      () => applyNow(null),
    );

    return () => {
      cancelled = true;
      if (disposableTex) disposableTex.dispose();
    };
  }, [clonedScene, model.color, model.librarySurfaceMaterial, model.librarySurfacePlanarRotationSteps, surfaceMatDef]);
  return null;
};

const SceneModelSurfaceVideoLoader = ({ clonedScene, model, surfaceMatDef }) => {
  const vidUrl = resolveFabetsVideoSrc(surfaceMatDef?.src);
  const videoTex = useVideoTexture(vidUrl, {
    crossOrigin: isFabetsAssetSamePageOrigin(vidUrl) ? '' : 'anonymous',
  });
  useEffect(() => {
    if (!clonedScene) return;
    applySceneModelDerivedMaterials(clonedScene, {
      color: model.color,
      surfaceMatDef,
      loadedMap: videoTex ?? null,
      planarRotationSteps: model.librarySurfacePlanarRotationSteps ?? 0,
    });
  }, [clonedScene, model.color, model.librarySurfaceMaterial, model.librarySurfacePlanarRotationSteps, surfaceMatDef, videoTex]);
  return null;
};

const SceneModelInstance = ({
  model,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onContextMenu,
  onSelect,
  onPaint,
  activeColor,
  onBuildVoxel,
  getClientPoint,
  touchHoldDisabled,
  surfaceMatDef,
  canApplySurfaceMaterial,
  onApplySurfaceMaterial,
}) => {
  const { scene } = useGLTF(model.url);
  // WICHTIG: Original-Nullpunkt des GLB beibehalten.
  // Props sollen um ihren konstruierten Objektursprung rotieren und nicht
  // automatisch auf ein Meshzentrum rezentriert werden.
  const clonedScene = useMemo(() => sanitizeGlbScene(scene.clone(true)), [scene]);

  const hasSurfaceCatalogVideoSrc =
    surfaceMatDef?.type === 'video' && String(surfaceMatDef?.src || '').trim().length > 0;

  const hold = useTouchHoldDelete(getClientPoint, (e) => onContextMenu?.(e), { disabled: !!touchHoldDisabled || !onContextMenu });

  return (
    <>
      {hasSurfaceCatalogVideoSrc ? (
        <SceneModelSurfaceVideoLoader clonedScene={clonedScene} model={model} surfaceMatDef={surfaceMatDef} />
      ) : (
        <SceneModelSurfaceBitmapLoader clonedScene={clonedScene} model={model} surfaceMatDef={surfaceMatDef} />
      )}
      <primitive
        object={clonedScene}
        userData={{ modelId: model.id }}
        position={model.position || [0, 0, 0]}
        quaternion={model.quaternion || [0, 0, 0, 1]}
        scale={model.scale || 1}
        onContextMenu={onContextMenu}
        onClick={(event) => {
          event.stopPropagation();
          if (event.object.userData.isPropSocket && onBuildVoxel) { onBuildVoxel(event); return; }
          if (!event?.object?.isMesh) return;
          if (canApplySurfaceMaterial && onApplySurfaceMaterial && (isFabetsUvPaintMesh(event.object) || isFabetsPlanarPaintMesh(event.object))) {
            onApplySurfaceMaterial();
            return;
          }
          if (activeColor) { if (onPaint) onPaint(event); return; }
          if (onSelect) onSelect(event);
        }}
        onPointerDown={(event) => {
          hold.onPointerDown(event);
          event.stopPropagation();
          if (!event?.object?.isMesh) return;
          if (onPointerDown) onPointerDown(event);
        }}
        onPointerMove={(event) => {
          hold.onPointerMove(event);
          event.stopPropagation();
          if (onPointerMove) onPointerMove(event);
        }}
        onPointerUp={(event) => {
          hold.onPointerUp(event);
          if (onPointerUp) onPointerUp(event);
        }}
        onPointerCancel={hold.onPointerCancel}
      />
    </>
  );
};

const MetaVoxelCloud = ({ voxels, color = '#94a3b8' }) => {
  return (
    <>
      {voxels.map((pos, idx) => (
        <mesh key={`meta-voxel-${idx}`} position={pos} raycast={() => null}>
          <boxGeometry args={[VOXEL_SIZE * 0.95, VOXEL_SIZE * 0.95, VOXEL_SIZE * 0.95]} />
          <meshStandardMaterial color={color} roughness={0.75} metalness={0.05} />
        </mesh>
      ))}
    </>
  );
};

const CameraController = ({ resetTrigger, contentRef, fitTargetRef, isPerspective, cameraView }) => {
  const { camera, controls, size } = useThree();
  useEffect(() => {
    if (controls) {
      const center = new THREE.Vector3(0, 0, 0);
      let radius = 0.5;
      const fitBox = new THREE.Box3();
      let hasBox = false;
      if (fitTargetRef?.current) {
        fitTargetRef.current.updateWorldMatrix(true, true);
        fitBox.setFromObject(fitTargetRef.current);
        hasBox = !fitBox.isEmpty();
      }
      if (!hasBox && contentRef?.current) {
        contentRef.current.updateWorldMatrix(true, true);
        fitBox.setFromObject(contentRef.current);
        hasBox = !fitBox.isEmpty();
      }
      if (!hasBox) {
        fitBox.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
      }
      fitBox.getCenter(center);
      {
        const sph = new THREE.Sphere();
        fitBox.getBoundingSphere(sph);
        radius = Math.max(sph.radius, 0.08);
      }

      if (camera.isPerspectiveCamera && isPerspective) {
        const direction = cameraView === 'front'
          ? new THREE.Vector3(0, 0, 1)
          : cameraView === 'back'
            ? new THREE.Vector3(0, 0, -1)
            : cameraView === 'right'
              ? new THREE.Vector3(1, 0, 0)
              : cameraView === 'left'
                ? new THREE.Vector3(-1, 0, 0)
                : cameraView === 'top'
                  ? new THREE.Vector3(0, 1, 0.0001)
                  : cameraView === 'bottom'
                    ? new THREE.Vector3(0, -1, 0.0001)
                    : new THREE.Vector3(1, 1, 1);
        direction.normalize();
        const fov = (camera.fov * Math.PI) / 180;
        const distance = Math.max(radius / Math.sin(fov / 2) * 1.02, radius * 1.2);
        camera.position.copy(center).add(direction.multiplyScalar(distance));
        camera.up.set(0, 1, 0);
        camera.lookAt(center);
      } else if (camera.isOrthographicCamera && !isPerspective) {
        const size2d = fitBox.getSize(new THREE.Vector3());
        const isTop = cameraView === 'top';
        const isBottom = cameraView === 'bottom';
        const isFront = cameraView === 'front';
        const isBack = cameraView === 'back';
        const isRight = cameraView === 'right';
        const isLeft = cameraView === 'left';
        /** Sichtbare Ausdehnung in der Bildebene (horizontal × vertikal in Weltkoordinaten) */
        let spanH;
        let spanV;
        if (isTop || isBottom) {
          spanH = size2d.x;
          spanV = size2d.z;
        } else if (isFront || isBack) {
          spanH = size2d.x;
          spanV = size2d.y;
        } else if (isRight || isLeft) {
          spanH = size2d.z;
          spanV = size2d.y;
        } else {
          spanH = Math.max(size2d.x, size2d.z);
          spanV = size2d.y;
        }
        const halfWidth = Math.max(spanH * 0.5 + VOXEL_SIZE * 0.6, VOXEL_SIZE * 1.2);
        const halfHeight = Math.max(spanV * 0.5 + VOXEL_SIZE * 0.6, VOXEL_SIZE * 1.2);
        const aspect = size.width / Math.max(size.height, 1);
        let left = -halfWidth, right = halfWidth, top = halfHeight, bottom = -halfHeight;
        if (halfWidth / halfHeight > aspect) { top = halfWidth / aspect; bottom = -top; } 
        else { right = halfHeight * aspect; left = -right; }
        const margin = 1.06;
        camera.left = left * margin;
        camera.right = right * margin;
        camera.top = top * margin;
        camera.bottom = bottom * margin;
        camera.zoom = 1;
        const maxDim = Math.max(size2d.x, size2d.y, size2d.z, 1);
        camera.near = 0.1; camera.far = maxDim * 20 + 10;
        if (isTop) {
          camera.position.set(center.x, center.y + maxDim * 3, center.z);
          camera.up.set(0, 0, -1);
        } else if (isBottom) {
          camera.position.set(center.x, center.y - maxDim * 3, center.z);
          camera.up.set(0, 0, 1);
        } else if (isFront) {
          camera.position.set(center.x, center.y, center.z + maxDim * 3);
          camera.up.set(0, 1, 0);
        } else if (isBack) {
          camera.position.set(center.x, center.y, center.z - maxDim * 3);
          camera.up.set(0, 1, 0);
        } else if (isRight) {
          camera.position.set(center.x + maxDim * 3, center.y, center.z);
          camera.up.set(0, 1, 0);
        } else if (isLeft) {
          camera.position.set(center.x - maxDim * 3, center.y, center.z);
          camera.up.set(0, 1, 0);
        }
        camera.lookAt(center);
        camera.updateProjectionMatrix();
      }
      controls.target.copy(center);
      /** Orbit: Rest-Deltas ( damping ) verwerfen, ohne Controls neu zu mounten — sonst verfälscht das die framed Kamera bzw. den Fit. */
      if (typeof controls.update === 'function') {
        const prevDamp = controls.enableDamping;
        controls.enableDamping = false;
        controls.update();
        controls.enableDamping = prevDamp;
        if (prevDamp) controls.update();
      }
    }
  }, [resetTrigger, camera, controls, contentRef, fitTargetRef, size, isPerspective, cameraView]);
  return null;
};

/** Yaw/Pitch für Projekt-Snapshot aus derselben inv(Kamera)-Orientierung wie der GLB-Nav-Würfel (inkl. TOP/BOTTOM Ry-Fix). */
const ViewCubeOrbitSync = ({ resetEpoch, cameraView, setYaw, setPitch }) => {
  const { camera } = useThree();
  const lastEulerKey = useRef('');
  const eulerWork = useRef(new THREE.Euler());
  const quatInv = useRef(new THREE.Quaternion());
  const quatNav = useRef(new THREE.Quaternion());
  const qY180 = useRef(new THREE.Quaternion());
  useEffect(() => {
    lastEulerKey.current = '';
  }, [resetEpoch, cameraView]);
  useFrame(() => {
    if (!camera?.quaternion) return;
    quatInv.current.copy(camera.quaternion).invert();
    const needsTopBottomAzimuthFix = cameraView === 'top' || cameraView === 'bottom';
    if (needsTopBottomAzimuthFix) {
      qY180.current.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
      quatNav.current.copy(qY180.current).multiply(quatInv.current);
    } else {
      quatNav.current.copy(quatInv.current);
    }
    eulerWork.current.setFromQuaternion(quatNav.current, 'YXZ');
    let yawDeg = THREE.MathUtils.radToDeg(eulerWork.current.y);
    let pitchDeg = THREE.MathUtils.radToDeg(eulerWork.current.x);
    yawDeg = ((yawDeg % 360) + 360) % 360;
    pitchDeg = Math.max(-88, Math.min(88, pitchDeg));
    const eulerKey = `${yawDeg.toFixed(2)}_${pitchDeg.toFixed(2)}_${THREE.MathUtils.radToDeg(eulerWork.current.z).toFixed(2)}`;
    if (eulerKey !== lastEulerKey.current) {
      lastEulerKey.current = eulerKey;
      setYaw(yawDeg);
      setPitch(pitchDeg);
    }
  });
  return null;
};

const ImportedModel = ({ prop, onRightClick, onClick, getClientPoint, touchHoldDisabled }) => {
  const { scene } = useGLTF(prop.glb);
  const clonedScene = useMemo(() => sanitizeGlbScene(scene.clone(true)), [scene]);
  useEffect(() => { applyModelColor(clonedScene, prop.color); }, [clonedScene, prop.color]);
  const hold = useTouchHoldDelete(getClientPoint, (e) => onRightClick?.(e), { disabled: !!touchHoldDisabled || !onRightClick });
  return (
    <primitive object={clonedScene} position={prop.position} scale={0.01} onContextMenu={onRightClick}
      onClick={(event) => { event.stopPropagation(); if (!event?.object?.isMesh) return; if (onClick) onClick(event); }}
      onPointerDown={(event) => {
        hold.onPointerDown(event);
        event.stopPropagation();
        if (!event?.object?.isMesh) return;
      }}
      onPointerMove={(e) => hold.onPointerMove(e)}
      onPointerUp={(e) => hold.onPointerUp(e)}
      onPointerCancel={hold.onPointerCancel}
    />
  );
};

function CushionGeometry() {
  const shape = useMemo(() => {
    const s = new THREE.Shape();
    const half = 0.035, radius = 0.014;
    s.moveTo(-half + radius, half); s.lineTo(half - radius, half);
    s.quadraticCurveTo(half, half, half, half - radius); s.lineTo(half, -half + radius);
    s.quadraticCurveTo(half, -half, half - radius, -half); s.lineTo(-half + radius, -half);
    s.quadraticCurveTo(-half, -half, -half, -half + radius); s.lineTo(-half, half - radius);
    s.quadraticCurveTo(-half, half, -half + radius, half); return s;
  }, []);
  const extrudeSettings = useMemo(() => ({ depth: 0.004, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 8 }), []);
  return <extrudeGeometry args={[shape, extrudeSettings]} onUpdate={(self) => self.center()} />;
}

const CenteredVideoMaterial = ({ url, rotationSteps = 0 }) => {
  const vidAbs = resolveFabetsVideoSrc(url);
  const texture = useVideoTexture(vidAbs, {
    crossOrigin: isFabetsAssetSamePageOrigin(vidAbs) ? '' : 'anonymous',
  });
  const rotNorm = ((((Number(rotationSteps) || 0) % 4) + 4) % 4);
  useEffect(() => {
    if (!texture || !texture.image) return undefined;
    const video = texture.image;
    const applyUv = () => {
      texture.center.set(0.5, 0.5);
      texture.rotation = rotNorm * (Math.PI / 2);
      if (!video.videoWidth || !video.videoHeight) {
        texture.needsUpdate = true;
        return;
      }
      const videoAspect = video.videoWidth / video.videoHeight;
      if (videoAspect > 1) {
        texture.repeat.set(1 / videoAspect, 1);
        texture.offset.set((1 - (1 / videoAspect)) / 2, 0);
      } else {
        texture.repeat.set(1, videoAspect);
        texture.offset.set(0, (1 - videoAspect) / 2);
      }
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.needsUpdate = true;
    };
    if (video.readyState >= 1) applyUv();
    else video.addEventListener('loadedmetadata', applyUv);
    return () => video.removeEventListener('loadedmetadata', applyUv);
  }, [texture, rotNorm]);
  return <meshBasicMaterial map={texture} toneMapped={false} />;
};

/** Eigenes geklones map — damit Rotation pro Voxelfläche möglich (useTexture gibt geteilte Maps). */
const VoxelFaceStandardMaterialCloneMap = ({
  color,
  baseMap,
  emissive,
  emissiveIntensity,
  roughness,
  metalness,
  transparent,
  opacity,
  rotationSteps = 0,
}) => {
  const rotNorm = ((((Number(rotationSteps) || 0) % 4) + 4) % 4);
  const clonedMap = useMemo(() => {
    if (!baseMap) return null;
    const c = baseMap.clone();
    c.needsUpdate = true;
    c.center.set(0.5, 0.5);
    c.rotation = rotNorm * (Math.PI / 2);
    return c;
  }, [baseMap, rotNorm]);
  useEffect(
    () => () => {
      clonedMap?.dispose();
    },
    [clonedMap],
  );
  return (
    <meshStandardMaterial
      color={color}
      map={clonedMap}
      emissive={emissive}
      emissiveIntensity={emissiveIntensity}
      roughness={roughness}
      metalness={metalness}
      transparent={transparent}
      opacity={opacity}
    />
  );
};

/** Rückgabe: dimensionslose Raster-Lastpfad-Kennzahl + Farbstufe (heuristisches Modell, kein FEM-Nachweis). */
const computeVoxelStressMetrics = (voxel, allVoxels, models, supportType = FEM_SUPPORT_TYPES.GROUND, pipeRuns = []) => {
  if (!voxel || !voxel.position || !allVoxels || allVoxels.length === 0) {
    return { finalStress: 0, color: '#22c55e' };
  }
  const isRollerSupport = supportType === FEM_SUPPORT_TYPES.ROLLERS;

  const GRID = 0.075;
  const TOLERANCE = 0.01;
  const getKey = (x, y, z) => `${Math.round(x / GRID)}_${Math.round(y / GRID)}_${Math.round(z / GRID)}`;

  let groundY = Infinity;
  for (const v of allVoxels) {
    if (v.position[1] < groundY) groundY = v.position[1];
  }

  const voxelMap = new Map();
  const queue = [];

  // 1. Initialisierung
  for (const v of allVoxels) {
    const key = getKey(v.position[0], v.position[1], v.position[2]);
    const isGrounded = v.position[1] < 0.05 || v.position[1] <= groundY + TOLERANCE;
    const node = {
      voxel: v, key: key,
      cost: isGrounded ? 0 : Infinity,
      load: 1.0, moment: 0.0,
    };
    voxelMap.set(key, node);
    if (isGrounded) queue.push(node);
  }

  // 2. Test-Gewichte anwenden (SMART LOAD SMEARING)
  if (models) {
    models.forEach(model => {
      if (model.type === 'TEST_WEIGHT') {
        const currentWeight = model.weightValue || 100;
        const totalAddedLoad = currentWeight / 5;
        const radius = GRID * 4; // Wirkt über 4 Voxel (ca. 30 cm) in alle Richtungen

        let affectedNodes = [];
        let weightSum = 0;

        for (const node of voxelMap.values()) {
          const v = node.voxel;
          // Nur Voxel auf gleicher Höhe oder knapp unter dem Gewicht prüfen
          if (v.position[1] <= model.position[1] + TOLERANCE && v.position[1] >= model.position[1] - GRID * 2) {
            const dist = Math.sqrt(
              Math.pow(v.position[0] - model.position[0], 2) +
              Math.pow(v.position[2] - model.position[2], 2),
            );
            if (dist <= radius) {
              const w = 1 - (dist / radius); // Linearer Abfall der Kraft zur Seite
              affectedNodes.push({ node, w });
              weightSum += w;
            }
          }
        }

        // Kraft proportional auf den ermittelten "Kegel" verteilen
        if (weightSum > 0) {
          for (const item of affectedNodes) {
            item.node.load += totalAddedLoad * (item.w / weightSum);
          }
        }
      }
    });
  }

  const pipeSupportKeys = new Set();
  // 2b. Rohr: Hohlkörper-Masse (Wand ~2 mm) + Stützzone entlang der Achse (stabile Verbindung)
  if (pipeRuns.length > 0) {
    const STEEL_KG_M3 = 7850;
    const smearR = GRID * 3;
    const supportR = GRID * 1.4;
    for (const run of pipeRuns) {
      if (!run?.a || !run?.b || run.a.length < 3 || run.b.length < 3) continue;
      const [ax, ay, az] = run.a;
      const [bx, by, bz] = run.b;
      const rdx = bx - ax;
      const rdy = by - ay;
      const rdz = bz - az;
      const rlen = Math.sqrt(rdx * rdx + rdy * rdy + rdz * rdz);
      if (rlen < 1e-7) continue;
      const rOuter = run.radius != null ? run.radius : PIPE_ONE_INCH_RADIUS_M;
      const rInner = Math.max(0, rOuter - PIPE_WALL_THICKNESS_M);
      const vol = Math.PI * (rOuter * rOuter - rInner * rInner) * rlen;
      const massKg = vol * STEEL_KG_M3;
      const totalAddedLoad = massKg / 5;
      const steps = Math.max(6, Math.min(36, Math.ceil(rlen / (GRID * 0.6))));
      const perSample = totalAddedLoad / (steps + 1);
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const px = ax + t * rdx;
        const py = ay + t * rdy;
        const pz = az + t * rdz;
        let affected = [];
        let wsum = 0;
        for (const node of voxelMap.values()) {
          const v = node.voxel;
          const dist = Math.hypot(v.position[0] - px, v.position[1] - py, v.position[2] - pz);
          if (dist <= supportR && rlen >= GRID * 0.2) {
            pipeSupportKeys.add(node.key);
          }
          if (dist <= smearR) {
            const w = 1 - dist / smearR;
            affected.push({ node, w });
            wsum += w;
          }
        }
        if (wsum > 0) {
          for (const item of affected) {
            item.node.load += perSample * (item.w / wsum);
          }
        }
      }
    }
  }

  // 3. Dijkstra (Cost Map)
  const directions = [
    { dx: 0, dy: GRID, dz: 0 }, { dx: 0, dy: -GRID, dz: 0 },
    { dx: GRID, dy: 0, dz: 0 }, { dx: -GRID, dy: 0, dz: 0 },
    { dx: 0, dy: 0, dz: GRID }, { dx: 0, dy: 0, dz: -GRID },
  ];

  while (queue.length > 0) {
    const curr = queue.shift();
    const [cx, cy, cz] = curr.voxel.position;

    for (const d of directions) {
      const nKey = getKey(cx + d.dx, cy + d.dy, cz + d.dz);
      const neighbor = voxelMap.get(nKey);
      if (neighbor) {
        let stepCost = d.dy > 0 ? 0.1 : (d.dy === 0 ? (isRollerSupport ? 1.45 : 1.0) : 2.0);
        if (curr.cost + stepCost < neighbor.cost) {
          neighbor.cost = curr.cost + stepCost;
          queue.push(neighbor);
        }
      }
    }
  }

  // 4. Force Propagation MIT LOAD SPLITTING
  const sortedNodes = Array.from(voxelMap.values())
    .filter(n => n.cost !== Infinity)
    .sort((a, b) => b.cost - a.cost);

  for (const node of sortedNodes) {
    const [cx, cy, cz] = node.voxel.position;
    const receivers = [];

    for (const d of directions) {
      const nKey = getKey(cx + d.dx, cy + d.dy, cz + d.dz);
      const neighbor = voxelMap.get(nKey);
      if (neighbor && neighbor.cost < node.cost - 0.05) {
        receivers.push({ node: neighbor, isVertical: d.dy < 0 });
      }
    }

    if (receivers.length > 0) {
      const splitLoad = node.load / receivers.length;
      const splitMoment = node.moment / receivers.length;

      for (const r of receivers) {
        r.node.load += splitLoad;
        if (r.isVertical) {
          r.node.moment += splitMoment;
        } else {
          r.node.moment += splitMoment + splitLoad;
        }
      }
    }
  }

  // 5. Cross-Section Diffusion
  const diffusedMoments = new Map();
  const hDirs = [{ dx: GRID, dz: 0 }, { dx: -GRID, dz: 0 }, { dx: 0, dz: GRID }, { dx: 0, dz: -GRID }];

  for (const node of voxelMap.values()) {
    if (node.cost === Infinity) continue;
    let sumMoment = node.moment;
    let count = 1;
    const [cx, cy, cz] = node.voxel.position;

    for (const hd of hDirs) {
      const hKey = getKey(cx + hd.dx, cy, cz + hd.dz);
      const hNode = voxelMap.get(hKey);
      if (hNode && Math.abs(hNode.voxel.position[1] - cy) < TOLERANCE) {
        sumMoment += hNode.moment;
        count++;
      }
    }
    diffusedMoments.set(node.key, sumMoment / count);
  }

  // 6. Finale Auswertung
  const targetKey = getKey(voxel.position[0], voxel.position[1], voxel.position[2]);
  const targetNode = voxelMap.get(targetKey);
  if (!targetNode || targetNode.cost === Infinity) return { finalStress: 0, color: '#22c55e' };

  const [vx, vy, vz] = voxel.position;
  let sameLevelNeighbors = 0;
  for (const hd of hDirs) {
    if (voxelMap.has(getKey(vx + hd.dx, vy, vz + hd.dz))) sameLevelNeighbors += 1;
  }
  const swayPenalty = isRollerSupport && vy > groundY + TOLERANCE && sameLevelNeighbors <= 1 ? 2.5 : 0;

  // Gut vernetzte waagrechte Nachbarn: Lastpfade splitten realistischer → etwas niedrigere Biegekennzahl im Rastermodell.
  const neighborRelief = sameLevelNeighbors >= 3 ? 0.72 : sameLevelNeighbors === 2 ? 0.88 : 1.0;

  const spanStress = targetNode.cost * (isRollerSupport ? 1.0 : 0.8);
  const pipeSupportBend = pipeSupportKeys.has(targetKey) ? PIPE_FEM_SUPPORT_BEND_FACTOR : 1.0;
  const bendingStress = (diffusedMoments.get(targetKey) || 0) * (isRollerSupport ? 1.15 : 1.0) * neighborRelief * pipeSupportBend;
  const finalStress = spanStress + bendingStress + swayPenalty;

  return { finalStress, color: femStressIndexToColor(finalStress) };
};

const getVoxelStressColor = (voxel, allVoxels, models, supportType = FEM_SUPPORT_TYPES.GROUND, pipeRuns = []) =>
  computeVoxelStressMetrics(voxel, allVoxels, models, supportType, pipeRuns).color;

const FABETS_VOXEL = ({ position, quaternion, id, scale = 1, color, paintedFaces, onVoxelClick, onVoxelRightClick, onVoxelPointerMove, onVoxelPointerDown, onVoxelPointerUp, onPointerMove, onPointerDown, onPointerUp, userData, formDefs, materialDefs, voxelList, selectedVoxels, isBuildSocketMode, isStaticsActive = false, stressColor = '#22c55e', showDyneemaCables = true, getClientPoint, touchHoldDeleteDisabled = false }) => {
  const voxelRef = useRef(null);
  const currentVoxelSize = 0.075 * scale;
  const { nodes, materials } = useGLTF(publicAsset('onevoxel.glb'));
  const { nodes: innerCoreNodes, materials: innerCoreMaterials } = useGLTF(publicAsset('innervoxel.glb'));
  const voxelMeshes = useMemo(() => extractMainAndSocketMeshes(nodes), [nodes]);
  const voxelCoreMeshes = useMemo(() => extractMainAndSocketMeshes(innerCoreNodes), [innerCoreNodes]);
  const voxelMainMaterial = useMemo(
    () => cloneTintMaterial(voxelMeshes.mainMesh?.material || Object.values(materials || {})[0] || null, color),
    [voxelMeshes.mainMesh, materials, color]
  );
  const fallbackVoxelMaterial = useMemo(
    () => new THREE.MeshStandardMaterial({ color: color || '#808080', roughness: 0.8, metalness: 0.0 }),
    [color]
  );
  const voxelCoreMaterial = useMemo(
    () => cloneTintMaterial(voxelCoreMeshes.mainMesh?.material || Object.values(innerCoreMaterials || {})[0] || null, null),
    [voxelCoreMeshes.mainMesh, innerCoreMaterials]
  );
  const effectiveVoxelMaterial = voxelMainMaterial || voxelMeshes.mainMesh?.material || fallbackVoxelMaterial;
  const textureSources = useMemo(() => {
    if (!materialDefs || Object.keys(materialDefs).length === 0) return {};
    return Object.fromEntries(
      Object.values(materialDefs)
        .filter((def) => def.texture)
        .map((def) => [def.texture, resolveTextureSrc(def.texture)])
    );
  }, [materialDefs]);
  const textures = useTexture(Object.keys(textureSources).length > 0 ? textureSources : {});
  const voxelMap = useMemo(() => voxelList.reduce((map, voxel) => { map[voxel.position.map(n => Number(n.toFixed(4))).join(',')] = voxel; return map; }, {}), [voxelList]);
  const dyneemaRadius = 0.0015 * scale;
  const dyneemaBundles = useMemo(() => {
    if (!showDyneemaCables) return [];
    const selfVoxel = voxelList.find((v) => v.id === id);
    const basePos = selfVoxel?.position;
    if (!Array.isArray(basePos) || basePos.length < 3) return [];
    const step = currentVoxelSize;
    const keyAt = (x, y, z) => [Number(x.toFixed(4)), Number(y.toFixed(4)), Number(z.toFixed(4))].join(',');
    const hasNeighborAbs = (x, y, z) => !!voxelMap[keyAt(x, y, z)];
    const hasNeighbor = (dx, dy, dz) => hasNeighborAbs(basePos[0] + dx, basePos[1] + dy, basePos[2] + dz);
    const countForward = (dir) => {
      let count = 0;
      while (hasNeighbor(dir[0] * (count + 1), dir[1] * (count + 1), dir[2] * (count + 1))) count += 1;
      return count;
    };

    const axisDefs = [
      { axis: 'x', dir: [step, 0, 0], back: [-step, 0, 0], rotation: [0, 0, Math.PI / 2] },
      { axis: 'y', dir: [0, step, 0], back: [0, -step, 0], rotation: [0, 0, 0] },
      { axis: 'z', dir: [0, 0, step], back: [0, 0, -step], rotation: [Math.PI / 2, 0, 0] }
    ];

    const axisStats = axisDefs.map((def) => {
      const forward = countForward(def.dir);
      const backward = countForward(def.back);
      return { ...def, forward, backward, span: 1 + forward + backward };
    });

    const bundles = [];
    for (const axis of axisStats) {
      if (axis.span < 2) continue;
      // Pro Achse nur der Startpunkt zeichnen -> ein durchgehender Satz Seile pro Träger.
      if (axis.backward > 0) continue;

      const beamVoxelCount = 1 + axis.forward;
      // Old wisdom: Seile exakt auf Trägerlänge belassen.
      const effectiveVoxelCount = Math.max(1, beamVoxelCount);
      const startIndex = 0;
      const endIndex = beamVoxelCount - 1;
      const axisCenterIndex = (startIndex + endIndex) * 0.5;
      const beamLength = effectiveVoxelCount * step;
      const axisOffset = axisCenterIndex * step;
      const channelOffset = Math.max((step * 0.5) - (dyneemaRadius * 2.2), dyneemaRadius * 2);
      const offsets = [-channelOffset, channelOffset];
      const rods = [];

      if (axis.axis === 'x') {
        for (const oy of offsets) {
          for (const oz of offsets) rods.push({ key: `x-${oy}-${oz}`, position: [axisOffset, oy, oz] });
        }
      } else if (axis.axis === 'y') {
        for (const ox of offsets) {
          for (const oz of offsets) rods.push({ key: `y-${ox}-${oz}`, position: [ox, axisOffset, oz] });
        }
      } else {
        for (const ox of offsets) {
          for (const oy of offsets) rods.push({ key: `z-${ox}-${oy}`, position: [ox, oy, axisOffset] });
        }
      }
      bundles.push({ axis: axis.axis, rotation: axis.rotation, beamLength, rods });
    }
    return bundles;
  }, [showDyneemaCables, voxelList, id, currentVoxelSize, voxelMap, dyneemaRadius]);
  const dyneemaGeometries = useMemo(() => {
    const entries = {};
    for (const bundle of dyneemaBundles || []) {
      if (entries[bundle.axis]) continue;
      entries[bundle.axis] = new THREE.CylinderGeometry(dyneemaRadius, dyneemaRadius, bundle.beamLength, 10);
    }
    return entries;
  }, [dyneemaRadius, dyneemaBundles]);
  const getDyneemaAxisMaterial = useCallback((axis) => {
    if (axis === 'x') return { color: '#ef4444', emissive: '#7f1d1d' };
    if (axis === 'y') return { color: '#22c55e', emissive: '#14532d' };
    return { color: '#3b82f6', emissive: '#1e3a8a' };
  }, []);

  const panelOffset = (VOXEL_SIZE / 2) + (PANEL_THICKNESS / 2);
  const panels = [
    { face: 0, pos: [panelOffset, 0, 0], rot: [0, Math.PI / 2, 0], normal: [1, 0, 0] },
    { face: 1, pos: [-panelOffset, 0, 0], rot: [0, -Math.PI / 2, 0], normal: [-1, 0, 0] },
    { face: 2, pos: [0, panelOffset, 0], rot: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] },
    { face: 3, pos: [0, -panelOffset, 0], rot: [Math.PI / 2, 0, 0], normal: [0, -1, 0] },
    { face: 4, pos: [0, 0, panelOffset], rot: [0, 0, 0], normal: [0, 0, 1] },
    { face: 5, pos: [0, 0, -panelOffset], rot: [0, Math.PI, 0], normal: [0, 0, -1] },
  ];

  const handleVoxelPointerMove = onPointerMove || onVoxelPointerMove;
  const handleVoxelPointerDown = onPointerDown || onVoxelPointerDown;
  const handleVoxelPointerUp = onPointerUp || onVoxelPointerUp;
  const voxelUserData = { isVoxel: true, ...(userData || {}) };

  const touchHold = useTouchHoldDelete(
    getClientPoint,
    (e) => onVoxelRightClick(e, id, 'voxel'),
    { disabled: touchHoldDeleteDisabled || typeof onVoxelRightClick !== 'function' }
  );

  return (
    <group ref={voxelRef} position={position} quaternion={quaternion} scale={scale} userData={voxelUserData}
      onClick={(e) => { e.stopPropagation(); if (!e?.object?.isMesh) return; onVoxelClick(e, id, position); }}
      onContextMenu={(e) => onVoxelRightClick(e, id, 'voxel')}
      onPointerMove={(e) => {
        touchHold.onPointerMove(e);
        if (handleVoxelPointerMove) handleVoxelPointerMove(e);
      }}
      onPointerDown={(e) => {
        touchHold.onPointerDown(e);
        if (handleVoxelPointerDown) handleVoxelPointerDown(e);
      }}
      onPointerUp={(e) => {
        touchHold.onPointerUp(e);
        if (handleVoxelPointerUp) handleVoxelPointerUp(e);
      }}
      onPointerCancel={touchHold.onPointerCancel}>
      {selectedVoxels.includes(id) && (
        <group raycast={() => null} renderOrder={900}>
          <mesh>
            <boxGeometry args={[VOXEL_SIZE * 1.12, VOXEL_SIZE * 1.12, VOXEL_SIZE * 1.12]} />
            <meshBasicMaterial color="#38bdf8" transparent opacity={0.22} depthWrite={false} toneMapped={false} />
          </mesh>
          <mesh raycast={() => null}>
            <boxGeometry args={[VOXEL_SIZE * 1.12, VOXEL_SIZE * 1.12, VOXEL_SIZE * 1.12]} />
            <meshBasicMaterial transparent opacity={0} depthWrite={false} />
            <Edges color="#0ea5e9" threshold={15} />
          </mesh>
        </group>
      )}
      {/* Invisible hitbox — sole raycast target; BoxGeometry gives clean ±X/Y/Z face normals */}
      <mesh userData={{ isVoxel: true, isHitbox: true, voxelId: id }}>
        <boxGeometry args={[VOXEL_SIZE, VOXEL_SIZE, VOXEL_SIZE]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
      {voxelMeshes.mainMesh?.geometry ? (
        <mesh
          geometry={voxelMeshes.mainMesh.geometry}
          raycast={() => null}
          position={voxelMeshes.mainMesh.position}
          quaternion={voxelMeshes.mainMesh.quaternion}
          scale={voxelMeshes.mainMesh.scale.clone().multiplyScalar(CAD_SCALE)}
        >
          {isStaticsActive ? (
            <meshStandardMaterial attach="material" color={stressColor || '#22c55e'} roughness={0.45} metalness={0.1} />
          ) : (
            effectiveVoxelMaterial ? (
              <primitive attach="material" object={effectiveVoxelMaterial} />
            ) : (
              <meshStandardMaterial attach="material" color={color || '#808080'} roughness={0.8} metalness={0.0} />
            )
          )}
          {voxelMeshes.socketMeshes.map((socketNode, socketIndex) => (
            <group
              key={`socket-${id}-${socketNode.name || socketIndex}`}
              position={socketNode.position}
              quaternion={socketNode.quaternion}
              scale={socketNode.scale}
              userData={{ ...(socketNode.userData || {}), isVoxel: true, isSocket: true, isSnapSocket: true, snapTarget: true }}
            >
              <mesh geometry={socketNode.geometry}>
                <meshBasicMaterial color="#67e8f9" transparent opacity={0.14} depthWrite={false} />
              </mesh>
              <mesh userData={{ isVoxel: true, isSocket: true, isSnapSocket: true, snapTarget: true }}>
                <boxGeometry args={[VOXEL_SIZE * 0.24, VOXEL_SIZE * 0.24, VOXEL_SIZE * 0.24]} />
                <meshBasicMaterial color="#67e8f9" transparent opacity={0.02} depthWrite={false} />
              </mesh>
            </group>
          ))}
        </mesh>
      ) : (
        <mesh raycast={() => null}>
          <boxGeometry args={[VOXEL_SIZE, VOXEL_SIZE, VOXEL_SIZE]} />
          {isStaticsActive ? (
            <meshStandardMaterial attach="material" color={stressColor || '#22c55e'} roughness={0.45} metalness={0.1} />
          ) : (
            <meshStandardMaterial attach="material" color={color || '#808080'} roughness={0.8} metalness={0.0} />
          )}
        </mesh>
      )}
      {showDyneemaCables && !isStaticsActive && (dyneemaBundles || []).flatMap((bundle) => {
        const geometry = dyneemaGeometries[bundle.axis];
        if (!geometry) return [];
        const axisMaterial = getDyneemaAxisMaterial(bundle.axis);
        return bundle.rods.map((segment) => (
          <mesh
            key={`dyneema-${id}-${bundle.axis}-${segment.key}`}
            geometry={geometry}
            position={segment.position}
            rotation={bundle.rotation}
            raycast={() => null}
          >
            <meshStandardMaterial
              color={axisMaterial.color}
              emissive={axisMaterial.emissive}
              emissiveIntensity={0.2}
              roughness={0.55}
              metalness={0.15}
            />
          </mesh>
        ));
      })}
      {!isStaticsActive && paintedFaces[`${id}-core`] && (
        voxelCoreMeshes.mainMesh?.geometry ? (
          <mesh
            geometry={voxelCoreMeshes.mainMesh.geometry}
            raycast={() => null}
            material={voxelCoreMaterial || voxelCoreMeshes.mainMesh.material}
            position={voxelCoreMeshes.mainMesh.position}
            quaternion={voxelCoreMeshes.mainMesh.quaternion}
            scale={voxelCoreMeshes.mainMesh.scale.clone().multiplyScalar(CAD_SCALE)}
          />
        ) : (
          <mesh raycast={() => null}>
            <boxGeometry args={[VOXEL_SIZE * 0.58, VOXEL_SIZE * 0.58, VOXEL_SIZE * 0.58]} />
            <meshStandardMaterial color="#cbd5e1" roughness={0.85} metalness={0.02} />
          </mesh>
        )
      )}
      {!isStaticsActive && panels.map((p) => {
        let faceData = paintedFaces[`${id}-${p.face}`];
        if (!faceData) return null;
        const neighborPos = [ Number((position[0] + p.normal[0] * currentVoxelSize).toFixed(4)), Number((position[1] + p.normal[1] * currentVoxelSize).toFixed(4)), Number((position[2] + p.normal[2] * currentVoxelSize).toFixed(4)) ];
        const neighbor = voxelMap[neighborPos.join(',')];
        if (neighbor && (neighbor.scale || 1) === scale) return null;
        if (typeof faceData === 'string') faceData = { shape: TOOLS.SHAPE_PANEL, material: faceData };
        const textureRotSteps = ((((Number(faceData.textureRotSteps) || 0) % 4) + 4) % 4);
        const shapeDef = formDefs[faceData.shape]; const matDef = materialDefs[faceData.material];
        if (!matDef || !shapeDef) return null;
        const activeTexture = matDef.texture ? textures[matDef.texture] : null;
        const useColor = matDef.color || (matDef.texture && !activeTexture ? '#888888' : '#ffffff');

        if (shapeDef.shape === 'pillow') {
            return (
                <mesh key={p.face} position={p.pos} rotation={p.rot} scale={CAD_SCALE} raycast={() => null}>
                    <CushionGeometry />
                    {matDef.type === 'video' && matDef.src ? ( <CenteredVideoMaterial url={matDef.src} rotationSteps={textureRotSteps} /> ) : (
                      <VoxelFaceStandardMaterialCloneMap
                        color={useColor}
                        baseMap={activeTexture}
                        emissive={matDef.emissive || '#000000'}
                        emissiveIntensity={matDef.emissiveIntensity || 0}
                        roughness={matDef.roughness}
                        metalness={matDef.metalness || 0}
                        transparent={matDef.transparent || false}
                        opacity={matDef.transparent ? matDef.opacity : 1.0}
                        rotationSteps={textureRotSteps}
                      />
                    )}
                </mesh>
            );
        }
        return (
          <mesh key={p.face} position={p.pos} rotation={p.rot} raycast={() => null}>
            <boxGeometry args={[PANEL_SIZE, PANEL_SIZE, PANEL_THICKNESS]} />
            {matDef.type === 'video' && matDef.src ? ( <CenteredVideoMaterial url={matDef.src} rotationSteps={textureRotSteps} /> ) : (
              <VoxelFaceStandardMaterialCloneMap
                color={useColor}
                baseMap={activeTexture}
                emissive={matDef.emissive || '#000000'}
                emissiveIntensity={matDef.emissiveIntensity || 0}
                roughness={matDef.roughness}
                metalness={matDef.metalness || 0}
                transparent={matDef.transparent || false}
                opacity={matDef.transparent ? matDef.opacity : 1.0}
                rotationSteps={textureRotSteps}
              />
            )}
          </mesh>
        );
      })}
    </group>
  );
};

export default function Studio() {
  const [activeTab, setActiveTab] = useState(TABS.PROPS);
  const [appMode, setAppMode] = useState(APP_MODES.PROPS);
  const [activeTool, setActiveTool] = useState(TOOLS.BUILD);
  const [catalog, setCatalog] = useState(DEFAULT_CATALOG);
  const [textureCatalog, setTextureCatalog] = useState(DEFAULT_TEXTURE_CATALOG);
  /** Katalog-/Textur-Anzeigenamen aus dem Admin-Menü-Editor → IndexedDB, überleben neue Sitzungen. */
  const [menuEditorDisplayNames, setMenuEditorDisplayNames] = useState(() => emptyMenuEditorNameMaps());
  const menuEditorDisplayNamesRef = useRef(menuEditorDisplayNames);
  menuEditorDisplayNamesRef.current = menuEditorDisplayNames;
  /** Thumbnail-URL liefert kein Bild (z. B. Datei gelöscht, veraltetes manifest.json) — Kachel ausblenden. */
  const [textureThumbLoadFailed, setTextureThumbLoadFailed] = useState({});
  const [sceneRenderImageFailed, setSceneRenderImageFailed] = useState({});
  const [subgroupModThumbFailed, setSubgroupModThumbFailed] = useState({});
  const [selectedShape, setSelectedShape] = useState(DEFAULT_CATALOG.panelForms[0].id);
  const [selectedMaterial, setSelectedMaterial] = useState(DEFAULT_TEXTURE_CATALOG.categories?.[0]?.items?.[0]?.id || DEFAULT_CATALOG.materials[0].id);
  const [textureGalleryOpen, setTextureGalleryOpen] = useState(false);
  const [dataView, setDataView] = useState('panelForms');
  const [isJsonEditMode, setIsJsonEditMode] = useState(false);
  const [isEditorMode, setIsEditorMode] = useState(false);
  const [catalogJson, setCatalogJson] = useState(JSON.stringify(DEFAULT_CATALOG, null, 2));
  const [showCatalogEditor, setShowCatalogEditor] = useState(false);
  const [activeScale, setActiveScale] = useState(1);
  const [activeColor, setActiveColor] = useState(null);
  const [voxels, setVoxels] = useState([]);
  const [paintedFaces, setPaintedFaces] = useState({});
  const [sceneModels, setSceneModels] = useState([]);
  const [sceneProps, setSceneProps] = useState([]);
  const [selectedScenePropId, setSelectedScenePropId] = useState(null);
  const [selectedVoxels, setSelectedVoxels] = useState([]);
  const [resetCam, setResetCam] = useState(0);
  const [isPerspective, setIsPerspective] = useState(true);
  const [cameraView, setCameraView] = useState('iso');
  const [viewCubeYaw, setViewCubeYaw] = useState(VIEW_CUBE_ISO.yaw);
  const [viewCubePitch, setViewCubePitch] = useState(VIEW_CUBE_ISO.pitch);
  const [isExporting, setIsExporting] = useState(false);
  const [hdri, setHdri] = useState('city');
  const contentRef = useRef();
  const exportGroupRef = useRef();
  /** Nur Inhalt für Kamera-Fit (Ortho/Perspektive): ohne Meta-Demo, Spiegel-Hilfsflächen */
  const cameraFitRef = useRef();
  const [usdzEmail, setUsdzEmail] = useState('mischa.schaub@virtualvalley.ch');
  const [isSendingUsdEmail, setIsSendingUsdEmail] = useState(false);
  const [lastUsdzSizeBytes, setLastUsdzSizeBytes] = useState(null);
  const [isPreparingUsdz, setIsPreparingUsdz] = useState(false);
  const [envIntensity, setEnvIntensity] = useState(1.0);
  const [envBlur, setEnvBlur] = useState(0.0);
  const [showHdriBackground, setShowHdriBackground] = useState(false);
  const [dirLightIntensity, setDirLightIntensity] = useState(1.2);
  const [ambientLightIntensity, setAmbientLightIntensity] = useState(0.2);
  const [tripodLightIntensity, setTripodLightIntensity] = useState(10);
  const [spotAngle, setSpotAngle] = useState(0.6);
  const [floorOffset, setFloorOffset] = useState(0);
  const [showFloor, setShowFloor] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [gridColor, setGridColor] = useState('#e0e0e0');
  const [globalScale, setGlobalScale] = useState(1);
  const [cameraFov, setCameraFov] = useState(40);
  const [metaVolumeDemoEnabled, setMetaVolumeDemoEnabled] = useState(false);
  const [metaBackrestAngle, setMetaBackrestAngle] = useState(22);
  const [metaHeadrestAngle, setMetaHeadrestAngle] = useState(8);
  const [isMirrorXActive, setIsMirrorXActive] = useState(false);
  const [isMirrorZActive, setIsMirrorZActive] = useState(false);
  const [isStaticsActive, setIsStaticsActive] = useState(false);
  const [showDyneemaCables, setShowDyneemaCables] = useState(true);
  const [femSupportType, setFemSupportType] = useState(FEM_SUPPORT_TYPES.GROUND);
  const [selectedWeightId, setSelectedWeightId] = useState(null);
  const [selectedSceneModelId, setSelectedSceneModelId] = useState(null);
  const [hingePairSourceId, setHingePairSourceId] = useState(null);

  const wpApiBaseUrl = useMemo(() => {
    if (typeof window !== 'undefined' && typeof window.__FABETS_WP_REST_BASE__ === 'string') {
      const injected = normalizeFabetsWpRestBase(window.__FABETS_WP_REST_BASE__);
      if (injected) return injected;
    }
    const metaBase = normalizeFabetsWpRestBase(readFabetsWpRestBaseFromMeta());
    if (metaBase) return metaBase;

    const discoveryBase = normalizeFabetsWpRestBase(readFabetsWpDiscoveryRestBaseFromDom());
    if (discoveryBase) return discoveryBase;

    const apiBaseRaw = String(process.env.REACT_APP_WP_API_BASE || '').trim();
    const prod = typeof process.env.NODE_ENV === 'string' && process.env.NODE_ENV === 'production';
    const skipStubProxyBake = prod && isWpJsonProxyDevStubOnly(apiBaseRaw);
    if (apiBaseRaw && !skipStubProxyBake) {
      const normalizedEnvBase = normalizeFabetsWpRestBase(apiBaseRaw);
      if (normalizedEnvBase) return normalizedEnvBase;
    }

    const fromWpUrl = String(process.env.REACT_APP_WP_URL || '').trim();
    const fromEnv = normalizeFabetsWpRestBase(fromWpUrl);
    if (fromEnv) return fromEnv;

    if (typeof window !== 'undefined') {
      try {
        return normalizeFabetsWpRestBase(`${window.location.origin}/wp-json`);
      } catch (_) {
        /* ignore */
      }
    }
    return '';
  }, []);
  const envWpApiKey = String(process.env.REACT_APP_USDZ_MAIL_API_KEY || '').trim();
  const [fabetsSessionKeyVersion, setFabetsSessionKeyVersion] = useState(0);
  const fabetsEffectiveApiKey = (() => {
    void fabetsSessionKeyVersion;
    return readFabetsSessionOrEnvApiKey(envWpApiKey);
  })();
  const wpProjectsEndpoint = wpApiBaseUrl ? `${wpApiBaseUrl}/fabets/v1/projects` : '';
  const studioConfigEndpoint = wpApiBaseUrl ? `${wpApiBaseUrl}/fabets/v1/studio-config` : '';
  const isAdminUploadsEnabled = String(process.env.REACT_APP_ENABLE_ADMIN_UPLOADS || '').toLowerCase() === 'true';
  const enableFabetsAdminSweeper = String(process.env.REACT_APP_ENABLE_FABETS_ADMIN_SWEEPER || '').toLowerCase() === 'true';

  const [isSavingToWP, setIsSavingToWP] = useState(false);
  const [wpSaveMessage, setWpSaveMessage] = useState('');
  const [studioPublicConfigUpdatedAt, setStudioPublicConfigUpdatedAt] = useState(0);
  const [fabetsSessionApiKeyDraft, setFabetsSessionApiKeyDraft] = useState('');
  const [wpProjectTitle, setWpProjectTitle] = useState('Mein 3D-Entwurf');
  const [projectDescription, setProjectDescription] = useState('');
  /** 'scene' = Demo-/Szenenbibliothek (HDRI etc.), 'assembly' = Baugruppen-Library */
  const [projectSaveTarget, setProjectSaveTarget] = useState('scene');
  const [demoProjects, setDemoProjects] = useState([]);
  /** Lokale Galerie: Screenshots der Haupt-Szene (ohne Navigationswürfel beim Erfassen), nur in diesem Browser. */
  const [sceneRenderGallery, setSceneRenderGallery] = useState(() => parseSceneRenderGalleryFromStorage());
  const [sceneRenderGalleryIdbReady, setSceneRenderGalleryIdbReady] = useState(false);
  const [suppressNavCubeForSceneCapture, setSuppressNavCubeForSceneCapture] = useState(false);
  /** Rendering-Galerie: Optionen zum nächsten Erfassen (Boden/Raster aus, PNG+Alpha). */
  const [sceneRenderCaptureHideFloor, setSceneRenderCaptureHideFloor] = useState(false);
  const [sceneRenderCaptureHideGrid, setSceneRenderCaptureHideGrid] = useState(false);
  const [sceneRenderCaptureTransparentBg, setSceneRenderCaptureTransparentBg] = useState(false);
  /** Kurz aktiv während Screenshots — steuert Environment/Boden/Raster für einen Frame-Zyklus. */
  const [renderGalleryCapturePass, setRenderGalleryCapturePass] = useState(null);
  const [propMetaForm, setPropMetaForm] = useState({ description: '', source: '', price: '', currency: 'CHF', link: '' });
  const [isCaptureMode, setIsCaptureMode] = useState(false);
  const [userFile, setUserFile] = useState(null);
  const [userModelUrl, setUserModelUrl] = useState(null);
  const [userModelThumbUrl, setUserModelThumbUrl] = useState(null);
  const [propPreviewLight, setPropPreviewLight] = useState(1.2);
  const [propPreviewLightYaw, setPropPreviewLightYaw] = useState(35);
  const [isThumbCaptureBusy, setIsThumbCaptureBusy] = useState(false);
  const [glbUploadMode, setGlbUploadMode] = useState(false);
  const [customLibraryParts, setCustomLibraryParts] = useState([]);
  const [customPartsIdbReady, setCustomPartsIdbReady] = useState(false);
  const [subgroupCategories, setSubgroupCategories] = useState([]);
  const [subgroupModules, setSubgroupModules] = useState([]);
  const subgroupCategoriesRef = useRef(subgroupCategories);
  const subgroupModulesRef = useRef(subgroupModules);
  subgroupCategoriesRef.current = subgroupCategories;
  subgroupModulesRef.current = subgroupModules;
  const [newSubgroupCategoryName, setNewSubgroupCategoryName] = useState('');
  const [newSubgroupModuleName, setNewSubgroupModuleName] = useState('');
  /** Lineares Duplikat: Weltachse + Anzahl zusätzlicher Kopien (wie „Rahmen am Stück weiterziehen“) */
  const [linearDupAxis, setLinearDupAxis] = useState('+x');
  const [linearDupCount, setLinearDupCount] = useState(3);
  const [selectedSubgroupCategoryId, setSelectedSubgroupCategoryId] = useState('cat-default');
  const [isShowingPlaceboFeedback, setIsShowingPlaceboFeedback] = useState(false);
  const [libraryRefreshTrigger, setLibraryRefreshTrigger] = useState(0);
  const [fabetsMenuEditorMode, setFabetsMenuEditorMode] = useState(false);
  const [fabetsMenuEditTarget, setFabetsMenuEditTarget] = useState(null);
  const [showLeftPanelTutorial, setShowLeftPanelTutorial] = useState(() => {
    if (typeof window === 'undefined') return true;
    try {
      return localStorage.getItem(LEFT_PANEL_SHOW_TUTORIAL_STORAGE_KEY) !== '0';
    } catch (_) {
      return true;
    }
  });

  /** Sync + optional (?fabetsDiag=1): Live vs. lokaler /wp-json-proxy-Build klären, Netz ohne stillen Fehler. */
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const bakedRaw = String(process.env.REACT_APP_WP_API_BASE || '').trim();
    const prodBuild = typeof process.env.NODE_ENV === 'string' && process.env.NODE_ENV === 'production';
    const skippedProxyBake = prodBuild && isWpJsonProxyDevStubOnly(bakedRaw);

    const sync = {
      nodeEnv: process.env.NODE_ENV || '',
      bakedReactAppWpApiBase: bakedRaw || '(nicht gesetzt)',
      ignoredWpJsonProxyInProductionBuild: skippedProxyBake,
      wpApiBaseUrl: wpApiBaseUrl || '',
      wpProjectsEndpoint: wpProjectsEndpoint || '',
      studioConfigEndpoint: studioConfigEndpoint || '',
      metaFabetsWpRest: readFabetsWpRestBaseFromMeta(),
      discoveryWpOrgLink: readFabetsWpDiscoveryRestBaseFromDom(),
      runtimePublicRoot: getRuntimePublicRoot(),
      sampleResolvedAsset: publicAsset('video/manifest.json'),
    };

    window.__FABETS_DIAGNOSTIC__ = sync;

    if (skippedProxyBake) {
      fabetsWpWarnOnce(
        'wp-proxy-bake-skipped',
        'Build enthält REACT_APP_WP_API_BASE=/wp-json-proxy (nur für npm start + setupProxy). Im Production-Host wird diese Zeile ignoriert — echte WP-Basis über Meta/Download/Discovery/URL siehe Feld wpApiBaseUrl.',
      );
    }

    console.info('[Fabets Diagnose]', 'window.__FABETS_DIAGNOSTIC__ (Basis). Netzwerk-Test: gleiche Seite mit ?fabetsDiag=1 aufrufen.');

    let wantNet = false;
    try {
      wantNet = new URLSearchParams(window.location.search).get('fabetsDiag') === '1';
    } catch (_) {
      /* ignore */
    }

    if (!wantNet) {
      return undefined;
    }

    let cancelled = false;
    const runNet = async () => {
      const out = {
        ...sync,
        fetchedAt: new Date().toISOString(),
        adminPing: null,
        studioConfigProbe: studioConfigEndpoint ? null : '(keine studio-url)',
      };
      if (wpApiBaseUrl) {
        try {
          const pr = await fetch(`${wpApiBaseUrl}/fabets/v1/admin/ping?_=${Date.now()}`, { cache: 'no-store' });
          const bod = await pr.json().catch(() => null);
          out.adminPing = { http: pr.status, ok: !!(bod && bod.ok), unauthorized: pr.status === 401, raw: bod };
        } catch (e) {
          out.adminPing = { error: String(e?.message || e) };
        }
      }

      if (studioConfigEndpoint) {
        try {
          const sr = await fetch(`${studioConfigEndpoint}?_=${Date.now()}`, { cache: 'no-store' });
          const txt = await sr.text();
          let jsonProbe = null;
          try {
            jsonProbe = JSON.parse(txt);
          } catch (_) {
            jsonProbe = null;
          }
          out.studioConfigProbe = {
            http: sr.status,
            hasOkTrue: !!(jsonProbe && jsonProbe.ok === true),
            keys: jsonProbe && typeof jsonProbe === 'object' ? Object.keys(jsonProbe).join(',') : '(kein JSON)',
            snippet: String(txt || '').slice(0, 200),
          };
        } catch (e) {
          out.studioConfigProbe = { error: String(e?.message || e) };
        }
      }

      if (cancelled) return;
      window.__FABETS_DIAGNOSTIC__ = out;
      console.info('[Fabets Diagnose] Mit ?fabetsDiag=1 (Netzwerk):', out);

      const pingLine = JSON.stringify(out.adminPing);
      const scHttp = studioConfigEndpoint && typeof out.studioConfigProbe === 'object'
        ? String(out.studioConfigProbe?.http ?? '?')
        : String(out.studioConfigProbe ?? '(skip)');
      setWpSaveMessage(
        `Fabets Diagnose (?fabetsDiag=1): admin/ping ${pingLine.slice(0, 180)} … · studio-config ${scHttp} · window.__FABETS_DIAGNOSTIC__`,
      );
    };

    void runNet();
    return () => {
      cancelled = true;
    };
  }, [wpApiBaseUrl, wpProjectsEndpoint, studioConfigEndpoint]);

  const { themeId, setThemeId, themes: appearanceThemes } = useFabetsTheme();

  const [voxelBuildMenu, setVoxelBuildMenu] = useState(() => {
    if (typeof window === 'undefined') return DEFAULT_VOXEL_BUILD_MENU;
    try {
      const raw = localStorage.getItem(VOXEL_BUILD_MENU_STORAGE_KEY);
      if (!raw) return DEFAULT_VOXEL_BUILD_MENU;
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_VOXEL_BUILD_MENU,
        title: typeof parsed.title === 'string' ? parsed.title : DEFAULT_VOXEL_BUILD_MENU.title,
        body: typeof parsed.body === 'string' ? parsed.body : DEFAULT_VOXEL_BUILD_MENU.body,
        thumb:
          typeof parsed.thumb === 'string' && String(parsed.thumb).trim()
            ? String(parsed.thumb).trim()
            : DEFAULT_VOXEL_BUILD_MENU.thumb,
      };
    } catch (e) {
      return DEFAULT_VOXEL_BUILD_MENU;
    }
  });
  /** Szene-Overlay: Prop-Infos nur nach Klick auf „i“ (nicht Hover). */
  const [propLibraryHoverDetail, setPropLibraryHoverDetail] = useState(null);
  const [pipeRuns, setPipeRuns] = useState([]);
  /** Zwei Endpunkte für Rohr: `sceneModels.id` (nur Parts-Bibliothek, siehe partLibrarySourceId). */
  const [pipeRunPropPick, setPipeRunPropPick] = useState({ a: null, b: null });
  const [isCapturing, setIsCapturing] = useState(false);
  const [transformMode] = useState('translate');
  const [activeModelId, setActiveModelId] = useState(null);
  const [pendingPlacementModelId, setPendingPlacementModelId] = useState(null);
  const [activeMenuProp, setActiveMenuProp] = useState(null);
  const [sourceMenuId, setSourceMenuId] = useState(null);
  const [snapHighlight, setSnapHighlight] = useState({ visible: false, position: [0, 0, 0], quaternion: [0, 0, 0, 1], size: VOXEL_SIZE });
  /** Tab „Gruppen“: Kopie der Auswahl (Voxel + Bemalung + Umfeld), nur diese Sitzung. */
  const voxelClipboardRef = useRef(null);
  const [partPlacementUi, setPartPlacementUi] = useState({ active: false, ready: false, snapped: false });
  const [cursorHintPos, setCursorHintPos] = useState({ x: 40, y: 40 });
  const [loadingPropId, setLoadingPropId] = useState(null);
  const [previewVoxel, setPreviewVoxel] = useState(null);
  const [tempVoxels, setTempVoxels] = useState([]);
  const [isDrawing, setIsDrawing] = useState(false);
  const [startPos, setStartPos] = useState(null);
  const [startPixels, setStartPixels] = useState(null);
  const [extrudeNormal, setExtrudeNormal] = useState(null);

  const isPaintMode = appMode === APP_MODES.PAINT;
  const isStructureMode = appMode === APP_MODES.STRUCTURE;
  const isPropsMode = appMode === APP_MODES.PROPS;
  const isVoxelBuildContext = activeTab === TABS.PROPS && activeTool === TOOLS.BUILD;

  /** iPad / Touch: ein Finger steuert sonst OrbitControls (TOUCH_ROTATE) und blockiert Voxel-Extrudieren. */
  const [isPrimaryCoarsePointer, setIsPrimaryCoarsePointer] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(pointer: coarse)');
    const apply = () => setIsPrimaryCoarsePointer(!!mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);
  const suppressTouchOrbitWhileBuilding =
    isPrimaryCoarsePointer && activeTab === TABS.PROPS && activeTool === TOOLS.BUILD;

  useEffect(() => {
    try {
      localStorage.setItem(VOXEL_BUILD_MENU_STORAGE_KEY, JSON.stringify(voxelBuildMenu));
    } catch (e) {
      /* ignore quota */
    }
  }, [voxelBuildMenu]);

  useEffect(() => {
    try {
      localStorage.setItem(LEFT_PANEL_SHOW_TUTORIAL_STORAGE_KEY, showLeftPanelTutorial ? '1' : '0');
    } catch (_) {
      /* ignore */
    }
  }, [showLeftPanelTutorial]);

  useEffect(() => {
    if (activeTool !== TOOLS.PIPE_RUN) setPipeRunPropPick({ a: null, b: null });
  }, [activeTool]);
  /** CORE- und Auswahl-Werkzeug entfernt: alter Zustand auf Rahmen setzen. */
  useEffect(() => {
    if (!propLibraryHoverDetail) return;
    const onKey = (e) => {
      if (e.key === 'Escape') setPropLibraryHoverDetail(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [propLibraryHoverDetail]);

  const canvasRef = useRef(null);
  const sceneOverlayRef = useRef(null);
  const [isIphoneStudioUi] = useState(() => detectIphoneStudio());
  /** iPhone-UI: Vollbild-Sheets statt fester Seitenleisten — null | 'nav' (linkes Werkzeugpanel) | 'stats' (rechtes Datenpanel) */
  const [iphoneSheet, setIphoneSheet] = useState(null);
  const domCanvasRef = useRef(null);
  const sceneRef = useRef(null);
  const glRef = useRef(null);
  const activeCameraRef = useRef(null);
  const raycasterRef = useRef(new THREE.Raycaster());
  const modelDragStateRef = useRef({ isDragging: false, modelId: null, pointerId: null });
  const lastPointerClientRef = useRef(null);
  const lastMousePosRef = useRef({ x: 0, y: 0 });
  const selectedSceneModelIdRef = useRef(null);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const appModeRef = useRef(appMode);
  appModeRef.current = appMode;
  const sceneModelsRef = useRef(sceneModels);
  const voxelsRef = useRef(voxels);
  const paintedFacesRef = useRef(paintedFaces);
  const lastVoxelStructureFaceRef = useRef(null);
  const attachDepthCacheRef = useRef(new Map());
  const placementRafRef = useRef(null);
  const partDragActivationRef = useRef({ armed: false, startX: 0, startY: 0 });
  const pendingPlacementModelIdRef = useRef(null);
  const thumbPreviewCanvasRef = useRef(null);
  /** Haupt-Szene: Orbit; Nav-Würfel-GLB (Hud) – Ziehen dreht die Kamera (Szene) in Perspektive */
  const orbitControlsRef = useRef(null);
  const tempSnapVectorsRef = useRef({
    pointer: new THREE.Vector2(), hitPoint: new THREE.Vector3(), worldNormal: new THREE.Vector3(),
    worldPosition: new THREE.Vector3(), voxelCenterWorld: new THREE.Vector3(), faceCenterLocal: new THREE.Vector3(),
    faceCenterWorld: new THREE.Vector3(), localPosition: new THREE.Vector3(), localNormal: new THREE.Vector3(),
    normalMatrix: new THREE.Matrix3(), alignQuat: new THREE.Quaternion(), spinQuat: new THREE.Quaternion(), finalQuat: new THREE.Quaternion()
  });
  const fetchDemoProjectsFromWp = useCallback(async () => {
    if (!wpProjectsEndpoint) return false;
    try {
      const response = await fetch(`${wpProjectsEndpoint}?_t=${Date.now()}`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      const incoming = Array.isArray(payload?.items) ? payload.items : [];
      setDemoProjects(incoming.filter((entry) => entry && typeof entry === 'object'));
      return true;
    } catch (error) {
      fabetsWpWarnOnce(
        'wp-demo-projects',
        'Demo-Projekte: Laden fehlgeschlagen:',
        error?.message || error,
        'URL:',
        wpProjectsEndpoint,
      );
      return false;
    }
  }, [wpProjectsEndpoint]);

  useEffect(() => { sceneModelsRef.current = sceneModels; }, [sceneModels]);
  useEffect(() => { voxelsRef.current = voxels; }, [voxels]);
  useEffect(() => { paintedFacesRef.current = paintedFaces; }, [paintedFaces]);
  useEffect(() => { pendingPlacementModelIdRef.current = pendingPlacementModelId; }, [pendingPlacementModelId]);
  useEffect(() => {
    if (wpProjectsEndpoint) return;
    try {
      const raw = localStorage.getItem(DEMO_PROJECTS_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      setDemoProjects(parsed.filter((entry) => entry && typeof entry === 'object'));
    } catch (error) {}
  }, [wpProjectsEndpoint]);
  useEffect(() => {
    if (wpProjectsEndpoint) return;
    try {
      localStorage.setItem(DEMO_PROJECTS_STORAGE_KEY, JSON.stringify(demoProjects));
    } catch (error) {}
  }, [demoProjects, wpProjectsEndpoint]);
  useEffect(() => {
    let cancelled = false;
    loadSceneRenderGalleryFromIdb()
      .then((idbItems) => {
        if (cancelled) return;
        if (idbItems.length) {
          setSceneRenderGallery((prev) =>
            mergeSceneRenderGalleryById(idbItems, prev).slice(0, MAX_SCENE_RENDER_GALLERY_ITEMS),
          );
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setSceneRenderGalleryIdbReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (!sceneRenderGalleryIdbReady) return;
    const own = sceneRenderGallery.filter(
      (s) => !s.pitchBundled && typeof s.image === 'string' && s.image.startsWith('data:image/'),
    );
    const trimmed = own.slice(0, MAX_SCENE_RENDER_GALLERY_ITEMS);
    try {
      localStorage.setItem(SCENE_RENDER_GALLERY_STORAGE_KEY, JSON.stringify(trimmed));
    } catch (error) {
      console.warn('Szene-Rendering-Galerie: Speichern in localStorage fehlgeschlagen (Speicherplatz?).', error);
      setWpSaveMessage(
        'Hinweis: Kurzspeicher (localStorage) voll — eigene Renderings liegen zusätzlich in IndexedDB; ggf. alte Bilder löschen.',
      );
    }
    persistSceneRenderGalleryToIdb(trimmed).catch((e) => {
      console.warn('Szene-Rendering-Galerie: IndexedDB speichern fehlgeschlagen.', e);
    });
  }, [sceneRenderGallery, sceneRenderGalleryIdbReady]);
  useEffect(() => {
    if (!wpProjectsEndpoint) return;
    fetchDemoProjectsFromWp();
  }, [wpProjectsEndpoint, fetchDemoProjectsFromWp]);

  useEffect(() => {
    let cancelled = false;
    loadCustomLibraryPartsFromIdb()
      .then((loaded) => {
        if (cancelled) return;
        if (loaded.length > 0) setCustomLibraryParts(loaded);
        setCustomPartsIdbReady(true);
      })
      .catch(() => {
        if (!cancelled) setCustomPartsIdbReady(true);
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let local = emptyMenuEditorNameMaps();
      try {
        const idbMaps = await loadMenuEditorNamesFromIdb();
        if (idbMaps && typeof idbMaps === 'object') local = idbMaps;
      } catch (_) {}
      if (!cancelled) setMenuEditorDisplayNames(local);

      if (!studioConfigEndpoint) return;
      try {
        const res = await fetch(`${studioConfigEndpoint}?_t=${Date.now()}`, { cache: 'no-store' });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok || cancelled) {
          if (!cancelled) {
            fabetsWpWarnOnce(
              'studio-config-http',
              'studio-config:',
              res.status,
              studioConfigEndpoint,
              '– Plugin aktiv und Route registriert?',
            );
          }
          return;
        }
        const parsed = parseStudioConfigGetResponse(payload);
        if (!parsed || cancelled) {
          if (!cancelled) {
            const slug = typeof payload?.code === 'string' ? payload.code : '';
            const msg = typeof payload?.message === 'string' ? payload.message : '';
            fabetsWpWarnOnce(
              'studio-config-payload',
              'studio-config: HTTP 200, aber keine nutzbaren menuLabels / ok:',
              slug || msg || '(Prüfen: HTML-Fehlerseite oder fremdes JSON?)',
              'URL:',
              studioConfigEndpoint,
            );
          }
          return;
        }
        setMenuEditorDisplayNames(parsed.maps);
        setStudioPublicConfigUpdatedAt(parsed.updatedAt);
        persistMenuEditorNamesToIdb(parsed.maps).catch(() => {});
      } catch (e) {
        if (!cancelled) fabetsWpWarnOnce('studio-config-exc', 'studio-config: Ausnahme', e?.message || e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [studioConfigEndpoint]);

  useEffect(() => {
    let cancelled = false;
    if (pitchDemoAssembliesHydrated) return undefined;
    pitchDemoAssembliesHydrated = true;
    (async () => {
      try {
        const db = await openFabetsStudioIdb();
        let cats = await idbGetAllFromStore(db, SUBGROUP_CATEGORIES_STORE);
        const mods = await idbGetAllFromStore(db, SUBGROUP_MODULES_STORE);
        if (cancelled) return;
        if (!cats.length) {
          const def = { id: 'cat-default', name: 'Meine Baugruppen' };
          await idbReplaceStoreContents(db, SUBGROUP_CATEGORIES_STORE, [def]);
          cats = [def];
        }
        setSubgroupCategories(cats);
        let mergedMods = mods;
        /** Öffentliche Demo-Baugruppen aus dem Bundle (öffentlich unter /pitch/) */
        try {
          const bundleRes = await fetch(publicAsset('pitch/bundled_assemblies.json'), { cache: 'no-store' });
          if (bundleRes.ok) {
            const rows = await bundleRes.json();
            if (Array.isArray(rows)) {
              const existing = new Set(mods.map((m) => m.id));
              const add = rows
                .filter((r) => r && typeof r === 'object' && r.id && !existing.has(r.id))
                .map((r) => {
                  const copy = JSON.parse(JSON.stringify(r));
                  copy.pitchBundled = true;
                  if (copy.thumbnailTextures) {
                    copy.thumbnail = resolveTextureSrc(copy.thumbnailTextures);
                    delete copy.thumbnailTextures;
                  }
                  return copy;
                });
              mergedMods = add.length ? [...mods, ...add] : mods;
            }
          }
        } catch (_) {}
        setSubgroupModules(mergedMods);
        setSelectedSubgroupCategoryId((prev) => (cats.some((c) => c.id === prev) ? prev : cats[0].id));
      } catch (e) {
        console.warn('Fabets: Baugruppen (IndexedDB) laden fehlgeschlagen.', e);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!customPartsIdbReady) return;
    persistCustomLibraryPartsToIdb(customLibraryParts).catch((e) => {
      console.warn('Fabets: lokale Props konnten nicht in IndexedDB gespeichert werden.', e);
    });
  }, [customLibraryParts, customPartsIdbReady]);

  const getClientPoint = (event) => {
    if (!event) return null;
    const candidates = [event, event.sourceEvent, event.nativeEvent];
    for (const c of candidates) {
      if (!c) continue;
      if (Number.isFinite(c.clientX) && Number.isFinite(c.clientY)) {
        return { clientX: c.clientX, clientY: c.clientY };
      }
      if (Array.isArray(c.touches) && c.touches[0] && Number.isFinite(c.touches[0].clientX) && Number.isFinite(c.touches[0].clientY)) {
        return { clientX: c.touches[0].clientX, clientY: c.touches[0].clientY };
      }
      if (Array.isArray(c.changedTouches) && c.changedTouches[0] && Number.isFinite(c.changedTouches[0].clientX) && Number.isFinite(c.changedTouches[0].clientY)) {
        return { clientX: c.changedTouches[0].clientX, clientY: c.changedTouches[0].clientY };
      }
    }
    return null;
  };

  const getPointerFromEvent = (event) => {
    const domCanvas = domCanvasRef.current;
    if (!domCanvas) return null;
    const client = getClientPoint(event);
    if (!client) return null;
    const rect = domCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: ((client.clientX - rect.left) / rect.width) * 2 - 1,
      y: -((client.clientY - rect.top) / rect.height) * 2 + 1
    };
  };

  const isSnapTargetHit = (hit) => {
    if (!hit?.object || !hit?.face) return false;
    const data = hit.object.userData || {};
    return !!data.isVoxel || !!data.isSocket || !!data.isSnapSocket || !!data.isSnapSurface || !!data.snapTarget;
  };

  const getFaceCenterWorld = (hit, targetLocal, targetWorld) => {
    if (!hit?.face || !hit?.object?.geometry?.attributes?.position) return false;
    const positions = hit.object.geometry.attributes.position;
    const { a, b, c } = hit.face;
    if (a == null || b == null || c == null || a >= positions.count || b >= positions.count || c >= positions.count) return false;
    targetLocal.set(0, 0, 0).add(new THREE.Vector3().fromBufferAttribute(positions, a)).add(new THREE.Vector3().fromBufferAttribute(positions, b)).add(new THREE.Vector3().fromBufferAttribute(positions, c)).multiplyScalar(1 / 3);
    targetWorld.copy(targetLocal);
    hit.object.localToWorld(targetWorld);
    return true;
  };

  const adjacentFaceLookup = { '1,0,0': 0, '-1,0,0': 1, '0,1,0': 2, '0,-1,0': 3, '0,0,1': 4, '0,0,-1': 5 };

  const applyAiBracing = () => {
    if (!isStaticsActive) setIsStaticsActive(true);
    let currentVoxels = [...voxels];
    const GRID = 0.075;
    const TOLERANCE = 0.01;
    const getKey = (x, y, z) => `${Math.round(x / GRID)}_${Math.round(y / GRID)}_${Math.round(z / GRID)}`;

    let totalNewBraces = [];
    let iteration = 0;
    const maxIterations = 5;

    while (iteration < maxIterations) {
      const redVoxels = currentVoxels.filter((v) => {
        const c = getVoxelStressColor(v, currentVoxels, sceneModels, femSupportType, pipeRuns);
        return c === '#ef4444' || c === '#991b1b';
      });

      if (redVoxels.length === 0) break; // Alles sicher!

      let modificationsInThisPass = false;
      const newBracesThisPass = [];

      for (const rNode of redVoxels) {
        const [rx, ry, rz] = rNode.position;
        const scanDirs = [
          { dx: GRID, dz: 0 }, { dx: -GRID, dz: 0 },
          { dx: 0, dz: GRID }, { dx: 0, dz: -GRID }
        ];

        for (const dir of scanDirs) {
          const pillarKey = getKey(rx - dir.dx, ry - GRID, rz - dir.dz);
          const pillarNode = currentVoxels.find((v) => getKey(v.position[0], v.position[1], v.position[2]) === pillarKey);

          if (pillarNode) {
            const braceKey = getKey(rx - dir.dx, ry, rz - dir.dz);
            const cornerExists = currentVoxels.some((v) => getKey(v.position[0], v.position[1], v.position[2]) === braceKey);

            if (!cornerExists && !newBracesThisPass.some((v) => getKey(v.position[0], v.position[1], v.position[2]) === braceKey)) {
              const newBrace = {
                id: THREE.MathUtils.generateUUID(),
                position: [rx - dir.dx, ry, rz - dir.dz],
                material: rNode.material || 'standard',
                originalRotation: rNode.originalRotation || [0, 0, 0]
              };
              newBracesThisPass.push(newBrace);
              modificationsInThisPass = true;
              break;
            }
          }
        }
      }

      if (!modificationsInThisPass) break; // KI findet keine weiteren Lösungen

      currentVoxels = [...currentVoxels, ...newBracesThisPass];
      totalNewBraces.push(...newBracesThisPass);
      iteration++;
    }

    if (totalNewBraces.length > 0) {
      setVoxels(currentVoxels);
    } else {
      alert('KI konnte die Struktur nicht weiter stabilisieren.');
    }
  };

  const applyAiOptimization = () => {
    if (!isStaticsActive) setIsStaticsActive(true);
    let tempVoxels = [...voxels];
    const GRID = 0.075;
    const TOLERANCE = 0.01;
    const getKey = (x, y, z) => `${Math.round(x / GRID)}_${Math.round(y / GRID)}_${Math.round(z / GRID)}`;

    // Weist Farben einen Punktwert zu, um Verschlechterungen messbar zu machen
    const getSeverityScore = (vSet) => {
      let score = 0;
      for (const v of vSet) {
        const color = getVoxelStressColor(v, vSet, sceneModels, femSupportType, pipeRuns);
        if (color === '#84cc16') score += 1;
        else if (color === '#eab308') score += 2;
        else if (color === '#f59e0b') score += 5;
        else if (color === '#ef4444') score += 10;
        else if (color === '#991b1b') score += 20;
      }
      return score;
    };

    const baseSeverity = getSeverityScore(tempVoxels);

    const checkStructureStable = (testVoxels) => {
      if (testVoxels.length === 0) return true;

      let groundY = Infinity;
      for (const v of testVoxels) if (v.position[1] < groundY) groundY = v.position[1];

      const voxelMap = new Map();
      const queue = [];
      for (const v of testVoxels) {
        const key = getKey(...v.position);
        const isGrounded = v.position[1] < 0.05 || v.position[1] <= groundY + TOLERANCE;
        voxelMap.set(key, { voxel: v, isConnected: isGrounded });
        if (isGrounded) queue.push(key);
      }

      let connectedCount = 0;
      const directions = [
        { dx: 0, dy: GRID, dz: 0 }, { dx: 0, dy: -GRID, dz: 0 },
        { dx: GRID, dy: 0, dz: 0 }, { dx: -GRID, dy: 0, dz: 0 },
        { dx: 0, dy: 0, dz: GRID }, { dx: 0, dy: 0, dz: -GRID }
      ];

      while (queue.length > 0) {
        const currKey = queue.shift();
        connectedCount++;
        const currNode = voxelMap.get(currKey);
        const [cx, cy, cz] = currNode.voxel.position;

        for (const d of directions) {
          const nKey = getKey(cx + d.dx, cy + d.dy, cz + d.dz);
          const nNode = voxelMap.get(nKey);
          if (nNode && !nNode.isConnected) {
            nNode.isConnected = true;
            queue.push(nKey);
          }
        }
      }

      if (connectedCount !== testVoxels.length) return false; // Schwebt!

      // Darf gelöscht werden, wenn es die Statik nicht noch schlimmer macht
      const newSeverity = getSeverityScore(testVoxels);
      return newSeverity <= baseSeverity;
    };

    let removedCount = 0;
    let i = 0;

    while (i < tempVoxels.length) {
      const candidate = tempVoxels[i];

      const isProtected = typeof sceneModels !== 'undefined' && sceneModels.some((m) =>
        m.type === 'TEST_WEIGHT'
        && Math.abs(m.position[0] - candidate.position[0]) < TOLERANCE
        && Math.abs(m.position[2] - candidate.position[2]) < TOLERANCE
        && Math.abs(m.position[1] - candidate.position[1]) < GRID * 1.5
      );

      if (isProtected) {
        i++;
        continue;
      }

      const testSet = tempVoxels.filter((_, index) => index !== i);

      if (checkStructureStable(testSet)) {
        tempVoxels = testSet;
        removedCount++;
      } else {
        i++;
      }
    }

    if (removedCount > 0) {
      setVoxels(tempVoxels);
      alert(`KI hat ${removedCount} überflüssige(n) Voxel entfernt!`);
    } else {
      alert('Die Struktur ist bereits optimiert.');
    }
  };

  const raiseStructureByOneStep = () => {
    const step = VOXEL_SIZE;
    setVoxels((prev) => prev.map((voxel) => ({
      ...voxel,
      position: [
        Number(voxel.position[0].toFixed(4)),
        Number((voxel.position[1] + step).toFixed(4)),
        Number(voxel.position[2].toFixed(4))
      ]
    })));
  };

  const sanitizeDropGlbUrl = (rawUrl) => sanitizeSceneGlbUrl(rawUrl);
  const getDropPositionOnGround = (clientX, clientY) => {
    const domCanvas = domCanvasRef.current; const camera = activeCameraRef.current;
    if (!domCanvas || !camera) return [0, 0, 0];
    const rect = domCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return [0, 0, 0];
    const pointer = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycasterRef.current.setFromCamera(pointer, camera);
    const hitPoint = new THREE.Vector3();
    const floorWorldY = -VOXEL_SIZE / 2 + floorOffset;
    const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -floorWorldY);
    const didHit = raycasterRef.current.ray.intersectPlane(floorPlane, hitPoint);
    if (!didHit) return [0, 0, 0];
    const root = contentRef.current;
    if (root) {
      root.updateMatrixWorld(true);
      root.worldToLocal(hitPoint);
      return [Number(hitPoint.x.toFixed(4)), 0, Number(hitPoint.z.toFixed(4))];
    }
    return [Number((hitPoint.x / globalScale).toFixed(4)), 0, Number((hitPoint.z / globalScale).toFixed(4))];
  };

  const removeAdjacentPaintedFaces = (position, currentFaces, scale = 1) => {
    const cleanedFaces = { ...currentFaces }; const currentVoxelSize = 0.075 * scale;
    const voxelMap = voxels.reduce((map, voxel) => { map[voxel.position.map(n => Number(n.toFixed(4))).join(',')] = voxel; return map; }, {});
    Object.entries(adjacentFaceLookup).forEach(([dir, face]) => {
      const [dx, dy, dz] = dir.split(',').map(Number);
      const neighborKey = [Number((position[0] - dx * currentVoxelSize).toFixed(4)), Number((position[1] - dy * currentVoxelSize).toFixed(4)), Number((position[2] - dz * currentVoxelSize).toFixed(4))].join(',');
      const neighbor = voxelMap[neighborKey];
      if (neighbor && (neighbor.scale || 1) === scale) delete cleanedFaces[`${neighbor.id}-${face}`];
    });
    return cleanedFaces;
  };

  const voxelExistsAt = (pos, excludeVoxels = voxels) => {
    const key = pos.map(n => Number(n.toFixed(4))).join(',');
    return excludeVoxels.some(v => v.position.map(n => Number(n.toFixed(4))).join(',') === key);
  };

  const cleanupUploadedModelUI = () => {
    setGlbUploadMode(false); setUserFile(null);
    setUserModelUrl((prev) => { if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev); return null; });
    setUserModelThumbUrl((prev) => { if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev); return null; });
    setIsCaptureMode(false);
  };

  const refetchPartLibrary = () => { setLibraryRefreshTrigger((prev) => prev + 1); };
  const getUploadModelName = () => {
    const fileName = String(userFile?.name || '').trim();
    if (fileName) return fileName.replace(/\.(gltf|glb)$/i, '');
    return `Prop-${Date.now()}`;
  };

  const sanitizeSceneGlbUrl = (rawUrl) => {
    const normalized = String(rawUrl || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, '').trim();
    if (normalized.startsWith('blob:')) return normalized;
    if (normalized.startsWith('https://fabets.builders/glb-proxy.php?url=')) {
      const encoded = normalized.split('?url=')[1] || '';
      try { const decoded = decodeURIComponent(encoded); if (!decoded.startsWith('https://fabets.builders/') || !/\.(glb|gltf)(\?|$)/i.test(decoded)) return null; return normalized; } catch { return null; }
    }
    if (!/\.(glb|gltf)(\?|$)/i.test(normalized)) return null;
    if (normalized.startsWith('https://fabets.builders/')) return normalized;
    if (typeof window !== 'undefined') {
      try {
        const abs = new URL(normalized, window.location.href).href;
        if (!/\.(glb|gltf)(\?|$)/i.test(abs)) return null;
        const host = new URL(abs).hostname.replace(/^www\./i, '');
        const here = window.location.hostname.replace(/^www\./i, '');
        if (host === here) return abs;
      } catch (e) {
        /* ignore */
      }
    }
    try {
      const u = new URL(normalized);
      const h = u.hostname.replace(/^www\./i, '');
      if (wpApiBaseUrl) {
        const base = new URL(/^https?:\/\//i.test(wpApiBaseUrl) ? wpApiBaseUrl : `https://${wpApiBaseUrl}`);
        const hb = base.hostname.replace(/^www\./i, '');
        if (h === hb) return normalized;
      }
    } catch (e) {
      return null;
    }
    return null;
  };

  useEffect(() => {
    Promise.all([
      fetch(publicAsset('data/fabets_catalog.json'))
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null),
      fetch(publicAsset('video/manifest.json'))
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null),
    ])
      .then(([catalogPayload, videoManifest]) => {
        if (catalogPayload == null || !catalogPayload.catalog) {
          console.warn('Data Mode catalog konnte nicht geladen werden, benutze Default-Katalog.');
        }
        let baseCatalog = catalogPayload?.catalog || DEFAULT_CATALOG;
        const vids = videoManifest?.videos;
        if (vids?.length) {
          baseCatalog = {
            ...baseCatalog,
            materials: mergeVideoManifestIntoMaterials(baseCatalog.materials, vids),
          };
        }
        setCatalog(baseCatalog);
        setCatalogJson(JSON.stringify(baseCatalog, null, 2));
      })
      .catch(() => {});

    fetch(publicAsset('textures/manifest.json'))
      .then((res) => res.ok ? res.json() : Promise.reject('Texture manifest not found'))
      .then((data) => { if (data.categories) setTextureCatalog(data); })
      .catch(() => console.warn('Texture manifest konnte nicht geladen werden, benutze Default-Texturen.'));
  }, []);

  useEffect(() => {
    setTextureThumbLoadFailed({});
  }, [textureCatalog]);

  const sceneRenderVisualSig = useMemo(
    () => sceneRenderGallery.map((s) => `${s.id}:${String(s.image).slice(0, 96)}`).join('|'),
    [sceneRenderGallery],
  );
  useEffect(() => {
    setSceneRenderImageFailed({});
  }, [sceneRenderVisualSig]);

  const subgroupModsSig = useMemo(() => subgroupModules.map((m) => m.id).join(','), [subgroupModules]);
  useEffect(() => {
    setSubgroupModThumbFailed({});
  }, [subgroupModsSig]);

  const onTextureMenuThumbError = useCallback((materialId) => {
    if (!materialId) return;
    setTextureThumbLoadFailed((p) => (p[materialId] ? p : { ...p, [materialId]: true }));
  }, []);

  const onSceneRenderGalleryImageError = useCallback((shotId) => {
    if (!shotId) return;
    setSceneRenderImageFailed((p) => (p[shotId] ? p : { ...p, [shotId]: true }));
  }, []);

  const onSubgroupModThumbError = useCallback((modId) => {
    if (!modId) return;
    setSubgroupModThumbFailed((p) => (p[modId] ? p : { ...p, [modId]: true }));
  }, []);

  const visibleSceneRenderShots = useMemo(
    () => sceneRenderGallery.filter((s) => !sceneRenderImageFailed[s.id]),
    [sceneRenderGallery, sceneRenderImageFailed],
  );

  useEffect(() => {
    let cancelled = false;
    if (pitchDemoRenderGalleryHydrated) return undefined;
    pitchDemoRenderGalleryHydrated = true;
    (async () => {
      try {
        const res = await fetch(publicAsset('pitch/render_manifest.json'), { cache: 'no-store' });
        if (!res.ok || cancelled) return;
        const data = await res.json();
        const items = Array.isArray(data?.items) ? data.items : [];
        const mapped = items
          .map((it) => {
            const file = String(it?.file || '').replace(/^\/+/, '');
            if (!file || !it?.id) return null;
            return {
              id: String(it.id),
              image: publicAsset(`pitch/renders/${file}`),
              createdAt: typeof it.createdAt === 'number' ? it.createdAt : Date.now(),
              hasAlpha: !!it.hasAlpha,
              pitchBundled: true,
            };
          })
          .filter(Boolean);
        if (!mapped.length || cancelled) return;
        setSceneRenderGallery((prev) => {
          const existing = new Set(prev.map((p) => p.id));
          const add = mapped.filter((m) => m.id && !existing.has(m.id));
          return add.length ? [...add, ...prev] : prev;
        });
      } catch (_) {}
    })();
    return () => { cancelled = true; };
  }, []);

  const handleTabChange = (tabId) => {
    setActiveTab(tabId);
    if (tabId === TABS.PROPS) setAppMode(APP_MODES.PROPS);
    else setAppMode(APP_MODES.STRUCTURE);
    setActiveColor(null);
    if (tabId !== TABS.MATERIALS) setTextureGalleryOpen(false);
  };

  useEffect(() => {
    if (!textureGalleryOpen) return;
    const onKey = (e) => {
      if (e.key === 'Escape') setTextureGalleryOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [textureGalleryOpen]);

  const subgroupModulesByCategory = useMemo(() => {
    const m = new Map();
    for (const mod of subgroupModules) {
      if (!m.has(mod.categoryId)) m.set(mod.categoryId, []);
      m.get(mod.categoryId).push(mod);
    }
    for (const arr of m.values()) {
      arr.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'de'));
    }
    return m;
  }, [subgroupModules]);

  const handleAddSubgroupCategory = useCallback(async () => {
    const name = newSubgroupCategoryName.trim();
    if (!name) return;
    const id = THREE.MathUtils.generateUUID();
    const row = { id, name };
    try {
      const next = [...subgroupCategories, row];
      const db = await openFabetsStudioIdb();
      await idbReplaceStoreContents(db, SUBGROUP_CATEGORIES_STORE, next);
      setSubgroupCategories(next);
      setSelectedSubgroupCategoryId(id);
      setNewSubgroupCategoryName('');
    } catch (e) {
      console.warn(e);
      alert('Untergruppe konnte nicht gespeichert werden.');
    }
  }, [newSubgroupCategoryName, subgroupCategories]);

  const handleDeleteSubgroupCategory = useCallback(async (catId) => {
    const nextMods = subgroupModules.filter((m) => m.categoryId !== catId);
    let nextCats = subgroupCategories.filter((c) => c.id !== catId);
    if (!nextCats.length) nextCats = [{ id: 'cat-default', name: 'Meine Baugruppen' }];
    try {
      const db = await openFabetsStudioIdb();
      await idbReplaceStoreContents(db, SUBGROUP_CATEGORIES_STORE, nextCats);
      await idbReplaceStoreContents(db, SUBGROUP_MODULES_STORE, nextMods);
      setSubgroupCategories(nextCats);
      setSubgroupModules(nextMods);
      setSelectedSubgroupCategoryId((prev) => (nextCats.some((c) => c.id === prev) ? prev : nextCats[0].id));
    } catch (e) {
      console.warn(e);
      alert('Löschen fehlgeschlagen.');
    }
  }, [subgroupCategories, subgroupModules]);

  const pushFullMenuLabelsToWp = useCallback(
    async (maps, { silent } = {}) => {
      if (!studioConfigEndpoint || !fabetsEffectiveApiKey) {
        if (!silent) {
          setWpSaveMessage(
            'Menü-Anzeigenamen: Server-URL oder API-Key fehlt (Session-Key unter Projects setzen oder REACT_APP_USDZ_MAIL_API_KEY im Build).',
          );
        }
        return null;
      }
      try {
        const data = await fabetsRestPutStudioConfig(studioConfigEndpoint, fabetsEffectiveApiKey, {
          catalogMaterialNames: maps.catalogMaterialNames || {},
          textureNames: maps.textureNames || {},
        });
        if (typeof data.updatedAt === 'number') setStudioPublicConfigUpdatedAt(data.updatedAt);
        if (!silent) {
          setWpSaveMessage('Menü-Anzeigenamen auf dem Server gespeichert (öffentlich für alle Clients nach Neu-Laden).');
        }
        return data;
      } catch (e) {
        const msg = e?.message || String(e);
        setWpSaveMessage(`Menü-Anzeigenamen: Server speichern fehlgeschlagen — ${msg}`);
        return null;
      }
    },
    [studioConfigEndpoint, fabetsEffectiveApiKey],
  );

  const applyFabetsSessionApiKey = useCallback(() => {
    try {
      const v = fabetsSessionApiKeyDraft.trim();
      if (!v) sessionStorage.removeItem(FABETS_SESSION_API_KEY_STORAGE);
      else sessionStorage.setItem(FABETS_SESSION_API_KEY_STORAGE, v);
      setFabetsSessionKeyVersion((n) => n + 1);
      setFabetsSessionApiKeyDraft('');
      setWpSaveMessage(
        v
          ? 'Fabets-API-Key für diese Registerkarte aktiv (Session). Uploads und gemeinsame Menü-Labels nutzen ihn.'
          : 'Sitzungs-API-Key entfernt; es gilt wieder der Build-Key (falls gesetzt).',
      );
    } catch {
      setWpSaveMessage('Session-Storage für API-Key nicht verfügbar.');
    }
  }, [fabetsSessionApiKeyDraft]);

  const reloadStudioMenuLabelsFromServer = useCallback(async () => {
    if (!studioConfigEndpoint) {
      setWpSaveMessage('WordPress-API-Basis-URL fehlt (REACT_APP_WP_API_BASE / REACT_APP_WP_URL).');
      return;
    }
    try {
      const res = await fetch(`${studioConfigEndpoint}?_t=${Date.now()}`, { cache: 'no-store' });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload?.error || `HTTP ${res.status}`);
      const parsed = parseStudioConfigGetResponse(payload);
      if (!parsed) throw new Error('Ungültige Server-Antwort');
      setMenuEditorDisplayNames(parsed.maps);
      setStudioPublicConfigUpdatedAt(parsed.updatedAt);
      await persistMenuEditorNamesToIdb(parsed.maps);
      setWpSaveMessage('Menü-Anzeigenamen vom Server geladen.');
    } catch (e) {
      setWpSaveMessage(`Menü-Anzeigenamen: Laden fehlgeschlagen — ${e?.message || e}`);
    }
  }, [studioConfigEndpoint]);

  const uploadCurrentMenuLabelsToServer = useCallback(async () => {
    await pushFullMenuLabelsToWp(menuEditorDisplayNamesRef.current, { silent: false });
  }, [pushFullMenuLabelsToWp]);

  /** Nach Menü-Editor (Umbenennen): IndexedDB aktualisieren — Refs folgen nach flushSync dem aktuellen React-State. */
  const persistSubgroupStoresToIdbFromRefs = useCallback(async () => {
    try {
      const db = await openFabetsStudioIdb();
      await idbReplaceStoreContents(db, SUBGROUP_CATEGORIES_STORE, subgroupCategoriesRef.current || []);
      await idbReplaceStoreContents(db, SUBGROUP_MODULES_STORE, subgroupModulesRef.current || []);
    } catch (e) {
      console.warn('Fabets: Baugruppen (IndexedDB) nach Menü-Editor konnte nicht geschrieben werden.', e);
    }
  }, []);

  /** Nach Menü-Editor (Anzeigenamen Material/Textur): in IndexedDB, bleibt über Sitzungen erhalten. */
  const persistLocalizedMenuLabels = useCallback(({ catalogMaterialId, textureItemId, displayName }) => {
    const resolved = displayName != null ? String(displayName).trim() : '';
    setMenuEditorDisplayNames((prev) => {
      const nextCat = { ...prev.catalogMaterialNames };
      const nextTex = { ...prev.textureNames };
      if (catalogMaterialId != null) {
        if (!resolved) delete nextCat[catalogMaterialId];
        else nextCat[catalogMaterialId] = resolved;
      }
      if (textureItemId != null) {
        if (!resolved) delete nextTex[textureItemId];
        else nextTex[textureItemId] = resolved;
      }
      const next = { catalogMaterialNames: nextCat, textureNames: nextTex };
      persistMenuEditorNamesToIdb(next).catch((e) => {
        console.warn('Fabets: Menü-Anzeigenamen (IndexedDB) speichern fehlgeschlagen.', e);
      });
      queueMicrotask(() => {
        pushFullMenuLabelsToWp(next, { silent: true });
      });
      return next;
    });
  }, [pushFullMenuLabelsToWp]);

  const handleSaveSelectedAsSubgroupModule = useCallback(async () => {
    if (!selectedVoxels.length) {
      alert('Bitte Voxel auswählen: links den Tab „Gruppen“ öffnen und in der Szene Voxel anklicken (Shift = mehrere). Klick auf den leeren Boden löscht die Auswahl.');
      return;
    }
    const catId = selectedSubgroupCategoryId || subgroupCategories[0]?.id;
    if (!catId) {
      alert('Bitte zuerst eine Untergruppe anlegen.');
      return;
    }
    const name = newSubgroupModuleName.trim() || `Modul ${new Date().toLocaleString('de-CH')}`;
    const snapshot = buildBaugruppeSnapshotFromSelectionIds(
      voxels,
      selectedVoxels,
      paintedFaces,
      sceneModels,
      sceneProps,
      pipeRuns,
    );
    if (!snapshot) {
      alert('Keine gültigen Voxel in der Auswahl.');
      return;
    }
    let snapshotThumb = '';
    try {
      const c = domCanvasRef.current;
      if (c && typeof c.toDataURL === 'function') snapshotThumb = c.toDataURL('image/jpeg', 0.8);
    } catch (err) { /* ignore */ }
    const row = {
      id: THREE.MathUtils.generateUUID(),
      categoryId: catId,
      name,
      createdAt: Date.now(),
      fullScene: false,
      thumbnail: snapshotThumb,
      voxels: snapshot.voxels,
      paintedFaces: snapshot.paintedFaces,
      sceneModels: snapshot.sceneModels,
      sceneProps: snapshot.sceneProps,
      pipeRuns: snapshot.pipeRuns,
    };
    try {
      const next = [...subgroupModules, row];
      const db = await openFabetsStudioIdb();
      await idbReplaceStoreContents(db, SUBGROUP_MODULES_STORE, next);
      setSubgroupModules(next);
      setNewSubgroupModuleName('');
    } catch (e) {
      console.warn(e);
      alert('Speichern fehlgeschlagen.');
    }
  }, [selectedVoxels, selectedSubgroupCategoryId, subgroupCategories, subgroupModules, voxels, paintedFaces, newSubgroupModuleName, sceneModels, sceneProps, pipeRuns]);

  const handleInsertSubgroupModule = useCallback((mod) => {
    if (!mod) return;
    const hasVoxels = Array.isArray(mod.voxels) && mod.voxels.length > 0;
    const hasOther =
      (mod.sceneModels?.length > 0) || (mod.sceneProps?.length > 0) || (mod.pipeRuns?.length > 0);
    if (!hasVoxels && !hasOther) return;
    const remapped = remapBaugruppeForInsert({
      voxels: mod.voxels || [],
      paintedFaces: mod.paintedFaces || {},
      sceneModels: mod.sceneModels || [],
      sceneProps: mod.sceneProps || [],
      pipeRuns: mod.pipeRuns || [],
    });
    setVoxels((prev) => [...prev, ...remapped.voxels]);
    setPaintedFaces((prev) => ({ ...prev, ...remapped.paintedFaces }));
    setSceneModels((prev) => [...prev, ...remapped.sceneModels]);
    setSceneProps((prev) => [...prev, ...remapped.sceneProps]);
    setPipeRuns((prev) => [...prev, ...remapped.pipeRuns]);
  }, []);

  const handleLinearDuplicateSelected = useCallback(() => {
    if (!selectedVoxels.length) {
      alert(
        'Bitte zuerst Voxel auswählen (Tab „Gruppen“, in der Szene mit Shift mehrere anklicken). Klick auf leeren Boden löscht die Auswahl.',
      );
      return;
    }
    const copies = Math.min(48, Math.max(1, Math.floor(Number(linearDupCount) || 1)));
    const snapshot = buildBaugruppeSnapshotFromSelectionIds(
      voxels,
      selectedVoxels,
      paintedFaces,
      sceneModels,
      sceneProps,
      pipeRuns,
    );
    if (!snapshot?.voxels?.length) {
      alert('Auswahl konnte nicht dupliziert werden (keine gültigen Voxel).');
      return;
    }
    const idSet = new Set(selectedVoxels);
    const bbox0 = axisBoundsFromVoxels(voxels, idSet);
    const axisLetter = String(linearDupAxis).replace(/^[+-]/, '').toLowerCase();
    const span = baugruppeSpanAlongAxisChar(bbox0, axisLetter === 'y' ? 'y' : axisLetter === 'z' ? 'z' : 'x');
    const sign = String(linearDupAxis).startsWith('-') ? -1 : 1;
    const sx = axisLetter === 'x' ? sign * span : 0;
    const sy = axisLetter === 'y' ? sign * span : 0;
    const sz = axisLetter === 'z' ? sign * span : 0;

    let addVoxels = [];
    let addFaces = {};
    let addModels = [];
    let addProps = [];
    let addPipes = [];
    for (let k = 1; k <= copies; k += 1) {
      const shifted = translateBaugruppeSnapshot(snapshot, sx * k, sy * k, sz * k);
      const rem = remapBaugruppeForInsert(shifted);
      addVoxels = addVoxels.concat(rem.voxels);
      addFaces = { ...addFaces, ...rem.paintedFaces };
      addModels = addModels.concat(rem.sceneModels);
      addProps = addProps.concat(rem.sceneProps);
      addPipes = addPipes.concat(rem.pipeRuns);
    }

    setVoxels((prev) => [...prev, ...addVoxels]);
    setPaintedFaces((prev) => ({ ...prev, ...addFaces }));
    setSceneModels((prev) => [...prev, ...addModels]);
    setSceneProps((prev) => [...prev, ...addProps]);
    setPipeRuns((prev) => [...prev, ...addPipes]);
  }, [
    selectedVoxels,
    voxels,
    paintedFaces,
    sceneModels,
    sceneProps,
    pipeRuns,
    linearDupAxis,
    linearDupCount,
  ]);

  const copySelectedVoxelGroupToClipboard = useCallback(() => {
    if (!selectedVoxels.length) {
      alert(
        'Bitte zuerst Voxel auswählen (Tab „Gruppen“, in der Szene mit Shift mehrere anklicken). Klick auf leeren Boden löscht die Auswahl.',
      );
      return;
    }
    const snapshot = buildBaugruppeSnapshotFromSelectionIds(
      voxels,
      selectedVoxels,
      paintedFaces,
      sceneModels,
      sceneProps,
      pipeRuns,
    );
    if (!snapshot?.voxels?.length) {
      alert('Auswahl konnte nicht kopiert werden (keine gültigen Voxel).');
      return;
    }
    voxelClipboardRef.current = snapshot;
    setWpSaveMessage(
      `Zwischenablage: ${snapshot.voxels.length} Voxel (Materialien / Props im Umfeld) — gleiche Achse wie „linear duplizieren“.`,
    );
  }, [selectedVoxels, voxels, paintedFaces, sceneModels, sceneProps, pipeRuns]);

  const pasteVoxelClipboard = useCallback(() => {
    const snap = voxelClipboardRef.current;
    if (!snap?.voxels?.length) {
      alert('Zwischenablage leer — zuerst „Auswahl kopieren“.');
      return;
    }
    const idSet = new Set(snap.voxels.map((v) => v.id));
    const bbox0 = axisBoundsFromVoxels(snap.voxels, idSet);
    const axisLetter = String(linearDupAxis).replace(/^[+-]/, '').toLowerCase();
    const span = baugruppeSpanAlongAxisChar(bbox0, axisLetter === 'y' ? 'y' : axisLetter === 'z' ? 'z' : 'x');
    const sign = String(linearDupAxis).startsWith('-') ? -1 : 1;
    const sx = axisLetter === 'x' ? sign * span : 0;
    const sy = axisLetter === 'y' ? sign * span : 0;
    const sz = axisLetter === 'z' ? sign * span : 0;
    const shifted = translateBaugruppeSnapshot(snap, sx, sy, sz);
    const rem = remapBaugruppeForInsert(shifted);
    setVoxels((prev) => [...prev, ...rem.voxels]);
    setPaintedFaces((prev) => ({ ...prev, ...rem.paintedFaces }));
    setSceneModels((prev) => [...prev, ...rem.sceneModels]);
    setSceneProps((prev) => [...prev, ...rem.sceneProps]);
    setPipeRuns((prev) => [...prev, ...rem.pipeRuns]);
    setWpSaveMessage('Zwischenablage eingefügt.');
  }, [linearDupAxis]);

  useEffect(() => {
    const onKey = (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      const tgt = String(e.target?.tagName || '').toLowerCase();
      if (tgt === 'input' || tgt === 'textarea' || e.target?.isContentEditable) return;
      if (activeTabRef.current !== TABS.GROUPS) return;
      const k = String(e.key || '').toLowerCase();
      if (k === 'c') {
        e.preventDefault();
        copySelectedVoxelGroupToClipboard();
      } else if (k === 'v') {
        e.preventDefault();
        pasteVoxelClipboard();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [copySelectedVoxelGroupToClipboard, pasteVoxelClipboard]);

  const handleDeleteSubgroupModule = useCallback(async (modId) => {
    const target = subgroupModules.find((m) => m.id === modId);
    if (target?.pitchBundled) {
      alert('Dieses Modul ist ein mitgeliefertes Beispiel und kann hier nicht gelöscht werden.');
      return;
    }
    const next = subgroupModules.filter((m) => m.id !== modId);
    try {
      const db = await openFabetsStudioIdb();
      await idbReplaceStoreContents(db, SUBGROUP_MODULES_STORE, next);
      setSubgroupModules(next);
    } catch (e) {
      console.warn(e);
      alert('Löschen fehlgeschlagen.');
    }
  }, [subgroupModules]);

  const applyCatalogJson = () => {
    try {
      const parsed = JSON.parse(catalogJson);
      if (!parsed || typeof parsed !== 'object') throw new Error('invalid');
      setCatalog(parsed);
      alert('Katalog aktualisiert');
    } catch (err) {
      alert('Ungueltiges JSON');
    }
  };

  const addSceneModelAndStartDrag = useCallback((finalUrl, menuPropId = null, sourceId = null) => {
    if (!finalUrl) {
      console.warn('addSceneModelAndStartDrag: Ungueltige Modell-URL, Abbruch.');
      return;
    }
    setActiveTab(TABS.PROPS);
    setAppMode(APP_MODES.PROPS);
    setActiveTool(TOOLS.PLACE_PART);
    if (menuPropId != null) setActiveMenuProp(menuPropId);
    if (sourceId != null) setSourceMenuId(sourceId);
    const newId = Date.now() + Math.random();
    
    const startPos = (() => {
      // WICHTIG: Nur die Voxel-Struktur als Referenz nehmen.
      // Niemals exportGroup/contentRoot fuer Spawn verwenden, da diese auch
      // bereits platzierte Props enthalten koennen und dadurch den Mittelpunkt
      // auf eine falsche "Sammelstelle" verschieben.
      if (Array.isArray(voxels) && voxels.length > 0) {
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (const voxel of voxels) {
          const p = voxel?.position;
          if (!Array.isArray(p) || p.length < 3) continue;
          minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
          minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
          minZ = Math.min(minZ, p[2]); maxZ = Math.max(maxZ, p[2]);
        }
        if (Number.isFinite(minX) && Number.isFinite(maxX)) {
          return [
            Number((((minX + maxX) * 0.5)).toFixed(4)),
            Number((maxY + VOXEL_SIZE * 0.9).toFixed(4)),
            Number((((minZ + maxZ) * 0.5)).toFixed(4))
          ];
        }
      }
      return [0, Number((VOXEL_SIZE * 0.9).toFixed(4)), 0];
    })();

    const newModel = {
      id: newId,
      url: finalUrl,
      position: startPos,
      quaternion: [0, 0, 0, 1],
      rotationSteps: [0, 0, 0],
      transformIndex: 0,
      color: null,
      librarySurfaceMaterial: null,
      librarySurfacePlanarRotationSteps: 0,
      placementMode: 'menu_part',
      partLibrarySourceId: sourceId != null ? String(sourceId) : null,
    };
    setSceneModels((prev) => {
      const next = [...prev, newModel];
      sceneModelsRef.current = next;
      return next;
    });
    setLoadingPropId(null);
    selectedSceneModelIdRef.current = newId;
    setSelectedSceneModelId(newId);
    // Gezielter Platziermodus: folgt der Maus in der Szene, Klick setzt final.
    setActiveModelId(newId);
    setPendingPlacementModelId(newId);
    setPartPlacementUi({ active: true, ready: false, snapped: false });
    modelDragStateRef.current = { isDragging: false, modelId: null, pointerId: null };
  }, [voxels]);

  useEffect(() => {
    const handleAddBauteilToScene = (event) => {
      const rawGlbUrl = String(event?.detail?.glbUrl || '').trim();
      let finalUrl = sanitizeSceneGlbUrl(rawGlbUrl);
      // Fallback: Proxy-URL aus dem Part-Menu direkt akzeptieren, falls strenger Sanitizer fehlschlaegt.
      if (!finalUrl && rawGlbUrl.startsWith('https://fabets.builders/') && /(glb-proxy\.php\?url=|\.glb(\?|$)|\.gltf(\?|$))/i.test(rawGlbUrl)) {
        finalUrl = rawGlbUrl;
      }
      const menuPropId = event?.detail?.modelId ?? null;
      const sourceId = event?.detail?.sourceMenuId ?? event?.detail?.modelId ?? null;
      if (sourceId != null) setSourceMenuId(sourceId);
      if (!finalUrl) {
        console.warn('addBauteilToScene: Modell-URL konnte nicht validiert werden.', rawGlbUrl);
        return;
      }
      addSceneModelAndStartDrag(finalUrl, menuPropId, sourceId);
    };
    window.addEventListener('addBauteilToScene', handleAddBauteilToScene);
    return () => window.removeEventListener('addBauteilToScene', handleAddBauteilToScene);
  }, [addSceneModelAndStartDrag]);

  const updateSceneModel = (modelId, updater) => {
    setSceneModels((prev) => prev.map((model) => {
      if (model.id !== modelId) return model;
      return updater(model);
    }));
  };

  const applySwatchColorToSceneProps = useCallback((propId) => {
    if (activeColor == null) return;
    const nextColor = activeColor === PAINT_CLEAR ? null : activeColor;
    setSceneProps((prev) => {
      const root = prev.find((p) => p.id === propId);
      if (!root || !Array.isArray(root.position) || root.position.length < 3) {
        return prev.map((p) => (p.id === propId ? { ...p, color: nextColor } : p));
      }
      if (!isMirrorXActive && !isMirrorZActive) {
        return prev.map((p) => (p.id === propId ? { ...p, color: nextColor } : p));
      }
      const keys = new Set(expandSymmetricWorldPositions(root.position, isMirrorXActive, isMirrorZActive).map(posKey4));
      return prev.map((p) => {
        if (p.type !== root.type) return p;
        if (!Array.isArray(p.position) || p.position.length < 3) return p;
        return keys.has(posKey4(p.position)) ? { ...p, color: nextColor } : p;
      });
    });
  }, [activeColor, isMirrorXActive, isMirrorZActive]);

  const applySwatchColorToSceneModels = useCallback((modelId) => {
    if (activeColor == null) return;
    const nextColor = activeColor === PAINT_CLEAR ? null : activeColor;
    setSceneModels((prev) => {
      const root = prev.find((m) => m.id === modelId);
      if (!root || !Array.isArray(root.position) || root.position.length < 3) {
        return prev.map((m) => (m.id === modelId ? { ...m, color: nextColor, librarySurfaceMaterial: null, librarySurfacePlanarRotationSteps: 0 } : m));
      }
      if (!isMirrorXActive && !isMirrorZActive) {
        return prev.map((m) => (m.id === modelId ? { ...m, color: nextColor, librarySurfaceMaterial: null, librarySurfacePlanarRotationSteps: 0 } : m));
      }
      const keys = new Set(expandSymmetricWorldPositions(root.position, isMirrorXActive, isMirrorZActive).map(posKey4));
      const rootUrl = String(root.url || '');
      const rootType = root.type;
      return prev.map((m) => {
        if (!Array.isArray(m.position) || m.position.length < 3) return m;
        if (m.type !== rootType) return m;
        if (rootUrl && String(m.url || '') !== rootUrl) return m;
        return keys.has(posKey4(m.position)) ? { ...m, color: nextColor, librarySurfaceMaterial: null, librarySurfacePlanarRotationSteps: 0 } : m;
      });
    });
  }, [activeColor, isMirrorXActive, isMirrorZActive]);

  const applySwatchColorToPipeRun = useCallback((pipeId) => {
    if (activeColor == null) return;
    const nextColor = activeColor === PAINT_CLEAR ? null : activeColor;
    setPipeRuns((prev) => {
      const root = prev.find((r) => r.id === pipeId);
      if (!root || !Array.isArray(root.a) || root.a.length < 3 || !Array.isArray(root.b) || root.b.length < 3) {
        return prev.map((r) => (r.id === pipeId ? { ...r, color: nextColor } : r));
      }
      if (!isMirrorXActive && !isMirrorZActive) {
        return prev.map((r) => (r.id === pipeId ? { ...r, color: nextColor } : r));
      }
      const transforms = [[false, false]];
      if (isMirrorXActive) transforms.push([true, false]);
      if (isMirrorZActive) transforms.push([false, true]);
      if (isMirrorXActive && isMirrorZActive) transforms.push([true, true]);
      const matchKeys = new Set();
      for (const [mx, mz] of transforms) {
        const pa = mirrorWorldPositionXZ(root.a, mx, mz);
        const pb = mirrorWorldPositionXZ(root.b, mx, mz);
        matchKeys.add(`${posKey4(pa)}|${posKey4(pb)}`);
        matchKeys.add(`${posKey4(pb)}|${posKey4(pa)}`);
      }
      return prev.map((r) => {
        if (!r.a || !r.b || r.a.length < 3 || r.b.length < 3) return r;
        const k0 = `${posKey4(r.a)}|${posKey4(r.b)}`;
        const k1 = `${posKey4(r.b)}|${posKey4(r.a)}`;
        if (matchKeys.has(k0) || matchKeys.has(k1)) return { ...r, color: nextColor };
        return r;
      });
    });
  }, [activeColor, isMirrorXActive, isMirrorZActive]);

  const handlePipeRunPaintPointer = useCallback(
    (event, pipeId) => {
      if (!isPaintMode || activeColor == null) return;
      if (event?.stopPropagation) event.stopPropagation();
      applySwatchColorToPipeRun(pipeId);
    },
    [isPaintMode, activeColor, applySwatchColorToPipeRun]
  );

  const applyHingeTransformToSlave = useCallback((masterModel, slaveModel) => {
    const link = slaveModel?.hingeLink;
    if (!link?.active || !masterModel) return slaveModel;
    const masterPos = Array.isArray(masterModel.position) ? masterModel.position : [0, 0, 0];
    const masterQuatArr = Array.isArray(masterModel.quaternion) ? masterModel.quaternion : [0, 0, 0, 1];
    const offsetArr = Array.isArray(link.offset) ? link.offset : [0, 0, 0];
    const axis = String(link.axis || 'y').toLowerCase();
    const angleDeg = Number.isFinite(link.angleDeg) ? link.angleDeg : 0;

    const masterQuat = new THREE.Quaternion(masterQuatArr[0], masterQuatArr[1], masterQuatArr[2], masterQuatArr[3]).normalize();
    const localAxis = axis === 'x' ? new THREE.Vector3(1, 0, 0) : (axis === 'z' ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0));
    const relativeQuat = new THREE.Quaternion().setFromAxisAngle(localAxis, THREE.MathUtils.degToRad(angleDeg));
    const desiredQuat = masterQuat.clone().multiply(relativeQuat).normalize();

    const offsetLocal = new THREE.Vector3(offsetArr[0] || 0, offsetArr[1] || 0, offsetArr[2] || 0);
    const offsetWorld = offsetLocal.applyQuaternion(masterQuat);
    const desiredPos = [
      Number((masterPos[0] + offsetWorld.x).toFixed(4)),
      Number((masterPos[1] + offsetWorld.y).toFixed(4)),
      Number((masterPos[2] + offsetWorld.z).toFixed(4))
    ];
    const desiredQuatArr = [
      Number(desiredQuat.x.toFixed(6)),
      Number(desiredQuat.y.toFixed(6)),
      Number(desiredQuat.z.toFixed(6)),
      Number(desiredQuat.w.toFixed(6))
    ];

    const prevPos = Array.isArray(slaveModel.position) ? slaveModel.position : [0, 0, 0];
    const prevQuat = Array.isArray(slaveModel.quaternion) ? slaveModel.quaternion : [0, 0, 0, 1];
    const samePos = Math.abs(prevPos[0] - desiredPos[0]) < 0.0001 && Math.abs(prevPos[1] - desiredPos[1]) < 0.0001 && Math.abs(prevPos[2] - desiredPos[2]) < 0.0001;
    const sameQuat = Math.abs(prevQuat[0] - desiredQuatArr[0]) < 0.0001 && Math.abs(prevQuat[1] - desiredQuatArr[1]) < 0.0001 && Math.abs(prevQuat[2] - desiredQuatArr[2]) < 0.0001 && Math.abs(prevQuat[3] - desiredQuatArr[3]) < 0.0001;
    if (samePos && sameQuat) return slaveModel;
    return {
      ...slaveModel,
      position: desiredPos,
      quaternion: desiredQuatArr
    };
  }, []);

  const selectedSceneModel = useMemo(
    () => sceneModels.find((model) => model.id === selectedSceneModelId) || null,
    [sceneModels, selectedSceneModelId]
  );

  const selectedHingeAxis = useMemo(
    () => selectedSceneModel?.hingeLink?.axis || selectedSceneModel?.hinge?.axis || 'y',
    [selectedSceneModel]
  );

  const markSelectedAsHingeHalf = useCallback(() => {
    if (!selectedSceneModelId) return;
    setSceneModels((prev) => prev.map((model) => {
      if (model.id !== selectedSceneModelId) return model;
      return {
        ...model,
        hinge: {
          enabled: true,
          axis: model?.hinge?.axis || 'y'
        }
      };
    }));
  }, [selectedSceneModelId]);

  const setSelectedHingeAxis = useCallback((axis) => {
    if (!selectedSceneModelId) return;
    const nextAxis = String(axis || 'y').toLowerCase();
    setSceneModels((prev) => prev.map((model) => {
      if (model.id !== selectedSceneModelId) return model;
      const nextLink = model.hingeLink ? { ...model.hingeLink, axis: nextAxis } : model.hingeLink;
      return {
        ...model,
        hinge: { enabled: true, axis: nextAxis },
        hingeLink: nextLink
      };
    }));
  }, [selectedSceneModelId]);

  const createHingePair = useCallback(() => {
    if (!hingePairSourceId || !selectedSceneModelId || hingePairSourceId === selectedSceneModelId) return;
    setSceneModels((prev) => {
      const source = prev.find((model) => model.id === hingePairSourceId);
      if (!source) return prev;
      const axis = String(source?.hinge?.axis || 'y').toLowerCase();
      const next = prev.map((model) => {
        if (model.id !== selectedSceneModelId) return model;
        const linked = {
          ...model,
          hinge: { enabled: true, axis },
          hingeLink: {
            active: true,
            masterId: hingePairSourceId,
            axis,
            angleDeg: Number.isFinite(model?.hingeLink?.angleDeg) ? model.hingeLink.angleDeg : 0,
            offset: [0, 0, 0]
          }
        };
        return applyHingeTransformToSlave(source, linked);
      });
      return next;
    });
    setHingePairSourceId(null);
  }, [hingePairSourceId, selectedSceneModelId, applyHingeTransformToSlave]);

  const clearSelectedHingePair = useCallback(() => {
    if (!selectedSceneModelId) return;
    setSceneModels((prev) => prev.map((model) => {
      if (model.id !== selectedSceneModelId) return model;
      const next = { ...model };
      delete next.hingeLink;
      return next;
    }));
  }, [selectedSceneModelId]);

  const setSelectedHingeAngle = useCallback((angleDeg) => {
    if (!selectedSceneModelId) return;
    const nextDeg = Number(angleDeg);
    setSceneModels((prev) => prev.map((model) => {
      if (model.id !== selectedSceneModelId || !model.hingeLink) return model;
      return {
        ...model,
        hingeLink: {
          ...model.hingeLink,
          angleDeg: nextDeg
        }
      };
    }));
  }, [selectedSceneModelId]);

  useEffect(() => {
    setSceneModels((prev) => {
      const byId = new Map(prev.map((model) => [model.id, model]));
      let changed = false;
      const next = prev.map((model) => {
        const link = model?.hingeLink;
        if (!link?.active || !link.masterId) return model;
        const master = byId.get(link.masterId);
        if (!master) return model;
        const updated = applyHingeTransformToSlave(master, model);
        if (updated !== model) changed = true;
        return updated;
      });
      if (!changed) return prev;
      sceneModelsRef.current = next;
      return next;
    });
  }, [sceneModels, applyHingeTransformToSlave]);

  const clampPartLocalPosition = (localPos) => {
    if (!localPos || !Array.isArray(voxels) || voxels.length === 0) return localPos;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const voxel of voxels) {
      const p = voxel?.position;
      if (!Array.isArray(p) || p.length < 3) continue;
      minX = Math.min(minX, p[0]);
      minY = Math.min(minY, p[1]);
      minZ = Math.min(minZ, p[2]);
      maxX = Math.max(maxX, p[0]);
      maxY = Math.max(maxY, p[1]);
      maxZ = Math.max(maxZ, p[2]);
    }
    if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return localPos;
    const pad = Math.max(VOXEL_SIZE * 8, 0.6);
    localPos.x = THREE.MathUtils.clamp(localPos.x, minX - pad, maxX + pad);
    localPos.y = THREE.MathUtils.clamp(localPos.y, 0, maxY + pad);
    localPos.z = THREE.MathUtils.clamp(localPos.z, minZ - pad, maxZ + pad);
    return localPos;
  };

  /** Gleiche Voxel-Snap-Auswahl wie GLB: optional alle Treffer unter excludeObjectRoot (z. B. gezogenes Teil) ignorieren.
   *  Nur visible=false reicht in Three r164 nicht — Meshes werden weiter geraycastet. */
  const pickPrimaryVoxelSnapHit = (contentRoot, raycaster, excludeObjectRoot) => {
    if (!contentRoot || !raycaster) return null;
    const allHits = raycaster.intersectObjects([...contentRoot.children], true);
    const filtered = excludeObjectRoot
      ? allHits.filter((h) => {
        for (let n = h.object; n; n = n.parent) {
          if (n === excludeObjectRoot) return false;
        }
        return true;
      })
      : allHits;
    let snapIntersections = filtered.filter((hit) => isSnapTargetHit(hit));
    const getHitFlags = (hit) => {
      let node = hit?.object;
      let sawVoxel = false;
      let sawSnapSurface = false;
      while (node) {
        const data = node.userData || {};
        if (data.isVoxel) sawVoxel = true;
        if (data.isSocket || data.isSnapSocket || data.isSnapSurface || data.snapTarget) sawSnapSurface = true;
        node = node.parent;
      }
      return { sawSnapSurface, sawVoxel };
    };
    const voxelHits = snapIntersections.filter((hit) => getHitFlags(hit).sawVoxel);
    snapIntersections = voxelHits;

    if (Array.isArray(voxels) && voxels.length > 0) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (const voxel of voxels) {
        const p = voxel?.position;
        if (!Array.isArray(p) || p.length < 3) continue;
        minX = Math.min(minX, p[0]); minY = Math.min(minY, p[1]); minZ = Math.min(minZ, p[2]);
        maxX = Math.max(maxX, p[0]); maxY = Math.max(maxY, p[1]); maxZ = Math.max(maxZ, p[2]);
      }
      if (Number.isFinite(minX) && Number.isFinite(maxX)) {
        const centerLocal = new THREE.Vector3((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
        const centerWorld = centerLocal.clone();
        contentRoot.localToWorld(centerWorld);
        const sizeX = maxX - minX;
        const sizeY = maxY - minY;
        const sizeZ = maxZ - minZ;
        const maxRadius = Math.max(VOXEL_SIZE * 12 * globalScale, Math.max(sizeX, sizeY, sizeZ) * globalScale * 2.2);
        const maxRadiusSq = maxRadius * maxRadius;
        const structureScoped = snapIntersections.filter((hit) => hit.point.distanceToSquared(centerWorld) <= maxRadiusSq);
        if (structureScoped.length > 0) {
          const primary = snapIntersections[0];
          const primaryKept = structureScoped.some((h) => h === primary);
          if (primaryKept) snapIntersections = structureScoped;
        }
      }
    }

    if (snapIntersections.length === 0 && voxelHits.length > 0) {
      snapIntersections = voxelHits;
    }
    return snapIntersections[0] || null;
  };

  const applySceneModelDrag = (modelId, event) => {
    const camera = activeCameraRef.current;
    const contentRoot = contentRef.current;
    if (!camera || !contentRoot) return;
    const client = getClientPoint(event);
    if (!client) return;

    const pointer = getPointerFromEvent(event);
    if (!pointer) return;

    const temp = tempSnapVectorsRef.current;
    temp.pointer.set(pointer.x, pointer.y);
    raycasterRef.current.setFromCamera(temp.pointer, camera);
    const currentModel = sceneModelsRef.current.find((model) => model.id === modelId);
    if (!currentModel) return;
    // Nur frisch aus dem Menü (menu_part): Propvoxel-Snap. PLACE_PART-Tool allein gilt NICHT —
    // sonst werden bereits platzierte Teile falsch behandelt und springen / verlieren Auswahl-Verhalten.
    const isPartPlacement = currentModel?.placementMode === 'menu_part';

    if (currentModel.type === 'TEST_WEIGHT') {
      const GRID = 0.075;
      let weightRoot = null;
      const idStr = String(modelId);
      contentRoot.traverse((node) => {
        const mid = node?.userData?.modelId;
        if (weightRoot == null && mid != null && String(mid) === idStr) weightRoot = node;
      });
      const hit = pickPrimaryVoxelSnapHit(contentRoot, raycasterRef.current, weightRoot);
      if (hit && getHitWorldNormal(hit, temp.worldNormal, temp.normalMatrix)) {
        const normal = temp.worldNormal;
        const px = hit.point.x - normal.x * 0.001;
        const py = hit.point.y - normal.y * 0.001;
        const pz = hit.point.z - normal.z * 0.001;
        const voxelCenterX = Math.round(px / GRID) * GRID;
        const voxelCenterY = Math.round(py / GRID) * GRID;
        const voxelCenterZ = Math.round(pz / GRID) * GRID;
        const worldPos = new THREE.Vector3(
          voxelCenterX + normal.x * (GRID / 2),
          voxelCenterY + normal.y * (GRID / 2),
          voxelCenterZ + normal.z * (GRID / 2)
        );
        const localPos = worldPos.clone();
        contentRoot.updateMatrixWorld(true);
        contentRoot.worldToLocal(localPos);
        updateSceneModel(modelId, (model) => ({
          ...model,
          position: [
            Number(localPos.x.toFixed(4)),
            Number(localPos.y.toFixed(4)),
            Number(localPos.z.toFixed(4))
          ]
        }));
        setSnapHighlight((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }
      const clientPoint = getClientPoint(event);
      if (!clientPoint) return;
      const groundPos = getDropPositionOnGround(clientPoint.clientX, clientPoint.clientY);
      updateSceneModel(modelId, (model) => ({
        ...model,
        position: [
          Number(groundPos[0].toFixed(4)),
          Number(groundPos[1].toFixed(4)),
          Number(groundPos[2].toFixed(4))
        ]
      }));
      setSnapHighlight((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }

    let activeObj = null;
    contentRoot.traverse((node) => {
      const mid = node?.userData?.modelId;
      if (!activeObj && mid != null && String(mid) === String(modelId)) activeObj = node;
    });
    if (isPartPlacement) {
      setPartPlacementUi((prev) => (prev.ready === !!activeObj ? prev : { ...prev, active: true, ready: !!activeObj }));
    }

    const hit = pickPrimaryVoxelSnapHit(contentRoot, raycasterRef.current, activeObj);

    if (!hit) {
      setSnapHighlight((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      if (isPartPlacement) {
        setPartPlacementUi((prev) => ({ ...prev, active: true, snapped: false }));
      }
      // Kein Fallback-Teleport mehr (ray.origin + 1.5m): platzierte GLBs sonst "springen weg".
      return;
    }

    let voxelObject = hit.object;
    while (voxelObject && !voxelObject.userData?.isVoxel) { voxelObject = voxelObject.parent; }
    let hitNode = hit.object;
    let isSocketSurfaceHit = false;
    while (hitNode) {
      const data = hitNode.userData || {};
      if (data.isSocket || data.isSnapSocket || data.isSnapSurface || data.snapTarget) {
        isSocketSurfaceHit = true;
        break;
      }
      hitNode = hitNode.parent;
    }

    let highlightSize = VOXEL_SIZE * globalScale * 0.92;
    if (getHitWorldNormal(hit, temp.worldNormal, temp.normalMatrix)) {
      let hitVoxelId = null;
      let voxelIdNode = hit.object;
      while (voxelIdNode) {
        if (voxelIdNode?.userData?.voxelId != null) {
          hitVoxelId = voxelIdNode.userData.voxelId;
          break;
        }
        voxelIdNode = voxelIdNode.parent;
      }
      let hitVoxel = hitVoxelId != null ? voxels.find((voxel) => voxel.id === hitVoxelId) : null;

      // Fallback: wenn kein voxelId am Hit-Hierarchiepfad hängt, nächstes
      // Voxelzentrum zum Hitpunkt in lokalen Koordinaten bestimmen.
      if (!hitVoxel && Array.isArray(voxels) && voxels.length > 0) {
        const hitLocal = hit.point.clone();
        contentRoot.updateMatrixWorld(true);
        contentRoot.worldToLocal(hitLocal);
        let bestVoxel = null;
        let bestDistSq = Infinity;
        for (const voxel of voxels) {
          const p = voxel?.position;
          if (!Array.isArray(p) || p.length < 3) continue;
          const dx = hitLocal.x - p[0];
          const dy = hitLocal.y - p[1];
          const dz = hitLocal.z - p[2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestDistSq) {
            bestDistSq = d2;
            bestVoxel = voxel;
          }
        }
        const maxDist = VOXEL_SIZE * 1.25;
        if (bestVoxel && bestDistSq <= maxDist * maxDist) hitVoxel = bestVoxel;
      }

      if (isPartPlacement && (hitVoxel || voxelObject)) {
        const voxelScale = hitVoxel?.scale || 1;
        const voxelSizeWorld = VOXEL_SIZE * voxelScale * globalScale;
        highlightSize = voxelSizeWorld * 0.92;
        if (hitVoxel) {
          temp.voxelCenterWorld.set(hitVoxel.position[0], hitVoxel.position[1], hitVoxel.position[2]);
          contentRoot.localToWorld(temp.voxelCenterWorld);
        } else {
          voxelObject.getWorldPosition(temp.voxelCenterWorld);
        }
        // Normale vom Raycast-Treffer nutzen (getHitWorldNormal oben), nicht (hitPoint - voxelCenter):
        // Letzteres waehlt die falsche Achse bei gedrehten Voxeln / grossen Snap-Meshes → Prop "springt".
        {
          const ax = Math.abs(temp.worldNormal.x);
          const ay = Math.abs(temp.worldNormal.y);
          const az = Math.abs(temp.worldNormal.z);
          if (ax >= ay && ax >= az) temp.worldNormal.set(Math.sign(temp.worldNormal.x) || 1, 0, 0);
          else if (az >= ax && az >= ay) temp.worldNormal.set(0, 0, Math.sign(temp.worldNormal.z) || 1);
          else temp.worldNormal.set(0, Math.sign(temp.worldNormal.y) || 1, 0);
        }
        temp.worldPosition.copy(temp.voxelCenterWorld);
        // Propvoxel (gleiches Volumen wie Strukturvoxel):
        // Zentrum liegt eine ganze Voxelgroesse vom Voxelzentrum entfernt.
        temp.worldPosition.addScaledVector(temp.worldNormal, voxelSizeWorld);
      } else if (isSocketSurfaceHit) {
        if (getFaceCenterWorld(hit, temp.faceCenterLocal, temp.faceCenterWorld)) temp.worldPosition.copy(temp.faceCenterWorld);
        else temp.worldPosition.copy(hit.point);
      } else if (voxelObject && hitVoxel) {
        const voxelSizeWorld = VOXEL_SIZE * (hitVoxel.scale || 1) * globalScale;
        highlightSize = voxelSizeWorld * 0.92;
        voxelObject.getWorldPosition(temp.voxelCenterWorld);
        const isShiftPressed = event && event.shiftKey === true;
        const offsetDistance = isShiftPressed ? voxelSizeWorld : (voxelSizeWorld / 2);
        temp.worldPosition.copy(temp.voxelCenterWorld);
        temp.worldPosition.addScaledVector(temp.worldNormal, offsetDistance);
      } else if (getFaceCenterWorld(hit, temp.faceCenterLocal, temp.faceCenterWorld)) {
        temp.worldPosition.copy(temp.faceCenterWorld);
      } else { temp.worldPosition.copy(hit.point); }
    } else { temp.worldPosition.copy(hit.point); }

    // Stabiler, gecachter Oberflaechen-Offset: verhindert Einsinken ohne pro-Frame Kostenexplosion.
    if (!isPartPlacement && activeObj && temp.worldNormal.lengthSq() > 0.0001) {
      const n = temp.worldNormal.clone().normalize();
      const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
      const normalAxisKey = ax >= ay && ax >= az ? `x_${Math.sign(n.x) || 1}` : (ay >= ax && ay >= az ? `y_${Math.sign(n.y) || 1}` : `z_${Math.sign(n.z) || 1}`);
      const tIndex = currentModel?.transformIndex || 0;
      const cacheKey = `${modelId}|${tIndex}|${normalAxisKey}`;
      let outwardOffset = attachDepthCacheRef.current.get(cacheKey);

      if (!Number.isFinite(outwardOffset)) {
        try {
          const modelBox = new THREE.Box3().setFromObject(activeObj);
          if (!modelBox.isEmpty()) {
            const pivotWorld = new THREE.Vector3();
            activeObj.getWorldPosition(pivotWorld);
            const { min, max } = modelBox;
            const corners = [
              new THREE.Vector3(min.x, min.y, min.z), new THREE.Vector3(min.x, min.y, max.z),
              new THREE.Vector3(min.x, max.y, min.z), new THREE.Vector3(min.x, max.y, max.z),
              new THREE.Vector3(max.x, min.y, min.z), new THREE.Vector3(max.x, min.y, max.z),
              new THREE.Vector3(max.x, max.y, min.z), new THREE.Vector3(max.x, max.y, max.z),
            ];
            let minProj = Infinity;
            for (const c of corners) {
              const proj = c.sub(pivotWorld).dot(n);
              if (proj < minProj) minProj = proj;
            }
            outwardOffset = Math.max(0.001, -minProj + 0.001);
          } else {
            outwardOffset = Math.max(0.001, VOXEL_SIZE * globalScale * 0.04);
          }
        } catch (error) {
          outwardOffset = Math.max(0.001, VOXEL_SIZE * globalScale * 0.04);
        }
        attachDepthCacheRef.current.set(cacheKey, outwardOffset);
      }

      temp.worldPosition.addScaledVector(n, outwardOffset);
    }

    temp.localPosition.copy(temp.worldPosition);
    contentRoot.updateMatrixWorld(true);
    contentRoot.worldToLocal(temp.localPosition);

    const tIndex = currentModel?.transformIndex || 0;
    const faceIndex = Math.floor(tIndex / 4);
    const spinIndex = tIndex % 4;

    const axes = [
      new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1),
      new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0),
      new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0)
    ];
    const localAxis = axes[faceIndex] || axes[0];

    temp.worldNormal.normalize();
    if (isNaN(temp.worldNormal.x) || temp.worldNormal.lengthSq() < 0.1) temp.worldNormal.set(0, 1, 0);

    const dot = localAxis.dot(temp.worldNormal);
    if (dot < -0.99999) {
      let ortho = new THREE.Vector3(1, 0, 0);
      if (Math.abs(localAxis.x) > 0.9) ortho.set(0, 1, 0);
      temp.alignQuat.setFromAxisAngle(ortho, Math.PI);
    } else {
      temp.alignQuat.setFromUnitVectors(localAxis, temp.worldNormal);
    }
    
    if (isNaN(temp.alignQuat.x) || temp.alignQuat.lengthSq() === 0) temp.alignQuat.identity();
    else temp.alignQuat.normalize();

    temp.spinQuat.setFromAxisAngle(temp.worldNormal, spinIndex * (Math.PI / 2));
    temp.finalQuat.copy(temp.alignQuat).premultiply(temp.spinQuat).normalize();
    temp.localNormal.copy(temp.worldNormal);

    const highlightPosWorld = getFaceCenterWorld(hit, temp.faceCenterLocal, temp.faceCenterWorld)
      ? temp.faceCenterWorld.clone().addScaledVector(temp.worldNormal, 0.001)
      : hit.point.clone().addScaledVector(temp.worldNormal, 0.001);
    const highlightQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), temp.worldNormal.clone().normalize());
    setSnapHighlight({
      visible: true,
      position: [highlightPosWorld.x, highlightPosWorld.y, highlightPosWorld.z],
      quaternion: [highlightQuat.x, highlightQuat.y, highlightQuat.z, highlightQuat.w],
      size: highlightSize
    });
    if (isPartPlacement) {
      setPartPlacementUi((prev) => ({ ...prev, active: true, snapped: true }));
    }

    if (!isNaN(temp.localPosition.x) && !isNaN(temp.finalQuat.x)) {
      updateSceneModel(modelId, (model) => {
        const rawPos = [
          Number(temp.localPosition.x.toFixed(4)),
          Number(temp.localPosition.y.toFixed(4)),
          Number(temp.localPosition.z.toFixed(4))
        ];
        const nextPos = (isPartPlacement && Array.isArray(model.position))
          ? (() => {
              return [
                Number(rawPos[0].toFixed(4)),
                Number(rawPos[1].toFixed(4)),
                Number(rawPos[2].toFixed(4))
              ];
            })()
          : rawPos;
        return {
          ...model,
          position: nextPos,
          quaternion: isPartPlacement
            ? (Array.isArray(model.quaternion) ? model.quaternion : [0, 0, 0, 1])
            : [temp.finalQuat.x, temp.finalQuat.y, temp.finalQuat.z, temp.finalQuat.w],
          snapNormal: [temp.localNormal.x, temp.localNormal.y, temp.localNormal.z]
        };
      });
    }
  };

  const createWeightModelFromPointerEvent = (event) => {
    const camera = activeCameraRef.current;
    const contentRoot = contentRef.current;
    if (!camera || !contentRoot) return;
    const pointer = getPointerFromEvent(event);
    if (!pointer) return;

    const temp = tempSnapVectorsRef.current;
    temp.pointer.set(pointer.x, pointer.y);
    raycasterRef.current.setFromCamera(temp.pointer, camera);
    const hit = pickPrimaryVoxelSnapHit(contentRoot, raycasterRef.current, null);
    const GRID = 0.075;
    let finalPos = null;
    let hadStructureHit = false;

    if (hit && getHitWorldNormal(hit, temp.worldNormal, temp.normalMatrix)) {
      hadStructureHit = true;
      const n = temp.worldNormal;
      const px = hit.point.x - n.x * 0.001;
      const py = hit.point.y - n.y * 0.001;
      const pz = hit.point.z - n.z * 0.001;
      const voxelCenterX = Math.round(px / GRID) * GRID;
      const voxelCenterY = Math.round(py / GRID) * GRID;
      const voxelCenterZ = Math.round(pz / GRID) * GRID;
      finalPos = [
        voxelCenterX + n.x * (GRID / 2),
        voxelCenterY + n.y * (GRID / 2),
        voxelCenterZ + n.z * (GRID / 2)
      ];
    } else {
      const client = getClientPoint(event);
      if (client) {
        const groundPos = getDropPositionOnGround(client.clientX, client.clientY);
        finalPos = [groundPos[0], groundPos[1], groundPos[2]];
      }
    }
    if (!finalPos) return;

    let localPos;
    if (hadStructureHit) {
      temp.worldPosition.set(finalPos[0], finalPos[1], finalPos[2]);
      temp.localPosition.copy(temp.worldPosition);
      contentRoot.updateMatrixWorld(true);
      contentRoot.worldToLocal(temp.localPosition);
      localPos = [
        Number(temp.localPosition.x.toFixed(4)),
        Number(temp.localPosition.y.toFixed(4)),
        Number(temp.localPosition.z.toFixed(4)),
      ];
    } else {
      localPos = [
        Number(finalPos[0].toFixed(4)),
        Number(finalPos[1].toFixed(4)),
        Number(finalPos[2].toFixed(4)),
      ];
    }
    const symLocals = expandSymmetricWorldPositions(localPos, isMirrorXActive, isMirrorZActive);
    const newIds = symLocals.map(() => THREE.MathUtils.generateUUID());
    setSceneModels((prev) => [
      ...prev,
      ...symLocals.map((position, i) => ({
        id: newIds[i],
        type: 'TEST_WEIGHT',
        position,
        rotation: [0, 0, 0],
        quaternion: [0, 0, 0, 1],
        transformIndex: 0,
        weightValue: 100,
        color: null,
      })),
    ]);
    setSelectedWeightId(newIds[0]);
    selectedSceneModelIdRef.current = newIds[0];
    setSelectedSceneModelId(newIds[0]);
  };

  const rotateSceneModel = (modelId, direction = 1, axis = 'y') => {
    if (!modelId) return;
    const bumpTi = (m) => ((m.transformIndex || 0) + direction + 24) % 24;

    setSceneModels((prev) => {
      const target = prev.find((m) => m.id === modelId);
      if (!target) return prev;

      if (target.type === 'TEST_WEIGHT') {
        return prev.map((m) => (m.id === modelId ? { ...m, transformIndex: bumpTi(m) } : m));
      }

      if (target.placementMode === 'menu_part') {
        return prev.map((model) => {
          if (model.id !== modelId) return model;
          const steps = Array.isArray(model.rotationSteps) ? model.rotationSteps : [0, 0, 0];
          const axisIndex = axis === 'x' ? 0 : axis === 'z' ? 2 : 1;
          const nextSteps = [...steps];
          nextSteps[axisIndex] = (nextSteps[axisIndex] + direction + 4) % 4;
          const nextQuat = new THREE.Quaternion().setFromEuler(
            new THREE.Euler(
              nextSteps[0] * (Math.PI / 2),
              nextSteps[1] * (Math.PI / 2),
              nextSteps[2] * (Math.PI / 2),
              'XYZ',
            ),
          );
          return {
            ...model,
            rotationSteps: nextSteps,
            quaternion: [nextQuat.x, nextQuat.y, nextQuat.z, nextQuat.w],
            transformIndex: bumpTi(model),
          };
        });
      }

      const gid = target.mirrorMenuPartGroupId;
      if (gid) {
        const groupMembers = prev.filter((m) => m.mirrorMenuPartGroupId === gid);
        const lead = groupMembers.find((m) => m.mirrorMenuPartLead);
        if (lead) {
          const baseQ = menuPartMirrorPrimaryQuaternionFromMember(target);
          const nextPrimaryQ = sceneModelApplyAxisStepQuaternion(baseQ, direction, axis);
          const pq = [
            Number(nextPrimaryQ.x.toFixed(6)),
            Number(nextPrimaryQ.y.toFixed(6)),
            Number(nextPrimaryQ.z.toFixed(6)),
            Number(nextPrimaryQ.w.toFixed(6)),
          ];
          return prev.map((m) => {
            if (m.mirrorMenuPartGroupId !== gid) return m;
            if (m.mirrorMenuPartLead) {
              return { ...m, quaternion: pq, transformIndex: bumpTi(m) };
            }
            const cq = mirrorQuaternionXZ(pq, !!m.mirrorMenuPartMx, !!m.mirrorMenuPartMz);
            return { ...m, quaternion: cq, transformIndex: bumpTi(m) };
          });
        }
      }

      return prev.map((model) => {
        if (model.id !== modelId) return model;
        const ax =
          axis === 'x'
            ? new THREE.Vector3(1, 0, 0)
            : axis === 'z'
              ? new THREE.Vector3(0, 0, 1)
              : new THREE.Vector3(0, 1, 0);
        const delta = new THREE.Quaternion().setFromAxisAngle(ax, direction * (Math.PI / 2));
        const qArr = Array.isArray(model.quaternion) ? model.quaternion : [0, 0, 0, 1];
        const q = new THREE.Quaternion(qArr[0], qArr[1], qArr[2], qArr[3]);
        if (!Number.isFinite(q.w) || q.lengthSq() < 1e-10) q.identity();
        q.normalize();
        q.premultiply(delta);
        return {
          ...model,
          quaternion: [q.x, q.y, q.z, q.w],
          transformIndex: bumpTi(model),
        };
      });
    });
  };

  const bumpLibrarySurfacePlanarRotation = useCallback((delta) => {
    setSceneModels((prev) => {
      const modelId = selectedSceneModelIdRef.current;
      if (!modelId) return prev;
      const root = prev.find((m) => m.id === modelId);
      if (!root?.librarySurfaceMaterial) return prev;
      const nextSteps = ((((root.librarySurfacePlanarRotationSteps ?? 0) + delta) % 4) + 4) % 4;
      if (!isMirrorXActive && !isMirrorZActive) {
        return prev.map((m) => (m.id === modelId ? { ...m, librarySurfacePlanarRotationSteps: nextSteps } : m));
      }
      if (!Array.isArray(root.position) || root.position.length < 3) {
        return prev.map((m) => (m.id === modelId ? { ...m, librarySurfacePlanarRotationSteps: nextSteps } : m));
      }
      const keys = new Set(expandSymmetricWorldPositions(root.position, isMirrorXActive, isMirrorZActive).map(posKey4));
      const rootUrl = String(root.url || '');
      const rootType = root.type;
      return prev.map((m) => {
        if (!Array.isArray(m.position) || m.position.length < 3) return m;
        if (m.type !== rootType) return m;
        if (rootUrl && String(m.url || '') !== rootUrl) return m;
        return keys.has(posKey4(m.position)) ? { ...m, librarySurfacePlanarRotationSteps: nextSteps } : m;
      });
    });
  }, [isMirrorXActive, isMirrorZActive]);

  const bumpVoxelFaceTextureRotation = useCallback((voxelId, faceIndex, delta) => {
    setPaintedFaces((prev) => {
      const normalizeFd = (raw) =>
        typeof raw === 'string' ? { shape: TOOLS.SHAPE_PANEL, material: raw } : { ...raw };
      const rootKey = `${voxelId}-${faceIndex}`;
      const rootRaw = prev[rootKey];
      if (!rootRaw) return prev;
      const base = normalizeFd(rootRaw);
      const cur = ((((Number(base.textureRotSteps) || 0) + delta) % 4) + 4) % 4;
      const updated = { ...base, textureRotSteps: cur };
      const next = { ...prev, [rootKey]: updated };
      const voxList = voxelsRef.current || [];
      const source = voxList.find((v) => v.id === voxelId);
      if (!source || (!isMirrorXActive && !isMirrorZActive)) return next;

      for (const [mx, mz] of mirrorPaintTransformPairs(isMirrorXActive, isMirrorZActive)) {
        const p = mirrorWorldPositionXZ(source.position, mx, mz);
        const twin = voxList.find((w) => posKey4(w.position) === posKey4(p));
        if (!twin) continue;
        const f2 = mirroredFaceIndexXZ(faceIndex, mx, mz);
        const twinKey = `${twin.id}-${f2}`;
        const twinRaw = prev[twinKey];
        if (!twinRaw) continue;
        next[twinKey] = { ...normalizeFd(twinRaw), textureRotSteps: cur };
      }
      return next;
    });
  }, [isMirrorXActive, isMirrorZActive]);

  const bumpVoxelFaceTextureRotationRef = useRef(bumpVoxelFaceTextureRotation);
  bumpVoxelFaceTextureRotationRef.current = bumpVoxelFaceTextureRotation;

  const rotateSceneModelRef = useRef(rotateSceneModel);
  rotateSceneModelRef.current = rotateSceneModel;
  const bumpLibrarySurfacePlanarRotationRef = useRef(bumpLibrarySurfacePlanarRotation);
  bumpLibrarySurfacePlanarRotationRef.current = bumpLibrarySurfacePlanarRotation;

  const handleSceneModelWheel = (event) => {
    if (!isPropsMode) return;
    const modelId = modelDragStateRef.current.modelId || selectedSceneModelIdRef.current;
    if (!modelId) return;
    event.preventDefault(); event.stopPropagation();
    const direction = event.deltaY < 0 ? 1 : -1;
    rotateSceneModel(modelId, direction, 'y');
    if (modelDragStateRef.current.isDragging && lastPointerClientRef.current) {
      requestAnimationFrame(() => applySceneModelDrag(modelId, { ...lastPointerClientRef.current, intersections: [] }));
    }
  };

  const handleCanvasDrop = (event) => {
    event.preventDefault();
    const finalUrl = sanitizeDropGlbUrl(event.dataTransfer.getData('text/plain'));
    if (!finalUrl) return;
    const dropPosition = getDropPositionOnGround(event.clientX, event.clientY);
    const symPos = expandSymmetricWorldPositions(dropPosition, isMirrorXActive, isMirrorZActive);
    setSceneModels((prev) => [
      ...prev,
      ...symPos.map((position) => ({
        id: THREE.MathUtils.generateUUID(),
        url: finalUrl,
        position,
        quaternion: [0, 0, 0, 1],
        rotationSteps: [0, 0, 0],
        transformIndex: 0,
        color: null,
      })),
    ]);
  };

  const commitMirroredMenuPartClones = useCallback((modelId) => {
    if (modelId == null) return;
    if (!isMirrorXActive && !isMirrorZActive) {
      setSceneModels((prev) =>
        prev.map((m) =>
          m.id === modelId && m.placementMode === 'menu_part'
            ? {
                ...m,
                placementMode: undefined,
                mirrorMenuPartGroupId: undefined,
                mirrorMenuPartLead: undefined,
                mirrorMenuPartMx: undefined,
                mirrorMenuPartMz: undefined,
              }
            : m,
        ),
      );
      return;
    }
    setSceneModels((prev) => {
      const model = prev.find((m) => m.id === modelId);
      if (!model || model.placementMode !== 'menu_part') return prev;
      const pos = model.position;
      const quat = Array.isArray(model.quaternion) ? model.quaternion : [0, 0, 0, 1];
      const groupId = THREE.MathUtils.generateUUID();
      const extras = [];
      for (const [mx, mz] of mirrorPaintTransformPairs(isMirrorXActive, isMirrorZActive)) {
        const newPos = mirrorWorldPositionXZ(pos, mx, mz);
        if (posKey4(newPos) === posKey4(pos)) continue;
        extras.push({
          id: THREE.MathUtils.generateUUID(),
          url: model.url,
          position: newPos.map((n) => Number(Number(n).toFixed(4))),
          quaternion: mirrorQuaternionXZ(quat, mx, mz),
          rotationSteps: Array.isArray(model.rotationSteps) ? [...model.rotationSteps] : [0, 0, 0],
          transformIndex: model.transformIndex ?? 0,
          color: model.color ?? null,
          librarySurfaceMaterial: model.librarySurfaceMaterial ?? null,
          librarySurfacePlanarRotationSteps: model.librarySurfacePlanarRotationSteps ?? 0,
          partLibrarySourceId: model.partLibrarySourceId != null ? String(model.partLibrarySourceId) : null,
          mirrorMenuPartGroupId: groupId,
          mirrorMenuPartLead: false,
          mirrorMenuPartMx: mx,
          mirrorMenuPartMz: mz,
        });
      }
      return prev
        .map((m) =>
          m.id === modelId
            ? {
                ...m,
                placementMode: undefined,
                mirrorMenuPartGroupId: groupId,
                mirrorMenuPartLead: true,
                mirrorMenuPartMx: false,
                mirrorMenuPartMz: false,
              }
            : m,
        )
        .concat(extras);
    });
  }, [isMirrorXActive, isMirrorZActive]);

  const handlePipeRunLibraryPartPick = useCallback((modelId) => {
    setPipeRunPropPick((prev) => {
      const m = sceneModels.find((x) => x.id === modelId);
      if (!isPipeEligibleLibrarySceneModel(m)) return prev;
      const idKey = String(modelId);
      if (prev.a == null) return { a: idKey, b: null };
      if (prev.b == null) {
        if (prev.a === idKey) return { a: null, b: null };
        return { a: prev.a, b: idKey };
      }
      return { a: idKey, b: null };
    });
  }, [sceneModels]);

  const commitPipeRunBetweenLibraryParts = useCallback(() => {
    const ca = pipeRunPropPick.a ? resolveLibraryPartSceneModelCenter(pipeRunPropPick.a, sceneModels) : null;
    const cb = pipeRunPropPick.b ? resolveLibraryPartSceneModelCenter(pipeRunPropPick.b, sceneModels) : null;
    if (!ca || !cb) return;
    if (posKey4(ca) === posKey4(cb)) {
      setPipeRunPropPick({ a: null, b: null });
      return;
    }
    const segLen = Math.hypot(
      ca[0] - cb[0],
      ca[1] - cb[1],
      ca[2] - cb[2]
    );
    if (segLen < GRID * 0.05) {
      setPipeRunPropPick({ a: null, b: null });
      return;
    }
    setPipeRuns((prev) => [
      ...prev,
      {
        id: THREE.MathUtils.generateUUID(),
        a: [...ca],
        b: [...cb],
        radius: PIPE_ONE_INCH_RADIUS_M,
      },
    ]);
    setPipeRunPropPick({ a: null, b: null });
  }, [pipeRunPropPick.a, pipeRunPropPick.b, sceneModels]);

  const clearPipeRunPropSelection = useCallback(() => setPipeRunPropPick({ a: null, b: null }), []);

  const handleGroundClick = (e) => {
    if (e?.nativeEvent?.cancelBubble) return;
    if (pendingPlacementModelId != null && activeTool === TOOLS.PLACE_PART) {
      // Erst den aktuellen Klick als Platzier-Snap auswerten, dann Placement abschließen.
      // So landet auch das erste frisch gewählte Prop direkt an der angeklickten Stelle
      // statt an der initialen Spawn-Position.
      const mid = pendingPlacementModelId;
      applySceneModelDrag(mid, e);
      commitMirroredMenuPartClones(mid);
      setPendingPlacementModelId(null);
      setActiveModelId(null);
      modelDragStateRef.current = { isDragging: false, modelId: null, pointerId: null };
      partDragActivationRef.current = { armed: false, startX: 0, startY: 0 };
      setPartPlacementUi({ active: false, ready: false, snapped: false });
      if (e?.stopPropagation) e.stopPropagation();
      return;
    }
    if (modelDragStateRef.current.isDragging) {
      if (activeTool === TOOLS.PLACE_PART) {
        releaseSceneModelDrag(e);
      } else {
        modelDragStateRef.current.isDragging = false; modelDragStateRef.current.pointerId = null;
        setActiveModelId(null);
      }
      if (e?.stopPropagation) e.stopPropagation(); return;
    }
    if (activeModelId) return;
    if (isPaintMode) { e.stopPropagation(); return; }
    if (activeTab === TABS.PROPS && activeTool === TOOLS.PLACE_WEIGHT) {
      createWeightModelFromPointerEvent(e);
      return;
    }
    const root = contentRef.current;
    let x;
    let z;
    if (root) {
      root.updateMatrixWorld(true);
      const v = e.point.clone();
      root.worldToLocal(v);
      x = Number(v.x.toFixed(4));
      z = Number(v.z.toFixed(4));
    } else {
      x = Number((e.point.x / globalScale).toFixed(4));
      z = Number((e.point.z / globalScale).toFixed(4));
    }
    if (isPropsMode && activeTab === TABS.PROPS && [TOOLS.PLACE_MANNNIKIN, TOOLS.PLACE_TRIPOD, TOOLS.PLACE_PALLET].includes(activeTool)) {
      /** Zweiter Klick einer Doppelklick-Sequenz nicht als zweite Platzierung werten (v. a. bei Doppelklick-Bestätigung). */
      if ((e.nativeEvent && e.nativeEvent.detail === 2) || e.detail === 2) return;
      const basePos = [x, 0, z];
      const positions = expandSymmetricWorldPositions(basePos, isMirrorXActive, isMirrorZActive);
      setSceneProps((prev) => [
        ...prev,
        ...positions.map((position) => ({
          id: THREE.MathUtils.generateUUID(),
          type: activeTool,
          position,
          color: null,
        })),
      ]);
      return;
    }
    if (activeTab === TABS.GROUPS) {
      setSelectedVoxels([]);
      return;
    }
    if (!isStructureMode && !isVoxelBuildContext) return;
  };

  /** Nach Rotation (Cursortasten): Doppelklick auf den Boden bestätigt die Pose, Menü-Vorschaurahmen (cyan) verschwindet. */
  const handleGroundDoubleClick = useCallback(
    (e) => {
      if (!isPropsMode) return;
      if (e?.stopPropagation) e.stopPropagation();
      if (modelDragStateRef.current.isDragging) return;
      const sid = selectedSceneModelIdRef.current;
      if (!sid) return;
      setSourceMenuId(null);
      selectedSceneModelIdRef.current = null;
      setSelectedSceneModelId(null);
      setActiveModelId(null);
      setPendingPlacementModelId(null);
      setPartPlacementUi({ active: false, ready: false, snapped: false });
      setSnapHighlight((prev) => (prev.visible ? { ...prev, visible: false } : prev));
    },
    [isPropsMode],
  );

  const handleSceneModelPointerDown = (modelId, event) => {
    if (!isPropsMode) return;
    if (activeTool === TOOLS.PIPE_RUN) return;
    if (!event?.object?.isMesh) return; event.stopPropagation();
    lastMousePosRef.current = { x: event.clientX, y: event.clientY }; lastPointerClientRef.current = { clientX: event.clientX, clientY: event.clientY, shiftKey: !!event.shiftKey };
    const model = sceneModelsRef.current.find((m) => m.id === modelId);
    const isMenuPartModel = model?.placementMode === 'menu_part';
    if (isMenuPartModel) setActiveTool(TOOLS.PLACE_PART);
    // Robuster Platziermodus: nicht auf Pointer-Capture verlassen.
    // Dadurch bleibt Drag/Folgen auch bei schwierigen Mesh-Hits stabil.
    setActiveModelId(modelId); modelDragStateRef.current = { isDragging: true, modelId, pointerId: null };
    partDragActivationRef.current = { armed: isMenuPartModel, startX: event.clientX, startY: event.clientY };
    selectedSceneModelIdRef.current = modelId;
    setSelectedSceneModelId(modelId);
    if (isMenuPartModel) {
      setPartPlacementUi((prev) => ({ ...prev, active: true }));
    }
    // WICHTIG: Beim reinen Anklicken NICHT sofort neu positionieren.
    // Erst auf echter Mausbewegung aktualisieren, sonst kann es zu einem Initial-Sprung kommen.
  };

  const handleSceneModelPointerMove = (modelId, event) => {
    if (!isPropsMode) return; event.stopPropagation();
    lastMousePosRef.current = { x: event.clientX, y: event.clientY }; lastPointerClientRef.current = { clientX: event.clientX, clientY: event.clientY, shiftKey: !!event.shiftKey };
    const dragState = modelDragStateRef.current; if (!dragState.isDragging || dragState.modelId !== modelId) return;
    applySceneModelDrag(modelId, event);
  };

  const releaseSceneModelDrag = (event) => {
    const dragState = modelDragStateRef.current; 
    if (!dragState.isDragging) return;
    if (event?.stopPropagation) event.stopPropagation();
    if (event?.target?.releasePointerCapture && dragState.pointerId != null) event.target.releasePointerCapture(dragState.pointerId);
    
    modelDragStateRef.current = { isDragging: false, modelId: null, pointerId: null };
    partDragActivationRef.current = { armed: false, startX: 0, startY: 0 };
    setActiveModelId(null);
    const releasedId = dragState.modelId;
    if (releasedId == null) {
      setPendingPlacementModelId(null);
    } else {
      const releasedModel = sceneModelsRef.current.find((m) => m.id === releasedId);
      if (!releasedModel || releasedModel.placementMode !== 'menu_part') {
        setPendingPlacementModelId(null);
      }
    }
    setSnapHighlight((prev) => (prev.visible ? { ...prev, visible: false } : prev));
    setPartPlacementUi({ active: false, ready: false, snapped: false });
    
    // Im Attach-/Move-Kontext bleiben, damit weitere Zusatzteile direkt gesetzt/rotiert werden koennen.
    setSelectedVoxels([]);
  };

  // Reliable axis-aligned normal from a raycast event.
  // Primary: transforms event.face.normal (clean on BoxGeometry hitboxes) into world space.
  // Fallback: compares world-space hit point to voxel world center.
  const getNormalFromHit = (event) => {
    if (event.face && event.object) {
      const nm = new THREE.Matrix3().getNormalMatrix(event.object.matrixWorld);
      const wn = event.face.normal.clone().applyMatrix3(nm).normalize();
      const ax = Math.abs(wn.x), ay = Math.abs(wn.y), az = Math.abs(wn.z);
      if (ax > ay && ax > az) return [Math.sign(wn.x), 0, 0];
      if (az > ax && az > ay) return [0, 0, Math.sign(wn.z)];
      return [0, Math.sign(wn.y) || 1, 0];
    }
    if (event.point && event.eventObject) {
      const wc = new THREE.Vector3();
      event.eventObject.getWorldPosition(wc);
      const dx = event.point.x - wc.x, dy = event.point.y - wc.y, dz = event.point.z - wc.z;
      const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
      if (ax > ay && ax > az) return [Math.sign(dx), 0, 0];
      if (az > ax && az > ay) return [0, 0, Math.sign(dz)];
      return [0, Math.sign(dy) || 1, 0];
    }
    return [0, 1, 0];
  };

  /** Ohne vorherigen Hover (Touch): Vorschau-Zelle wie in handlePointerMove, inkl. World→Local für Hitbox-Treffer. */
  const getBuildPreviewFromPointerEvent = (event) => {
    const GRID = 0.075;
    if (!event?.object) return null;
    const onVoxelFace =
      event.eventObject?.userData?.isVoxel &&
      (event.object?.userData?.isHitbox || event.object?.userData?.isVoxel);
    if (onVoxelFace) {
      const n = getNormalFromHit(event);
      let lx;
      let ly;
      let lz;
      if (event.eventObject && typeof event.eventObject.getWorldPosition === 'function') {
        const wp = new THREE.Vector3();
        event.eventObject.getWorldPosition(wp);
        if (contentRef.current) {
          const lp = contentRef.current.worldToLocal(wp.clone());
          lx = lp.x;
          ly = lp.y;
          lz = lp.z;
        } else {
          lx = wp.x;
          ly = wp.y;
          lz = wp.z;
        }
      } else {
        const hp = event.eventObject.position;
        lx = hp.x;
        ly = hp.y;
        lz = hp.z;
      }
      const targetX = snapToGrid(lx + n[0] * GRID);
      const targetY = Math.max(0, snapToGrid(ly + n[1] * GRID));
      const targetZ = snapToGrid(lz + n[2] * GRID);
      return [targetX, targetY, targetZ];
    }
    if (event.object.userData?.isGround && event.point) {
      const root = contentRef.current;
      let px = event.point.x;
      let pz = event.point.z;
      if (root) {
        const v = event.point.clone();
        root.worldToLocal(v);
        px = v.x;
        pz = v.z;
      }
      const targetX = Math.round(px / GRID) * GRID;
      const targetZ = Math.round(pz / GRID) * GRID;
      return [targetX, 0, targetZ];
    }
    return null;
  };

  const handleSceneModelPointerUp = (modelId, event) => {
    const dragState = modelDragStateRef.current; if (!dragState.isDragging || dragState.modelId !== modelId) return;
    releaseSceneModelDrag(event);
  };

  const handlePointerDown = (event) => {
    /** Touch/Stift: oft `button === -1`; Maus: linker Knopf `0`. */
    const isPrimary =
      event.pointerType === 'touch' ||
      event.pointerType === 'pen' ||
      event.button === 0;
    if (!isPrimary) return;

    const pipeRunIdHit = event.object?.userData?.pipeRunId;
    if (pipeRunIdHit != null && isPaintMode && activeColor !== null) {
      event.stopPropagation();
      applySwatchColorToPipeRun(pipeRunIdHit);
      return;
    }

    const hitVoxelId = event.object?.userData?.voxelId;
    const isVoxelHitbox = !!(event.object?.userData?.isHitbox && event.object?.userData?.isVoxel && hitVoxelId);

    // Malen, Materialflächen, Move/Gewicht, Teil-Platzierung: sofort abfangen — sonst fangen Touch-OrbitControls die Geste ab (kein zuverlässiger click).
    if (isVoxelHitbox) {
      const paintOrMaterialFace =
        (isPaintMode && activeColor !== null) ||
        (activeTab === TABS.MATERIALS && isStructureMode);
      const propsVoxelTools =
        activeTab === TABS.PROPS &&
        [TOOLS.PLACE_WEIGHT].includes(activeTool);
      const partPlaceOnVoxel =
        activeTool === TOOLS.PLACE_PART &&
        (pendingPlacementModelId != null || activeModelId != null || modelDragStateRef.current.isDragging);

      if (paintOrMaterialFace || propsVoxelTools || partPlaceOnVoxel) {
        event.stopPropagation();
        const v = voxels.find((x) => x.id === hitVoxelId);
        if (v) handleVoxelClick(event, hitVoxelId, v.position);
        return;
      }
    }

    const isBuildTabActive = activeTab === TABS.PROPS && activeTool === TOOLS.BUILD;
    if (!isBuildTabActive) return;

    // WICHTIG: Kamera nur blockieren, wenn wir ein BAU-Objekt treffen!
    const isBuildHit = (event.object && (event.object.userData.isVoxel || event.object.userData.isGround)) ||
      (event.eventObject && event.eventObject.userData && event.eventObject.userData.isVoxel);
    if (isBuildHit) {
        event.stopPropagation(); // Lässt Klicks ins Leere für OrbitControls durch!

        let normal = [0, 1, 0];
        if (event.object && event.eventObject && event.eventObject.userData.isVoxel) {
            normal = getNormalFromHit(event);
        }

        const startPreview = previewVoxel || getBuildPreviewFromPointerEvent(event);
        if (startPreview) {
            setIsDrawing(true);
            setStartPos(startPreview);
            setExtrudeNormal(normal);
            setTempVoxels([startPreview]);
            setPreviewVoxel(startPreview);
            const startClient = getClientPoint(event);
            if (startClient) setStartPixels([startClient.clientX, startClient.clientY]);

            // Sanfte Leine anlegen, damit schnelles Ziehen nicht abbricht
            if (event.target && typeof event.target.setPointerCapture === 'function') {
                try { event.target.setPointerCapture(event.pointerId); } catch (e) {}
            }
        }
    }
  };

  const handlePointerMove = (event) => {
    const GRID = 0.075;

    if (!isDrawing) {
        if (activeTab === TABS.PROPS && activeTool === TOOLS.BUILD) {
          const pv = getBuildPreviewFromPointerEvent(event);
          if (pv) {
            event.stopPropagation();
            setPreviewVoxel(pv);
          }
        }
        return;
    }

    // --- ZUSTAND 2: ZIEHEN (Nur aus der Flaeche heraus!) ---
    event.stopPropagation();
    if (!startPixels || !extrudeNormal || !startPos) return;

    const PIXELS_PER_VOXEL = 30;
    const moveClient = getClientPoint(event);
    if (!moveClient) return;
    const deltaX = moveClient.clientX - startPixels[0];
    const deltaY = moveClient.clientY - startPixels[1]; // Positiv = Maus / Finger nach unten

    let dragAmount = 0;

    // Ergonomische Achsen-Zuordnung:
    if (Math.abs(extrudeNormal[0]) > 0) {
        // X-Wand (Links/Rechts) -> Maus waagrecht (deltaX)
        dragAmount = deltaX * extrudeNormal[0];
    } else if (Math.abs(extrudeNormal[1]) > 0) {
        // Y-Boden/Decke (Hoch/Runter) -> Maus senkrecht (Maus hoch = wachsen)
        dragAmount = -deltaY * extrudeNormal[1];
    } else if (Math.abs(extrudeNormal[2]) > 0) {
        // Z-Wand (Tiefe) -> Maus senkrecht (Maus runter = auf die Kamera zu ziehen)
        dragAmount = -deltaY * extrudeNormal[2];
    }

    // Abhaengig von der Ziehrichtung koennen wir in beide Richtungen entlang der Start-Normale wachsen.
    // Positive Richtung: Startvoxel bleibt enthalten.
    // Negative Richtung: Startvoxel kann verschwinden (0 Laenge) und dann auf Gegenseite wachsen.
    const signedStepDelta =
      dragAmount >= 0
        ? Math.floor(dragAmount / PIXELS_PER_VOXEL)
        : Math.ceil(dragAmount / PIXELS_PER_VOXEL);

    let newTempVoxels = [];
    let endPos = null;

    if (signedStepDelta >= 0) {
      const steps = Math.max(1, signedStepDelta + 1);
      for (let i = 0; i < steps; i++) {
        const nextPos = [
          startPos[0] + extrudeNormal[0] * i * GRID,
          Math.max(0, startPos[1] + extrudeNormal[1] * i * GRID),
          startPos[2] + extrudeNormal[2] * i * GRID
        ];
        newTempVoxels.push(nextPos);
        endPos = nextPos;
      }
    } else {
      const reverseSteps = Math.abs(signedStepDelta);
      const reverseNormal = [-extrudeNormal[0], -extrudeNormal[1], -extrudeNormal[2]];
      for (let i = 1; i <= reverseSteps; i++) {
        const nextPos = [
          startPos[0] + reverseNormal[0] * i * GRID,
          Math.max(0, startPos[1] + reverseNormal[1] * i * GRID),
          startPos[2] + reverseNormal[2] * i * GRID
        ];
        newTempVoxels.push(nextPos);
        endPos = nextPos;
      }
    }

    setTempVoxels(newTempVoxels);
    setPreviewVoxel(endPos || null);
  };

  const handlePointerUp = (event) => {
    if (event && event.target && typeof event.target.releasePointerCapture === 'function') {
      try { event.target.releasePointerCapture(event.pointerId); } catch (e) {}
    }

    if (isDrawing) {
      if (tempVoxels.length > 0) {
        const toGridKey = (pos) => `${Math.round(pos[0] / GRID)}_${Math.round(pos[1] / GRID)}_${Math.round(pos[2] / GRID)}`;
        setVoxels((prev) => {
          const occupied = new Set(prev.map((v) => toGridKey(v.position)));
          const uniqueNew = [];
          for (const pos of tempVoxels) {
            for (const p of expandSymmetricWorldPositions(pos, isMirrorXActive, isMirrorZActive)) {
              const key = toGridKey(p);
              if (occupied.has(key)) continue;
              occupied.add(key);
              uniqueNew.push({
                id: THREE.MathUtils.generateUUID(),
                position: p,
                color: CHROME_COLOR,
                material: selectedMaterial || 'standard'
              });
            }
          }
          return uniqueNew.length ? [...prev, ...uniqueNew] : prev;
        });
      }
      setIsDrawing(false);
      setStartPos(null);
      setExtrudeNormal(null);
      setStartPixels(null);
      setTempVoxels([]);
      setPreviewVoxel(null);
    }
  };

  const handlePointerOut = (event) => {
    if (!isDrawing) {
      setPreviewVoxel(null);
    }
  };

  const handleSceneContextMenu = (event) => {
    event.preventDefault();
    const camera = activeCameraRef.current;
    const contentRoot = contentRef.current;
    const pointer = getPointerFromEvent(event);
    if (!camera || !contentRoot || !pointer) return;

    const tempPointer = new THREE.Vector2(pointer.x, pointer.y);
    raycasterRef.current.setFromCamera(tempPointer, camera);
    const intersections = raycasterRef.current.intersectObjects(contentRoot.children, true);
    const modelHit = intersections.find((hit) => {
      let target = hit.object;
      while (target) {
        if (target.userData?.modelId != null) return true;
        target = target.parent;
      }
      return false;
    });
    if (!modelHit) return;

    let modelObject = modelHit.object;
    while (modelObject && modelObject.userData?.modelId == null) modelObject = modelObject.parent;
    const modelId = modelObject?.userData?.modelId;
    if (modelId == null) return;

    setSceneModels((prev) => prev
      .filter((model) => model.id !== modelId)
      .map((model) => {
        if (model?.hingeLink?.masterId === modelId) {
          const next = { ...model };
          delete next.hingeLink;
          return next;
        }
        return model;
      }));
    setSelectedWeightId((prev) => (prev === modelId ? null : prev));
    if (selectedSceneModelIdRef.current === modelId) selectedSceneModelIdRef.current = null;
    setSelectedSceneModelId((prev) => (prev === modelId ? null : prev));
    setHingePairSourceId((prev) => (prev === modelId ? null : prev));
  };

  const handleCanvasPointerMove = (event) => {
    const pointer = getPointerFromEvent(event);
    const camera = activeCameraRef.current;
    if (pointer && camera) raycasterRef.current.setFromCamera(pointer, camera);
    const client = getClientPoint(event);
    if (client) {
      lastPointerClientRef.current = { clientX: client.clientX, clientY: client.clientY, shiftKey: !!event.shiftKey };
      const overlayRect = sceneOverlayRef.current?.getBoundingClientRect();
      if (overlayRect) {
        setCursorHintPos({
          x: client.clientX - overlayRect.left,
          y: client.clientY - overlayRect.top
        });
      }
    }
    if (pendingPlacementModelId != null) {
      applySceneModelDrag(pendingPlacementModelId, event);
      return;
    }
    const dragState = modelDragStateRef.current;
    if (dragState.isDragging && dragState.modelId != null) {
      applySceneModelDrag(dragState.modelId, event);
    }
    handlePointerMove(event);
  };

  useEffect(() => {
    const schedulePlacementUpdate = (evtLike, targetModelId) => {
      if (targetModelId == null) return;
      if (placementRafRef.current) return;
      placementRafRef.current = requestAnimationFrame(() => {
        placementRafRef.current = null;
        applySceneModelDrag(targetModelId, evtLike);
      });
    };

    const handleWindowPointerMove = (event) => {
      const dragState = modelDragStateRef.current;
      // Pending-Placement nicht global bewegen (verhindert Fernspruenge beim
      // Betreten/Verlassen der Buehne). Global nur fuer aktiven Drag verwenden.
      const targetModelId = dragState.isDragging && dragState.modelId != null ? dragState.modelId : null;
      if (targetModelId == null) return;
      if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
      const evtLike = { clientX: event.clientX, clientY: event.clientY, shiftKey: !!event.shiftKey };
      lastPointerClientRef.current = evtLike;
      const overlayRect = sceneOverlayRef.current?.getBoundingClientRect();
      if (overlayRect) {
        const isInsideOverlay =
          event.clientX >= overlayRect.left &&
          event.clientX <= overlayRect.right &&
          event.clientY >= overlayRect.top &&
          event.clientY <= overlayRect.bottom;
        setCursorHintPos({
          x: event.clientX - overlayRect.left,
          y: event.clientY - overlayRect.top
        });
        if (!isInsideOverlay) return;
      }
      schedulePlacementUpdate(evtLike, targetModelId);
    };

    window.addEventListener('pointermove', handleWindowPointerMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', handleWindowPointerMove);
      if (placementRafRef.current) {
        cancelAnimationFrame(placementRafRef.current);
        placementRafRef.current = null;
      }
    };
  }, []);
  const handleModelImport = (e) => {
    const file = e.target.files[0]; if (!file) return; const url = URL.createObjectURL(file);
    const newProp = { id: `imported-${Date.now()}`, type: 'imported', glb: url, position: [0, 0, 0], name: file.name.replace(/\.(gltf|glb)$/i, ''), color: null };
    setSceneProps(prev => [...prev, newProp]); setActiveTool(TOOLS.PLACE_MANNNIKIN);
    alert(`Modell "${newProp.name}" importiert! Klicke auf den Boden, um es zu platzieren.`);
  };

  const handleGlbUpload = (e) => {
    const file = e.target.files?.[0]; if (!file) return;
    const validTypes = ['model/gltf-binary', 'model/gltf+json', 'application/octet-stream'];
    const isValidType = validTypes.includes(file.type) || file.name.toLowerCase().endsWith('.glb') || file.name.toLowerCase().endsWith('.gltf');
    if (!isValidType) { alert(`Ungültiger Dateityp`); return; }
    if (file.size > 50 * 1024 * 1024) { alert(`Datei zu groß.`); return; }
    try {
      const url = URL.createObjectURL(file); if (!url) throw new Error('URL error');
      setUserModelUrl((prev) => { if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev); return url; });
      setUserModelThumbUrl((prev) => { if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev); return null; });
      setWpSaveMessage('Neues GLB geladen. Bitte Vorschaubild neu erzeugen.');
      setUserFile(file);
      setGlbUploadMode(true);
    } catch (err) { alert(`Fehler: ${err.message}`); }
  };

  const handleGenerateThumbnailFromPreview = useCallback(async () => {
    if (!userModelUrl) {
      alert('Bitte zuerst ein GLB-Modell hochladen.');
      return;
    }
    /** Canvas onCreated kann einen Frame später kommen — kurz pollen, erst dann toDataURL */
    let previewCanvas = thumbPreviewCanvasRef.current;
    for (let i = 0; i < 24 && (!previewCanvas || typeof previewCanvas.toDataURL !== 'function'); i += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      previewCanvas = thumbPreviewCanvasRef.current;
    }
    if (!previewCanvas || typeof previewCanvas.toDataURL !== 'function') {
      alert(
        'Sucher ist noch nicht bereit.\n\n' +
          'Hinweise:\n' +
          '• Den Sucherrahmen findest du im Tab „Projects“ unter „Admin: Prop Upload“ (nicht unter „Props“).\n' +
          '• Dafür muss beim Build REACT_APP_ENABLE_ADMIN_UPLOADS=true gesetzt sein.\n' +
          '• Unter „Props → Eigenes GLB“ kannst du nur in die Szene platzieren — ohne Sucher-Vorschau.',
      );
      return;
    }
    try {
      setIsThumbCaptureBusy(true);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const dataUrl = previewCanvas.toDataURL('image/png');
      if (!dataUrl) throw new Error('Kein Bild erzeugt.');
      setUserModelThumbUrl((prev) => {
        if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
        return dataUrl;
      });
      setWpSaveMessage('Vorschaubild aus dem Sucher generiert.');
    } catch (error) {
      alert('Vorschaubild konnte nicht erzeugt werden.');
    } finally {
      setIsThumbCaptureBusy(false);
    }
  }, [userModelUrl]);

  const handleSaveUserModelToLibrary = async () => {
    if (!userModelUrl || !userFile) {
      setWpSaveMessage('Fehler: Bitte zuerst ein GLB-Modell hochladen.');
      alert('Bitte zuerst ein GLB-Modell hochladen.');
      return;
    }
    if (!userModelThumbUrl) {
      setWpSaveMessage('Fehler: Bitte zuerst ein Vorschaubild aus dem Sucher erzeugen.');
      alert('Bitte zuerst ein Vorschaubild aus dem Sucher erzeugen.');
      return;
    }
    const title = getUploadModelName();
    const description = formatPropInfoText(propMetaForm);

    if (wpApiBaseUrl && fabetsEffectiveApiKey) {
      try {
        const fd = new FormData();
        fd.append('title', title);
        fd.append('description', description);
        fd.append('glb', userFile, userFile.name || 'model.glb');
        const thumbRes = await fetch(userModelThumbUrl);
        const thumbBlob = await thumbRes.blob();
        fd.append('thumbnail', thumbBlob, 'thumbnail.png');
        const res = await fetch(`${wpApiBaseUrl}/fabets/v1/parts`, {
          method: 'POST',
          headers: { 'X-Fabets-Key': fabetsEffectiveApiKey },
          body: fd,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        setWpSaveMessage(`Auf WordPress veröffentlicht (Beitrag #${data.post_id}). Kommentar steht im Beitragstext.`);
        refetchPartLibrary();
        window.dispatchEvent(new Event('refreshPropsLibrary'));
        cleanupUploadedModelUI();
        setPropMetaForm({ description: '', source: '', price: '', currency: 'CHF', link: '' });
        setActiveTab(TABS.PROPS);
        setAppMode(APP_MODES.PROPS);
        return;
      } catch (err) {
        const msg = err?.message || String(err);
        setWpSaveMessage(`WordPress-Upload fehlgeschlagen: ${msg}. Es wird nur lokal gespeichert.`);
        alert(`WordPress-Upload fehlgeschlagen:\n\n${msg}\n\nDie App legt den Eintrag nur lokal an. Prüfe in WP: Fabets USDZ → API-Key, Parts-Kategorie-ID, PHP-Upload-Limits; in der Browser-Konsole den Network-Tab für POST …/parts.`);
      }
    }

    const infoText = formatPropInfoText(propMetaForm);
    const partId = `local-part-${Date.now()}`;
    const newPart = {
      id: partId,
      name: title,
      glbUrl: userModelUrl,
      glbFile: userFile,
      thumbnail: userModelThumbUrl,
      infoText,
      infoMeta: { ...propMetaForm },
      sourceMenuId: partId,
      local: true,
    };
    setCustomLibraryParts((prev) => [newPart, ...prev]);
    const wpTried = !!(wpApiBaseUrl && fabetsEffectiveApiKey);
    setWpSaveMessage(
      wpTried
        ? `Lokal gespeichert: ${newPart.name} (WordPress-Upload war fehlgeschlagen oder nicht möglich). Liste bleibt nach Neustart erhalten.`
        : `Lokal gespeichert: ${newPart.name}. Nach App-Neustart weiter unter „Lokale Props“ (IndexedDB).`
    );
    setPropMetaForm({ description: '', source: '', price: '', currency: 'CHF', link: '' });
    setActiveTab(TABS.PROPS);
    setAppMode(APP_MODES.PROPS);
    refetchPartLibrary();
  };

  const handleAddCustomPartToScene = (part) => {
    if (!part) return;
    let runtimeGlbUrl = part.glbUrl;
    // Lokale GLB-Dateien als frische Object-URL einfügen, damit die URL
    // auch nach längerem Arbeiten stabil bleibt.
    if (part.local && part.glbFile instanceof File) {
      try {
        runtimeGlbUrl = URL.createObjectURL(part.glbFile);
      } catch (error) {
        runtimeGlbUrl = part.glbUrl;
      }
    }
    if (!runtimeGlbUrl) return;
    addSceneModelAndStartDrag(runtimeGlbUrl, part.id, part.sourceMenuId || part.id);
  };

  const appendUploadedTextureFilesFromList = useCallback((inputList, emptyHint) => {
    const raw = Array.from(inputList || []);
    if (raw.length === 0) return;
    const files = raw.filter(isProbablyImageFile);
    const skipped = raw.length - files.length;
    if (files.length === 0) {
      alert(
        emptyHint ||
          (skipped
            ? 'Keine Bilddateien dabei — prüfen Sie die Formate oder wählen Sie nur Bilder.'
            : 'Bitte mindestens eine Bilddatei wählen.'),
      );
      return;
    }
    const base = Date.now();
    const newItems = files.map((file, i) => {
      const textureUrl = URL.createObjectURL(file);
      const itemId = `upload-${base}-${i}`;
      return { id: itemId, name: file.name, path: textureUrl, thumb: textureUrl };
    });
    const lastId = newItems[newItems.length - 1].id;
    setTextureCatalog((prev) => {
      const categories = Array.isArray(prev?.categories) ? [...prev.categories] : [];
      const idx = categories.findIndex((c) => c.id === 'uploads');
      if (idx >= 0) {
        categories[idx] = { ...categories[idx], items: [...newItems, ...(categories[idx].items || [])] };
      } else {
        categories.unshift({ id: 'uploads', name: 'Uploads', items: newItems });
      }
      return { ...prev, categories };
    });
    setSelectedMaterial(lastId);
    setActiveColor(null);
    setAppMode(APP_MODES.STRUCTURE);
    const msg =
      files.length === 1
        ? `Materialbild hinzugefügt: ${files[0].name}`
        : `${files.length} Materialbilder hinzugefügt${skipped ? ` (${skipped} übersprungen)` : ''}`;
    setWpSaveMessage(msg);
  }, []);

  const handleMaterialImageUpload = (e) => {
    const list = e.target?.files;
    appendUploadedTextureFilesFromList(list, null);
    if (e.target) e.target.value = '';
  };

  const handleMaterialTextureFolderUpload = (e) => {
    appendUploadedTextureFilesFromList(
      e.target?.files,
      'Im gewählten Ordner keine unterstützten Bilddateien gefunden.',
    );
    if (e.target) e.target.value = '';
  };

  const handleVoxelImport = (e) => {
    const file = e.target.files[0]; if (!file) return; const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const data = JSON.parse(event.target.result);
        if (!Array.isArray(data)) return;
        const newVoxels = []; const newFaces = {};
        data.forEach((voxel, index) => {
          if (!voxel.position || voxel.position.length !== 3) return;
          const id = `imported-${Date.now()}-${index}`;
          newVoxels.push({ id, position: [voxel.position[0]*VOXEL_SIZE, voxel.position[1]*VOXEL_SIZE, voxel.position[2]*VOXEL_SIZE], scale: voxel.scale || 1, color: voxel.color || CHROME_COLOR });
          if (voxel.material) for (let face = 0; face < 6; face++) newFaces[`${id}-${face}`] = { shape: 'flat', material: voxel.material };
        });
        if (newVoxels.length > 0) { setVoxels(prev => [...prev, ...newVoxels]); setPaintedFaces(prev => ({ ...prev, ...newFaces })); }
      } catch (error) { alert('Parse Fehler'); }
    };
    reader.readAsText(file);
  };

  const handleVoxelExport = () => {
    const exportData = [];
    voxels.forEach(voxel => {
      const faceMaterials = [];
      for (let face = 0; face < 6; face++) {
        const faceData = paintedFaces[`${voxel.id}-${face}`];
        if (faceData && faceData.material) faceMaterials.push(faceData.material);
      }
      const material = faceMaterials.length > 0 ? faceMaterials.sort((a,b) => faceMaterials.filter(v => v===a).length - faceMaterials.filter(v => v===b).length).pop() : null;
      if (material) exportData.push({ position: [Math.round(voxel.position[0]/VOXEL_SIZE), Math.round(voxel.position[1]/VOXEL_SIZE), Math.round(voxel.position[2]/VOXEL_SIZE)], material: material, scale: voxel.scale || 1 });
    });
    if (exportData.length === 0) return;
    const dataUri = 'data:application/json;charset=utf-8,'+ encodeURIComponent(JSON.stringify(exportData, null, 2));
    const link = document.createElement('a'); link.href = dataUri; link.download = 'fabets_export.fabets'; link.click();
  };

  const handleSaveToWordPress = async () => { /* WP Upload Logik */ };
  const applyProjectSnapshot = useCallback((snapshot) => {
    if (!snapshot || typeof snapshot !== 'object') return false;
    setVoxels(snapshot.voxels || []);
    setPaintedFaces(snapshot.paintedFaces || {});
    setSceneProps(snapshot.sceneProps || []);
    setSceneModels(snapshot.sceneModels || []);
    setPipeRuns(Array.isArray(snapshot.pipeRuns) ? snapshot.pipeRuns : []);
    setSelectedScenePropId(null);
    setSelectedWeightId(null);
    setSelectedSceneModelId(null);
    selectedSceneModelIdRef.current = null;
    setActiveModelId(null);
    setPendingPlacementModelId(null);
    setPartPlacementUi({ active: false, ready: false, snapped: false });
    const s = snapshot.sceneSettings;
    if (s && typeof s === 'object') {
      if (s.hdri != null) setHdri(String(s.hdri));
      if (typeof s.envIntensity === 'number') setEnvIntensity(s.envIntensity);
      if (typeof s.envBlur === 'number') setEnvBlur(s.envBlur);
      if (typeof s.showHdriBackground === 'boolean') setShowHdriBackground(s.showHdriBackground);
      if (typeof s.showGrid === 'boolean') setShowGrid(s.showGrid);
      if (typeof s.showFloor === 'boolean') setShowFloor(s.showFloor);
      if (typeof s.floorOffset === 'number') setFloorOffset(s.floorOffset);
      if (typeof s.dirLightIntensity === 'number') setDirLightIntensity(s.dirLightIntensity);
      if (typeof s.ambientLightIntensity === 'number') setAmbientLightIntensity(s.ambientLightIntensity);
      if (typeof s.tripodLightIntensity === 'number') setTripodLightIntensity(s.tripodLightIntensity);
      if (typeof s.spotAngle === 'number') setSpotAngle(s.spotAngle);
      if (typeof s.isPerspective === 'boolean') setIsPerspective(s.isPerspective);
      if (s.cameraView != null) setCameraView(String(s.cameraView));
      if (typeof s.viewCubeYaw === 'number') setViewCubeYaw(s.viewCubeYaw);
      if (typeof s.viewCubePitch === 'number') setViewCubePitch(s.viewCubePitch);
      if (typeof s.cameraFov === 'number') setCameraFov(s.cameraFov);
      if (typeof s.globalScale === 'number') setGlobalScale(s.globalScale);
      if (typeof s.isMirrorXActive === 'boolean') setIsMirrorXActive(s.isMirrorXActive);
      if (typeof s.isMirrorZActive === 'boolean') setIsMirrorZActive(s.isMirrorZActive);
      if (typeof s.showDyneemaCables === 'boolean') setShowDyneemaCables(s.showDyneemaCables);
      if (typeof s.gridColor === 'string' && s.gridColor) setGridColor(s.gridColor);
      if (typeof s.metaVolumeDemoEnabled === 'boolean') setMetaVolumeDemoEnabled(s.metaVolumeDemoEnabled);
      if (typeof s.metaBackrestAngle === 'number') setMetaBackrestAngle(s.metaBackrestAngle);
      if (typeof s.metaHeadrestAngle === 'number') setMetaHeadrestAngle(s.metaHeadrestAngle);
      if (typeof s.isStaticsActive === 'boolean') setIsStaticsActive(s.isStaticsActive);
      if (s.femSupportType === FEM_SUPPORT_TYPES.GROUND || s.femSupportType === FEM_SUPPORT_TYPES.ROLLERS) setFemSupportType(s.femSupportType);
    }
    return true;
  }, []);
  const captureSceneThumbnail = useCallback((captureOpts = null) => {
    const canvas = domCanvasRef.current;
    const gl = glRef.current;
    const scene = sceneRef.current;
    if (!canvas || typeof canvas.toDataURL !== 'function') return null;
    const transparent = !!(captureOpts && captureOpts.transparentBg);
    let didPatchClear = false;
    let prevBg = null;
    const prevClearColor = new THREE.Color();
    let prevAlpha = 1;
    try {
      if (transparent && gl && scene) {
        prevBg = scene.background;
        gl.getClearColor(prevClearColor);
        prevAlpha = gl.getClearAlpha();
        scene.background = null;
        gl.setClearColor(0x000000, 0);
        didPatchClear = true;
      }
      if (transparent) {
        return canvas.toDataURL('image/png');
      }
      return canvas.toDataURL('image/jpeg', 0.8);
    } catch (error) {
      return null;
    } finally {
      if (didPatchClear && gl && scene) {
        scene.background = prevBg;
        gl.setClearColor(prevClearColor, prevAlpha);
      }
    }
  }, []);

  const addCurrentViewToSceneRenderGallery = useCallback(() => {
    const pass = {
      hideFloor: sceneRenderCaptureHideFloor,
      hideGrid: sceneRenderCaptureHideGrid,
      transparentBg: sceneRenderCaptureTransparentBg,
    };
    flushSync(() => {
      setSuppressNavCubeForSceneCapture(true);
      setRenderGalleryCapturePass(pass);
    });
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const thumb = captureSceneThumbnail(pass);
        flushSync(() => {
          setSuppressNavCubeForSceneCapture(false);
          setRenderGalleryCapturePass(null);
        });
        if (!thumb) {
          alert('Screenshot konnte nicht erstellt werden. Bitte Ansicht kurz bewegen und erneut versuchen.');
          return;
        }
        const id = `render-${Date.now()}`;
        const hasAlpha = !!pass.transparentBg && String(thumb).startsWith('data:image/png');
        setSceneRenderGallery((prev) => {
          const next = [{ id, image: thumb, createdAt: Date.now(), hasAlpha }, ...prev];
          return next.slice(0, MAX_SCENE_RENDER_GALLERY_ITEMS);
        });
        setWpSaveMessage(
          hasAlpha
            ? 'PNG mit Alphakanal in der Projekt-Galerie (ohne Navigationswürfel / ohne Hintergrundfläche).'
            : 'Rendering in der Projekt-Galerie gespeichert (ohne Navigationswürfel).',
        );
      });
    });
  }, [
    captureSceneThumbnail,
    sceneRenderCaptureHideFloor,
    sceneRenderCaptureHideGrid,
    sceneRenderCaptureTransparentBg,
  ]);

  const saveProject = (slot) => {
    const data = { voxels, paintedFaces, sceneProps, sceneModels, pipeRuns };
    try {
      localStorage.setItem(`fabets_save_${slot}`, JSON.stringify(data));
      alert('Gespeichert');
    } catch (error) {
      alert('Speichern fehlgeschlagen.');
    }
  };
  const loadProject = (slot) => {
    const data = localStorage.getItem(`fabets_save_${slot}`);
    if (!data) return;
    try {
      const parsed = JSON.parse(data);
      applyProjectSnapshot(parsed);
    } catch (error) {
      alert('Laden fehlgeschlagen.');
    }
  };
  const handleCommitLibrarySave = useCallback(() => {
    const saveAsync = async () => {
      const thumbnail = captureSceneThumbnail();
      if (!thumbnail) {
        alert('Vorschaubild konnte nicht erzeugt werden. Bitte Ansicht kurz bewegen und erneut speichern.');
        return;
      }
      const nextTitle = String(wpProjectTitle || '').trim() || `Entwurf ${new Date().toLocaleDateString('de-CH')}`;

      if (projectSaveTarget === 'assembly') {
        const catId = selectedSubgroupCategoryId || subgroupCategories[0]?.id;
        if (!catId) {
          alert('Bitte unter Gruppen zuerst einen Ordner anlegen, dann hier den Ordner wählen.');
          return;
        }
        const hasSomething =
          voxels.length > 0 ||
          sceneModels.length > 0 ||
          sceneProps.length > 0 ||
          pipeRuns.length > 0 ||
          Object.keys(paintedFaces).length > 0;
        if (!hasSomething) {
          alert('Szene ist leer – nichts zu speichern.');
          return;
        }
        const row = {
          id: THREE.MathUtils.generateUUID(),
          categoryId: catId,
          name: nextTitle,
          createdAt: Date.now(),
          fullScene: true,
          thumbnail,
          voxels: voxels.map((v) => JSON.parse(JSON.stringify(v))),
          paintedFaces: JSON.parse(JSON.stringify(paintedFaces)),
          sceneModels: sceneModels.map((m) => JSON.parse(JSON.stringify(m))),
          sceneProps: sceneProps.map((p) => JSON.parse(JSON.stringify(p))),
          pipeRuns: pipeRuns.map((r) => JSON.parse(JSON.stringify(r))),
        };
        try {
          const next = [...subgroupModules, row];
          const db = await openFabetsStudioIdb();
          await idbReplaceStoreContents(db, SUBGROUP_MODULES_STORE, next);
          setSubgroupModules(next);
          setWpSaveMessage(`Baugruppe gespeichert („${nextTitle}“) – unter Gruppen einfügbar.`);
        } catch (error) {
          console.warn(error);
          alert('Baugruppe speichern fehlgeschlagen.');
        }
        return;
      }

      const nextDescription = String(projectDescription || '').trim();
      const sceneSettings = {
        hdri,
        envIntensity,
        envBlur,
        showHdriBackground,
        showGrid,
        showFloor,
        floorOffset,
        dirLightIntensity,
        ambientLightIntensity,
        tripodLightIntensity,
        spotAngle,
        isPerspective,
        cameraView,
        viewCubeYaw,
        viewCubePitch,
        cameraFov,
        globalScale,
        isMirrorXActive,
        isMirrorZActive,
        showDyneemaCables,
        gridColor,
        metaVolumeDemoEnabled,
        metaBackrestAngle,
        metaHeadrestAngle,
        isStaticsActive,
        femSupportType,
      };
      const snapshot = { voxels, paintedFaces, sceneProps, sceneModels, pipeRuns, sceneSettings };
      const nextItem = {
        id: `demo-${Date.now()}`,
        title: nextTitle,
        description: nextDescription,
        thumbnail,
        snapshot,
        createdAt: Date.now(),
      };
      if (wpProjectsEndpoint) {
        try {
          const response = await fetch(wpProjectsEndpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(fabetsEffectiveApiKey ? { 'x-fabets-key': fabetsEffectiveApiKey } : {}),
            },
            body: JSON.stringify(nextItem),
          });
          if (!response.ok) {
            const payload = await response.json().catch(() => null);
            throw new Error(payload?.error || `HTTP ${response.status}`);
          }
          await fetchDemoProjectsFromWp();
          setWpSaveMessage(`Szenen-Projekt gespeichert: ${nextTitle}`);
          return;
        } catch (error) {
          setWpSaveMessage('WP-Speichern fehlgeschlagen, lokal gespeichert.');
        }
      }
      setDemoProjects((prev) => [nextItem, ...prev].slice(0, MAX_DEMO_PROJECTS));
      setWpSaveMessage(`Szenen-Projekt gespeichert: ${nextTitle}`);
    };
    saveAsync();
  }, [
    captureSceneThumbnail,
    wpProjectTitle,
    projectDescription,
    projectSaveTarget,
    voxels,
    paintedFaces,
    sceneProps,
    sceneModels,
    pipeRuns,
    selectedSubgroupCategoryId,
    subgroupCategories,
    subgroupModules,
    wpProjectsEndpoint,
    fabetsEffectiveApiKey,
    fetchDemoProjectsFromWp,
    hdri,
    envIntensity,
    envBlur,
    showHdriBackground,
    showGrid,
    showFloor,
    floorOffset,
    dirLightIntensity,
    ambientLightIntensity,
    tripodLightIntensity,
    spotAngle,
    isPerspective,
    cameraView,
    viewCubeYaw,
    viewCubePitch,
    cameraFov,
    globalScale,
    isMirrorXActive,
    isMirrorZActive,
    showDyneemaCables,
    gridColor,
    metaVolumeDemoEnabled,
    metaBackrestAngle,
    metaHeadrestAngle,
    isStaticsActive,
    femSupportType,
  ]);
  const loadDemoProject = useCallback((demo) => {
    if (!demo?.snapshot) return;
    const ok = applyProjectSnapshot(demo.snapshot);
    if (!ok) return;
    if (demo.title) setWpProjectTitle(demo.title);
    setProjectDescription(String(demo.description || ''));
    setWpSaveMessage(`Demo geladen: ${demo.title || 'Unbenannt'}`);
  }, [applyProjectSnapshot]);
  const deleteDemoProject = useCallback((id) => {
    if (!id) return;
    const deleteAsync = async () => {
      if (wpProjectsEndpoint) {
        try {
          const response = await fetch(`${wpProjectsEndpoint}/${encodeURIComponent(String(id))}`, {
            method: 'DELETE',
            headers: {
              ...(fabetsEffectiveApiKey ? { 'x-fabets-key': fabetsEffectiveApiKey } : {})
            }
          });
          if (!response.ok) {
            const payload = await response.json().catch(() => null);
            throw new Error(payload?.error || `HTTP ${response.status}`);
          }
          await fetchDemoProjectsFromWp();
          return;
        } catch (error) {
          setWpSaveMessage('WP-Löschen fehlgeschlagen, lokaler Eintrag entfernt.');
        }
      }
      setDemoProjects((prev) => prev.filter((demo) => demo.id !== id));
    };
    deleteAsync();
  }, [wpProjectsEndpoint, fabetsEffectiveApiKey, fetchDemoProjectsFromWp]);

  const clearLocalBaugruppenForAdmin = useCallback(async () => {
    const db = await openFabetsStudioIdb();
    const def = { id: 'cat-default', name: 'Meine Baugruppen' };
    await idbReplaceStoreContents(db, SUBGROUP_CATEGORIES_STORE, [def]);
    await idbReplaceStoreContents(db, SUBGROUP_MODULES_STORE, []);
    setSubgroupCategories([def]);
    setSubgroupModules([]);
    setSelectedSubgroupCategoryId('cat-default');
  }, []);

  const clearLocalCustomPartsForAdmin = useCallback(() => {
    setCustomLibraryParts([]);
  }, []);

  const getHitWorldNormal = (hit, targetNormal, normalMatrix) => {
    if (!hit?.face || !hit?.object) return false;
    normalMatrix.getNormalMatrix(hit.object.matrixWorld); targetNormal.copy(hit.face.normal).applyMatrix3(normalMatrix).normalize();
    return targetNormal.lengthSq() > 0;
  };

  const setAxisNormalFromWorldHit = (hitPointWorld, voxelCenterWorld, targetNormal) => {
    if (!hitPointWorld || !voxelCenterWorld || !targetNormal) return false;
    const dx = hitPointWorld.x - voxelCenterWorld.x;
    const dy = hitPointWorld.y - voxelCenterWorld.y;
    const dz = hitPointWorld.z - voxelCenterWorld.z;
    const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
    if (ax >= ay && ax >= az) targetNormal.set(Math.sign(dx) || 1, 0, 0);
    else if (az >= ax && az >= ay) targetNormal.set(0, 0, Math.sign(dz) || 1);
    else targetNormal.set(0, Math.sign(dy) || 1, 0);
    return true;
  };
  const handleVoxelClick = (e, id, position) => {
    e.stopPropagation();
    const activePlacementModelId = modelDragStateRef.current.modelId || activeModelId || selectedSceneModelIdRef.current;
    const targetVoxel = voxels.find((voxel) => voxel.id === id);
    const canReattachPart =
      activeTool === TOOLS.PLACE_PART &&
      activePlacementModelId != null &&
      targetVoxel &&
      sceneModelsRef.current.some((model) => model.id === activePlacementModelId && model?.placementMode === 'menu_part');

    if (canReattachPart) {
      const centerLocal = new THREE.Vector3(targetVoxel.position[0], targetVoxel.position[1], targetVoxel.position[2]);
      const centerWorld = centerLocal.clone();
      if (contentRef.current) contentRef.current.localToWorld(centerWorld);
      const normalVec = new THREE.Vector3(0, 1, 0);
      if (e?.point) setAxisNormalFromWorldHit(e.point, centerWorld, normalVec);
      const normal = [normalVec.x, normalVec.y, normalVec.z];
      const scale = targetVoxel.scale || 1;
      const surfaceOffset = VOXEL_SIZE * scale;
      updateSceneModel(activePlacementModelId, (model) => ({
        ...model,
        position: [
          Number((targetVoxel.position[0] + normal[0] * surfaceOffset).toFixed(4)),
          Number((targetVoxel.position[1] + normal[1] * surfaceOffset).toFixed(4)),
          Number((targetVoxel.position[2] + normal[2] * surfaceOffset).toFixed(4))
        ]
      }));
      commitMirroredMenuPartClones(activePlacementModelId);
      setActiveModelId(activePlacementModelId);
      setPendingPlacementModelId(null);
      setPartPlacementUi((prev) => ({ ...prev, active: true, ready: true, snapped: true }));
      return;
    }

    if (pendingPlacementModelId != null && activeTool === TOOLS.PLACE_PART) {
      // Beim ersten Klick auf ein Voxel die Position sicher aus dem aktuellen Event
      // berechnen, bevor der Pending-Modus beendet wird.
      const mid = pendingPlacementModelId;
      applySceneModelDrag(mid, e);
      commitMirroredMenuPartClones(mid);
      setPendingPlacementModelId(null);
      setActiveModelId(null);
      modelDragStateRef.current = { isDragging: false, modelId: null, pointerId: null };
      partDragActivationRef.current = { armed: false, startX: 0, startY: 0 };
      setPartPlacementUi({ active: false, ready: false, snapped: false });
      return;
    }
    if (modelDragStateRef.current.isDragging) {
      if (activeTool === TOOLS.PLACE_PART) {
        releaseSceneModelDrag(e);
        return;
      }
      modelDragStateRef.current.isDragging = false;
      modelDragStateRef.current.pointerId = null;
      setActiveModelId(null);
      if (e?.stopPropagation) e.stopPropagation();
      return;
    }
    if (activeModelId) return;
    if (activeTab === TABS.PROPS && activeTool === TOOLS.PLACE_WEIGHT) {
      createWeightModelFromPointerEvent(e);
      return;
    }
    if (isPaintMode && activeColor !== null) {
      if (!e?.object?.isMesh) return;
      setVoxels((prev) => {
        const root = prev.find((v) => v.id === id);
        if (!root) return prev;
        const nextColor = activeColor === PAINT_CLEAR ? null : activeColor;
        if (!isMirrorXActive && !isMirrorZActive) {
          return prev.map((voxel) => (voxel.id === id ? { ...voxel, color: nextColor } : voxel));
        }
        const targetIds = new Set([id]);
        for (const p of expandSymmetricWorldPositions(root.position, isMirrorXActive, isMirrorZActive)) {
          const twin = prev.find((w) => posKey4(w.position) === posKey4(p));
          if (twin) targetIds.add(twin.id);
        }
        return prev.map((voxel) => (targetIds.has(voxel.id) ? { ...voxel, color: nextColor } : voxel));
      });
      return;
    }
    /** Voxelauswahl für Baugruppen-Teilmenge: im Tab „Gruppen“, nicht im Props-Menü. */
    if (activeTab === TABS.GROUPS) {
      if (e.shiftKey) setSelectedVoxels((prev) => (prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id]));
      else setSelectedVoxels((prev) => (prev.length === 1 && prev[0] === id ? [] : [id]));
      return;
    }
    if (!isStructureMode && !isVoxelBuildContext) return;

    if (activeTab === TABS.MATERIALS) {
      const faceIndex = Math.floor(e.faceIndex / 2);
      lastVoxelStructureFaceRef.current = { voxelId: id, faceIndex };
      setPaintedFaces((prev) => {
        const payload = { shape: selectedShape, material: selectedMaterial, textureRotSteps: 0 };
        const next = { ...prev, [`${id}-${faceIndex}`]: payload };
        const source = voxels.find((v) => v.id === id);
        if (!source || (!isMirrorXActive && !isMirrorZActive)) return next;
        for (const [mx, mz] of mirrorPaintTransformPairs(isMirrorXActive, isMirrorZActive)) {
          const p = mirrorWorldPositionXZ(source.position, mx, mz);
          const twin = voxels.find((w) => posKey4(w.position) === posKey4(p));
          if (twin) {
            const f2 = mirroredFaceIndexXZ(faceIndex, mx, mz);
            next[`${twin.id}-${f2}`] = payload;
          }
        }
        return next;
      });
    }
  };
  const handlePropSocketBuild = (e) => { /* Wird bei Bedarf im Detail geladen */ };
  const handleRightClick = (e, id, type) => {
    e.stopPropagation(); e.nativeEvent.preventDefault();
    if (type === 'voxel') {
      const faceIndex = e.faceIndex !== undefined ? Math.floor(e.faceIndex / 2) : -1;
      const faceKey = `${id}-${faceIndex}`;
      if (faceIndex !== -1 && paintedFaces[faceKey]) {
        const newFaces = { ...paintedFaces };
        delete newFaces[faceKey];
        const clickedVoxel = voxels.find((v) => v.id === id);
        if (clickedVoxel && (isMirrorXActive || isMirrorZActive)) {
          for (const [mx, mz] of mirrorPaintTransformPairs(isMirrorXActive, isMirrorZActive)) {
            const mirrorPos = mirrorWorldPositionXZ(clickedVoxel.position, mx, mz);
            const mirrorVoxel = voxels.find((v) => posKey4(v.position) === posKey4(mirrorPos));
            if (mirrorVoxel) {
              const mf = mirroredFaceIndexXZ(faceIndex, mx, mz);
              delete newFaces[`${mirrorVoxel.id}-${mf}`];
            }
          }
        }
        setPaintedFaces(newFaces);
      } else {
        const rootVoxel = voxels.find((v) => v.id === id);
        const idsToRemove = new Set([id]);
        if (rootVoxel && (isMirrorXActive || isMirrorZActive)) {
          for (const p of expandSymmetricWorldPositions(rootVoxel.position, isMirrorXActive, isMirrorZActive)) {
            const symVoxel = voxels.find((v) => posKey4(v.position) === posKey4(p));
            if (symVoxel) idsToRemove.add(symVoxel.id);
          }
        }
        const updatedVoxels = voxels.filter((v) => !idsToRemove.has(v.id));
        const newFaces = { ...paintedFaces };
        idsToRemove.forEach((rmId) => {
          Object.keys(newFaces).forEach((k) => { if (k.startsWith(`${rmId}-`)) delete newFaces[k]; });
        });
        setVoxels(updatedVoxels);
        setPaintedFaces(newFaces);
      }
    } else if (type === 'prop') {
      const root = sceneProps.find((p) => p.id === id);
      let idsToRemove = new Set([id]);
      if (root && Array.isArray(root.position) && root.position.length >= 3 && (isMirrorXActive || isMirrorZActive)) {
        const keys = new Set(expandSymmetricWorldPositions(root.position, isMirrorXActive, isMirrorZActive).map(posKey4));
        sceneProps.forEach((p) => {
          if (p.type === root.type && Array.isArray(p.position) && p.position.length >= 3 && keys.has(posKey4(p.position))) {
            idsToRemove.add(p.id);
          }
        });
      }
      setSceneProps(sceneProps.filter((p) => !idsToRemove.has(p.id)));
      if (idsToRemove.has(selectedScenePropId)) setSelectedScenePropId(null);
    } else if (type === 'model') {
      const rootModel = sceneModels.find((m) => m.id === id);
      let idsToRemove = new Set([id]);
      if (rootModel && Array.isArray(rootModel.position) && rootModel.position.length >= 3 && (isMirrorXActive || isMirrorZActive)) {
        const keys = new Set(expandSymmetricWorldPositions(rootModel.position, isMirrorXActive, isMirrorZActive).map(posKey4));
        sceneModels.forEach((m) => {
          if (Array.isArray(m.position) && m.position.length >= 3 && keys.has(posKey4(m.position))) {
            if (m.type === rootModel.type && String(m.url || '') === String(rootModel.url || '')) idsToRemove.add(m.id);
          }
        });
      }
      setSceneModels((prev) => prev
        .filter((model) => !idsToRemove.has(model.id))
        .map((model) => {
          if (model?.hingeLink?.masterId != null && idsToRemove.has(model.hingeLink.masterId)) {
            const next = { ...model };
            delete next.hingeLink;
            return next;
          }
          return model;
        }));
      setSelectedWeightId((prev) => (idsToRemove.has(prev) ? null : prev));
      if (selectedSceneModelIdRef.current != null && idsToRemove.has(selectedSceneModelIdRef.current)) selectedSceneModelIdRef.current = null;
      setSelectedSceneModelId((prev) => (idsToRemove.has(prev) ? null : prev));
      setHingePairSourceId((prev) => (idsToRemove.has(prev) ? null : prev));
    } else if (type === 'pipe') {
      setPipeRuns((prev) => prev.filter((p) => p.id !== id));
    }
  };
  const updateScenePropPosition = (propId, axisIndex, value) => { /* Props Position Update */ };
  const USDZ_EMAIL_ENDPOINT = process.env.REACT_APP_USDZ_MAIL_ENDPOINT || 'https://fabets.builders/wp-json/fabets/v1/send-usdz';
  const usdzFileName = `${wpProjectTitle?.trim()?.replace(/\s+/g, '_') || 'mein_projekt'}.usdz`;

  const createUsdzBlob = useCallback(async () => {
    if (!exportGroupRef.current) {
      throw new Error('Keine 3D-Daten zum Exportieren gefunden.');
    }
    const exporter = new USDZExporter();

    // Export auf geklontem Scene-Tree, damit Laufzeit-Materialien unveraendert bleiben.
    const exportRoot = exportGroupRef.current.clone(true);
    exportRoot.traverse((obj) => {
      if (!obj?.isMesh || !obj.material) return;
      const normalizeMaterial = (mat) => {
        if (!mat) return mat;
        const source = mat;
        const isVideoTexture = Boolean(source.map?.isVideoTexture);

        // USDZExporter unterstuetzt nur MeshStandardMaterial.
        // Andere Materialtypen werden fuer den Export auf ein Standardmaterial abgebildet.
        const standard = source.isMeshStandardMaterial
          ? source.clone()
          : new THREE.MeshStandardMaterial({
              color: source.color ? source.color.clone() : new THREE.Color('#ffffff'),
              map: source.map || null,
              emissive: source.emissive ? source.emissive.clone() : new THREE.Color('#000000'),
              emissiveIntensity: Number.isFinite(source.emissiveIntensity) ? source.emissiveIntensity : 0,
              roughness: Number.isFinite(source.roughness) ? source.roughness : 0.8,
              metalness: Number.isFinite(source.metalness) ? source.metalness : 0.0,
              transparent: Boolean(source.transparent),
              opacity: Number.isFinite(source.opacity) ? source.opacity : 1,
            });

        // Video-Texturen sind in USDZ/QuickLook nicht als laufende MP4 nutzbar.
        // Wir entfernen sie und behalten die Grundfarbe als stabile Fallback-Darstellung.
        if (isVideoTexture) {
          standard.map = null;
          if (!source.color) standard.color = new THREE.Color('#777777');
        }

        if ('side' in standard && standard.side === THREE.DoubleSide) {
          // USDZ/QuickLook unterstuetzt kein DoubleSide.
          standard.side = THREE.FrontSide;
        }

        return standard;
      };
      obj.material = Array.isArray(obj.material) ? obj.material.map(normalizeMaterial) : normalizeMaterial(obj.material);
    });

    let usdzData;
    if (typeof exporter.parseAsync === 'function') {
      usdzData = await exporter.parseAsync(exportRoot, { quickLookCompatible: true });
    } else {
      usdzData = await new Promise((resolve, reject) => {
        exporter.parse(exportRoot, resolve, reject, { quickLookCompatible: true });
      });
    }

    const bytes =
      usdzData instanceof Uint8Array
        ? usdzData
        : usdzData instanceof ArrayBuffer
          ? new Uint8Array(usdzData)
          : new Uint8Array(0);

    if (!bytes.length || bytes.length < 100) {
      throw new Error(`USDZ Export lieferte ungueltige Dateigroesse (${bytes.length} Bytes).`);
    }

    setLastUsdzSizeBytes(bytes.length);
    return new Blob([bytes], { type: 'model/vnd.usdz+zip' });
  }, []);

  const handleUSDZExport = async () => {
    try {
      setIsExporting(true);
      const blob = await createUsdzBlob();
      const file = new File([blob], usdzFileName, { type: blob.type });

      // iPad/iPhone: nutzt Share-Sheet und erlaubt direktes Teilen in die Mail-App.
      if (navigator.share && navigator.canShare) {
        const sharePayload = {
          title: 'USDZ Export',
          text: '3D Modell fuer AR QuickLook',
          files: [file],
        };
        if (navigator.canShare(sharePayload)) {
          try {
            await navigator.share(sharePayload);
            return;
          } catch (shareError) {
            // Wenn Share nicht erlaubt/verfuegbar ist, auf Download-Fallback wechseln.
            // AbortError (User bricht aktiv ab) soll den Export still beenden.
            if (shareError?.name === 'AbortError') {
              return;
            }
          }
        }
      }

      const url = URL.createObjectURL(blob);

      const link = document.createElement('a');
      link.style.display = 'none';
      link.href = url;
      link.download = usdzFileName;
      document.body.appendChild(link);
      link.click();

      // Aufräumen (sicher: Browser/Extensions können den Knoten schon entfernt haben)
      if (link.parentNode) link.parentNode.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('Fehler beim USDZ Export:', error);
      alert('Der USDZ Export ist fehlgeschlagen. Details in der Konsole.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleUSDZSendByEmail = async () => {
    const targetEmail = usdzEmail.trim();
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailPattern.test(targetEmail)) {
      alert('Bitte gib eine gueltige E-Mail-Adresse ein.');
      return;
    }
    try {
      setIsSendingUsdEmail(true);
      const blob = await createUsdzBlob();
      const formData = new FormData();
      formData.append('email', targetEmail);
      formData.append('subject', `USDZ Export: ${wpProjectTitle || 'Mein Projekt'}`);
      formData.append('file', blob, usdzFileName);
      if (fabetsEffectiveApiKey) formData.append('api_key', fabetsEffectiveApiKey);

      const response = await fetch(USDZ_EMAIL_ENDPOINT, {
        method: 'POST',
        body: formData,
      });
      if (!response.ok) {
        let errorMessage = `Mail-Endpoint antwortete mit ${response.status}`;
        try {
          const payload = await response.json();
          if (payload?.error) errorMessage += `: ${payload.error}`;
        } catch (parseError) {
          try {
            const text = await response.text();
            if (text) errorMessage += `: ${text}`;
          } catch (textError) {}
        }
        throw new Error(errorMessage);
      }
      alert(`USDZ wurde an ${targetEmail} gesendet.`);
    } catch (error) {
      console.error('Fehler beim USDZ E-Mail-Versand:', error);
      alert('Der E-Mail-Versand ist fehlgeschlagen. Details in der Konsole.');
    } finally {
      setIsSendingUsdEmail(false);
    }
  };

  const handleUSDZPrepare = async () => {
    try {
      setIsPreparingUsdz(true);
      await createUsdzBlob();
    } catch (error) {
      console.error('Fehler beim USDZ Vorab-Check:', error);
      alert('USDZ Vorab-Check fehlgeschlagen. Details in der Konsole.');
    } finally {
      setIsPreparingUsdz(false);
    }
  };

  useEffect(() => {
    const handleModelRotateKey = (event) => {
      const targetTag = String(event?.target?.tagName || '').toLowerCase();
      if (targetTag === 'input' || targetTag === 'textarea' || event?.target?.isContentEditable) return;
      const key = String(event.key || '').toLowerCase();
      const modelId = selectedSceneModelIdRef.current;

      if (modelId && (key === 'arrowleft' || key === 'arrowright')) {
        const tabOk = activeTabRef.current === TABS.MATERIALS;
        const modeOk = appModeRef.current === APP_MODES.STRUCTURE;
        const dir = key === 'arrowleft' ? -1 : 1;
        const texDelta = dir * (event.shiftKey ? 2 : 1);
        if (tabOk && modeOk) {
          const m = sceneModelsRef.current?.find((x) => x.id === modelId);
          if (m?.librarySurfaceMaterial) {
            event.preventDefault();
            bumpLibrarySurfacePlanarRotationRef.current(texDelta);
            return;
          }
          const lf = lastVoxelStructureFaceRef.current;
          if (lf && lf.voxelId != null && lf.faceIndex != null) {
            const pk = `${lf.voxelId}-${lf.faceIndex}`;
            if (paintedFacesRef.current?.[pk]) {
              event.preventDefault();
              bumpVoxelFaceTextureRotationRef.current(lf.voxelId, lf.faceIndex, texDelta);
              return;
            }
          }
        }
      }

      if (!['r', 'q', 'e', 'arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(key)) return;
      if (!modelId) return;
      event.preventDefault();
      const direction = (key === 'q' || key === 'arrowleft' || key === 'arrowdown') ? -1 : 1;
      const axis = (key === 'arrowup' || key === 'arrowdown') ? 'x' : 'y';
      rotateSceneModelRef.current(modelId, direction, axis);
      // Kein applySceneModelDrag: sonst Raycast mit oft veralteter Mausposition → Prop springt auf falsche Voxelfläche.
      // Mausrad beim aktiven Drag: siehe handleSceneModelWheel (nur wenn isDragging).
    };
    window.addEventListener('keydown', handleModelRotateKey);
    return () => { window.removeEventListener('keydown', handleModelRotateKey); };
  }, []);

  // Jeder Voxel im Array zählt genau einmal mit 5 CHF
  const totalCost = voxels.length * 5;
  const stats = useMemo(() => {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (const voxel of voxels) {
      const s = voxel?.scale || 1;
      const half = (VOXEL_SIZE * s) / 2;
      const [x, y, z] = voxel.position;
      minX = Math.min(minX, x - half);
      minY = Math.min(minY, y - half);
      minZ = Math.min(minZ, z - half);
      maxX = Math.max(maxX, x + half);
      maxY = Math.max(maxY, y + half);
      maxZ = Math.max(maxZ, z + half);
    }

    const width = voxels.length ? (maxX - minX) : 0;
    const height = voxels.length ? (maxY - minY) : 0;
    const depth = voxels.length ? (maxZ - minZ) : 0;

    return {
      elements: voxels.length,
      weight: voxels.length * 0.120,
      volume: voxels.length * 0.06,
      cost: totalCost,
      dimensions: { width, height, depth }
    };
  }, [voxels, totalCost]);

  /** Umschließende Box: feste Voxel + Bau-Vorschau (Zug/Hover), inkl. Spiegel-Vorschau. */
  const liveEnvelopeDimensions = useMemo(() => {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let any = false;
    const addBoxAt = (pos, scale = 1) => {
      const half = (VOXEL_SIZE * scale) / 2;
      const [x, y, z] = pos;
      minX = Math.min(minX, x - half);
      minY = Math.min(minY, y - half);
      minZ = Math.min(minZ, z - half);
      maxX = Math.max(maxX, x + half);
      maxY = Math.max(maxY, y + half);
      maxZ = Math.max(maxZ, z + half);
      any = true;
    };
    for (const voxel of voxels) {
      addBoxAt(voxel.position, voxel.scale || 1);
    }
    const buildPreview =
      activeTab === TABS.PROPS && activeTool === TOOLS.BUILD;
    if (buildPreview) {
      if (isDrawing && tempVoxels.length > 0) {
        for (const p of tempVoxels) {
          for (const q of expandSymmetricWorldPositions(p, isMirrorXActive, isMirrorZActive)) {
            addBoxAt(q, 1);
          }
        }
      } else if (previewVoxel) {
        for (const q of expandSymmetricWorldPositions(previewVoxel, isMirrorXActive, isMirrorZActive)) {
          addBoxAt(q, 1);
        }
      }
    }
    if (!any) return { width: 0, height: 0, depth: 0 };
    return {
      width: maxX - minX,
      height: maxY - minY,
      depth: maxZ - minZ,
    };
  }, [
    voxels,
    activeTab,
    activeTool,
    isDrawing,
    tempVoxels,
    previewVoxel,
    isMirrorXActive,
    isMirrorZActive,
  ]);

  /** Außenlänge Träger (Zug) für BOM — früher zusätzlich Linie/Label in der Szene. */
  const buildBeamPreview = useMemo(() => {
    if (activeTab !== TABS.PROPS || activeTool !== TOOLS.BUILD || !isDrawing || !extrudeNormal || tempVoxels.length < 1) {
      return null;
    }
    const n = extrudeNormal;
    const first = tempVoxels[0];
    const last = tempVoxels[tempVoxels.length - 1];
    const half = VOXEL_SIZE / 2;
    const bx = first[0] - n[0] * half;
    const by = first[1] - n[1] * half;
    const bz = first[2] - n[2] * half;
    const fx = last[0] + n[0] * half;
    const fy = last[1] + n[1] * half;
    const fz = last[2] + n[2] * half;
    const spanM = Math.hypot(fx - bx, fy - by, fz - bz);
    return {
      spanMm: Math.round(spanM * 1000),
      cells: tempVoxels.length,
    };
  }, [activeTab, activeTool, isDrawing, extrudeNormal, tempVoxels]);

  const buildPreviewAffectsEnvelope =
    activeTab === TABS.PROPS &&
    activeTool === TOOLS.BUILD &&
    ((isDrawing && tempVoxels.length > 0) || (!isDrawing && previewVoxel != null));

  const setCameraPreset = useCallback((mode) => {
    if (mode === 'perspective') {
      setIsPerspective(true);
      setCameraView('iso');
    } else {
      setIsPerspective(false);
      setCameraView(mode);
    }
    setResetCam((prev) => prev + 1);
  }, []);

  /** Nur in die Perspektive wechseln; `cameraView` beibehalten, damit CameraController nicht sofort auf Iso zurückspringt (freies Drehen am Cube). */
  const onNavCubeBeginOrbitDrag = useCallback(() => {
    setIsPerspective(true);
  }, []);

  const catalogMaterialsDisplayed = useMemo(
    () => mergeCatalogMaterialDisplayNames(catalog.materials, menuEditorDisplayNames.catalogMaterialNames),
    [catalog.materials, menuEditorDisplayNames.catalogMaterialNames],
  );

  const textureCatalogDisplayed = useMemo(
    () => mergeTextureCatalogDisplayNames(textureCatalog, menuEditorDisplayNames.textureNames),
    [textureCatalog, menuEditorDisplayNames.textureNames],
  );

  const FORM_DEFS = useMemo(() => Object.fromEntries(catalog.panelForms.map(item => [item.id, item])), [catalog.panelForms]);
  
  const TEXTURE_DEFS = useMemo(() => {
    return Object.fromEntries(
      textureCatalogDisplayed.categories.flatMap((category) =>
        category.items.map((item) => [
          item.id,
          {
            id: item.id,
            name: item.name,
            textureCategoryId: category.id,
            type: 'standard',
            category: category.name,
            texture: item.path,
            thumb: item.path,
            color: '#ffffff',
            roughness: 0.8,
            metalness: 0.0,
            tags: [category.name.toLowerCase()]
          }
        ])
      )
    );
  }, [textureCatalogDisplayed]);

  const MATERIAL_DEFS = useMemo(() => ({
    ...Object.fromEntries((catalogMaterialsDisplayed || []).map((item) => [item.id, item])),
    ...TEXTURE_DEFS,
  }), [catalogMaterialsDisplayed, TEXTURE_DEFS]);

  const applySurfaceMaterialToSceneModels = useCallback((modelId) => {
    if (!selectedMaterial) return;
    const matDef = MATERIAL_DEFS[selectedMaterial];
    if (!matDef) return;
    setSceneModels((prev) => {
      const root = prev.find((m) => m.id === modelId);
      if (!root || !Array.isArray(root.position) || root.position.length < 3) {
        return prev.map((m) => (m.id === modelId ? { ...m, librarySurfaceMaterial: selectedMaterial, color: null, librarySurfacePlanarRotationSteps: 0 } : m));
      }
      if (!isMirrorXActive && !isMirrorZActive) {
        return prev.map((m) => (m.id === modelId ? { ...m, librarySurfaceMaterial: selectedMaterial, color: null, librarySurfacePlanarRotationSteps: 0 } : m));
      }
      const keys = new Set(expandSymmetricWorldPositions(root.position, isMirrorXActive, isMirrorZActive).map(posKey4));
      const rootUrl = String(root.url || '');
      const rootType = root.type;
      return prev.map((m) => {
        if (!Array.isArray(m.position) || m.position.length < 3) return m;
        if (m.type !== rootType) return m;
        if (rootUrl && String(m.url || '') !== rootUrl) return m;
        return keys.has(posKey4(m.position)) ? { ...m, librarySurfaceMaterial: selectedMaterial, color: null, librarySurfacePlanarRotationSteps: 0 } : m;
      });
    });
  }, [selectedMaterial, isMirrorXActive, isMirrorZActive, MATERIAL_DEFS]);

  const groupedSolidMaterials = useMemo(() => {
    const groups = {};
    Object.values(MATERIAL_DEFS).forEach((mat) => {
      if (!mat || mat.type === 'video') return;
      const cat = mat.category || 'Andere';
      if (!groups[cat]) groups[cat] = [];
      groups[cat].push(mat);
    });
    return groups;
  }, [MATERIAL_DEFS]);

  const groupedVideoMaterials = useMemo(() => {
    const groups = {};
    Object.values(MATERIAL_DEFS).forEach((mat) => {
      if (!mat || mat.type !== 'video') return;
      const cat = mat.category || 'Video';
      if (!groups[cat]) groups[cat] = [];
      groups[cat].push(mat);
    });
    return groups;
  }, [MATERIAL_DEFS]);

  const textureGalleryItems = useMemo(() => {
    return Object.values(MATERIAL_DEFS)
      .filter((m) => m && m.type !== 'video')
      .filter((m) => !m.thumb || !textureThumbLoadFailed[m.id])
      .sort((a, b) => {
        const au = a.textureCategoryId === 'uploads' ? 0 : 1;
        const bu = b.textureCategoryId === 'uploads' ? 0 : 1;
        if (au !== bu) return au - bu;
        const ca = String(a.category || '');
        const cb = String(b.category || '');
        if (ca !== cb) return ca.localeCompare(cb, 'de');
        return String(a.name || '').localeCompare(String(b.name || ''), 'de');
      });
  }, [MATERIAL_DEFS, textureThumbLoadFailed]);

  const voxelStressColors = useMemo(() => {
    if (!isStaticsActive) return {};
    return Object.fromEntries(voxels.map((voxel) => [voxel.id, getVoxelStressColor(voxel, voxels, sceneModels, femSupportType, pipeRuns)]));
  }, [isStaticsActive, voxels, sceneModels, femSupportType, pipeRuns]);

  const criticalVoxelCount = useMemo(() => {
    if (!isStaticsActive) return 0;
    return voxels.reduce((count, voxel) => {
      const color = voxelStressColors[voxel.id];
      return (color === '#f59e0b' || color === '#ef4444' || color === '#991b1b') ? count + 1 : count;
    }, 0);
  }, [isStaticsActive, voxels, voxelStressColors]);

  /** Aggregierte Kennzahlen aus demselben Heuristik-Modell wie die Färbung (dimensionslos). */
  const femApproxSummary = useMemo(() => {
    if (!isStaticsActive || voxels.length === 0) return null;
    let maxStress = 0;
    let sumStress = 0;
    for (const v of voxels) {
      const { finalStress } = computeVoxelStressMetrics(v, voxels, sceneModels, femSupportType, pipeRuns);
      maxStress = Math.max(maxStress, finalStress);
      sumStress += finalStress;
    }
    const meanStress = sumStress / voxels.length;
    const weights = sceneModels.filter((m) => m.type === 'TEST_WEIGHT');
    const totalTestWeightKg = weights.reduce((acc, m) => acc + (Number(m.weightValue) || 0), 0);
    return {
      maxStress,
      meanStress,
      maxTierLabel: femStressIndexTierLabel(maxStress),
      voxelCount: voxels.length,
      testWeightCount: weights.length,
      totalTestWeightKg,
    };
  }, [isStaticsActive, voxels, sceneModels, femSupportType, pipeRuns]);

  const applyFemReferencePersonLoad = useCallback(() => {
    const kg = FEM_REFERENCE_SCENARIO.personMassKg;
    const weights = sceneModels.filter((m) => m.type === 'TEST_WEIGHT');
    if (!weights.length) {
      setAppMode(APP_MODES.PROPS);
      setActiveTool(TOOLS.PLACE_WEIGHT);
      setActiveMenuProp('Prüfgewicht');
      return;
    }
    setSceneModels((prev) => prev.map((m) => (m.type === 'TEST_WEIGHT' ? { ...m, weightValue: kg } : m)));
    setSelectedWeightId((prev) => (prev && weights.some((w) => w.id === prev) ? prev : weights[0].id));
  }, [sceneModels]);

  const mirrorHelperLayout = useMemo(() => {
    const pad = GRID * 3;
    const minSpan = GRID * 6;
    if (!voxels.length) {
      return {
        yMid: VOXEL_SIZE * 2,
        xMid: 0,
        zMid: 0,
        spanX: minSpan,
        spanZ: minSpan,
        spanY: VOXEL_SIZE * 8,
      };
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const v of voxels) {
      const [x, y, z] = v.position;
      const s = (v.scale || 1) * VOXEL_SIZE * 0.55;
      minX = Math.min(minX, x - s);
      maxX = Math.max(maxX, x + s);
      minY = Math.min(minY, y - s);
      maxY = Math.max(maxY, y + s);
      minZ = Math.min(minZ, z - s);
      maxZ = Math.max(maxZ, z + s);
    }
    const xMid = (minX + maxX) / 2;
    const zMid = (minZ + maxZ) / 2;
    const yMid = (minY + maxY) / 2;
    return {
      xMid,
      zMid,
      yMid,
      spanX: Math.max(maxX - minX, minSpan) + pad,
      spanZ: Math.max(maxZ - minZ, minSpan) + pad,
      spanY: Math.max(maxY - minY, minSpan) + pad,
    };
  }, [voxels]);

  const bracingSuggestions = useMemo(() => {
    if (!isStaticsActive || voxels.length === 0) return [];
    const grid = VOXEL_SIZE;
    const toKey = (x, y, z) => `${Math.round(x / grid)}_${Math.round(y / grid)}_${Math.round(z / grid)}`;
    const occupied = new Set(voxels.map((v) => toKey(v.position[0], v.position[1], v.position[2])));
    const stressScore = { '#f59e0b': 1, '#ef4444': 2, '#991b1b': 3 };
    const scanDirs = [
      { dx: grid, dz: 0, name: 'X+' },
      { dx: -grid, dz: 0, name: 'X-' },
      { dx: 0, dz: grid, name: 'Z+' },
      { dx: 0, dz: -grid, name: 'Z-' }
    ];

    const suggestions = [];
    const seen = new Set();
    for (const voxel of voxels) {
      const score = stressScore[voxelStressColors[voxel.id]] || 0;
      if (score === 0) continue;
      const [x, y, z] = voxel.position;
      for (const dir of scanDirs) {
        const supportKey = toKey(x - dir.dx, y - grid, z - dir.dz);
        const braceKey = toKey(x - dir.dx, y, z - dir.dz);
        if (!occupied.has(supportKey) || occupied.has(braceKey) || seen.has(braceKey)) continue;
        seen.add(braceKey);
        suggestions.push({
          id: braceKey,
          position: [x - dir.dx, y, z - dir.dz],
          material: voxel.material || selectedMaterial || 'standard',
          color: voxel.color || CHROME_COLOR,
          severity: score,
          reason: `${dir.name}-Aussteifung neben kritischem Knoten`
        });
      }
    }

    return suggestions
      .sort((a, b) => b.severity - a.severity)
      .slice(0, 12);
  }, [isStaticsActive, voxels, voxelStressColors, selectedMaterial]);

  const applyBracingSuggestions = useCallback((count = 1) => {
    if (!bracingSuggestions.length) return;
    const selected = bracingSuggestions.slice(0, Math.max(1, count));
    const grid = VOXEL_SIZE;
    const toKey = (x, y, z) => `${Math.round(x / grid)}_${Math.round(y / grid)}_${Math.round(z / grid)}`;
    setVoxels((prev) => {
      const occupied = new Set(prev.map((v) => toKey(v.position[0], v.position[1], v.position[2])));
      const additions = [];
      for (const suggestion of selected) {
        const [x, y, z] = suggestion.position;
        const key = toKey(x, y, z);
        if (occupied.has(key)) continue;
        occupied.add(key);
        additions.push({
          id: THREE.MathUtils.generateUUID(),
          position: [x, y, z],
          material: suggestion.material || selectedMaterial || 'standard',
          color: suggestion.color || CHROME_COLOR
        });
      }
      return additions.length > 0 ? [...prev, ...additions] : prev;
    });
  }, [bracingSuggestions, selectedMaterial]);

  const metaBaseVoxels = useMemo(() => {
    const out = [];
    for (let y = 0; y < 2; y++) {
      for (let x = -3; x <= 3; x++) {
        for (let z = -2; z <= 2; z++) {
          out.push([x * VOXEL_SIZE, y * VOXEL_SIZE, z * VOXEL_SIZE]);
        }
      }
    }
    return out;
  }, []);

  const metaBackrestVoxels = useMemo(() => {
    const out = [];
    for (let y = 0; y < 5; y++) {
      for (let x = -3; x <= 3; x++) {
        out.push([x * VOXEL_SIZE, y * VOXEL_SIZE, 0]);
      }
    }
    return out;
  }, []);

  const metaHeadrestVoxels = useMemo(() => {
    const out = [];
    for (let y = 0; y < 2; y++) {
      for (let x = -2; x <= 2; x++) {
        for (let z = 0; z <= 1; z++) {
          out.push([x * VOXEL_SIZE, y * VOXEL_SIZE, z * VOXEL_SIZE]);
        }
      }
    }
    return out;
  }, []);

  const generateSalesDossier = () => {
    if (!domCanvasRef.current) {
      alert("Fehler: 3D Ansicht nicht bereit.");
      return;
    }
    try {
      const bounds = voxels.reduce((acc, v) => {
        acc.minX = Math.min(acc.minX, v.position[0]);
        acc.maxX = Math.max(acc.maxX, v.position[0]);
        acc.minY = Math.min(acc.minY, v.position[1]);
        acc.maxY = Math.max(acc.maxY, v.position[1]);
        acc.minZ = Math.min(acc.minZ, v.position[2]);
        acc.maxZ = Math.max(acc.maxZ, v.position[2]);
        return acc;
      }, { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity });

      const widthM = voxels.length > 0 ? (bounds.maxX - bounds.minX + 0.075).toFixed(2) : '0.00';
      const heightM = voxels.length > 0 ? (bounds.maxY - bounds.minY + 0.075).toFixed(2) : '0.00';
      const depthM = voxels.length > 0 ? (bounds.maxZ - bounds.minZ + 0.075).toFixed(2) : '0.00';

      // 1. Screenshot vom aktuellen 3D-Canvas
      const canvasImgData = domCanvasRef.current.toDataURL('image/jpeg', 1.0);

      const renderViewToDataURL = (posX, posY, posZ, rotX, rotY, rotZ, size = 512) => {
        const gl = glRef.current;
        const scene = sceneRef.current;
        const contentRoot = contentRef.current;
        if (!gl || !scene || !contentRoot) return null;

        const box = new THREE.Box3().setFromObject(contentRoot);
        const center = box.isEmpty() ? new THREE.Vector3(0, 0, 0) : box.getCenter(new THREE.Vector3());
        const extents = box.isEmpty() ? new THREE.Vector3(1, 1, 1) : box.getSize(new THREE.Vector3());
        const maxDim = Math.max(extents.x, extents.y, extents.z) * 1.2;

        const cam = new THREE.OrthographicCamera(-maxDim / 2, maxDim / 2, maxDim / 2, -maxDim / 2, 0.1, 100);
        cam.position.set(center.x + posX * maxDim, center.y + posY * maxDim, center.z + posZ * maxDim);
        cam.lookAt(center);
        cam.rotation.z = rotZ;
        cam.updateProjectionMatrix();

        const renderTarget = new THREE.WebGLRenderTarget(size, size);
        gl.setRenderTarget(renderTarget);
        gl.clear();
        gl.render(scene, cam);

        const pixels = new Uint8Array(size * size * 4);
        gl.readRenderTargetPixels(renderTarget, 0, 0, size, size, pixels);
        gl.setRenderTarget(null);
        renderTarget.dispose();

        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const imgData = ctx.createImageData(size, size);
        for (let i = 0; i < size; i++) {
          for (let j = 0; j < size * 4; j++) {
            imgData.data[(size - 1 - i) * size * 4 + j] = pixels[i * size * 4 + j];
          }
        }
        ctx.putImageData(imgData, 0, 0);
        return canvas.toDataURL('image/jpeg', 0.9);
      };

      const imgTop = renderViewToDataURL(0, 1, 0, 0, 0, 0);
      const imgFront = renderViewToDataURL(0, 0, 1, 0, 0, 0);
      const imgSide = renderViewToDataURL(1, 0, 0, 0, 0, 0);

      // 2. Neues PDF erstellen (Querformat A4)
      const doc = new jsPDF('landscape', 'mm', 'a4');
      
      // 3. Dunkler Header
      doc.setFillColor(30, 41, 59); // Slate-800
      doc.rect(0, 0, 297, 30, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(22);
      doc.setFont("helvetica", "bold");
      doc.text('fabets.os // SALES DOSSIER', 15, 20);
      
      // 4. Projekt-Titel & Datum (über dem quadratischen Hauptbild)
      doc.setTextColor(100, 116, 139);
      doc.setFontSize(10);
      const dateStr = new Date().toLocaleDateString('de-CH');
      doc.text(`PROJEKT: ${wpProjectTitle.toUpperCase()}  |  DATUM: ${dateStr}`, 15, 38);
      
      // 5. Quadratisches Hauptbild + Datenblatt rechts daneben
      doc.setDrawColor(226, 232, 240);
      doc.rect(15, 45, 110, 110, 'S');
      doc.addImage(canvasImgData, 'JPEG', 15, 45, 110, 110);

      const dataColX = 132;
      const valueRightX = 205;

      doc.setTextColor(30, 41, 59);
      doc.setFontSize(11);
      doc.setFont("helvetica", "bold");
      doc.text('Datenblatt', dataColX, 48);

      doc.setFontSize(10);
      doc.text('Dimensionen', dataColX, 58);
      doc.setFont("helvetica", "normal");
      doc.text('Breite (X):', dataColX, 66);
      doc.text(`${widthM} m`, valueRightX, 66, { align: 'right' });
      doc.text('Höhe (Y):', dataColX, 74);
      doc.text(`${heightM} m`, valueRightX, 74, { align: 'right' });
      doc.text('Tiefe (Z):', dataColX, 82);
      doc.text(`${depthM} m`, valueRightX, 82, { align: 'right' });

      doc.setFont("helvetica", "bold");
      doc.setFontSize(10);
      doc.text('Logistik & Auswertung', dataColX, 94);
      doc.setFont("helvetica", "normal");
      doc.text(`Gesamtgewicht:`, dataColX, 104);
      doc.text(`${stats.weight.toFixed(1)} kg`, valueRightX, 104, { align: 'right' });

      doc.text(`Pack-Volumen:`, dataColX, 114);
      doc.text(`${stats.volume.toFixed(1)} L`, valueRightX, 114, { align: 'right' });

      doc.text(`${voxelBuildMenu.title}:`, dataColX, 124);
      doc.text(`${stats.elements} Stk.`, valueRightX, 124, { align: 'right' });

      doc.setDrawColor(203, 213, 225);
      doc.line(dataColX, 130, valueRightX, 130);

      doc.setFontSize(12);
      doc.setFont("helvetica", "bold");
      doc.text(`Total Cost (Est.):`, dataColX, 141);
      doc.setTextColor(0, 150, 200);
      doc.text(`CHF ${stats.cost.toLocaleString()}`, valueRightX, 141, { align: 'right' });
      doc.setTextColor(30, 41, 59);

      doc.setTextColor(71, 85, 105);
      doc.setFontSize(7);
      doc.setFont("helvetica", "bold");
      if (imgTop) {
        doc.text('AUFSICHT', 15, 175);
        doc.addImage(imgTop, 'JPEG', 15, 180, 50, 50);
        doc.rect(15, 180, 50, 50, 'S');
      }
      if (imgFront) {
        doc.text('FRONT', 75, 175);
        doc.addImage(imgFront, 'JPEG', 75, 180, 50, 50);
        doc.rect(75, 180, 50, 50, 'S');
      }
      if (imgSide) {
        doc.text('SEITE', 135, 175);
        doc.addImage(imgSide, 'JPEG', 135, 180, 50, 50);
        doc.rect(135, 180, 50, 50, 'S');
      }
      doc.setFont("helvetica", "normal");
      
      // 7. Speichern
      doc.save(`Dossier_${wpProjectTitle.replace(/\s+/g, '_')}.pdf`);
    } catch (err) {
      console.error(err);
      alert("Fehler beim Erstellen des PDFs.");
    }
  };

  const generateFullProjectReport = () => {
    const gl = glRef.current;
    if (!gl?.domElement) {
      alert("Fehler: 3D Ansicht nicht bereit.");
      return;
    }

    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const MARGIN_X = 30;
    const MARGIN_Y = 36;
    const GRID = 75;
    const RADIUS = 14;
    const INNER = 47;

    const canvasImg = gl.domElement.toDataURL("image/png");

    const gridStyles = [
      { color: 200, width: 0.1, dash: [0.5, 1], name: "SEITE 1: Sehr fein & gepunktet (0.1mm)" },
      { color: 170, width: 0.2, dash: [], name: "SEITE 2: Solid & mittelgrau (0.2mm)" },
      { color: 120, width: 0.15, dash: [1, 1], name: "SEITE 3: Kräftiger & gestrichelt (0.15mm)" },
      { color: 220, width: 0.5, dash: [], name: "SEITE 4: Dick & sehr hell solid (0.5mm)" },
    ];

    const layouts = [
      [
        { type: "IMAGE", view: "CAMERA: PERSPECTIVE" }, { type: "TITLE", text: "FABETS\nSYSTEM\nPROPOSAL", bg: 240 },
        { type: "TEXT", text: "Lorem ipsum dolor sit amet, consetetur sadipscing elitr, sed diam nonumy eirmod tempor invidunt ut labore et dolore.", bg: 255 }, { type: "IMAGE", view: "CAMERA: TOP VIEW" },
        { type: "TITLE", text: "BOM &\nDATA", bg: 220 }, { type: "TEXT", text: "Max Load: 450 kg\nCO2: 12.4 kg\nSetup: 14 Min\nPrice: CHF 450.-", bg: 245 },
      ],
      [
        { type: "TITLE", text: "ANALYSIS\nREPORT", bg: 230 }, { type: "IMAGE", view: "CAMERA: SIDE VIEW" },
        { type: "IMAGE", view: "CAMERA: FRONT VIEW" }, { type: "TEXT", text: "At vero eos et accusam et justo duo dolores et ea rebum. Stet clita kasd gubergren, no sea takimata.", bg: 240 },
        { type: "TEXT", text: "Material: AL-6061\nWeight: 34 kg\nVolume: 0.4 m3\nStatus: Passed", bg: 255 }, { type: "TITLE", text: "02", bg: 60, textColor: 255 },
      ],
      [
        { type: "IMAGE", view: "CAMERA: ISOMETRIC" }, { type: "IMAGE", view: "CAMERA: DETAIL" },
        { type: "TITLE", text: "STRUCTURAL\nINTEGRITY", bg: 255 }, { type: "TEXT", text: "Duis autem vel eum iriure dolor in hendrerit in vulputate velit esse molestie consequat, vel illum dolore.", bg: 240 },
        { type: "TEXT", text: "12x Main Voxel\n04x Cushion Panel\n02x Steel Brace", bg: 220 }, { type: "TITLE", text: "OK", bg: 150, textColor: 255 },
      ],
      [
        { type: "TITLE", text: "LOGISTICS\n&\nTRANSPORT", bg: 210 }, { type: "TEXT", text: "Nam liber tempor cum soluta nobis eleifend option congue nihil imperdiet doming id quod mazim placerat.", bg: 255 },
        { type: "TITLE", text: "SPECS", bg: 240 }, { type: "TEXT", text: "Stet clita kasd gubergren, no sea takimata sanctus est Lorem ipsum dolor sit amet.", bg: 250 },
        { type: "IMAGE", view: "CAMERA: PERSPECTIVE" }, { type: "TITLE", text: "END", bg: 40, textColor: 255 },
      ],
    ];

    gridStyles.forEach((style, pageIndex) => {
      if (pageIndex > 0) doc.addPage();

      doc.setDrawColor(style.color);
      doc.setLineWidth(style.width);
      if (style.dash.length > 0) doc.setLineDash(style.dash);
      else doc.setLineDash([]);

      [0, 1, 2].forEach((i) => doc.line(MARGIN_X + i * GRID, 0, MARGIN_X + i * GRID, 297));
      [0, 1, 2, 3].forEach((i) => doc.line(0, MARGIN_Y + i * GRID, 210, MARGIN_Y + i * GRID));

      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(100);
      doc.text(style.name, MARGIN_X, MARGIN_Y - 10);

      const pageLayout = layouts[pageIndex];

      pageLayout.forEach((cell, slotIndex) => {
        const col = slotIndex % 2;
        const row = Math.floor(slotIndex / 2);
        const x = MARGIN_X + (col * GRID);
        const y = MARGIN_Y + (row * GRID);
        const innerX = x + RADIUS;
        const innerY = y + RADIUS;

        doc.setDrawColor(style.color);
        doc.setLineWidth(style.width);
        if (style.dash.length > 0) doc.setLineDash(style.dash);
        else doc.setLineDash([]);

        if (cell.bg !== undefined) {
          doc.setFillColor(cell.bg, cell.bg, cell.bg);
          doc.roundedRect(x, y, GRID, GRID, RADIUS, RADIUS, "FD");
        } else {
          doc.roundedRect(x, y, GRID, GRID, RADIUS, RADIUS, "S");
        }

        doc.rect(innerX, innerY, INNER, INNER, "S");
        doc.setLineDash([]);

        if (cell.type === "IMAGE") {
          doc.saveGraphicsState();
          doc.roundedRect(x, y, GRID, GRID, RADIUS, RADIUS, null);
          doc.clip();
          doc.addImage(canvasImg, "PNG", x, y, GRID, GRID);
          doc.restoreGraphicsState();

          doc.setFillColor(255, 255, 255);
          doc.rect(x, y + GRID - 10, GRID, 10, "F");
          doc.setTextColor(0);
          doc.setFont("helvetica", "bold");
          doc.setFontSize(7);
          doc.text(cell.view, x + RADIUS, y + GRID - 4);
        } else if (cell.type === "TITLE") {
          doc.setTextColor(cell.textColor !== undefined ? cell.textColor : 0);
          doc.setFont("helvetica", "bold");
          doc.setFontSize(18);
          doc.text(cell.text, innerX, innerY + 8, { maxWidth: INNER });
        } else if (cell.type === "TEXT") {
          doc.setTextColor(cell.textColor !== undefined ? cell.textColor : 40);
          doc.setFont("helvetica", "normal");
          doc.setFontSize(9);
          doc.text(cell.text, innerX, innerY + 4, { maxWidth: INNER, lineHeightFactor: 1.5 });
        }
      });
    });

    doc.save("fabets_layout_grauwert_tests.pdf");
  };

  return (
    <div className={`${studioUi.shellBg} ${studioUi.shellText} h-screen flex flex-col font-sans overflow-hidden antialiased`}>
      <div className={`flex flex-1 overflow-hidden min-h-0 ${isIphoneStudioUi ? 'flex-col' : ''}`}>
        <aside className={`${studioUi.navRail} text-xs font-semibold h-full w-20 z-40 ${isIphoneStudioUi ? 'hidden' : 'flex flex-col items-center py-4 space-y-2'}`}>
          {[{ id: TABS.PROJECTS, icon: Folder, label: 'Projects' }, { id: TABS.GROUPS, icon: Layers, label: 'Gruppen' }, { id: TABS.PROPS, icon: Armchair, label: 'Props' }, { id: TABS.MATERIALS, icon: Palette, label: 'Materials' }].map(tab => (
            <button key={tab.id} onClick={() => handleTabChange(tab.id)} className={`flex flex-col items-center gap-1 w-full py-3 transition-all ${activeTab === tab.id ? studioUi.navRailTabActive : studioUi.navRailTabIdle}`}>
              <tab.icon size={20} /><span className="text-[9px] uppercase tracking-tighter mt-1">{tab.label}</span>
            </button>
          ))}
        </aside>

        <aside
          className={`flex flex-col z-[100] shadow-sm bg-[var(--fabets-panel)] ${
            isIphoneStudioUi
              ? iphoneSheet === 'nav'
                ? 'fixed inset-0 w-full max-w-none border-0 flex pt-[env(safe-area-inset-top,0px)] pb-0'
                : 'hidden'
              : 'relative w-72 border-r border-[var(--fabets-border)] z-30'
          }`}
        >
          {isIphoneStudioUi && iphoneSheet === 'nav' && (
            <>
              <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-3 py-2.5 bg-white">
                <span className="text-sm font-bold text-slate-800 tracking-tight">Fabets</span>
                <button
                  type="button"
                  className="rounded-full p-2 bg-slate-100 text-slate-600 active:bg-slate-200"
                  aria-label="Schließen"
                  onClick={() => setIphoneSheet(null)}
                >
                  <X size={18} />
                </button>
              </div>
              <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-200 bg-slate-50 px-2 py-2">
                {[{ id: TABS.PROJECTS, icon: Folder, label: 'Projects' }, { id: TABS.GROUPS, icon: Layers, label: 'Gruppen' }, { id: TABS.PROPS, icon: Armchair, label: 'Props' }, { id: TABS.MATERIALS, icon: Palette, label: 'Materials' }].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => handleTabChange(tab.id)}
                    className={`shrink-0 flex flex-col items-center gap-0.5 rounded-lg px-3 py-2 text-[9px] font-bold uppercase tracking-tight ${
                      activeTab === tab.id ? 'bg-blue-50 text-blue-600' : 'text-slate-500 bg-white/90 border border-slate-200'
                    }`}
                  >
                    <tab.icon size={18} />
                    {tab.label}
                  </button>
                ))}
              </div>
            </>
          )}
          <div
            className={`${studioUi.panelBody} overflow-y-auto h-full flex-1 min-h-0 pb-[max(1rem,env(safe-area-inset-bottom,0px))]`}
          >
            {isAdminUploadsEnabled && (
              <div className="mb-3 rounded border border-violet-200 bg-violet-50/90 p-2.5">
                <label className="flex cursor-pointer select-none items-start gap-2 text-[11px] text-violet-950">
                  <input
                    type="checkbox"
                    className="mt-0.5 rounded border-violet-400 text-violet-700 focus:ring-violet-500"
                    checked={fabetsMenuEditorMode}
                    onChange={(e) => {
                      setFabetsMenuEditorMode(e.target.checked);
                      setFabetsMenuEditTarget(null);
                    }}
                  />
                  <span>
                    <span className="font-bold">Menü-Editor</span>
                    <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                      {' '}
                      — In Materials, Props (WordPress + lokale Kacheln + Voxel-Rahmen-Kachel), Gruppen und Demo-Projekte auf den Eintrag klicken; Bearbeiten oder Medien/Beitragstext entfernen.
                    </LeftPanelBeginnerChrome>
                  </span>
                </label>
              </div>
            )}
            {isAdminUploadsEnabled && (
              <div className="mb-3 rounded border border-sky-200 bg-sky-50/90 p-2.5">
                <label className="flex cursor-pointer select-none items-center gap-2 text-[11px] text-sky-950">
                  <input
                    type="checkbox"
                    checked={showLeftPanelTutorial}
                    onChange={(e) => setShowLeftPanelTutorial(e.target.checked)}
                    className="mt-0.5 rounded border-sky-400 text-sky-700 focus:ring-sky-500"
                    aria-label="Einsteiger-Modus: Erläuterungstexte in der linken Spalte anzeigen"
                  />
                  <span className="font-bold">Einsteiger-Modus</span>
                </label>
              </div>
            )}
            {activeTab === TABS.PROJECTS && (
              <div className="flex flex-col gap-panel-gap text-slate-700">
                <div className={`${studioUi.card} p-4 space-y-2`}>
                  <h3 className={`${studioUi.sectionLabel}`}>Erscheinungsbild</h3>
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                    <p className="text-[10px] leading-snug text-[var(--fabets-on-surface-variant)]">
                      Mehrere Gestaltungsvarianten (Farben, Kontrast). Auswahl wird nur in diesem Browser gespeichert.
                    </p>
                  </LeftPanelBeginnerChrome>
                  <label className="sr-only" htmlFor="fabets-appearance-theme">
                    Erscheinungsbild
                  </label>
                  <select
                    id="fabets-appearance-theme"
                    value={themeId}
                    onChange={(e) => setThemeId(e.target.value)}
                    className={studioUi.field}
                  >
                    {appearanceThemes.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                    <p className="text-[9px] text-slate-500 leading-snug">
                      {appearanceThemes.find((x) => x.id === themeId)?.description}
                    </p>
                  </LeftPanelBeginnerChrome>
                </div>
                <div className={`${studioUi.card} p-3 space-y-3`}>
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                    <h3 className={`${studioUi.sectionLabel} mb-2`}>Szene speichern</h3>
                  </LeftPanelBeginnerChrome>
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                    <p className="text-[10px] text-slate-500 leading-snug">
                      Ein Klick erzeugt ein <strong className="text-slate-600">Vorschaubild</strong> aus der aktuellen Ansicht. Wähle, ob die <strong className="text-slate-600">komplette Szene inkl. HDRI, Licht und Raster</strong> in der Demo-Bibliothek landet, oder nur die <strong className="text-slate-600">Geometrie als Baugruppe</strong> (Gruppen-Library, lokal).
                    </p>
                  </LeftPanelBeginnerChrome>
                  <input
                    type="text"
                    value={wpProjectTitle}
                    onChange={(e) => setWpProjectTitle(e.target.value)}
                    placeholder="Name (Projekt oder Baugruppe)"
                    className={studioUi.field}
                  />
                  <textarea
                    value={projectDescription}
                    onChange={(e) => setProjectDescription(e.target.value)}
                    placeholder="Kurzbeschreibung (nur bei Szenen-Projekt sichtbar)"
                    rows={3}
                    disabled={projectSaveTarget === 'assembly'}
                    className={`${studioUi.field} resize-y disabled:bg-slate-50 disabled:text-slate-400`}
                  />
                  <div className="space-y-2 text-[11px] text-slate-700">
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="fabets-save-target"
                        checked={projectSaveTarget === 'scene'}
                        onChange={() => setProjectSaveTarget('scene')}
                        className="mt-0.5 rounded-full border-slate-300 text-[#2563eb] focus:ring-[#2563eb]"
                      />
                      <span>
                        <span className="font-bold text-slate-800">Szenen-Projekt</span>
                        <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                          {' '}(Demo-Bibliothek: Voxel, Props, Rohre, HDRI, Umgebungslicht, Raster, Spiegel …)
                        </LeftPanelBeginnerChrome>
                      </span>
                    </label>
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="fabets-save-target"
                        checked={projectSaveTarget === 'assembly'}
                        onChange={() => setProjectSaveTarget('assembly')}
                        className="mt-0.5 rounded-full border-slate-300 text-[#2563eb] focus:ring-[#2563eb]"
                      />
                      <span>
                        <span className="font-bold text-slate-800">Baugruppe / Assembly</span>
                        <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                          {' '}(nur Geometrie + gleiches Vorschaubild in die Gruppen-Library auf diesem Gerät)
                        </LeftPanelBeginnerChrome>
                      </span>
                    </label>
                  </div>
                  {projectSaveTarget === 'assembly' && (
                    <div className="space-y-1">
                      <label className="text-[10px] font-semibold text-slate-500">Ordner (Gruppen)</label>
                      <select
                        value={selectedSubgroupCategoryId}
                        onChange={(e) => setSelectedSubgroupCategoryId(e.target.value)}
                        className="w-full rounded border border-slate-200 bg-white p-2 text-xs text-slate-700"
                      >
                        {subgroupCategories.map((c) => (
                          <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                      </select>
                      {subgroupCategories.length === 0 ? (
                        <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                          <p className="text-[10px] text-amber-700">
                            Zuerst unter <strong>Gruppen</strong> einen Ordner anlegen.
                          </p>
                        </LeftPanelBeginnerChrome>
                      ) : null}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={handleCommitLibrarySave}
                    className="w-full bg-[#1e293b] hover:bg-[#334155] text-white p-2.5 rounded-md text-[10px] font-bold tracking-wider transition-colors shadow-sm"
                  >
                    MIT VORSCHAUBILD SPEICHERN
                  </button>
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                    <h4 className="text-[10px] font-bold text-slate-400 uppercase tracking-wider pt-1">Szenen-Bibliothek (Demo-Projekte)</h4>
                  </LeftPanelBeginnerChrome>
                  {demoProjects.length === 0 ? (
                    <div className="text-[11px] text-slate-500">Noch keine Szenen gespeichert.</div>
                  ) : (
                    <div className="grid grid-cols-1 gap-2 max-h-80 overflow-y-auto pr-1">
                      {demoProjects.map((demo) => (
                        <div key={demo.id} className="rounded border border-slate-200 bg-slate-50 p-2 flex gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (isAdminUploadsEnabled && fabetsMenuEditorMode) setFabetsMenuEditTarget({ kind: 'demoProject', demo });
                              else loadDemoProject(demo);
                            }}
                            className="w-16 h-16 rounded overflow-hidden border border-[#cbd5e1] bg-white shrink-0"
                            title={isAdminUploadsEnabled && fabetsMenuEditorMode ? 'Im Menü-Editor öffnen' : `Laden: ${demo.title || 'Unbenannt'}`}
                          >
                            <img src={demo.thumbnail} alt={demo.title || 'Demo-Projekt'} className="w-full h-full object-cover" />
                          </button>
                          <div className="min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={() => {
                                if (isAdminUploadsEnabled && fabetsMenuEditorMode) setFabetsMenuEditTarget({ kind: 'demoProject', demo });
                                else loadDemoProject(demo);
                              }}
                              className="text-left w-full"
                            >
                              <div className="text-xs font-semibold text-slate-800 truncate">{demo.title || 'Unbenanntes Projekt'}</div>
                              <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                                <div className="text-[10px] text-slate-500 line-clamp-2 whitespace-pre-line">{demo.description || 'Keine Beschreibung'}</div>
                              </LeftPanelBeginnerChrome>
                            </button>
                            <div className="mt-1 flex items-center justify-between text-[10px] text-slate-500">
                              <span>{new Date(demo.createdAt || Date.now()).toLocaleDateString('de-CH')}</span>
                              <button type="button" onClick={() => deleteDemoProject(demo.id)} className="text-rose-600 hover:text-rose-700">Löschen</button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                    <div className="text-[10px] text-slate-500">
                      WordPress-Backend speichert Szenen-Projekte serverseitig, wenn konfiguriert. Baugruppen bleiben lokal (IndexedDB).
                    </div>
                  </LeftPanelBeginnerChrome>
                </div>

                <div className={`${studioUi.card} p-3 space-y-3`}>
                  <h3 className={studioUi.sectionLabel}>Rendering-Galerie (Projektordner)</h3>
                  <div className="space-y-2 rounded border border-slate-200 bg-slate-50/80 p-2.5 text-[10px] text-slate-700">
                    <label className="flex cursor-pointer items-start gap-2">
                      <input
                        type="checkbox"
                        checked={sceneRenderCaptureHideFloor}
                        onChange={(e) => setSceneRenderCaptureHideFloor(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300"
                      />
                      <span>Bodenfläche beim Erfassen ausblenden</span>
                    </label>
                    <label className="flex cursor-pointer items-start gap-2">
                      <input
                        type="checkbox"
                        checked={sceneRenderCaptureHideGrid}
                        onChange={(e) => setSceneRenderCaptureHideGrid(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300"
                      />
                      <span>Raster &amp; Achsen-Hilfslinien ausblenden</span>
                    </label>
                    <label className="flex cursor-pointer items-start gap-2">
                      <input
                        type="checkbox"
                        checked={sceneRenderCaptureTransparentBg}
                        onChange={(e) => setSceneRenderCaptureTransparentBg(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300"
                      />
                      <span>
                        Transparenter Hintergrund (<strong className="text-slate-800">PNG + Alpha</strong>)
                      </span>
                    </label>
                  </div>
                  <button
                    type="button"
                    onClick={addCurrentViewToSceneRenderGallery}
                    disabled={suppressNavCubeForSceneCapture}
                    className="flex w-full items-center justify-center gap-2 rounded-md bg-slate-800 p-2.5 text-[10px] font-bold tracking-wider text-white shadow-sm transition-colors hover:bg-slate-700 disabled:cursor-wait disabled:opacity-60"
                  >
                    <Camera size={16} strokeWidth={2} aria-hidden />
                    {suppressNavCubeForSceneCapture ? 'ERFASSE…' : 'AKTUELLE ANSICHT HINZUFÜGEN'}
                  </button>
                  {sceneRenderGallery.length === 0 ? (
                    <div className="text-[11px] text-slate-500">Noch keine Renderings — Kamera stellen, dann oben klicken.</div>
                  ) : (
                    <>
                      <div className="flex items-center justify-between text-[10px] text-slate-500">
                        <span>{visibleSceneRenderShots.length} Bild(er)</span>
                        <button
                          type="button"
                          onClick={() => {
                            if (!window.confirm('Alle eigenen Screenshots löschen? (Mitgelieferte Beispiele bleiben.)')) return;
                            setSceneRenderGallery((prev) => prev.filter((s) => s.pitchBundled));
                            try {
                              localStorage.removeItem(SCENE_RENDER_GALLERY_STORAGE_KEY);
                            } catch (_) {}
                            setWpSaveMessage('Lokale Renderings gelöscht — mitgelieferte Galerie bleibt.');
                          }}
                          className="text-rose-600 hover:text-rose-700"
                        >
                          Eigene löschen
                        </button>
                      </div>
                      {sceneRenderGallery.length > 0 && visibleSceneRenderShots.length === 0 ? (
                        <div className="text-[11px] text-slate-500">
                          Einträge vorhanden, aber keine Vorschau ladbar (mitgelieferte Bilder auf dem Server fehlen oder URL stimmt nicht).
                        </div>
                      ) : null}
                      <div className="grid max-h-[min(50vh,24rem)] grid-cols-2 gap-2 overflow-y-auto pr-1">
                        {visibleSceneRenderShots.map((shot) => (
                          <div
                            key={shot.id}
                            className="overflow-hidden rounded border border-slate-200 bg-white"
                          >
                            <button
                              type="button"
                              onClick={() => window.open(shot.image, '_blank', 'noopener,noreferrer')}
                              className={`relative block aspect-[4/3] w-full ${shot.hasAlpha ? '' : 'bg-slate-100'}`}
                              style={
                                shot.hasAlpha
                                  ? {
                                      background:
                                        'repeating-conic-gradient(#e2e8f0 0% 25%, #f8fafc 0% 50%) 50% / 14px 14px',
                                    }
                                  : undefined
                              }
                              title="Vollbild in neuem Tab"
                            >
                              <img
                                src={shot.image}
                                alt=""
                                className="relative z-[1] h-full w-full object-cover"
                                draggable={false}
                                onError={() => onSceneRenderGalleryImageError(shot.id)}
                              />
                              {shot.hasAlpha ? (
                                <span className="absolute left-1 top-1 z-[2] rounded bg-slate-900/75 px-1 py-px text-[8px] font-bold uppercase tracking-wide text-white">
                                  PNG α
                                </span>
                              ) : null}
                              {shot.pitchBundled ? (
                                <span className="absolute right-1 top-1 z-[2] rounded bg-emerald-800/85 px-1 py-px text-[8px] font-bold uppercase tracking-wide text-white">
                                  Beispiel
                                </span>
                              ) : null}
                            </button>
                            <div className="flex items-center justify-between gap-1 border-t border-slate-100 px-1 py-1">
                              <span className="truncate text-[9px] text-slate-400" title={new Date(shot.createdAt).toLocaleString('de-CH')}>
                                {new Date(shot.createdAt).toLocaleDateString('de-CH')}
                              </span>
                              <div className="flex shrink-0 gap-0.5">
                                <a
                                  href={shot.image}
                                  download={`fabets-szene-${shot.id}.${shot.image.includes('.png') || shot.hasAlpha ? 'png' : 'jpg'}`}
                                  className="inline-flex rounded p-1 text-slate-600 hover:bg-slate-100"
                                  title="Herunterladen"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <Download size={14} strokeWidth={2} aria-hidden />
                                </a>
                                {!shot.pitchBundled ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSceneRenderGallery((prev) => prev.filter((s) => s.id !== shot.id));
                                  }}
                                  className="rounded p-1 text-rose-600 hover:bg-rose-50"
                                  title="Entfernen"
                                >
                                  <X size={14} strokeWidth={2} aria-hidden />
                                </button>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>

                <div>
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                    <h3 className="text-xs font-bold text-slate-400 mb-3 uppercase tracking-wider">Export & Reports</h3>
                  </LeftPanelBeginnerChrome>
                  <button
                    onClick={generateFullProjectReport}
                    className="flex items-center gap-2 w-full p-3 rounded-md bg-indigo-50 text-indigo-600 hover:bg-indigo-100 transition-colors font-medium text-sm mb-3"
                  >
                    <FileDown size={18} />
                    PDF Report generieren
                  </button>
                  <button
                    onClick={generateSalesDossier}
                    className="w-full bg-[#1e293b] hover:bg-[#334155] text-white p-3 rounded-md text-xs font-bold tracking-wider transition-colors shadow-sm mb-3"
                  >
                    SALES-DOSSIER (PDF)
                  </button>
                  <button
                    onClick={handleUSDZExport}
                    disabled={isExporting}
                    className="w-full bg-white border border-slate-200 hover:bg-slate-50 text-[#1e293b] p-3 rounded-md text-[10px] font-bold tracking-widest transition-colors shadow-sm disabled:opacity-50"
                  >
                    {isExporting ? 'EXPORT LÄUFT...' : 'Als USDZ exportieren (AR-fähig)'}
                  </button>
                  <div className="mt-3 space-y-2">
                    <button
                      onClick={handleUSDZPrepare}
                      disabled={isPreparingUsdz || isExporting || isSendingUsdEmail}
                      className="w-full bg-[#eff6ff] border border-[#bfdbfe] hover:bg-[#dbeafe] text-[#1e40af] p-2.5 rounded-md text-[10px] font-bold tracking-wider transition-colors shadow-sm disabled:opacity-50"
                    >
                      {isPreparingUsdz ? 'USDZ WIRD GEPRÜFT...' : 'USDZ vorab prüfen (Dateigröße)'}
                    </button>
                    <input
                      type="email"
                      value={usdzEmail}
                      onChange={(e) => setUsdzEmail(e.target.value)}
                      placeholder="E-Mail fuer USDZ Versand"
                      className="w-full rounded border border-slate-200 bg-white p-2 text-xs text-slate-700"
                    />
                    <button
                      onClick={handleUSDZSendByEmail}
                      disabled={isSendingUsdEmail || isExporting}
                      className="w-full bg-[#1e293b] hover:bg-[#334155] text-white p-2.5 rounded-md text-[10px] font-bold tracking-wider transition-colors shadow-sm disabled:opacity-50"
                    >
                      {isSendingUsdEmail ? 'VERSAND LÄUFT...' : 'USDZ per E-Mail senden'}
                    </button>
                    {lastUsdzSizeBytes !== null && (
                      <div className="text-[10px] text-slate-500">
                        Bereit zum Versand: <span className="font-semibold">{usdzFileName}</span> ({lastUsdzSizeBytes >= 1024 * 1024 ? `${(lastUsdzSizeBytes / (1024 * 1024)).toFixed(2)} MB` : `${(lastUsdzSizeBytes / 1024).toFixed(1)} KB`})
                      </div>
                    )}
                    <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                    <div className="mt-2 rounded border border-slate-200 bg-slate-50 p-2 text-[10px] text-slate-600 space-y-1">
                      <div className="font-semibold text-slate-700">AR-Check (iPhone)</div>
                      <div>1) USDZ zuerst in der Dateien-App speichern und von dort öffnen.</div>
                      <div>2) Alternativ über Safari öffnen (Mail-Preview blockiert AR teils).</div>
                      <div>3) iOS und Kamera-Berechtigung prüfen.</div>
                      <div>4) AR-Schalter erscheint nur auf ARKit-fähigen Geräten.</div>
                    </div>
                    </LeftPanelBeginnerChrome>
                  </div>
                </div>

                {isAdminUploadsEnabled && wpApiBaseUrl ? (
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                  <div className="rounded border border-amber-200/90 bg-amber-50/95 p-3 space-y-2 text-[11px] text-amber-950">
                    <h3 className="text-xs font-bold text-amber-900 uppercase tracking-wider">
                      Admin: WordPress — gemeinsame Labels
                    </h3>
                    <p className="text-[10px] leading-snug text-amber-950/85">
                      Derselbe API-Key wie unter WordPress (Fabets USDZ). Optional hier pro Browser-Registerkarte eintragen — dann funktionieren Prop-Upload,
                      Demo-Speicher und öffentliche Menü-Anzeigenamen von jedem Rechner ohne neuen Build. Feld leer lassen und &quot;Key übernehmen&quot;: Sitzungs-Key entfernen.
                    </p>
                    <label className="sr-only" htmlFor="fabets-session-api-key">
                      Fabets API-Key (nur diese Registerkarte)
                    </label>
                    <input
                      id="fabets-session-api-key"
                      type="password"
                      autoComplete="off"
                      value={fabetsSessionApiKeyDraft}
                      onChange={(e) => setFabetsSessionApiKeyDraft(e.target.value)}
                      placeholder="API-Key (Session) oder leer für Build-Variable"
                      className="w-full rounded border border-amber-300/80 bg-white p-2 text-xs text-slate-800 placeholder:text-slate-400"
                    />
                    <button
                      type="button"
                      onClick={applyFabetsSessionApiKey}
                      className="rounded bg-amber-800 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wide text-white hover:bg-amber-900"
                    >
                      Key übernehmen
                    </button>
                    <div className="border-t border-amber-200/80 pt-2 space-y-1.5">
                      <div className="text-[10px] text-amber-950/80">
                        API-Key aktiv:{' '}
                        <span className="font-semibold">{fabetsEffectiveApiKey ? 'ja' : 'nein'}</span>
                        {envWpApiKey ? ' · Build-Variable gesetzt' : null}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void reloadStudioMenuLabelsFromServer()}
                          className="rounded border border-amber-400 bg-white px-2.5 py-1 text-[10px] font-semibold text-amber-950 hover:bg-amber-100/80"
                        >
                          Labels vom Server laden
                        </button>
                        <button
                          type="button"
                          onClick={() => void uploadCurrentMenuLabelsToServer()}
                          disabled={!fabetsEffectiveApiKey}
                          className="rounded border border-amber-400 bg-white px-2.5 py-1 text-[10px] font-semibold text-amber-950 hover:bg-amber-100/80 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          Aktuelle Labels hochladen
                        </button>
                      </div>
                      {studioPublicConfigUpdatedAt > 0 ? (
                        <div className="text-[9px] text-amber-900/75">
                          Letzte bekannte Server-Version: {new Date(studioPublicConfigUpdatedAt).toLocaleString('de-CH')}
                        </div>
                      ) : (
                        <div className="text-[9px] text-amber-900/60">
                          Zeitstempel erscheint nach erfolgreichem Laden oder Speichern.
                        </div>
                      )}
                    </div>
                  </div>
                  </LeftPanelBeginnerChrome>
                ) : null}

                {isAdminUploadsEnabled && (
                <div className="rounded border border-slate-200 bg-white p-3 space-y-3">
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                  <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Admin: Prop Upload</h3>
                  </LeftPanelBeginnerChrome>
                  <label className="w-full inline-flex items-center justify-center rounded border border-slate-200 bg-slate-50 p-2 text-[10px] font-bold tracking-wider text-slate-700 cursor-pointer hover:bg-[#eef2f7]">
                    GLB MODELL HOCHLADEN
                    <input type="file" accept=".glb,.gltf,model/gltf-binary,model/gltf+json" onChange={handleGlbUpload} className="hidden" />
                  </label>
                  <div className="group rounded border border-dashed border-[#cbd5e1] p-2 bg-slate-50">
                    <div className="text-[10px] font-semibold text-slate-500 mb-1">Sucherrahmen (Thumbnail)</div>
                    <div className="w-full aspect-square bg-white rounded border border-slate-200 overflow-hidden flex items-center justify-center relative">
                      {userModelUrl ? (
                        <>
                          <Canvas
                            className="w-full h-full"
                            gl={{ preserveDrawingBuffer: true, antialias: true }}
                            onCreated={({ gl }) => { thumbPreviewCanvasRef.current = gl.domElement; }}
                          >
                            <color attach="background" args={['#f8fafc']} />
                            <OrthographicCamera makeDefault position={[0, 0, 2.6]} near={0.001} far={200} />
                            <Suspense fallback={null}>
                              <UserModelPreview modelUrl={userModelUrl} isCapturing={isThumbCaptureBusy} transformMode={transformMode} previewLight={propPreviewLight} previewLightYaw={propPreviewLightYaw} />
                            </Suspense>
                          </Canvas>
                          <div className="pointer-events-none absolute inset-0 border border-[#94a3b8]/60" />
                        </>
                      ) : userModelThumbUrl ? (
                        <img src={userModelThumbUrl} alt="Prop Thumbnail" className="w-full h-full object-cover" />
                      ) : (
                        <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                          <span className="text-[10px] text-slate-400">GLB laden, dann Sucherbild erzeugen</span>
                        </LeftPanelBeginnerChrome>
                      )}
                    </div>
                    <div className="mt-2">
                      <label className="text-[11px] text-slate-600 flex items-center justify-between">
                        <span>Sucher-Licht</span>
                        <span>{propPreviewLight.toFixed(1)}</span>
                      </label>
                      <input
                        type="range"
                        min="0.4"
                        max="2.5"
                        step="0.1"
                        value={propPreviewLight}
                        onChange={(e) => setPropPreviewLight(Number(e.target.value))}
                        className="w-full accent-[#0ea5e9]"
                      />
                    </div>
                    <div className="mt-2">
                      <label className="text-[11px] text-slate-600 flex items-center justify-between">
                        <span>Licht-Rotation</span>
                        <span>{Math.round(propPreviewLightYaw)}°</span>
                      </label>
                      <input
                        type="range"
                        min="-180"
                        max="180"
                        step="1"
                        value={propPreviewLightYaw}
                        onChange={(e) => setPropPreviewLightYaw(Number(e.target.value))}
                        className="w-full accent-[#0ea5e9]"
                      />
                    </div>
                    <button
                      onClick={handleGenerateThumbnailFromPreview}
                      disabled={!userModelUrl || isThumbCaptureBusy}
                      className="mt-2 w-full px-2.5 py-2 rounded border border-slate-200 bg-white text-[10px] font-bold tracking-wide text-slate-700 hover:text-[#0ea5e9] disabled:opacity-40"
                    >
                      {isThumbCaptureBusy ? 'ERZEUGE THUMBNAIL...' : 'VORSCHAUBILD AUS SUCHER ERZEUGEN'}
                    </button>
                    <div className="mt-3 rounded border border-slate-200 bg-white p-3 space-y-2">
                      <div className="text-xs font-semibold text-slate-700">Kommentar-Maske</div>
                      <textarea
                        value={propMetaForm.description}
                        onChange={(e) => setPropMetaForm((prev) => ({ ...prev, description: e.target.value }))}
                        placeholder="Kurzbeschreibung"
                        rows={3}
                        className="w-full rounded border border-slate-200 bg-white p-2 text-sm text-slate-700 resize-y"
                      />
                      <input
                        type="text"
                        value={propMetaForm.source}
                        onChange={(e) => setPropMetaForm((prev) => ({ ...prev, source: e.target.value }))}
                        placeholder="Bezugsadresse / Anbieter"
                        className="w-full rounded border border-slate-200 bg-white p-2 text-sm text-slate-700"
                      />
                      <div className="grid grid-cols-3 gap-2">
                        <input
                          type="text"
                          value={propMetaForm.price}
                          onChange={(e) => setPropMetaForm((prev) => ({ ...prev, price: e.target.value }))}
                          placeholder="Preis"
                          className="col-span-2 rounded border border-slate-200 bg-white p-2 text-sm text-slate-700"
                        />
                        <input
                          type="text"
                          value={propMetaForm.currency}
                          onChange={(e) => setPropMetaForm((prev) => ({ ...prev, currency: e.target.value }))}
                          placeholder="Währung"
                          className="rounded border border-slate-200 bg-white p-2 text-sm text-slate-700"
                        />
                      </div>
                      <input
                        type="text"
                        value={propMetaForm.link}
                        onChange={(e) => setPropMetaForm((prev) => ({ ...prev, link: e.target.value }))}
                        placeholder="Link (optional)"
                        className="w-full rounded border border-slate-200 bg-white p-2 text-sm text-slate-700"
                      />
                    </div>
                    <div className="mt-3 rounded border border-slate-200 bg-white p-3 text-sm text-slate-700 whitespace-pre-line min-h-[120px] max-h-56 overflow-y-auto">
                      {formatPropInfoText(propMetaForm) || (
                        <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                          <span className="text-slate-400">Kommentarausgabe: nur ausgefüllte Felder werden übernommen.</span>
                        </LeftPanelBeginnerChrome>
                      )}
                    </div>
                  </div>
                  <button
                    onClick={handleSaveUserModelToLibrary}
                    disabled={!userModelUrl || !userModelThumbUrl}
                    className="w-full bg-[#1e293b] hover:bg-[#334155] text-white p-2.5 rounded-md text-[10px] font-bold tracking-wider transition-colors shadow-sm disabled:opacity-40"
                  >
                    AUF WORDPRESS VERÖFFENTLICHEN (API-KEY)
                  </button>
                  <div className={`rounded border p-2 text-[10px] ${userModelUrl && userModelThumbUrl ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-amber-200 bg-amber-50 text-amber-700'}`}>
                    {userModelUrl && userModelThumbUrl
                      ? 'Bereit: Sie können das Prop jetzt speichern.'
                      : showLeftPanelTutorial
                        ? 'Noch nicht bereit: 1) GLB laden, 2) Sucherbild erzeugen.'
                        : 'Ausstehend (GLB + Thumbnail).'}
                  </div>
                  {wpSaveMessage && <div className={`text-[10px] font-semibold ${String(wpSaveMessage).startsWith('Fehler:') ? 'text-rose-600' : 'text-emerald-600'}`}>{wpSaveMessage}</div>}
                </div>
                )}

                <div className="h-px bg-slate-200 w-full"></div>

                <div>
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                  <h3 className="text-xs font-bold text-slate-400 mb-3 uppercase tracking-wider">Umgebung & HDRI</h3>
                  </LeftPanelBeginnerChrome>
                  <div className="space-y-4 text-sm">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} className="rounded text-indigo-500 focus:ring-indigo-500" />
                      Hilfsraster anzeigen
                    </label>

                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={showFloor} onChange={(e) => setShowFloor(e.target.checked)} className="rounded text-indigo-500 focus:ring-indigo-500" />
                      Bodenfläche anzeigen
                    </label>

                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={showHdriBackground} onChange={(e) => setShowHdriBackground(e.target.checked)} className="rounded text-indigo-500 focus:ring-indigo-500" />
                      HDRI als Hintergrund anzeigen
                    </label>

                    <div className="space-y-1">
                      <label>Beleuchtung (HDRI):</label>
                      <select value={hdri} onChange={(e) => setHdri(e.target.value)} className="w-full rounded border border-slate-200 bg-white p-2 text-slate-700">
                        <option value="city">City (Standard)</option>
                        <option value="sunset">Sunset</option>
                        <option value="dawn">Dawn</option>
                        <option value="night">Night</option>
                        <option value="warehouse">Warehouse</option>
                        <option value="forest">Forest</option>
                        <option value="apartment">Apartment</option>
                        <option value="studio">Studio</option>
                        <option value="park">Park</option>
                        <option value="lobby">Lobby</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between">
                        <span>HDRI Umwelt (IBL-Stärke)</span>
                        <span className="text-slate-400">{envIntensity.toFixed(2)}</span>
                      </div>
                      <input type="range" min="0" max="3" step="0.05" value={envIntensity} onChange={(e) => setEnvIntensity(parseFloat(e.target.value))} className="w-full accent-indigo-500" />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between">
                        <span>Boden ↔ Modell (Foto-Fit)</span>
                        <span className="text-slate-400">{(floorOffset * 1000).toFixed(0)} mm</span>
                      </div>
                      <input
                        type="range"
                        min="-0.12"
                        max="0.12"
                        step="0.005"
                        value={floorOffset}
                        onChange={(e) => setFloorOffset(parseFloat(e.target.value))}
                        className="w-full accent-indigo-500"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between">
                        <span>HDRI Unschärfe (Blur)</span>
                        <span className="text-slate-400">{envBlur.toFixed(2)}</span>
                      </div>
                      <input type="range" min="0" max="1" step="0.05" value={envBlur} onChange={(e) => setEnvBlur(parseFloat(e.target.value))} className="w-full accent-indigo-500" />
                    </div>
                  </div>
                </div>

                <div className="rounded border border-slate-200 bg-white p-3 space-y-3">
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                  <div className="text-xs font-bold text-slate-400 uppercase tracking-wider">Metavolumen Demo</div>
                  </LeftPanelBeginnerChrome>
                  <label className="flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={metaVolumeDemoEnabled}
                      onChange={(e) => setMetaVolumeDemoEnabled(e.target.checked)}
                      className="rounded text-indigo-500 focus:ring-indigo-500"
                    />
                    Sofa-Modul mit 2 Gelenken anzeigen
                  </label>
                  {metaVolumeDemoEnabled && (
                    <>
                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span>Rückenlehne</span>
                          <span>{metaBackrestAngle}°</span>
                        </div>
                        <input
                          type="range"
                          min="-10"
                          max="85"
                          step="1"
                          value={metaBackrestAngle}
                          onChange={(e) => setMetaBackrestAngle(Number(e.target.value))}
                          className="w-full accent-indigo-500"
                        />
                      </div>
                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span>Kopfteil (2. Gelenk)</span>
                          <span>{metaHeadrestAngle}°</span>
                        </div>
                        <input
                          type="range"
                          min="-30"
                          max="45"
                          step="1"
                          value={metaHeadrestAngle}
                          onChange={(e) => setMetaHeadrestAngle(Number(e.target.value))}
                          className="w-full accent-indigo-500"
                        />
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}

            {activeTab === TABS.GROUPS && (
              <div className="flex flex-col gap-4 text-slate-700">
                <div className="rounded border border-slate-200 bg-white p-3 space-y-3">
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                  <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Baugruppen</h3>
                  <p className="text-[10px] text-slate-500 leading-snug">
                    <strong className="text-slate-600">Gesamte Szene oder Szenen-Projekt:</strong> unter <strong className="text-slate-600">Projects → Szene speichern</strong> („Baugruppe / Assembly“) mit Vorschaubild ablegen.
                    {' '}
                    <strong className="text-slate-600">Teilmenge:</strong> bei diesem Tab in der Szene Voxel anklicken (Shift = mehrere); es werden automatisch Objekte im Umkreis mit erfasst (ohne Mannikin, Stativ, Palette). Klick auf leeren Boden löscht die Auswahl.
                    Unterhalb: <strong className="text-slate-600">linear duplizieren</strong> — Kopien der gleichen Baugruppe (inkl. bemalter Flächen) entlang ±X/Y/Z ohne Überlappung stapeln; jede Kopie hat neue IDs und kann später einzeln geändert oder gelöscht werden.
                  </p>
                  </LeftPanelBeginnerChrome>
                  <div className="text-[10px] text-slate-600">
                    <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                      Auswahl (Tab Gruppen aktiv):{' '}
                    </LeftPanelBeginnerChrome>
                    <span className={`font-semibold ${selectedVoxels.length ? 'text-sky-600' : 'text-slate-800'}`}>{selectedVoxels.length}</span> Voxel
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold text-slate-500">Neue Untergruppe (Ordner)</label>
                    <div className="flex gap-1">
                      <input
                        type="text"
                        value={newSubgroupCategoryName}
                        onChange={(e) => setNewSubgroupCategoryName(e.target.value)}
                        placeholder="z. B. Untergestell, Rücken, Portal"
                        className="flex-1 min-w-0 rounded border border-slate-200 bg-white p-2 text-xs text-slate-700"
                      />
                      <button
                        type="button"
                        onClick={handleAddSubgroupCategory}
                        className="shrink-0 rounded border border-[#0ea5e9] bg-[#e0f2fe] px-2 py-2 text-[10px] font-bold text-[#0369a1] hover:bg-[#bae6fd]"
                      >
                        Anlegen
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold text-slate-500">Speichern unter</label>
                    <select
                      value={selectedSubgroupCategoryId}
                      onChange={(e) => setSelectedSubgroupCategoryId(e.target.value)}
                      className="w-full rounded border border-slate-200 bg-white p-2 text-xs text-slate-700"
                    >
                      {subgroupCategories.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-semibold text-slate-500">Modulname</label>
                    <input
                      type="text"
                      value={newSubgroupModuleName}
                      onChange={(e) => setNewSubgroupModuleName(e.target.value)}
                      placeholder="z. B. Rückenlehne hoch, Türbogen"
                      className="w-full rounded border border-slate-200 bg-white p-2 text-xs text-slate-700"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleSaveSelectedAsSubgroupModule}
                    disabled={!selectedVoxels.length}
                    className="w-full rounded-md bg-[#1e293b] py-2.5 text-[10px] font-bold tracking-wider text-white shadow-sm hover:bg-[#334155] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    NUR AUSWAHL + UMKREIS SPEICHERN
                  </button>

                  <div className="space-y-2 rounded-md border border-sky-100 bg-sky-50/60 p-2.5">
                    <div className="text-[10px] font-bold uppercase tracking-wide text-sky-950">Linear duplizieren</div>
                    <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                      <p className="text-[9px] leading-snug text-sky-900/85">
                        Die gleiche Auswahl wie oben können Sie per <strong className="text-sky-950">Zwischenablage</strong> kopieren/einfügen (inkl. bemalte Flächen); Versatz entlang der gewählten Achse wie bei linear duplizieren. Tastenkürzel im Tab „Gruppen“:{' '}
                        <kbd className="rounded bg-white px-0.5 font-mono text-[8px]">Strg+C</kbd> /{' '}
                        <kbd className="rounded bg-white px-0.5 font-mono text-[8px]">Strg+V</kbd>
                        {' '}(ohne Konflikt — nur wenn kein Eingabefeld fokussiert ist).
                      </p>
                    </LeftPanelBeginnerChrome>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={copySelectedVoxelGroupToClipboard}
                        disabled={!selectedVoxels.length}
                        className="flex-1 min-w-[10rem] rounded-md border border-sky-700 bg-white py-2 text-[10px] font-bold tracking-wider text-sky-950 shadow-sm hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        Auswahl kopieren
                      </button>
                      <button
                        type="button"
                        onClick={pasteVoxelClipboard}
                        className="flex-1 min-w-[10rem] rounded-md border border-sky-700 bg-white py-2 text-[10px] font-bold tracking-wider text-sky-950 shadow-sm hover:bg-sky-100"
                      >
                        Einfügen
                      </button>
                    </div>
                    <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                      <p className="text-[9px] leading-snug text-sky-900/85">
                        Voxelauswahl (inkl. Paneele/Ort in der Schnappschuss-Box) wird um die <strong>berechnete Rasterbreite der Auswahl</strong> mehrfach nebeneinandergestellt — z. B. Rahmen entlang einer freien Achse.
                      </p>
                    </LeftPanelBeginnerChrome>
                    <div className="flex flex-wrap items-end gap-2">
                      <div className="min-w-[7rem] flex-1">
                        <label className="mb-1 block text-[9px] font-semibold text-slate-600">Achse</label>
                        <select
                          value={linearDupAxis}
                          onChange={(e) => setLinearDupAxis(e.target.value)}
                          disabled={!selectedVoxels.length}
                          className="w-full rounded border border-slate-200 bg-white p-1.5 text-[11px] text-slate-800 disabled:opacity-40"
                        >
                          <option value="+x">+X</option>
                          <option value="-x">−X</option>
                          <option value="+y">+Y</option>
                          <option value="-y">−Y</option>
                          <option value="+z">+Z</option>
                          <option value="-z">−Z</option>
                        </select>
                      </div>
                      <div className="w-[5rem]">
                        <label className="mb-1 block text-[9px] font-semibold text-slate-600">Kopien</label>
                        <input
                          type="number"
                          min={1}
                          max={48}
                          value={linearDupCount}
                          onChange={(e) => setLinearDupCount(Math.min(48, Math.max(1, parseInt(e.target.value, 10) || 1)))}
                          disabled={!selectedVoxels.length}
                          className="w-full rounded border border-slate-200 bg-white p-1.5 text-[11px] text-slate-800 disabled:opacity-40"
                        />
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleLinearDuplicateSelected}
                      disabled={!selectedVoxels.length}
                      className="w-full rounded-md border border-sky-600 bg-sky-600 py-2 text-[10px] font-bold tracking-wider text-white shadow-sm hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      AUSWAHL LINEAR KOPIEREN ({linearDupAxis}, {linearDupCount}×)
                    </button>
                  </div>
                </div>

                <div className="rounded border border-slate-200 bg-white p-3 space-y-3">
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                  <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Gespeicherte Module</h3>
                  </LeftPanelBeginnerChrome>
                  {subgroupCategories.length === 0 ? (
                    <div className="text-[11px] text-slate-500">Noch keine Untergruppen.</div>
                  ) : (
                    <div className="max-h-[min(52vh,28rem)] space-y-4 overflow-y-auto pr-1">
                      {subgroupCategories.map((cat) => {
                        const mods = subgroupModulesByCategory.get(cat.id) || [];
                        const modsVisible = mods.filter(
                          (mod) => !mod.thumbnail || !subgroupModThumbFailed[mod.id],
                        );
                        return (
                          <div key={cat.id} className="rounded border border-slate-200 bg-slate-50 p-2">
                            <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-2">
                              <div
                              className={`min-w-0 text-xs font-bold text-slate-800 ${isAdminUploadsEnabled && fabetsMenuEditorMode ? 'cursor-pointer rounded px-1 py-0.5 ring-1 ring-violet-200/90 hover:bg-violet-50' : ''}`}
                              onClick={() => {
                                if (isAdminUploadsEnabled && fabetsMenuEditorMode) setFabetsMenuEditTarget({ kind: 'subgroupCat', cat });
                              }}
                              role={isAdminUploadsEnabled && fabetsMenuEditorMode ? 'button' : undefined}
                              onKeyDown={
                                isAdminUploadsEnabled && fabetsMenuEditorMode
                                  ? (e) => {
                                      if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        setFabetsMenuEditTarget({ kind: 'subgroupCat', cat });
                                      }
                                    }
                                  : undefined
                              }
                              tabIndex={isAdminUploadsEnabled && fabetsMenuEditorMode ? 0 : undefined}
                            >
                              {cat.name}
                            </div>
                              <button
                                type="button"
                                onClick={() => handleDeleteSubgroupCategory(cat.id)}
                                className="shrink-0 text-[10px] text-rose-600 hover:text-rose-700"
                                title="Untergruppe und alle Module darin löschen"
                              >
                                Löschen
                              </button>
                            </div>
                            {mods.length === 0 ? (
                              <div className="pt-2 text-[10px] text-slate-500">Noch keine Module.</div>
                            ) : modsVisible.length === 0 ? (
                              <div className="pt-2 text-[10px] text-slate-500">
                                Keine ladbare Modul-Vorschau (Thumbnail-URLs fehlen oder 404).
                              </div>
                            ) : (
                              <ul className="mt-2 space-y-2">
                                {modsVisible.map((mod) => (
                                  <li
                                    key={mod.id}
                                    className={`flex flex-wrap items-center gap-2 rounded border border-white bg-white/80 p-2 text-[11px] ${isAdminUploadsEnabled && fabetsMenuEditorMode ? 'cursor-pointer hover:ring-1 hover:ring-violet-200' : ''}`}
                                    onClick={(e) => {
                                      if (!isAdminUploadsEnabled || !fabetsMenuEditorMode) return;
                                      if (e.target.closest('button')) return;
                                      setFabetsMenuEditTarget({ kind: 'subgroupMod', mod });
                                    }}
                                  >
                                    {mod.thumbnail ? (
                                      <div className="h-12 w-12 shrink-0 overflow-hidden rounded border border-slate-200 bg-slate-100">
                                        <img
                                          src={mod.thumbnail}
                                          alt=""
                                          className="h-full w-full object-cover"
                                          onError={() => onSubgroupModThumbError(mod.id)}
                                        />
                                      </div>
                                    ) : (
                                      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded border border-dashed border-[#cbd5e1] bg-slate-50 text-[9px] text-slate-400">—</div>
                                    )}
                                    <span className="min-w-0 flex-1 font-medium text-slate-800 inline-flex flex-wrap items-center gap-1">
                                      {mod.name}
                                      {mod.pitchBundled ? (
                                        <span className="rounded bg-emerald-100 px-1 py-px text-[9px] font-bold uppercase tracking-wide text-emerald-900 border border-emerald-200">
                                          Beispiel
                                        </span>
                                      ) : null}
                                      {mod.fullScene ? (
                                        <span className="rounded bg-sky-100 px-1 py-px text-[9px] font-bold uppercase tracking-wide text-sky-800 border border-sky-200">Szene</span>
                                      ) : null}
                                    </span>
                                    <span className="text-[10px] text-slate-400 whitespace-nowrap" title="Voxel · 3D-Modelle · Szene-Props · Rohre">
                                      {mod.voxels?.length ?? 0}·{mod.sceneModels?.length ?? 0}·{mod.sceneProps?.length ?? 0}·{mod.pipeRuns?.length ?? 0}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleInsertSubgroupModule(mod)}
                                      className="rounded border border-[#0ea5e9] bg-[#e0f2fe] px-2 py-1 text-[10px] font-semibold text-[#0369a1] hover:bg-[#bae6fd]"
                                    >
                                      Einfügen
                                    </button>
                                    {!mod.pitchBundled ? (
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteSubgroupModule(mod.id)}
                                      className="rounded border border-rose-200 px-2 py-1 text-[10px] text-rose-600 hover:bg-rose-50"
                                    >
                                      Entfernen
                                    </button>
                                    ) : null}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                  <p className="text-[9px] text-slate-500 leading-snug">
                    Einfügen: alle Teile erhalten neue IDs, Positionen wie beim Speichern. Zahlen: Voxel · 3D-Modelle · Props · Rohre. Liegt etwas knapp außerhalb des Rahmens, Voxelauswahl erweitern oder Abstand verringern.
                  </p>
                  </LeftPanelBeginnerChrome>
                </div>
              </div>
            )}

            {activeTab === TABS.MATERIALS && (
              <>
                {isAdminUploadsEnabled && (
                  <div className="mb-3 space-y-2">
                    <label className="flex w-full cursor-pointer flex-col items-center justify-center rounded border border-slate-200 bg-white p-2 text-center text-[10px] font-bold tracking-wider text-slate-700 hover:bg-slate-50">
                      <span>BILDER HOCHLADEN (MEHRFACH)</span>
                      <input
                        type="file"
                        accept="image/*,.heic,.heif"
                        multiple
                        onChange={handleMaterialImageUpload}
                        className="hidden"
                      />
                    </label>
                    <label className="flex w-full cursor-pointer flex-col items-center justify-center rounded border border-dashed border-slate-300 bg-slate-50 p-2 text-center text-[10px] font-semibold tracking-wide text-slate-600 hover:bg-slate-100">
                      <span>ORDNER MIT BILDERN WÄHLEN</span>
                      <input
                        type="file"
                        multiple
                        className="hidden"
                        onChange={handleMaterialTextureFolderUpload}
                        {...{ webkitdirectory: '', directory: '' }}
                      />
                    </label>
                    <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                      <p className="text-[9px] leading-snug text-slate-500">
                        <strong className="text-slate-600">Mehrere Einzelbilder:</strong> Im Dateidialog die erste Datei anklicken, dann weitere mit{' '}
                        <strong>Strg</strong>+Klick (Windows) bzw. <strong>Cmd</strong>+Klick (Mac) markieren — oder einen Ordner wählen (alle darin
                        erkannten Bilder werden übernommen). Auf manchen Smartphones erlaubt der Browser nur eine Datei pro Auswahl; dann Ordner-Option
                        nutzen oder mehrfach hintereinander laden.
                      </p>
                    </LeftPanelBeginnerChrome>
                  </div>
                )}
                <div className="mb-3">
                  <button
                    type="button"
                    onClick={() => setTextureGalleryOpen(true)}
                    className="inline-flex w-full items-center justify-center gap-2 rounded border border-slate-200 bg-slate-50 px-3 py-2.5 text-[10px] font-bold tracking-wider text-slate-800 hover:bg-slate-100"
                  >
                    <Images size={18} strokeWidth={2} className="shrink-0 text-slate-600" aria-hidden />
                    TEXTUREN-GALERIE (SZENE)
                  </button>
                </div>
                <div className="grid grid-cols-4 gap-2 mb-5">
                  {PAINT_SWATCHES.map((swatch) => (
                    <button
                      key={swatch.id}
                      onClick={() => {
                        setActiveColor(swatch.id);
                        setAppMode(APP_MODES.PAINT);
                      }}
                      title={swatch.type === 'clear' ? 'Entfaerben' : swatch.color}
                      className={`w-full h-10 rounded border ${activeColor === swatch.id ? 'border-[var(--fabets-primary)] scale-[1.02]' : 'border-slate-200'}`}
                      style={swatch.type !== 'clear' ? { backgroundColor: swatch.color } : { backgroundColor: '#ffffff' }}
                    >
                      {swatch.type === 'clear' ? 'X' : ''}
                    </button>
                  ))}
                </div>
                <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                <p className="text-[10px] text-slate-500 leading-snug mb-2">
                  GLB-Bibliotheksteile: Kachel wählen (Bild oder untere Video-Reihe), dann auf <strong className="text-slate-600">FabetsUV_…</strong>{' '}
                  (klassische UV; Video aktuell nur mit <strong className="text-slate-600">FabetsPlanar_…</strong>) oder auf{' '}
                  <strong className="text-slate-600">FabetsPlanar_…</strong> (
                  planare Projektion 0–1 über die Bounding-Box) klicken; alternativ{' '}
                  <code className="text-[9px]">fabets_uv_paint</code> bzw.{' '}
                  <code className="text-[9px]">fabets_planar_map</code> / Achse{' '}
                  <code className="text-[9px]">fabets_planar_axes: xz|xy|yz</code>. Sonst Voxelflächen.
                  {' '}Im Tab <strong className="text-slate-600">Materials</strong> mit Struktur-Modus:{' '}
                  <strong className="text-slate-600">Pfeil links/rechts</strong> dreht jeweils 90° ({' '}<strong className="text-slate-600">Umschalttaste + Pfeil</strong> entspricht 180° auf einmal){' '}auf einem ausgewählten Bibliotheks-Teil{' '}
                  (Bild oder Video auf <strong className="text-slate-600">FabetsPlanar_…</strong>) oder — wenn kein solches Teil gewählt — die zuletzt mit der Kachel bemalte{' '}
                  <strong className="text-slate-600">Voxel-Kachel</strong> (PNG und Video, 90°‑Schritte oder Shift+Pfeil für 180°). Ohne gültiges Ziel drehen die Pfeile weiter das ausgewählte Modell.
                </p>
                </LeftPanelBeginnerChrome>
                <div className="space-y-3">
                  {Object.entries(groupedSolidMaterials).map(([catName, items]) => {
                    const visible = items.filter((item) => !item.thumb || !textureThumbLoadFailed[item.id]);
                    if (!visible.length) return null;
                    return (
                      <div key={catName} className="grid grid-cols-2 gap-3">
                        {visible.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              if (isAdminUploadsEnabled && fabetsMenuEditorMode) {
                                const tid = item.textureCategoryId;
                                setFabetsMenuEditTarget(
                                  tid != null
                                    ? { kind: 'material', source: 'texture', item, categoryId: tid }
                                    : { kind: 'material', source: 'catalog', item },
                                );
                                return;
                              }
                              setSelectedMaterial(item.id);
                              setActiveColor(null);
                              setAppMode(APP_MODES.STRUCTURE);
                            }}
                            className={`aspect-square rounded overflow-hidden border-2 transition-colors ${selectedMaterial === item.id ? 'border-[var(--fabets-primary)]' : 'border-slate-200 hover:border-slate-400'} ${isAdminUploadsEnabled && fabetsMenuEditorMode ? 'ring-1 ring-violet-200/80' : ''}`}
                            title={isAdminUploadsEnabled && fabetsMenuEditorMode ? `${item.name || item.path || item.id} (Menü-Editor)` : item.name || item.path || item.id}
                          >
                            {item.thumb ? (
                              <img
                                src={resolveTextureSrc(item.thumb)}
                                alt=""
                                className="w-full h-full object-cover"
                                onError={() => onTextureMenuThumbError(item.id)}
                              />
                            ) : (
                              <div className="w-full h-full" style={{ backgroundColor: item.color || '#333' }}></div>
                            )}
                          </button>
                        ))}
                      </div>
                    );
                  })}
                  {Object.keys(groupedVideoMaterials).length > 0 ? (
                    <div className="space-y-2 border-t border-slate-200 pt-3 mt-1">
                      <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                        <p className="text-[10px] font-bold tracking-wider text-slate-500 uppercase">
                          Video (Voxel und GLB planar)
                        </p>
                        <p className="text-[9px] text-slate-500 leading-snug">
                          Auf GLB: nur <strong className="text-slate-600">FabetsPlanar_…</strong>-Meshes (wie andere planare Textur). Klassische{' '}
                          <strong className="text-slate-600">FabetsUV_…</strong> nutzt weiterhin Bild-Texturen.
                        </p>
                      </LeftPanelBeginnerChrome>
                      {Object.entries(groupedVideoMaterials).map(([catName, items]) => (
                        <div key={`vid-${catName}`} className="grid grid-cols-2 gap-3">
                          {items.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => {
                                if (isAdminUploadsEnabled && fabetsMenuEditorMode) {
                                  setFabetsMenuEditTarget({ kind: 'material', source: 'catalog', item });
                                  return;
                                }
                                setSelectedMaterial(item.id);
                                setActiveColor(null);
                                setAppMode(APP_MODES.STRUCTURE);
                              }}
                              className={`aspect-square rounded overflow-hidden border-2 transition-colors relative bg-black ${selectedMaterial === item.id ? 'border-[var(--fabets-primary)]' : 'border-slate-200 hover:border-slate-400'} ${isAdminUploadsEnabled && fabetsMenuEditorMode ? 'ring-1 ring-violet-200/80' : ''}`}
                              title={
                                isAdminUploadsEnabled && fabetsMenuEditorMode
                                  ? `${item.name || item.id} (Menü-Editor)`
                                  : `${item.name || item.id} — Voxel & FabetsPlanar-GLB`
                              }
                            >
                              {item.src ? (
                                <FabetsVideoMaterialMenuPreview srcRelative={item.src} previewKey={item.id} />
                              ) : (
                                <div className="flex h-full w-full items-center justify-center bg-slate-900 text-[10px] font-semibold uppercase tracking-wide text-slate-400" aria-hidden>
                                  Video
                                </div>
                              )}
                              <span className="pointer-events-none absolute bottom-0 left-0 right-0 bg-black/55 px-1 py-0.5 text-[8px] font-semibold leading-tight text-white line-clamp-2 text-left">
                                {item.name || item.id}
                              </span>
                            </button>
                          ))}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              </>
            )}

            {activeTab === TABS.PROPS && (
              <>
                <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                  <h4 className="text-[10px] font-bold tracking-wider text-slate-500 uppercase">Eigenes GLB (lokal)</h4>
                  </LeftPanelBeginnerChrome>
                  <label className="w-full inline-flex items-center justify-center rounded border border-slate-300 bg-white p-2 text-[10px] font-bold tracking-wider text-slate-700 cursor-pointer hover:bg-[#f1f5f9]">
                    GLB / GLTF wählen
                    <input
                      type="file"
                      accept=".glb,.gltf,model/gltf-binary,model/gltf+json,application/octet-stream"
                      onChange={handleGlbUpload}
                      className="hidden"
                    />
                  </label>
                  {userModelUrl && userFile ? (
                    <button
                      type="button"
                      onClick={() => {
                        addSceneModelAndStartDrag(userModelUrl, null, null);
                        setWpSaveMessage('GLB aktiv: Voxel-Andockfläche anvisieren und klicken (kein WordPress nötig).');
                      }}
                      className="w-full rounded-md border border-[#0ea5e9] bg-[#e0f2fe] py-2 text-[11px] font-semibold text-[#0369a1] hover:bg-[#bae6fd]"
                    >
                      In Szene platzieren (Voxel-Snap)
                    </button>
                  ) : null}
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                  <p className="text-[9px] text-slate-500 leading-snug">
                    Unabhängig vom Projects-Admin: Datei wählen und direkt platzieren. Für die Galerie „Lokale Props“ (mit Thumbnail) weiter unter Projects speichern oder nach WP-Veröffentlichen – gespeicherte Teile bleiben auf diesem Rechner in IndexedDB.
                  </p>
                  </LeftPanelBeginnerChrome>
                  <button
                    type="button"
                    onClick={() => {
                      const path = publicAsset('panel.glb');
                      const abs = typeof window !== 'undefined' ? new URL(path, window.location.href).href : path;
                      addSceneModelAndStartDrag(abs, 'Panel (Beispiel)', 'panel-glb-public');
                      setWpSaveMessage('panel.glb aus public/ — Tab Materials: Kachel wählen (Bild oder Video), dann FabetsUV-… oder FabetsPlanar-…-Fläche antippen (Video nur planar).');
                    }}
                    className="w-full rounded-md border border-dashed border-[#94a3b8] bg-white py-2 text-[10px] font-semibold text-slate-600 hover:border-[#64748b] hover:bg-slate-50"
                  >
                    panel.glb (public/) platzieren
                  </button>
                </div>
                <div className="relative max-w-xs">
                  <button
                    type="button"
                    onClick={() => {
                      if (isAdminUploadsEnabled && fabetsMenuEditorMode) {
                        setFabetsMenuEditTarget({
                          kind: 'voxelBuild',
                          current: voxelBuildMenu,
                          defaults: DEFAULT_VOXEL_BUILD_MENU,
                        });
                        return;
                      }
                      setAppMode(APP_MODES.PROPS);
                      setActiveTool(TOOLS.BUILD);
                      setActiveMenuProp(voxelBuildMenu.title);
                      setSourceMenuId(null);
                    }}
                    title={
                      isAdminUploadsEnabled && fabetsMenuEditorMode
                        ? 'Menü-Editor: Voxel-Kachel'
                        : 'Neue Voxel im 75mm-Raster ziehen'
                    }
                    draggable={false}
                    onDragStart={(e) => e.preventDefault()}
                    className={`relative flex w-full items-center justify-center overflow-hidden rounded-lg border-2 bg-white p-2 transition-colors aspect-[4/3] ${activeTool === TOOLS.BUILD ? 'border-[#00eeff] ring-2 ring-[#00eeff]/20' : 'border-slate-200 hover:border-[#94a3b8]'} ${isAdminUploadsEnabled && fabetsMenuEditorMode ? 'ring-1 ring-violet-200/90' : ''}`}
                  >
                    <img
                      src={resolveTextureSrc(voxelBuildMenu.thumb)}
                      alt=""
                      className="max-h-full max-w-full object-contain"
                      draggable={false}
                    />
                  </button>
                  <PropInfoBadge
                    onOpen={() => setPropLibraryHoverDetail({
                      title: voxelBuildMenu.title,
                      body: voxelBuildMenu.body,
                      thumbnail: resolveTextureSrc(voxelBuildMenu.thumb),
                    })}
                  />
                </div>
                <div className="relative mt-3">
                  <PropInfoBadge
                    onOpen={() => setPropLibraryHoverDetail({ ...PROPS_SCENE_INFO.pipeRun })}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTool(TOOLS.PIPE_RUN);
                      setActiveMenuProp('Rohr 1″ (Bibliothek)');
                      setSourceMenuId(null);
                      setPipeRunPropPick({ a: null, b: null });
                      setAppMode(APP_MODES.PROPS);
                    }}
                    draggable={false}
                    onDragStart={(e) => e.preventDefault()}
                    title="Rohr zwischen zwei Bibliotheks-Teilen"
                    className={`w-full flex items-center justify-center gap-2 rounded-lg border py-2.5 px-2 text-[11px] font-semibold transition-colors ${activeTool === TOOLS.PIPE_RUN ? 'border-orange-400 bg-orange-500/15 text-orange-200' : 'border-white/15 bg-[#2a2a2a] text-gray-300 hover:border-orange-400/50 hover:text-white'}`}
                  >
                    <Link2 size={18} />
                    Rohr 1″ (nur Bibliotheks-Teile)
                  </button>
                </div>
                {activeTool === TOOLS.PIPE_RUN && (
                  <div className="mt-1.5 space-y-2 text-[10px] text-slate-400 leading-snug px-0.5">
                    <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                    <p>
                      Zwei <strong className="text-slate-200">platzierte</strong> Bauteile aus <strong className="text-slate-200">3D-Bauteile</strong> nacheinander antippen (orange markiert), dann <strong className="text-slate-200">Verbinden</strong>.
                      Nicht verfügbar: Mannikin, Spot, Palette, Voxel, Prüfgewicht, GLB nur per Drag-and-Drop (ohne Menü).
                    </p>
                    <p className="text-slate-500">
                      Dasselbe Teil erneut antippen: Auswahl löschen. Ältere Szenen: Teile einmal neu aus dem Menü platzieren, damit die Rohrfunktion greift.
                    </p>
                    </LeftPanelBeginnerChrome>
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={commitPipeRunBetweenLibraryParts}
                        disabled={!pipeRunPropPick.a || !pipeRunPropPick.b}
                        className="px-2.5 py-1 rounded border border-orange-500/60 bg-orange-600/25 text-orange-100 font-semibold disabled:opacity-35 disabled:cursor-not-allowed hover:bg-orange-600/40"
                      >
                        Verbinden
                      </button>
                      <button
                        type="button"
                        onClick={clearPipeRunPropSelection}
                        className="px-2 py-1 rounded border border-white/15 text-slate-400 hover:text-slate-200"
                      >
                        Auswahl löschen
                      </button>
                    </div>
                  </div>
                )}

                {customLibraryParts.length > 0 && (
                  <div className="mt-4 pt-4 border-t border-slate-200">
                    <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                    <h4 className="text-[10px] font-bold tracking-wider text-slate-500 mb-2">LOKALE PROPS (DIESES GERÄT)</h4>
                    <p className="text-[10px] text-slate-500 mb-2">
                      Einträge mit GLB-Datei werden <strong className="text-slate-600">auf diesem Gerät in IndexedDB</strong> gespeichert und bleiben nach Browser-Neustart erhalten (ohne WordPress).
                      Über Projects → Admin kannst du zusätzlich ein Vorschaubild erzeugen und nach WP veröffentlichen.
                    </p>
                    </LeftPanelBeginnerChrome>
                    <div className="grid grid-cols-2 gap-3">
                      {customLibraryParts.map((part) => (
                        <button
                          key={part.id}
                          type="button"
                          onClick={() => {
                            if (isAdminUploadsEnabled && fabetsMenuEditorMode) {
                              setFabetsMenuEditTarget({ kind: 'localPart', part });
                              return;
                            }
                            handleAddCustomPartToScene(part);
                          }}
                          className={`relative rounded border p-1 text-left group ${String(sourceMenuId) === String(part.id) ? 'border-cyan-300 ring-2 ring-cyan-200/70' : isAdminUploadsEnabled && fabetsMenuEditorMode ? 'border-violet-300/70 hover:border-violet-400' : 'border-slate-200 hover:border-[#94a3b8]'}`}
                          aria-label={part.name}
                        >
                          <PropInfoBadge
                            compact
                            onOpen={() => setPropLibraryHoverDetail({
                              title: part.name || 'Lokales Prop',
                              body: String(part.infoText || '').trim() || 'Keine Beschreibung hinterlegt.',
                              thumbnail: part.thumbnail || '/default-part.jpg',
                            })}
                          />
                          <div className="aspect-square rounded overflow-hidden bg-slate-50 relative">
                            <img src={part.thumbnail || '/default-part.jpg'} alt="" className="w-full h-full object-cover" />
                            <div className="pointer-events-none absolute inset-0 rounded opacity-0 ring-2 ring-sky-400/0 transition-opacity duration-150 group-hover:opacity-100 group-hover:ring-sky-500/55" />
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {customLibraryParts.length === 0 && (
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                  <p className="mt-3 text-[10px] text-slate-500 leading-snug">
                    <strong>Eigene GLB-Modelle:</strong> unten im Tab <strong>Props</strong> unter „Eigenes GLB“ wählen und <strong>in Szene platzieren</strong>, oder unter <strong>Projects</strong> (wenn Admin aktiv) Vorschaubild erzeugen und veröffentlichen / lokal speichern. „Lokale Props“ bleiben per IndexedDB erhalten.
                  </p>
                  </LeftPanelBeginnerChrome>
                )}

                <div className="mt-4">
                  <PartLibrary
                    apiBaseUrl={wpApiBaseUrl}
                    refreshTrigger={libraryRefreshTrigger}
                    activePartId={sourceMenuId}
                    onRequestInfo={setPropLibraryHoverDetail}
                    fabetsMenuEditorMode={isAdminUploadsEnabled && fabetsMenuEditorMode}
                    onFabetsMenuEditWpPart={(part) => setFabetsMenuEditTarget({ kind: 'wpPart', part })}
                    showWpIntroCopy={showLeftPanelTutorial}
                  />
                </div>

                <div className="grid grid-cols-3 gap-3 mt-4 pt-4 border-t border-slate-200">
                  <div className="relative">
                    <PropInfoBadge compact onOpen={() => setPropLibraryHoverDetail({ ...PROPS_SCENE_INFO.mannikin })} />
                    <button onClick={() => { setActiveTool(TOOLS.PLACE_MANNNIKIN); setActiveMenuProp('1.80m Mannikin'); setSourceMenuId(null); }} title="1.80m Mannikin (Referenz)" draggable={false} onDragStart={(e) => e.preventDefault()} className={`h-14 w-full rounded border flex items-center justify-center transition-colors ${activeTool === TOOLS.PLACE_MANNNIKIN ? 'border-blue-600 bg-blue-50 text-blue-600' : 'border-slate-200 bg-white text-[#94a3b8] hover:border-[#94a3b8] hover:text-[#334155]'}`}>
                      <UserRound size={22} />
                    </button>
                  </div>
                  <div className="relative">
                    <PropInfoBadge compact onOpen={() => setPropLibraryHoverDetail({ ...PROPS_SCENE_INFO.tripod })} />
                    <button onClick={() => { setActiveTool(TOOLS.PLACE_TRIPOD); setActiveMenuProp('Studio Spot'); setSourceMenuId(null); }} title="Studio Spot (Beleuchtung)" draggable={false} onDragStart={(e) => e.preventDefault()} className={`h-14 w-full rounded border flex items-center justify-center transition-colors ${activeTool === TOOLS.PLACE_TRIPOD ? 'border-blue-600 bg-blue-50 text-blue-600' : 'border-slate-200 bg-white text-[#94a3b8] hover:border-[#94a3b8] hover:text-[#334155]'}`}>
                      <Lamp size={22} />
                    </button>
                  </div>
                  <div className="relative">
                    <PropInfoBadge compact onOpen={() => setPropLibraryHoverDetail({ ...PROPS_SCENE_INFO.pallet })} />
                    <button
                      onClick={() => {
                        setActiveTab(TABS.PROPS);
                        setAppMode(APP_MODES.PROPS);
                        setActiveTool(TOOLS.PLACE_PALLET);
                        setActiveMenuProp('Euro-Palette');
                        setSourceMenuId(null);
                      }}
                      title="Euro-Palette platzieren"
                      draggable={false}
                      onDragStart={(e) => e.preventDefault()}
                      className={`h-14 w-full rounded border flex items-center justify-center transition-colors ${activeTool === TOOLS.PLACE_PALLET ? 'border-blue-600 bg-blue-50 text-blue-600' : 'border-slate-200 bg-white text-[#94a3b8] hover:border-[#94a3b8] hover:text-[#334155]'}`}
                    >
                      <Package size={22} />
                    </button>
                  </div>
                  <div className="relative">
                    <PropInfoBadge compact onOpen={() => setPropLibraryHoverDetail({ ...PROPS_SCENE_INFO.weight })} />
                    <button
                      type="button"
                      onClick={() => {
                        setAppMode(APP_MODES.PROPS);
                        setIsStaticsActive(true);
                        setActiveTool(TOOLS.PLACE_WEIGHT);
                        setActiveMenuProp('Prüfgewicht');
                        setSourceMenuId(null);
                      }}
                      title="Statik-Prüfgewicht"
                      draggable={false}
                      onDragStart={(e) => e.preventDefault()}
                      className={`h-full min-h-[2.875rem] w-full rounded bg-[#1e293b] hover:bg-[#1e293b]/80 flex items-center justify-center transition-colors ${activeTool === TOOLS.PLACE_WEIGHT ? 'ring-2 ring-[#ef4444] ring-inset text-[#fca5a5]' : 'text-[#fca5a5]'}`}
                    >
                      <Anchor size={22} />
                    </button>
                  </div>
                  <div className="relative">
                    <PropInfoBadge compact onOpen={() => setPropLibraryHoverDetail({ ...PROPS_SCENE_INFO.aiBrace })} />
                    <button type="button" onClick={applyAiBracing} title="KI-Verstärkung ausführen" className="w-full min-h-[2.875rem] rounded bg-[#1e293b] hover:bg-[#1e293b]/80 text-[#84cc16] flex items-center justify-center p-2.5">
                      <WandSparkles size={20} />
                    </button>
                  </div>
                  <div className="relative">
                    <PropInfoBadge compact onOpen={() => setPropLibraryHoverDetail({ ...PROPS_SCENE_INFO.aiOpt })} />
                    <button type="button" onClick={applyAiOptimization} title="KI-Materialoptimierung ausführen" className="w-full min-h-[2.875rem] rounded bg-[#1e293b] hover:bg-[#1e293b]/80 text-[#38bdf8] flex items-center justify-center p-2.5">
                      <Scissors size={20} />
                    </button>
                  </div>
                </div>
                <button
                  onClick={raiseStructureByOneStep}
                  className="mt-3 w-full px-3 py-2 rounded border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 hover:text-[#0ea5e9]"
                  title="Struktur um 1 Rasterstufe anheben (z. B. für Rollen)"
                >
                  Struktur + 1
                </button>
                <div className="mt-3 rounded-lg border border-slate-200 bg-white p-3 space-y-2">
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                  <p className="text-[10px] text-slate-500 leading-snug">
                    YZ-Ebene bei <strong className="font-semibold text-slate-600">x = 0</strong>, XZ-Ebene bei <strong className="font-semibold text-slate-600">z = 0</strong>. Gilt für Voxel-Bau, Materialflächen, <strong className="font-semibold text-slate-600">Voxel-Farbe (Paint)</strong>, Props (Mannikin, Spot, Palette), Prüfgewichte, GLB-Drop und <strong className="font-semibold text-slate-600">Löschen: Rechtsklick</strong> (Laptop) bzw. <strong className="font-semibold text-slate-600">ca. ½ s auf dem Objekt halten</strong> (iPad / Touch). <strong className="font-semibold text-slate-600">3D-Bauteile aus dem Menü</strong> (z.&nbsp;B. Rollen): beim <strong className="font-semibold text-slate-600">finalen Platzieren</strong> auf Voxel oder Boden entstehen automatisch die Spiegel-Bauteile, wenn eine Spiegelebene aktiv ist.
                  </p>
                  </LeftPanelBeginnerChrome>
                  <label className="flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isMirrorXActive}
                      onChange={(e) => setIsMirrorXActive(e.target.checked)}
                      className="rounded text-sky-500 focus:ring-sky-500"
                    />
                    X spiegeln
                  </label>
                  <label className="flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isMirrorZActive}
                      onChange={(e) => setIsMirrorZActive(e.target.checked)}
                      className="rounded text-violet-500 focus:ring-violet-500"
                    />
                    Z spiegeln
                  </label>
                </div>
                <div className="mt-3 rounded-lg border border-slate-200 bg-white p-3 space-y-2">
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                  <div className="text-[11px] font-semibold text-slate-600">Scharnier-Link (MVP)</div>
                  </LeftPanelBeginnerChrome>
                  {!showLeftPanelTutorial && <div className="text-[10px] font-semibold text-slate-600">Scharnier</div>}
                  <div className="text-[10px] text-slate-500">
                    {selectedSceneModel
                      ? `Ausgewählt: ${selectedSceneModel.type === 'TEST_WEIGHT' ? 'Prüfgewicht' : String(selectedSceneModel.id).slice(0, 8)}`
                      : 'Kein Prop ausgewählt'}
                  </div>
                  <button
                    onClick={markSelectedAsHingeHalf}
                    disabled={!selectedSceneModel || selectedSceneModel.type === 'TEST_WEIGHT'}
                    className="w-full px-2.5 py-1.5 rounded border border-slate-200 text-[10px] font-semibold text-slate-700 hover:text-[#0ea5e9] disabled:opacity-40"
                  >
                    Als halbes Scharnier markieren
                  </button>
                  <div className="grid grid-cols-3 gap-1.5">
                    {['x', 'y', 'z'].map((axis) => (
                      <button
                        key={`hinge-axis-${axis}`}
                        onClick={() => setSelectedHingeAxis(axis)}
                        disabled={!selectedSceneModel || selectedSceneModel.type === 'TEST_WEIGHT'}
                        className={`px-2 py-1 rounded border text-[10px] font-semibold ${
                          selectedHingeAxis === axis
                            ? 'border-sky-500 bg-sky-50 text-sky-600'
                            : 'border-slate-200 text-slate-600 hover:text-[#0ea5e9]'
                        } disabled:opacity-40`}
                      >
                        Achse {axis.toUpperCase()}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      onClick={() => setHingePairSourceId(selectedSceneModelId)}
                      disabled={!selectedSceneModelId || selectedSceneModel?.type === 'TEST_WEIGHT'}
                      className="px-2 py-1 rounded border border-slate-200 text-[10px] font-semibold text-slate-700 hover:text-[#0ea5e9] disabled:opacity-40"
                    >
                      Quelle setzen
                    </button>
                    <button
                      onClick={createHingePair}
                      disabled={!hingePairSourceId || !selectedSceneModelId || hingePairSourceId === selectedSceneModelId}
                      className="px-2 py-1 rounded border border-slate-200 text-[10px] font-semibold text-slate-700 hover:text-[#0ea5e9] disabled:opacity-40"
                    >
                      Mit Auswahl koppeln
                    </button>
                  </div>
                  {hingePairSourceId && (
                    <div className="text-[10px] text-slate-500">
                      Quelle aktiv: {String(hingePairSourceId).slice(0, 8)}
                      <button onClick={() => setHingePairSourceId(null)} className="ml-2 text-[#0ea5e9] hover:text-[#0284c7]">Reset</button>
                    </div>
                  )}
                  {selectedSceneModel?.hingeLink?.active && (
                    <div className="space-y-1">
                      <label className="text-[10px] text-slate-600 flex items-center justify-between">
                        <span>Winkel</span>
                        <span>{Math.round(selectedSceneModel.hingeLink.angleDeg || 0)}°</span>
                      </label>
                      <input
                        type="range"
                        min="-180"
                        max="180"
                        step="1"
                        value={selectedSceneModel.hingeLink.angleDeg || 0}
                        onChange={(e) => setSelectedHingeAngle(Number(e.target.value))}
                        className="w-full accent-[#0ea5e9]"
                      />
                      <button
                        onClick={clearSelectedHingePair}
                        className="w-full px-2 py-1 rounded border border-slate-200 text-[10px] font-semibold text-slate-700 hover:text-[#ef4444]"
                      >
                        Kopplung lösen
                      </button>
                    </div>
                  )}
                </div>
                <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-600">Statik / FEM</span>
                    <button
                      onClick={() => setIsStaticsActive((prev) => !prev)}
                      className={`px-2.5 py-1 rounded text-[10px] font-bold border transition-colors ${
                        isStaticsActive
                          ? 'border-[#ef4444] bg-[#ef4444]/10 text-[#ef4444]'
                          : 'border-slate-200 bg-white text-slate-600 hover:text-[#ef4444]'
                      }`}
                    >
                      {isStaticsActive ? 'AN' : 'AUS'}
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      onClick={() => setFemSupportType(FEM_SUPPORT_TYPES.GROUND)}
                      className={`px-2 py-1 rounded border text-[10px] font-semibold transition-colors ${
                        femSupportType === FEM_SUPPORT_TYPES.GROUND
                          ? 'border-sky-500 bg-sky-50 text-sky-600'
                          : 'border-slate-200 bg-white text-slate-600 hover:text-[#0ea5e9]'
                      }`}
                    >
                      Boden
                    </button>
                    <button
                      onClick={() => setFemSupportType(FEM_SUPPORT_TYPES.ROLLERS)}
                      className={`px-2 py-1 rounded border text-[10px] font-semibold transition-colors ${
                        femSupportType === FEM_SUPPORT_TYPES.ROLLERS
                          ? 'border-sky-500 bg-sky-50 text-sky-600'
                          : 'border-slate-200 bg-white text-slate-600 hover:text-[#0ea5e9]'
                      }`}
                    >
                      Rollen
                    </button>
                  </div>
                  <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                  <div className="text-[10px] text-slate-500">
                    Lagerung: {femSupportType === FEM_SUPPORT_TYPES.GROUND ? 'stehend am Boden' : 'auf Rollen (seitlich weicher)'}
                  </div>
                  <div className="rounded-md border border-amber-200/90 bg-amber-50/90 p-2 space-y-1.5">
                    <div className="text-[10px] font-semibold text-amber-900">Vorläufige Annäherungswerte — zu verifizieren</div>
                    <p className="text-[9px] text-amber-950/90 leading-snug">
                      <strong className="font-semibold">Kommunikations-Referenz:</strong> Tischgestell ca.{' '}
                      {FEM_REFERENCE_SCENARIO.tableLongFabets}×{FEM_REFERENCE_SCENARIO.tableWideFabets} Fabets Plan
                      ({((FEM_REFERENCE_SCENARIO.tableLongFabets * FEM_REFERENCE_SCENARIO.voxelEdgeMm) / 1000).toFixed(2)}×
                      {((FEM_REFERENCE_SCENARIO.tableWideFabets * FEM_REFERENCE_SCENARIO.voxelEdgeMm) / 1000).toFixed(2)} m),{' '}
                      {FEM_REFERENCE_SCENARIO.legFabets} Fabets Stielhöhe (ca.{' '}
                      {((FEM_REFERENCE_SCENARIO.legFabets * FEM_REFERENCE_SCENARIO.voxelEdgeMm) / 1000).toFixed(2)} m),{' '}
                      Referenznutzlast „Person“ <strong className="font-semibold">{FEM_REFERENCE_SCENARIO.personMassKg} kg</strong> (Prüfgewicht im Modell
                      dieselbe Zahl einstellen). Zahlen sind <strong className="font-semibold">kein</strong> FEM‑Nachweis — nur
                      heuristisches Lastpfad‑Modell im 75‑mm‑Raster zum <strong className="font-semibold">Vergleich von Layouts</strong>.
                      {' '}<strong className="font-semibold">Bibliotheks-Rohre:</strong> Hohlprofil (~{Math.round(PIPE_WALL_THICKNESS_M * 1000)} mm Wand), Stahl-Eigengewicht entlang der Achse; Voxel nahe der Verbindung: <strong className="font-semibold">Stütz-/Versteifungsfaktor</strong> auf die Biege-Kennzahl (nur Heuristik).
                    </p>
                  </div>
                  <p className="text-[9px] text-slate-500 leading-snug">
                    Farben = Stufen dieser dimensionslosen Kennzahl (nicht zwingend die erste reale Bruchstelle). Gut vernetzte Bereiche wirken im Modell etwas entlasteter.
                  </p>
                  </LeftPanelBeginnerChrome>
                  {isStaticsActive && femApproxSummary && (
                    <div className="rounded-md border border-slate-200 bg-white p-2 space-y-1 shadow-sm">
                      <div className="text-[10px] font-semibold text-slate-700">Auswertung (gleiches Modell wie Färbung)</div>
                      <div className="text-[10px] text-slate-600 tabular-nums">
                        Max. Raster‑Kennzahl:{' '}
                        <strong className="text-slate-900">{femApproxSummary.maxStress.toFixed(1)}</strong>
                        {' — '}
                        <span className="text-slate-800">{femApproxSummary.maxTierLabel}</span>
                      </div>
                      <div className="text-[10px] text-slate-600 tabular-nums">
                        Mittel über {femApproxSummary.voxelCount} Voxel:{' '}
                        <strong className="text-slate-900">{femApproxSummary.meanStress.toFixed(1)}</strong>
                      </div>
                      <div className="text-[10px] text-slate-600">
                        Prüfgewicht‑Objekte: {femApproxSummary.testWeightCount}
                        {femApproxSummary.testWeightCount > 0 ? (
                          <span className="tabular-nums"> — Summe Regler: {femApproxSummary.totalTestWeightKg} kg</span>
                        ) : (
                          <span className="text-amber-700"> — zum Vergleich Prüfgewicht platzieren</span>
                        )}
                      </div>
                    </div>
                  )}
                  <label className="flex items-center justify-between text-[10px] text-slate-600 gap-2">
                    <span>Dyneema-Seile sichtbar</span>
                    <input
                      type="checkbox"
                      checked={showDyneemaCables}
                      onChange={(e) => setShowDyneemaCables(e.target.checked)}
                      className="accent-[#dc2626]"
                    />
                  </label>
                  {isStaticsActive && (
                    <>
                      <button
                        onClick={() => { setAppMode(APP_MODES.PROPS); setActiveTool(TOOLS.PLACE_WEIGHT); setActiveMenuProp('Prüfgewicht'); }}
                        className="w-full px-3 py-2 rounded border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 hover:text-[#ef4444]"
                      >
                        Prüfgewicht setzen
                      </button>
                      <button
                        type="button"
                        onClick={applyFemReferencePersonLoad}
                        className="w-full px-3 py-1.5 rounded border border-amber-300 bg-amber-50 text-[10px] font-semibold text-amber-950 hover:bg-amber-100"
                      >
                        Referenzlast {FEM_REFERENCE_SCENARIO.personMassKg} kg (alle Prüfgewichte)
                      </button>
                      {selectedWeightId && (
                        <div className="space-y-1">
                          <label className="text-[10px] font-semibold text-slate-600 flex items-center justify-between">
                            <span>Gewicht</span>
                            <span className="text-[#ef4444]">{sceneModels.find((m) => m.id === selectedWeightId)?.weightValue || 100} kg</span>
                          </label>
                          <input
                            type="range"
                            min="1"
                            max="400"
                            step="1"
                            value={sceneModels.find((m) => m.id === selectedWeightId)?.weightValue || 100}
                            onChange={(e) => {
                              const newWeight = Number(e.target.value);
                              setSceneModels((prev) => prev.map((m) => (m.id === selectedWeightId ? { ...m, weightValue: newWeight } : m)));
                            }}
                            className="w-full accent-red-500"
                          />
                        </div>
                      )}
                      <div className="rounded border border-slate-200 bg-white p-2">
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-[10px] font-semibold text-slate-600">Bracing Advisor v1</span>
                          <span className="text-[10px] text-slate-500">{criticalVoxelCount} kritisch</span>
                        </div>
                        {bracingSuggestions.length > 0 ? (
                          <>
                            <div className="space-y-1 max-h-28 overflow-auto pr-1">
                              {bracingSuggestions.slice(0, 4).map((suggestion, idx) => (
                                <div key={suggestion.id} className="text-[10px] text-slate-600 leading-tight">
                                  #{idx + 1} {suggestion.reason}
                                </div>
                              ))}
                            </div>
                            <div className="mt-2 grid grid-cols-2 gap-1.5">
                              <button
                                onClick={() => applyBracingSuggestions(1)}
                                className="px-2 py-1 rounded border border-slate-200 text-[10px] font-semibold text-slate-700 hover:text-[#0f172a]"
                              >
                                +1 Strebe
                              </button>
                              <button
                                onClick={() => applyBracingSuggestions(bracingSuggestions.length)}
                                className="px-2 py-1 rounded border border-[#84cc16]/60 bg-[#f7fee7] text-[10px] font-semibold text-[#4d7c0f] hover:bg-[#ecfccb]"
                              >
                                Alle setzen
                              </button>
                            </div>
                          </>
                        ) : (
                          <LeftPanelBeginnerChrome show={showLeftPanelTutorial}>
                          <div className="text-[10px] text-slate-500">
                            Keine offensichtlichen Diagonal-Vorschläge gefunden.
                          </div>
                          </LeftPanelBeginnerChrome>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </aside>

        <main className={`flex-1 relative ${studioUi.viewportBg} min-h-0 ${isIphoneStudioUi ? 'flex flex-col' : ''}`}>
          {propLibraryHoverDetail && (propLibraryHoverDetail.body || propLibraryHoverDetail.title) ? (
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="prop-scene-info-title"
              className="absolute inset-0 z-[42] flex items-center justify-center bg-black/30 px-4 py-10 sm:px-8 sm:py-14"
              onClick={() => setPropLibraryHoverDetail(null)}
            >
              <div
                className="max-h-[min(72vh,36rem)] w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200/95 bg-white/95 shadow-2xl backdrop-blur-md flex flex-col pointer-events-auto"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="relative flex flex-wrap items-start gap-4 border-b border-slate-100 px-5 py-4 pr-12 sm:px-7 sm:py-5 sm:pr-14">
                  <button
                    type="button"
                    onClick={() => setPropLibraryHoverDetail(null)}
                    className="absolute right-3 top-3 rounded-full p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    aria-label="Info schließen"
                  >
                    <X size={18} strokeWidth={2} />
                  </button>
                  {propLibraryHoverDetail.thumbnail ? (
                    <div className="h-24 w-24 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-50 sm:h-32 sm:w-32">
                      <img src={propLibraryHoverDetail.thumbnail} alt="" className="h-full w-full object-contain" draggable={false} />
                    </div>
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Prop-Info</p>
                    <h2 id="prop-scene-info-title" className="text-base font-bold leading-snug text-slate-900 sm:text-xl">
                      {propLibraryHoverDetail.title || 'Bauteil'}
                    </h2>
                  </div>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-7 sm:py-5">
                  <p className="text-sm leading-relaxed text-slate-700 sm:text-base whitespace-pre-line">
                    {propLibraryHoverDetail.body || 'Keine Beschreibung hinterlegt.'}
                  </p>
                </div>
              </div>
            </div>
          ) : null}
          {textureGalleryOpen && activeTab === TABS.MATERIALS && (
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Texturengalerie"
              className="absolute inset-0 z-[46] flex flex-col bg-slate-950/94 backdrop-blur-[2px]"
            >
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 px-4 py-3 sm:px-6">
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Lighttable</p>
                  <h2 className="truncate text-sm font-semibold text-white sm:text-base">Alle Texturen &amp; Fotos</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setTextureGalleryOpen(false)}
                  className="shrink-0 rounded-full p-2 text-slate-300 hover:bg-white/10 hover:text-white"
                  aria-label="Galerie schließen"
                >
                  <X size={22} strokeWidth={2} />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
                <div className="mx-auto grid max-w-6xl grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
                  {textureGalleryItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        if (isAdminUploadsEnabled && fabetsMenuEditorMode) {
                          const tid = item.textureCategoryId;
                          setFabetsMenuEditTarget(
                            tid != null
                              ? { kind: 'material', source: 'texture', item, categoryId: tid }
                              : { kind: 'material', source: 'catalog', item },
                          );
                          return;
                        }
                        setSelectedMaterial(item.id);
                        setActiveColor(null);
                        setAppMode(APP_MODES.STRUCTURE);
                        setTextureGalleryOpen(false);
                      }}
                      title={item.name || item.path || item.id}
                      className={`group relative flex aspect-square flex-col overflow-hidden rounded-lg border-2 transition-colors ${selectedMaterial === item.id ? 'border-[var(--fabets-primary)] ring-2 ring-[var(--fabets-primary)]/30' : 'border-white/10 hover:border-white/30'} ${isAdminUploadsEnabled && fabetsMenuEditorMode ? 'ring-1 ring-violet-300/50' : ''} ${item.textureCategoryId === 'uploads' ? 'ring-1 ring-amber-200/40' : ''}`}
                    >
                      {item.thumb ? (
                        <img
                          src={resolveTextureSrc(item.thumb)}
                          alt=""
                          className="h-full w-full object-cover transition-transform group-hover:scale-[1.02]"
                          draggable={false}
                          onError={() => onTextureMenuThumbError(item.id)}
                        />
                      ) : (
                        <div className="h-full w-full" style={{ backgroundColor: item.color || '#334155' }} />
                      )}
                      {item.textureCategoryId === 'uploads' ? (
                        <span className="pointer-events-none absolute bottom-0 left-0 right-0 truncate bg-black/60 px-1.5 py-1 text-[8px] font-bold uppercase tracking-wide text-amber-100 backdrop-blur-[2px]">
                          Upload
                        </span>
                      ) : null}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
          {isStaticsActive && selectedWeightId && (
            <div className="absolute top-40 right-4 z-50 w-64 rounded-lg border border-slate-200 bg-white/90 p-4 shadow-sm backdrop-blur-sm">
              <label className="text-[10px] font-bold text-slate-600 mb-2 flex justify-between">
                <span>GEWICHT EINSTELLEN</span>
                <span className="text-red-500">
                  {sceneModels.find(m => m.id === selectedWeightId)?.weightValue || 100} kg
                </span>
              </label>
              <input
                type="range"
                min="1"
                max="400"
                step="1"
                value={sceneModels.find(m => m.id === selectedWeightId)?.weightValue || 100}
                onChange={(e) => {
                  const newWeight = Number(e.target.value);
                  setSceneModels(prev => prev.map(m => 
                    m.id === selectedWeightId ? { ...m, weightValue: newWeight } : m
                  ));
                }}
                className="w-full accent-red-500"
              />
            </div>
          )}
          <div ref={sceneOverlayRef} className="absolute inset-0 z-10" 
            onContextMenu={handleSceneContextMenu}
            onPointerDown={(event) => {
              // Nur aktive Pointer-Captures abbrechen; frisch aus dem Menu gestartete Drags
              // (pointerId === null) sollen weiterlaufen und positionierbar bleiben.
              if (modelDragStateRef.current.isDragging && modelDragStateRef.current.pointerId != null) {
                modelDragStateRef.current.isDragging = false;
                modelDragStateRef.current.pointerId = null;
                setSourceMenuId(null);
                setActiveModelId(null);
                setSnapHighlight((prev) => (prev.visible ? { ...prev, visible: false } : prev));
                setPartPlacementUi({ active: false, ready: false, snapped: false });
                event.stopPropagation();
                return;
              }
            }}
          >
            <Canvas ref={canvasRef} onPointerUp={(event) => { handlePointerUp(event); requestAnimationFrame(() => { if (modelDragStateRef.current.isDragging) releaseSceneModelDrag(event); }); }} shadows gl={{ preserveDrawingBuffer: true, alpha: true, antialias: true }} onPointerMissed={(event) => { setPreviewVoxel(null); setTempVoxels([]); setIsDrawing(false); setStartPos(null); setExtrudeNormal(null); setStartPixels(null); if (modelDragStateRef.current.isDragging) releaseSceneModelDrag(event); }} onPointerMove={handleCanvasPointerMove} onPointerDown={handlePointerDown}             onCreated={({ scene, camera, gl }) => {
              scene.background = new THREE.Color('#f5f5f7');
              activeCameraRef.current = camera;
              domCanvasRef.current = gl.domElement;
              sceneRef.current = scene;
              glRef.current = gl;
              gl.domElement.style.touchAction = 'none';
            }}>
                <ActiveCameraSync targetRef={activeCameraRef} />
                <PerspectiveCamera makeDefault={isPerspective} position={[1, 1, 1.5]} fov={cameraFov} />
                <OrthographicCamera makeDefault={!isPerspective} position={[0, 4, 0]} zoom={1} near={0.1} far={200} />
                <CameraController resetTrigger={resetCam} contentRef={contentRef} fitTargetRef={cameraFitRef} isPerspective={isPerspective} cameraView={cameraView} />
                <ambientLight intensity={0.5} /> 
                <directionalLight position={[10, 15, 10]} intensity={1} castShadow />
                <Environment
                  preset={hdri}
                  background={showHdriBackground && !renderGalleryCapturePass?.transparentBg}
                  blur={envBlur}
                  environmentIntensity={envIntensity}
                  backgroundIntensity={showHdriBackground ? envIntensity : 1}
                />
                {snapHighlight.visible && (
                  <mesh
                    position={snapHighlight.position}
                    quaternion={snapHighlight.quaternion}
                    raycast={() => null}
                  >
                    <planeGeometry args={[snapHighlight.size, snapHighlight.size]} />
                    <meshBasicMaterial color="#22d3ee" transparent opacity={0.28} side={THREE.DoubleSide} depthWrite={false} />
                  </mesh>
                )}
                <Suspense fallback={null}>
                  <group ref={contentRef} scale={globalScale} visible={!isCapturing}>
                    {(isMirrorXActive || isMirrorZActive) && (
                      <group>
                        {isMirrorXActive && (
                          <mesh
                            position={[0, mirrorHelperLayout.yMid, mirrorHelperLayout.zMid]}
                            rotation={[0, Math.PI / 2, 0]}
                            renderOrder={-2}
                            raycast={() => null}
                          >
                            <planeGeometry args={[mirrorHelperLayout.spanZ, mirrorHelperLayout.spanY]} />
                            <meshBasicMaterial color="#38bdf8" transparent opacity={0.07} side={THREE.DoubleSide} depthWrite={false} />
                          </mesh>
                        )}
                        {isMirrorZActive && (
                          <mesh position={[mirrorHelperLayout.xMid, mirrorHelperLayout.yMid, 0]} renderOrder={-2} raycast={() => null}>
                            <planeGeometry args={[mirrorHelperLayout.spanX, mirrorHelperLayout.spanY]} />
                            <meshBasicMaterial color="#a855f7" transparent opacity={0.07} side={THREE.DoubleSide} depthWrite={false} />
                          </mesh>
                        )}
                      </group>
                    )}
                    <group ref={cameraFitRef}>
                    {/* Diese Gruppe fasst alle gebauten Voxel für den Export zusammen */}
                    <group ref={exportGroupRef}>
                      {voxels.map((voxel) => (
                        <group
                          key={voxel.id}
                          position={voxel.position}
                          userData={{ isVoxel: true, voxelId: voxel.id }}
                          onPointerMove={handlePointerMove}
                          onPointerDown={handlePointerDown}
                          onPointerUp={handlePointerUp}
                          onPointerOut={handlePointerOut}
                        >
                          <FABETS_VOXEL
                            id={voxel.id}
                            position={[0, 0, 0]}
                            quaternion={voxel.quaternion}
                            scale={voxel.scale || 1}
                            color={voxel.color}
                            paintedFaces={paintedFaces}
                            onVoxelClick={handleVoxelClick}
                            onVoxelRightClick={handleRightClick}
                            userData={{ isVoxel: true, voxelId: voxel.id }}
                            formDefs={FORM_DEFS}
                            materialDefs={MATERIAL_DEFS}
                            voxelList={voxels}
                            selectedVoxels={selectedVoxels}
                            isBuildSocketMode={false}
                            isStaticsActive={isStaticsActive}
                            stressColor={voxelStressColors[voxel.id]}
                            showDyneemaCables={showDyneemaCables}
                            getClientPoint={getClientPoint}
                            touchHoldDeleteDisabled={
                              (activeTab === TABS.PROPS && activeTool === TOOLS.BUILD) ||
                              (isPaintMode && activeColor !== null)
                            }
                          />
                        </group>
                      ))}
                      {pipeRuns.map((run) => (
                        <PipeRunMesh
                          key={run.id}
                          pipeId={run.id}
                          a={run.a}
                          b={run.b}
                          radius={run.radius != null ? run.radius : PIPE_ONE_INCH_RADIUS_M}
                          color={run.color}
                          onPipeRightClick={(ev, pid) => handleRightClick(ev, pid, 'pipe')}
                          onPipePaintClick={handlePipeRunPaintPointer}
                          getClientPoint={getClientPoint}
                          pipeTouchHoldDisabled={isPaintMode && activeColor !== null}
                        />
                      ))}
                    </group>
                    {activeTool === TOOLS.PIPE_RUN && (['a', 'b']).map((key) => {
                      const idStr = pipeRunPropPick[key];
                      if (!idStr) return null;
                      const c = resolveLibraryPartSceneModelCenter(idStr, sceneModels);
                      if (!c) return null;
                      return (
                        <mesh key={`pipe-library-pick-${key}`} position={c} raycast={() => null}>
                          <sphereGeometry args={[0.014, 20, 20]} />
                          <meshStandardMaterial color="#fb923c" emissive="#ea580c" emissiveIntensity={0.85} />
                        </mesh>
                      );
                    })}
                    {tempVoxels.length > 0 && activeTab === TABS.PROPS && activeTool === TOOLS.BUILD && (
                      <>
                        {tempVoxels.map((pos, index) => {
                          const isLokomotive = index === tempVoxels.length - 1;
                          const wagonColor = MATERIAL_DEFS[selectedMaterial]?.color || '#888888';
                          const mirrorGhostMeshes = [];
                          if (isMirrorXActive || isMirrorZActive) {
                            for (const [mx, mz] of mirrorPaintTransformPairs(isMirrorXActive, isMirrorZActive)) {
                              const p = mirrorWorldPositionXZ(pos, mx, mz);
                              if (posKey4(p) === posKey4(pos)) continue;
                              mirrorGhostMeshes.push(
                                <mesh key={`preview-mir-${index}-${mx}-${mz}`} position={p}>
                                  <boxGeometry args={[0.075, 0.075, 0.075]} />
                                  {isLokomotive ? (
                                    <meshStandardMaterial
                                      color="#eab308"
                                      transparent={true}
                                      opacity={0.45}
                                      emissive="#eab308"
                                      emissiveIntensity={0.2}
                                      depthWrite={false}
                                    />
                                  ) : (
                                    <meshStandardMaterial
                                      color={wagonColor}
                                      transparent={true}
                                      opacity={0.35}
                                      depthWrite={false}
                                    />
                                  )}
                                </mesh>
                              );
                            }
                          }
                          return (
                            <React.Fragment key={`preview-line-${index}`}>
                              <mesh position={pos}>
                                <boxGeometry args={[0.075, 0.075, 0.075]} />
                                {isLokomotive ? (
                                  <meshStandardMaterial
                                    color="#eab308"
                                    transparent={true}
                                    opacity={0.8}
                                    emissive="#eab308"
                                    emissiveIntensity={0.4}
                                    depthWrite={false}
                                  />
                                ) : (
                                  <meshStandardMaterial
                                    color={wagonColor}
                                    transparent={true}
                                    opacity={0.6}
                                    depthWrite={false}
                                  />
                                )}
                              </mesh>
                              {mirrorGhostMeshes}
                            </React.Fragment>
                          );
                        })}
                      </>
                    )}
                    {!tempVoxels.length && previewVoxel && activeTab === TABS.PROPS && activeTool === TOOLS.BUILD && (
                      <>
                        <mesh position={previewVoxel}>
                          <boxGeometry args={[0.0751, 0.0751, 0.0751]} />
                          <meshBasicMaterial color="yellow" transparent opacity={0.4} />
                        </mesh>
                        {(isMirrorXActive || isMirrorZActive) &&
                          mirrorPaintTransformPairs(isMirrorXActive, isMirrorZActive).map(([mx, mz]) => {
                            const p = mirrorWorldPositionXZ(previewVoxel, mx, mz);
                            if (posKey4(p) === posKey4(previewVoxel)) return null;
                            return (
                              <mesh key={`preview-voxel-mir-${mx}-${mz}`} position={p}>
                                <boxGeometry args={[0.0751, 0.0751, 0.0751]} />
                                <meshBasicMaterial color="yellow" transparent opacity={0.22} depthWrite={false} />
                              </mesh>
                            );
                          })}
                      </>
                    )}
                    {sceneProps.map((p) => {
                      if (p.type === TOOLS.PLACE_MANNNIKIN) {
                        return (
                          <TouchHoldMesh
                            key={p.id}
                            getClientPoint={getClientPoint}
                            onContextMenu={(e) => handleRightClick(e, p.id, 'prop')}
                            holdDisabled={isPaintMode && activeColor !== null}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (isPaintMode && activeColor !== null) applySwatchColorToSceneProps(p.id);
                              else if (isPropsMode) setSelectedScenePropId(p.id);
                            }}
                          >
                            <Mannikin position={p.position} />
                          </TouchHoldMesh>
                        );
                      }
                      if (p.type === TOOLS.PLACE_TRIPOD) {
                        return (
                          <TouchHoldMesh
                            key={p.id}
                            getClientPoint={getClientPoint}
                            onContextMenu={(e) => handleRightClick(e, p.id, 'prop')}
                            holdDisabled={isPaintMode && activeColor !== null}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (isPaintMode && activeColor !== null) applySwatchColorToSceneProps(p.id);
                              else if (isPropsMode) setSelectedScenePropId(p.id);
                            }}
                          >
                            <StudioLight position={[p.position[0], p.position[1] + 1.5, p.position[2]]} intensity={tripodLightIntensity} angle={spotAngle} />
                          </TouchHoldMesh>
                        );
                      }
                      if (p.type === TOOLS.PLACE_PALLET) {
                        return (
                          <TouchHoldMesh
                            key={p.id}
                            getClientPoint={getClientPoint}
                            onContextMenu={(e) => handleRightClick(e, p.id, 'prop')}
                            holdDisabled={isPaintMode && activeColor !== null}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (isPaintMode && activeColor !== null) applySwatchColorToSceneProps(p.id);
                              else if (isPropsMode) setSelectedScenePropId(p.id);
                            }}
                          >
                            <PackagedPallet position={p.position} volumeLiters={stats.volume} />
                          </TouchHoldMesh>
                        );
                      }
                      if (p.type === 'imported') return <ImportedModel key={p.id} prop={p} getClientPoint={getClientPoint} touchHoldDisabled={isPaintMode && activeColor !== null} onRightClick={(e) => handleRightClick(e, p.id, 'prop')} onClick={(event) => {
                        event.stopPropagation();
                        if (!event?.object?.isMesh) return;
                        if (isPaintMode && activeColor !== null) {
                          applySwatchColorToSceneProps(p.id);
                          return;
                        }
                        if (isPropsMode) { setSelectedScenePropId(p.id); }
                      }} />;
                      if (p.type === 'library_part') return <LibraryPart key={p.id} part={p} getClientPoint={getClientPoint} touchHoldDisabled={isPaintMode && activeColor !== null} onRightClick={(e) => handleRightClick(e, p.id, 'prop')} onSelect={(event) => {
                        event.stopPropagation();
                        if (isPaintMode && activeColor !== null) {
                          applySwatchColorToSceneProps(p.id);
                          return;
                        }
                        if (isPropsMode) { setSelectedScenePropId(p.id); }
                      }} withTransformControl={isPropsMode && selectedScenePropId === p.id && activeTool !== TOOLS.PIPE_RUN} />;
                      return null;
                    })}
                    {sceneModels.map((model) => (
                      <Suspense key={model.id} fallback={null}>
                        {model.type === 'TEST_WEIGHT' ? (
                          <TouchHoldGroup
                            userData={{ modelId: model.id }}
                            position={model.position}
                            rotation={model.rotation || [0, 0, 0]}
                            quaternion={model.quaternion || [0, 0, 0, 1]}
                            getClientPoint={getClientPoint}
                            onContextMenu={(e) => handleRightClick(e, model.id, 'model')}
                            holdDisabled={isPaintMode && activeColor !== null}
                            onPointerDown={(e) => handleSceneModelPointerDown(model.id, e)}
                            onPointerMove={(e) => handleSceneModelPointerMove(model.id, e)}
                            onPointerUp={(e) => handleSceneModelPointerUp(model.id, e)}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (isPaintMode && activeColor !== null) {
                                applySwatchColorToSceneModels(model.id);
                                return;
                              }
                              setSelectedWeightId(model.id);
                              if (isPropsMode) {
                                selectedSceneModelIdRef.current = model.id;
                                setSelectedSceneModelId(model.id);
                              }
                            }}
                          >
                            {(() => {
                              // Physikalisch korrekte Skalierung (Volumen ~ Gewicht^3); mit Mindestgröße für Sichtbarkeit.
                              const modelWeight = model.weightValue || 100;
                              const scaleFactor = Math.max(0.3, Math.cbrt(modelWeight / 100));
                              return (
                                <group scale={[scaleFactor, scaleFactor, scaleFactor]}>
                                  <mesh position={[0, 0.03, 0]} rotation={[0, Math.PI / 4, 0]}>
                                    <cylinderGeometry args={[0.02, 0.04, 0.06, 4]} />
                                    <meshStandardMaterial color="#1e293b" roughness={0.8} metalness={0.2} />
                                  </mesh>
                                  <mesh position={[0, 0.06, 0]}>
                                    <torusGeometry args={[0.015, 0.005, 16, 32]} />
                                    <meshStandardMaterial color="#ef4444" roughness={0.3} metalness={0.8} />
                                  </mesh>
                                </group>
                              );
                            })()}
                            {isStaticsActive && (
                              <Billboard
                                position={[0, 0.08 * Math.max(0.3, Math.cbrt((model.weightValue || 100) / 100)) + 0.02, 0]}
                                follow
                              >
                                <group raycast={() => null}>
                                  <Text
                                    fontSize={0.04}
                                    color="#ffffff"
                                    anchorX="center"
                                    anchorY="bottom"
                                    outlineWidth={0.02}
                                    outlineColor="#b91c1c"
                                  >
                                    {`${model.weightValue || 100} kg`}
                                  </Text>
                                </group>
                              </Billboard>
                            )}
                          </TouchHoldGroup>
                        ) : (
                          <>
                            <SceneModelInstance
                              model={model}
                              getClientPoint={getClientPoint}
                              touchHoldDisabled={isPaintMode && activeColor !== null}
                              surfaceMatDef={model.librarySurfaceMaterial ? MATERIAL_DEFS[model.librarySurfaceMaterial] : null}
                              canApplySurfaceMaterial={activeTab === TABS.MATERIALS && isStructureMode && !!selectedMaterial}
                              onApplySurfaceMaterial={() => applySurfaceMaterialToSceneModels(model.id)}
                              onSelect={() => {
                                if (activeTool === TOOLS.PIPE_RUN && activeTab === TABS.PROPS) {
                                  handlePipeRunLibraryPartPick(model.id);
                                  return;
                                }
                                if (isPropsMode) {
                                  selectedSceneModelIdRef.current = model.id;
                                  setSelectedSceneModelId(model.id);
                                }
                              }}
                              onPaint={() => { if (isPaintMode && activeColor !== null) applySwatchColorToSceneModels(model.id); }}
                              activeColor={isPaintMode ? activeColor : null}
                              onContextMenu={(e) => handleRightClick(e, model.id, 'model')}
                              onPointerDown={(e) => handleSceneModelPointerDown(model.id, e)}
                              onPointerMove={(e) => handleSceneModelPointerMove(model.id, e)}
                              onPointerUp={(e) => handleSceneModelPointerUp(model.id, e)}
                            />
                            {model.infoText && selectedSceneModelId === model.id && (
                              <Billboard
                                follow
                                position={[
                                  Number(model.position?.[0] || 0),
                                  Number((model.position?.[1] || 0) + 0.18),
                                  Number(model.position?.[2] || 0),
                                ]}
                              >
                                <group raycast={() => null}>
                                  <Text
                                    fontSize={0.055}
                                    color="#1e293b"
                                    anchorX="center"
                                    anchorY="bottom"
                                    maxWidth={2.6}
                                    textAlign="left"
                                    outlineWidth={0.012}
                                    outlineColor="#f8fafc"
                                    whiteSpace="pre-wrap"
                                  >
                                    {model.infoText}
                                  </Text>
                                </group>
                              </Billboard>
                            )}
                          </>
                        )}
                      </Suspense>
                    ))}
                    </group>
                    {metaVolumeDemoEnabled && (
                      <group position={[VOXEL_SIZE * 10, 0, 0]} raycast={() => null}>
                        <group>
                          <MetaVoxelCloud voxels={metaBaseVoxels} color="#64748b" />
                        </group>

                        <group position={[0, VOXEL_SIZE * 2, -VOXEL_SIZE * 2]}>
                          <group rotation={[-THREE.MathUtils.degToRad(metaBackrestAngle), 0, 0]}>
                            <group position={[0, 0, VOXEL_SIZE * 2]}>
                              <MetaVoxelCloud voxels={metaBackrestVoxels} color="#0ea5e9" />

                              <group position={[0, VOXEL_SIZE * 4, VOXEL_SIZE * 0.2]}>
                                <group rotation={[-THREE.MathUtils.degToRad(metaHeadrestAngle), 0, 0]}>
                                  <group position={[0, 0, VOXEL_SIZE * 0.8]}>
                                    <MetaVoxelCloud voxels={metaHeadrestVoxels} color="#22c55e" />
                                  </group>
                                </group>
                              </group>
                            </group>
                          </group>
                        </group>
                      </group>
                    )}
                  </group>
                </Suspense>
                
                {showFloor && !isCapturing && !renderGalleryCapturePass?.hideFloor && (
                  <mesh userData={{ isGround: true }} rotation={[-Math.PI / 2, 0, 0]} position={[0, -VOXEL_SIZE / 2 + floorOffset, 0]} receiveShadow onClick={handleGroundClick} onDoubleClick={handleGroundDoubleClick} onPointerMove={handlePointerMove} onPointerDown={handlePointerDown} onPointerUp={handlePointerUp} onPointerOut={handlePointerOut}>
                    <planeGeometry args={[100, 100]} />
                    <meshStandardMaterial color="#f8f9fb" roughness={0.95} metalness={0.03} />
                  </mesh>
                )}
                {showGrid && !renderGalleryCapturePass?.hideGrid && (
                  <group position={[0, -VOXEL_SIZE / 2 + floorOffset + 0.0004, 0]}>
                    <Grid infiniteGrid fadeDistance={45} fadeStrength={1.5} cellSize={0.075} cellColor="#d1d5db" sectionSize={0.75} sectionColor="#94a3b8" />
                    <group>
                      <Line
                        raycast={() => null}
                        points={[[-GROUND_AXIS_HALF_EXTENT, 0, 0], [GROUND_AXIS_HALF_EXTENT, 0, 0]]}
                        color="#dc2626"
                        lineWidth={1.5}
                        transparent
                        opacity={0.42}
                        depthWrite={false}
                        toneMapped={false}
                      />
                      <Line
                        raycast={() => null}
                        points={[[0, 0, -GROUND_AXIS_HALF_EXTENT], [0, 0, GROUND_AXIS_HALF_EXTENT]]}
                        color="#2563eb"
                        lineWidth={1.5}
                        transparent
                        opacity={0.42}
                        depthWrite={false}
                        toneMapped={false}
                      />
                    </group>
                  </group>
                )}
                {!suppressNavCubeForSceneCapture && (
                  <Suspense fallback={null}>
                    <NavCubeGizmoHost
                      cameraView={cameraView}
                      orbitControlsRef={orbitControlsRef}
                      setCameraPreset={setCameraPreset}
                      onBeginOrbitDrag={onNavCubeBeginOrbitDrag}
                      dragThresholdPx={VIEW_CUBE_DRAG_THRESHOLD_PX}
                    />
                  </Suspense>
                )}
                <ViewCubeOrbitSync resetEpoch={resetCam} cameraView={cameraView} setYaw={setViewCubeYaw} setPitch={setViewCubePitch} />
                <OrbitControls
                  key={isPerspective ? 'orbit-persp' : 'orbit-ortho'}
                  ref={orbitControlsRef}
                  makeDefault
                  enableDamping
                  dampingFactor={0.08}
                  enableRotate={!suppressTouchOrbitWhileBuilding}
                  enablePan={isPerspective}
                  mouseButtons={{
                    LEFT: null,
                    MIDDLE: isPerspective ? THREE.MOUSE.PAN : THREE.MOUSE.DOLLY,
                    RIGHT: THREE.MOUSE.ROTATE,
                  }}
                />
            </Canvas>
            {partPlacementUi.active && (
              <div
                className="pointer-events-none absolute z-40 px-2 py-1 rounded bg-[#0f172a]/85 text-white text-[10px] font-bold tracking-wide"
                style={{
                  left: cursorHintPos.x + 16,
                  top: cursorHintPos.y + 16
                }}
              >
                {partPlacementUi.ready ? (partPlacementUi.snapped ? 'PROP: KLICKEN ZUM SETZEN' : 'PROP: FLÄCHE ANVISIEREN...') : 'PROP WIRD GELADEN...'}
              </div>
            )}
            {isPropsMode && !partPlacementUi.active && selectedSceneModelId && (
              <div className="pointer-events-none absolute z-40 bottom-4 left-1/2 -translate-x-1/2 max-w-md rounded-lg border border-sky-500/40 bg-[#0f172a]/88 px-3 py-2 text-center text-[10px] font-semibold text-sky-100 shadow-lg">
                Prop ausgewählt (Cursortasten drehen). <span className="text-white">Doppelklick auf die Bodenfläche</span> bestätigt
                {sourceMenuId ? ' — der cyan Rahmen im Props-Menü wird ausgeblendet.' : '.'}
              </div>
            )}
          </div>
        </main>

        <aside
          className={`bg-[var(--fabets-panel)] flex flex-col shadow-sm z-[100] ${
            isIphoneStudioUi
              ? iphoneSheet === 'stats'
                ? 'fixed inset-0 w-full max-w-none border-0 flex pt-[env(safe-area-inset-top,0px)] pb-0'
                : 'hidden'
              : 'relative w-80 border-l border-[var(--fabets-border)] z-30'
          }`}
        >
          {isIphoneStudioUi && iphoneSheet === 'stats' && (
            <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-3 py-2.5 bg-white">
              <span className="text-sm font-bold text-slate-800 tracking-tight">Kosten &amp; Daten</span>
              <button
                type="button"
                className="rounded-full p-2 bg-slate-100 text-slate-600 active:bg-slate-200"
                aria-label="Schließen"
                onClick={() => setIphoneSheet(null)}
              >
                <X size={18} />
              </button>
            </div>
          )}
          <div
            className={`${studioUi.panelBody} flex flex-col h-full gap-4 ${isIphoneStudioUi ? 'flex-1 min-h-0 overflow-y-auto pb-[max(1rem,env(safe-area-inset-bottom,0px))]' : ''}`}
          >
            <div className={studioUi.statCard}>
              <div className={`${studioUi.helperText} font-semibold text-slate-500 mb-1`}>Total Cost (Est.)</div>
              <div className="text-[28px] leading-tight font-bold text-[var(--fabets-on-surface)] tracking-tight">CHF {stats.cost.toLocaleString()}</div>
            </div>

            <div className={`${studioUi.statCard} relative overflow-hidden`}>
              <h3 className={`${studioUi.sectionLabel} mb-3 tracking-wide`}>Flat-Pack Logistics</h3>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <div className="flex items-baseline gap-1 flex-wrap">
                    <span className="text-2xl font-bold text-[var(--fabets-on-surface)] tracking-tight">{stats.weight.toFixed(1)}</span>
                    <span className="text-xs font-semibold text-sky-600">kg</span>
                  </div>
                  <div className={`${studioUi.helperText} text-slate-500 mt-1`}>Total Weight</div>
                </div>
                <div>
                  <div className="flex items-baseline gap-1 flex-wrap">
                    <span className="text-2xl font-bold text-[var(--fabets-on-surface)] tracking-tight">{stats.volume.toFixed(1)}</span>
                    <span className="text-xs font-semibold text-sky-600">L</span>
                  </div>
                  <div className={`${studioUi.helperText} text-slate-500 mt-1`}>Pack Volume</div>
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-hidden flex flex-col">
              <h3 className={`${studioUi.sectionLabel} mb-3 tracking-wide`}>System Inventory (BOM)</h3>
              <div className={studioUi.insetList}>
                <div className={`${studioUi.helperText} font-semibold text-slate-500 mb-1`}>Gesamtabmessungen</div>
                {buildPreviewAffectsEnvelope ? (
                  <div className="text-[10px] text-amber-800/90 mb-0.5">inkl. aktiver Bau-Vorschau</div>
                ) : null}
                <div className="text-sm text-slate-700">
                  B {liveEnvelopeDimensions.width.toFixed(3)} m | H {liveEnvelopeDimensions.height.toFixed(3)} m | T{' '}
                  {liveEnvelopeDimensions.depth.toFixed(3)} m
                </div>
                {buildBeamPreview ? (
                  <div className="mt-1.5 text-[11px] text-amber-950/90 leading-snug">
                    <span className="font-semibold text-amber-900">Träger (Zug)</span>:{' '}
                    <span className="font-mono tabular-nums">{buildBeamPreview.spanMm} mm</span> Außenlänge
                    <span className="text-slate-500">
                      {' '}
                      · {buildBeamPreview.cells} Zelle{buildBeamPreview.cells !== 1 ? 'n' : ''}
                    </span>
                  </div>
                ) : null}
              </div>
              <div className="flex-1 overflow-y-auto space-y-2 pr-2">
                <div className={`flex items-center justify-between p-4 ${studioUi.card}`}>
                  <div className={`${studioUi.helperText} font-semibold text-[var(--fabets-on-surface)]`}>Main Frame (75mm)</div>
                  <span className="text-xs text-sky-600 font-semibold">x{stats.elements}</span>
                </div>
              </div>
            </div>
          </div>
        </aside>

        {isIphoneStudioUi && (
          <div
            className="flex shrink-0 items-stretch gap-1 border-t border-slate-200 bg-white px-1 pt-1 pb-[max(6px,env(safe-area-inset-bottom,0px))] z-[95] shadow-[0_-4px_14px_rgba(0,0,0,0.06)]"
            role="toolbar"
            aria-label="iPhone Werkzeuge"
          >
            <button
              type="button"
              onClick={() => setIphoneSheet((s) => (s === 'nav' ? null : 'nav'))}
              className={`flex-1 flex flex-col items-center justify-center gap-0.5 rounded-xl py-2 text-[9px] font-bold uppercase tracking-tight transition-colors ${
                iphoneSheet === 'nav' ? 'bg-blue-50 text-blue-600' : 'text-slate-600 active:bg-slate-100'
              }`}
            >
              <Folder size={20} strokeWidth={2} />
              Menü
            </button>
            <button
              type="button"
              onClick={() => setIphoneSheet((s) => (s === 'stats' ? null : 'stats'))}
              className={`flex-1 flex flex-col items-center justify-center gap-0.5 rounded-xl py-2 text-[9px] font-bold uppercase tracking-tight transition-colors ${
                iphoneSheet === 'stats' ? 'bg-blue-50 text-blue-600' : 'text-slate-600 active:bg-slate-100'
              }`}
            >
              <Package size={20} strokeWidth={2} />
              Daten
            </button>
          </div>
        )}

      </div>
      {isAdminUploadsEnabled && fabetsMenuEditTarget && (
        <FabetsMenuEntityEditor
          target={fabetsMenuEditTarget}
          onClose={() => setFabetsMenuEditTarget(null)}
          wpApiBaseUrl={wpApiBaseUrl}
          wpApiKey={fabetsEffectiveApiKey}
          onRefreshParts={refetchPartLibrary}
          setCatalog={setCatalog}
          setTextureCatalog={setTextureCatalog}
          setCustomLibraryParts={setCustomLibraryParts}
          setSubgroupCategories={setSubgroupCategories}
          setSubgroupModules={setSubgroupModules}
          setDemoProjects={setDemoProjects}
          setVoxelBuildMenu={setVoxelBuildMenu}
          handleDeleteSubgroupModule={handleDeleteSubgroupModule}
          handleDeleteSubgroupCategory={handleDeleteSubgroupCategory}
          wpProjectsEndpoint={wpProjectsEndpoint}
          fetchDemoProjectsFromWp={fetchDemoProjectsFromWp}
          persistSubgroupStoresToIdb={persistSubgroupStoresToIdbFromRefs}
          persistLocalizedMenuLabels={persistLocalizedMenuLabels}
        />
      )}
      {enableFabetsAdminSweeper && (
        <FabetsAdminSweeper
          wpApiBaseUrl={wpApiBaseUrl}
          wpProjectsEndpoint={wpProjectsEndpoint}
          configuredApiKey={fabetsEffectiveApiKey}
          demoProjects={demoProjects}
          onRefreshDemos={fetchDemoProjectsFromWp}
          onRefreshParts={refetchPartLibrary}
          onClearBaugruppen={clearLocalBaugruppenForAdmin}
          onClearCustomParts={clearLocalCustomPartsForAdmin}
        />
      )}
    </div>
  );
}