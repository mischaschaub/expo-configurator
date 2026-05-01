import React, { useState, useMemo, Suspense, useEffect, useRef, useCallback } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { OrbitControls, ContactShadows, Html, useGLTF, useTexture, useVideoTexture, PerspectiveCamera, OrthographicCamera, Environment, Grid, TransformControls } from '@react-three/drei';
import * as THREE from 'three';
import { USDZExporter } from 'three/examples/jsm/exporters/USDZExporter';
import { Folder, Palette, ScanSearch, Armchair, Package, UserRound, Lamp, Box, CircleDot, Anchor, WandSparkles, Scissors, FileDown, RotateCcw, RotateCw } from 'lucide-react';
import { jsPDF } from "jspdf";

import Mannikin from '../components/props/Mannikin';
import StudioLight from '../components/props/StudioLight';
import PackagedPallet from '../components/props/PackagedPallet';
import PartLibrary from '../components/PartLibrary';
import LibraryPart from '../components/LibraryPart';

const CAD_SCALE = 1; 
const VOXEL_SIZE = 0.075;     
const GRID = 0.075;
const snapToGrid = (val) => Math.round(val / GRID) * GRID;
const MODULE_PRICES_BY_SCALE = { 1: 5, 2: 10, 4: 20 };
const CHROME_COLOR = '#cccccc';
const PAINT_CLEAR = '__paint_clear__';
const PAINT_COLORS = ['#808080', '#ffffff', CHROME_COLOR, '#111827', '#2563eb', '#22c55e', '#ef4444'];
const PAINT_SWATCHES = [...PAINT_COLORS.map((color) => ({ id: color, color, type: 'color' })), { id: PAINT_CLEAR, type: 'clear', label: 'Entfärben' }];
const PANEL_SIZE = 0.073;     
const PANEL_THICKNESS = 0.0025; 

const TABS = { PROJECTS: 'projects', MATERIALS: 'materials', PROPS: 'props' };
const APP_MODES = { STRUCTURE: 'structure', PROPS: 'props', PAINT: 'paint' };
const TOOLS = { 
  BUILD: 'build', CORE: 'core', MOVE: 'move', SHAPE_PANEL: 'shape_panel', SHAPE_PILLOW: 'shape_pillow',
  PAINT_LED: 'led', PAINT_ACOUSTIC: 'acoustic', PAINT_WOOD: 'wood', PAINT_MESH: 'mesh', PAINT_CERAMIC: 'ceramic',
  PLACE_MANNNIKIN: 'mannikin', PLACE_TRIPOD: 'tripod', PLACE_PALLET: 'pallet', PLACE_WEIGHT: 'PLACE_WEIGHT', PLACE_PART: 'place_part'
};

const DEFAULT_CATALOG = {
  structure: [],
  panelForms: [
    { id: 'panel_flat', name: 'Flat Panel', category: 'panelForm', shape: 'flat', glb: '/onevoxel.glb', price: 0, description: 'Standardfläche ohne Polster', tags: ['panel', 'shape'] },
    { id: 'panel_pillow', name: 'Pillow Soft', category: 'panelForm', shape: 'pillow', glb: '/kissen.glb', price: 8, description: 'Weiches Kissen-Panel', tags: ['panel', 'shape', 'soft'] }
  ],
  materials: [
    { id: 'oak_veneer', name: 'Oak Veneer', type: 'standard', category: 'Holz & Natur', color: '#8b5a2b', texture: 'wood.jpg', roughness: 0.8, metalness: 0.0, thumb: 'wood.jpg', price: 18.0, unit: 'm2', tags: ['wood', 'natural'] },
    { id: 'mesh_metal', name: 'Metal Mesh', type: 'standard', category: 'Metall & Industrial', color: '#666666', texture: 'mesh.jpg', roughness: 0.4, metalness: 0.8, transparent: true, opacity: 0.6, thumb: 'mesh.jpg', price: 12.0, unit: 'm2', tags: ['mesh', 'industrial'] },
    { id: 'ceramic_matte', name: 'Ceramic Matte', type: 'standard', category: 'Mineralisch', color: '#f5fff3', texture: 'ceramic.jpg', roughness: 0.1, metalness: 0.1, thumb: 'ceramic.jpg', price: 14.0, unit: 'm2', tags: ['ceramic', 'matte'] },
    { id: 'acoustic_felt', name: 'Acoustic Felt', type: 'standard', category: 'Stoff & Akustik', color: '#131313', texture: 'acoustic.jpg', roughness: 0.9, thumb: 'acoustic.jpg', price: 16.0, unit: 'm2', tags: ['acoustic', 'soft'] },
    { id: 'smart_led', name: 'Smart LED', type: 'standard', category: 'Licht & Effekt', color: '#00eeff', emissive: '#00eeff', emissiveIntensity: 1, thumb: 'led.jpg', price: 22.0, unit: 'm2', tags: ['led', 'light'] },
    { id: 'screen_1', name: 'Test Screen', type: 'video', category: 'Video Textures', src: '/screen.mp4', thumb: 'led.jpg', price: 150.0, unit: 'Stk', tags: ['video', 'screen'] }
  ],
  props: [
    { id: 'panel_flat_prop', name: 'Flat Panel', category: 'prop', type: 'panel', glb: '/onevoxel.glb', price: 0, dimensions: { x: 0.075, y: 0.075, z: 0.0025 }, tags: ['panel', 'flat'] },
    { id: 'mannikin', name: 'Mannikin', category: 'prop', type: 'furniture', glb: '/models/mannikin.glb', price: 25.0, dimensions: { x: 0.2, y: 1.8, z: 0.2 }, tags: ['figure', 'prop'] }
  ]
};

const DEFAULT_TEXTURE_CATALOG = {
  categories: [
    { id: 'holz', name: 'Holz', items: [{ id: 'wood.jpg', name: 'wood.jpg', path: 'wood.jpg' }] },
    { id: 'metal', name: 'Metall', items: [{ id: 'mesh.jpg', name: 'mesh.jpg', path: 'mesh.jpg' }] },
    { id: 'keramik', name: 'Keramik', items: [{ id: 'ceramic.jpg', name: 'ceramic.jpg', path: 'ceramic.jpg' }] },
    { id: 'akustik', name: 'Akustik', items: [{ id: 'acoustic.jpg', name: 'acoustic.jpg', path: 'acoustic.jpg' }] }
  ]
};

const UserModelPreviewContent = ({ modelUrl, isCapturing = false, transformMode = 'translate' }) => {
  const gltf = useGLTF(modelUrl);
  const { scene } = gltf;
  const controlsRef = useRef();
  const modelRef = useRef();

  useEffect(() => {
    if (!modelRef.current || !scene) return;
    try {
      const box = new THREE.Box3();
      try { box.setFromObject(modelRef.current); } catch (err) { return; }
      if (box.isEmpty()) return;
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z);
      if (maxDim === 0) return;
      const fov = 50;
      const cameraZ = maxDim / (2 * Math.tan((fov * Math.PI) / 360));
      if (controlsRef.current && controlsRef.current.object && controlsRef.current.target) {
        controlsRef.current.object.position.z = cameraZ;
        const centerVec = box.getCenter(new THREE.Vector3());
        if (centerVec && typeof centerVec.copy === 'function') {
          controlsRef.current.target.copy(centerVec);
          controlsRef.current.update();
        }
      }
    } catch (err) {}
  }, [scene]);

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
      <TransformControls ref={controlsRef} mode={transformMode} translationSnap={0.075} rotationSnap={Math.PI / 2} showX={!isCapturing} showY={!isCapturing} showZ={!isCapturing} enabled={!isCapturing}>
        <primitive ref={modelRef} object={scene} position={[0, 0, 0]} scale={[1, 1, 1]} />
      </TransformControls>
      <OrbitControls enabled={false} />
      <ambientLight intensity={0.8} />
      <directionalLight position={[10, 10, 10]} intensity={1} castShadow />
      <ContactShadows position={[0, -2, 0]} opacity={0.5} scale={10} blur={1.5} />
    </>
  );
};

const UserModelPreview = ({ modelUrl, isCapturing = false, transformMode = 'translate' }) => {
  if (!modelUrl) return null;
  return <UserModelPreviewContent modelUrl={modelUrl} isCapturing={isCapturing} transformMode={transformMode} />;
};

const sanitizeGlbScene = (root) => {
  if (!root || typeof root.traverse !== 'function') return root;
  try {
    root.traverse((child) => {
      if (!child) return;
      const childName = typeof child.name === 'string' ? child.name.toLowerCase() : '';
      if (typeof child.raycast !== 'function' || (!child.isMesh && !child.isGroup)) child.visible = false;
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

const SceneModelInstance = ({ model, onPointerDown, onPointerMove, onPointerUp, onContextMenu, onSelect, onPaint, activeColor, onBuildVoxel }) => {
  const { scene } = useGLTF(model.url);
  const clonedScene = useMemo(() => sanitizeGlbScene(scene.clone(true)), [scene]);
  useEffect(() => { applyModelColor(clonedScene, model.color); }, [clonedScene, model.color]);

  return (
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
        if (activeColor) { if (onPaint) onPaint(event); return; }
        if (onSelect) onSelect(event);
      }}
      onPointerDown={(event) => { event.stopPropagation(); if (!event?.object?.isMesh) return; if (onPointerDown) onPointerDown(event); }}
      onPointerMove={(event) => { event.stopPropagation(); if (onPointerMove) onPointerMove(event); }}
      onPointerUp={onPointerUp}
    />
  );
};

const CameraController = ({ resetTrigger, contentRef }) => {
  const { camera, controls, size } = useThree();
  useEffect(() => {
    if (resetTrigger > 0 && controls) {
      const center = new THREE.Vector3(0, 0, 0);
      let radius = 0.5;
      const fitBox = new THREE.Box3();
      if (contentRef?.current) {
        fitBox.setFromObject(contentRef.current);
        if (!fitBox.isEmpty()) {
          fitBox.getCenter(center);
          radius = fitBox.getBoundingSphere(new THREE.Sphere()).radius;
        }
      } else { fitBox.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1)); }

      if (camera.isPerspectiveCamera) {
        const direction = new THREE.Vector3(1, 1, 1).normalize();
        const fov = (camera.fov * Math.PI) / 180;
        const distance = radius / Math.sin(fov / 2) * 1.2 + radius;
        camera.position.copy(center).add(direction.multiplyScalar(distance));
      } else if (camera.isOrthographicCamera) {
        const size2d = fitBox.getSize(new THREE.Vector3());
        const halfWidth = size2d.x * 0.55; const halfHeight = size2d.z * 0.55;
        const aspect = size.width / Math.max(size.height, 1);
        let left = -halfWidth, right = halfWidth, top = halfHeight, bottom = -halfHeight;
        if (halfWidth / halfHeight > aspect) { top = halfWidth / aspect; bottom = -top; } 
        else { right = halfHeight * aspect; left = -right; }
        camera.left = left; camera.right = right; camera.top = top; camera.bottom = bottom;
        camera.near = 0.1; camera.far = Math.max(size2d.y, 5) * 4 + 10;
        camera.position.set(center.x, center.y + Math.max(size2d.x, size2d.z) * 1.5 + 1.2, center.z);
        camera.up.set(0, 0, -1); camera.lookAt(center); camera.updateProjectionMatrix();
      }
      controls.target.copy(center); controls.update();
    }
  }, [resetTrigger, camera, controls, contentRef, size]);
  return null;
};

const ImportedModel = ({ prop, onRightClick, onClick }) => {
  const { scene } = useGLTF(prop.glb);
  const clonedScene = useMemo(() => sanitizeGlbScene(scene.clone(true)), [scene]);
  useEffect(() => { applyModelColor(clonedScene, prop.color); }, [clonedScene, prop.color]);
  return (
    <primitive object={clonedScene} position={prop.position} scale={0.01} onContextMenu={onRightClick}
      onClick={(event) => { event.stopPropagation(); if (!event?.object?.isMesh) return; if (onClick) onClick(event); }}
      onPointerDown={(event) => { event.stopPropagation(); if (!event?.object?.isMesh) return; }}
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

const CenteredVideoMaterial = ({ url }) => {
  const texture = useVideoTexture(process.env.PUBLIC_URL + url);
  useEffect(() => {
    if (!texture || !texture.image) return;
    const video = texture.image;
    const handleResize = () => {
      if (!video.videoWidth || !video.videoHeight) return;
      const videoAspect = video.videoWidth / video.videoHeight;
      if (videoAspect > 1) { texture.repeat.set(1 / videoAspect, 1); texture.offset.set((1 - (1 / videoAspect)) / 2, 0); } 
      else { texture.repeat.set(1, videoAspect); texture.offset.set(0, (1 - videoAspect) / 2); }
      texture.wrapS = THREE.RepeatWrapping; texture.wrapT = THREE.RepeatWrapping; texture.needsUpdate = true;
    };
    if (video.readyState >= 1) handleResize();
    else { video.addEventListener('loadedmetadata', handleResize); return () => video.removeEventListener('loadedmetadata', handleResize); }
  }, [texture]);
  return <meshBasicMaterial map={texture} toneMapped={false} />;
};

const getVoxelStressColor = (voxel, allVoxels, models) => {
  if (!voxel || !voxel.position || !allVoxels || allVoxels.length === 0) return "#22c55e";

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
        let stepCost = d.dy > 0 ? 0.1 : (d.dy === 0 ? 1.0 : 2.0);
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
  if (!targetNode || targetNode.cost === Infinity) return "#22c55e";

  const spanStress = targetNode.cost * 0.8;
  const bendingStress = diffusedMoments.get(targetKey) || 0;
  const finalStress = spanStress + bendingStress;

  if (finalStress <= 2.0) return "#22c55e"; // Grün
  if (finalStress <= 6.0) return "#84cc16"; // Hellgrün
  if (finalStress <= 15.0) return "#eab308"; // Gelb
  if (finalStress <= 35.0) return "#f59e0b"; // Orange
  if (finalStress <= 70.0) return "#ef4444"; // Rot
  return "#991b1b"; // Dunkelrot
};

const FABETS_VOXEL = ({ position, quaternion, id, scale = 1, color, paintedFaces, onVoxelClick, onVoxelRightClick, onVoxelPointerMove, onVoxelPointerDown, onVoxelPointerUp, onPointerMove, onPointerDown, onPointerUp, userData, formDefs, materialDefs, voxelList, selectedVoxels, isBuildSocketMode, isStaticsActive = false, stressColor = '#22c55e' }) => {
  const voxelRef = useRef(null);
  const currentVoxelSize = 0.075 * scale;
  const { nodes, materials } = useGLTF(process.env.PUBLIC_URL + '/onevoxel.glb');
  const { nodes: innerCoreNodes, materials: innerCoreMaterials } = useGLTF(process.env.PUBLIC_URL + '/innervoxel.glb');
  const voxelMeshes = useMemo(() => extractMainAndSocketMeshes(nodes), [nodes]);
  const voxelCoreMeshes = useMemo(() => extractMainAndSocketMeshes(innerCoreNodes), [innerCoreNodes]);
  const voxelMainMaterial = useMemo(() => cloneTintMaterial(voxelMeshes.mainMesh?.material || Object.values(materials || {})[0] || null, color), [voxelMeshes.mainMesh, materials, color]);
  const fallbackVoxelMaterial = useMemo(() => new THREE.MeshStandardMaterial({ color: color || '#808080', roughness: 0.8, metalness: 0.0 }), [color]);
  const voxelCoreMaterial = useMemo(() => cloneTintMaterial(voxelCoreMeshes.mainMesh?.material || Object.values(innerCoreMaterials || {})[0] || null, null), [voxelCoreMeshes.mainMesh, innerCoreMaterials]);
  const effectiveVoxelMaterial = voxelMainMaterial || voxelMeshes.mainMesh?.material || fallbackVoxelMaterial;
  const textureSources = useMemo(() => {
    if (!materialDefs || Object.keys(materialDefs).length === 0) return {};
    return Object.fromEntries(Object.values(materialDefs).filter((def) => def.texture).map((def) => [def.texture, process.env.PUBLIC_URL + '/textures/' + def.texture]));
  }, [materialDefs]);
  const textures = useTexture(Object.keys(textureSources).length > 0 ? textureSources : {});
  const voxelMap = useMemo(() => voxelList.reduce((map, voxel) => { map[voxel.position.map(n => Number(n.toFixed(4))).join(',')] = voxel; return map; }, {}), [voxelList]);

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

  return (
    <group ref={voxelRef} position={position} quaternion={quaternion} scale={scale} userData={voxelUserData}
      onClick={(e) => { e.stopPropagation(); if (!e?.object?.isMesh) return; onVoxelClick(e, id, position); }}
      onContextMenu={(e) => onVoxelRightClick(e, id, 'voxel')}
      onPointerMove={handleVoxelPointerMove}
      onPointerDown={handleVoxelPointerDown}
      onPointerUp={handleVoxelPointerUp}>
      {selectedVoxels.includes(id) && (
        <mesh raycast={() => null}>
          <boxGeometry args={[VOXEL_SIZE * 1.05, VOXEL_SIZE * 1.05, VOXEL_SIZE * 1.05]} />
          <meshBasicMaterial color="#00eeff" wireframe />
        </mesh>
      )}
      {/* Invisible hitbox — sole raycast target; BoxGeometry gives clean ±X/Y/Z face normals */}
      <mesh userData={{ isVoxel: true, isHitbox: true }}>
        <boxGeometry args={[VOXEL_SIZE, VOXEL_SIZE, VOXEL_SIZE]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
      {voxelMeshes.mainMesh?.geometry && (
        <mesh geometry={voxelMeshes.mainMesh.geometry} raycast={() => null} position={voxelMeshes.mainMesh.position} quaternion={voxelMeshes.mainMesh.quaternion} scale={voxelMeshes.mainMesh.scale.clone().multiplyScalar(CAD_SCALE)}>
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
              {/* Originales Glaswürfelchen (visuell dezent) */}
              <mesh geometry={socketNode.geometry}>
                <meshBasicMaterial color="#67e8f9" transparent opacity={0.14} depthWrite={false} />
              </mesh>
              {/* Vergrößerte Snap-Zone für Mausbedienung (nur Interaktion, kaum sichtbar) */}
              <mesh userData={{ isVoxel: true, isSocket: true, isSnapSocket: true, snapTarget: true }}>
                <boxGeometry args={[VOXEL_SIZE * 0.24, VOXEL_SIZE * 0.24, VOXEL_SIZE * 0.24]} />
                <meshBasicMaterial color="#67e8f9" transparent opacity={0.02} depthWrite={false} />
              </mesh>
            </group>
          ))}
        </mesh>
      )}
      {!isStaticsActive && paintedFaces[`${id}-core`] && voxelCoreMeshes.mainMesh?.geometry && (
        <mesh geometry={voxelCoreMeshes.mainMesh.geometry} raycast={() => null} material={voxelCoreMaterial || voxelCoreMeshes.mainMesh.material} position={voxelCoreMeshes.mainMesh.position} quaternion={voxelCoreMeshes.mainMesh.quaternion} scale={voxelCoreMeshes.mainMesh.scale.clone().multiplyScalar(CAD_SCALE)} />
      )}
      {!isStaticsActive && panels.map((p) => {
        let faceData = paintedFaces[`${id}-${p.face}`];
        if (!faceData) return null;
        const neighborPos = [ Number((position[0] + p.normal[0] * currentVoxelSize).toFixed(4)), Number((position[1] + p.normal[1] * currentVoxelSize).toFixed(4)), Number((position[2] + p.normal[2] * currentVoxelSize).toFixed(4)) ];
        const neighbor = voxelMap[neighborPos.join(',')];
        if (neighbor && (neighbor.scale || 1) === scale) return null;
        if (typeof faceData === 'string') faceData = { shape: TOOLS.SHAPE_PANEL, material: faceData };
        const shapeDef = formDefs[faceData.shape]; const matDef = materialDefs[faceData.material];
        if (!matDef || !shapeDef) return null;
        const activeTexture = matDef.texture ? textures[matDef.texture] : null;
        const useColor = matDef.color || (matDef.texture && !activeTexture ? '#888888' : '#ffffff');

        if (shapeDef.shape === 'pillow') {
            return (
                <mesh key={p.face} position={p.pos} rotation={p.rot} scale={CAD_SCALE} raycast={() => null}>
                    <CushionGeometry />
                    {matDef.type === 'video' && matDef.src ? ( <CenteredVideoMaterial url={matDef.src} /> ) : (
                      <meshStandardMaterial color={useColor} map={activeTexture} emissive={matDef.emissive || '#000000'} emissiveIntensity={matDef.emissiveIntensity || 0} roughness={matDef.roughness} metalness={matDef.metalness || 0} transparent={matDef.transparent || false} opacity={matDef.transparent ? matDef.opacity : 1.0} />
                    )}
                </mesh>
            );
        }
        return (
          <mesh key={p.face} position={p.pos} rotation={p.rot} raycast={() => null}>
            <boxGeometry args={[PANEL_SIZE, PANEL_SIZE, PANEL_THICKNESS]} />
            {matDef.type === 'video' && matDef.src ? ( <CenteredVideoMaterial url={matDef.src} /> ) : (
              <meshStandardMaterial color={useColor} map={activeTexture} emissive={matDef.emissive || '#000000'} emissiveIntensity={matDef.emissiveIntensity || 0} roughness={matDef.roughness} metalness={matDef.metalness || 0} transparent={matDef.transparent || false} opacity={matDef.transparent ? matDef.opacity : 1.0} />
            )}
          </mesh>
        );
      })}
    </group>
  );
};

const SoftAxesHelper = ({ size = 1.2, position = [0, 0.001, 0] }) => {
  const axesRef = useRef(null);
  useEffect(() => { if (!axesRef.current) return; axesRef.current.setColors(new THREE.Color('#efd6de'), new THREE.Color('#d8efde'), new THREE.Color('#d9e8f7')); }, []);
  return <group raycast={() => null}><axesHelper ref={axesRef} args={[size]} position={position} /></group>;
};
export default function Studio() {
  const [activeTab, setActiveTab] = useState(TABS.PROPS);
  const [appMode, setAppMode] = useState(APP_MODES.PROPS);
  const [activeTool, setActiveTool] = useState(TOOLS.BUILD);
  const [catalog, setCatalog] = useState(DEFAULT_CATALOG);
  const [textureCatalog, setTextureCatalog] = useState(DEFAULT_TEXTURE_CATALOG);
  const [selectedShape, setSelectedShape] = useState(DEFAULT_CATALOG.panelForms[0].id);
  const [selectedMaterial, setSelectedMaterial] = useState(DEFAULT_TEXTURE_CATALOG.categories?.[0]?.items?.[0]?.id || DEFAULT_CATALOG.materials[0].id);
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
  const [isExporting, setIsExporting] = useState(false);
  const [hdri, setHdri] = useState('city');
  const contentRef = useRef();
  const exportGroupRef = useRef();
  const [usdzEmail, setUsdzEmail] = useState('mischa.schaub@virtualvalley.ch');
  const [isSendingUsdEmail, setIsSendingUsdEmail] = useState(false);
  const [lastUsdzSizeBytes, setLastUsdzSizeBytes] = useState(null);
  const [isPreparingUsdz, setIsPreparingUsdz] = useState(false);
  const [envIntensity, setEnvIntensity] = useState(1.0);
  const [envBlur, setEnvBlur] = useState(0.0);
  const [showHdriBackground, setShowHdriBackground] = useState(true);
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
  const [isMirrorXActive, setIsMirrorXActive] = useState(false);
  const [isStaticsActive, setIsStaticsActive] = useState(false);
  const [selectedWeightId, setSelectedWeightId] = useState(null);

  const wpUrl = process.env.REACT_APP_WP_URL;
  const wpUser = process.env.REACT_APP_WP_USER;
  const wpPass = process.env.REACT_APP_WP_PASSWORD;

  const [isSavingToWP, setIsSavingToWP] = useState(false);
  const [wpSaveMessage, setWpSaveMessage] = useState('');
  const [wpProjectTitle, setWpProjectTitle] = useState('Mein 3D-Entwurf');
  const [isCaptureMode, setIsCaptureMode] = useState(false);
  const [userFile, setUserFile] = useState(null);
  const [userModelUrl, setUserModelUrl] = useState(null);
  const [glbUploadMode, setGlbUploadMode] = useState(false);
  const [isShowingPlaceboFeedback, setIsShowingPlaceboFeedback] = useState(false);
  const [libraryRefreshTrigger, setLibraryRefreshTrigger] = useState(0);
  const [isCapturing, setIsCapturing] = useState(false);
  const [transformMode, setTransformMode] = useState('translate');
  const [dragModeUi, setDragModeUi] = useState({ visible: false, freeMove: false });
  const [activeModelId, setActiveModelId] = useState(null);
  const [pendingPlacementModelId, setPendingPlacementModelId] = useState(null);
  const [activeMenuProp, setActiveMenuProp] = useState(null);
  const [sourceMenuId, setSourceMenuId] = useState(null);
  const [snapHighlight, setSnapHighlight] = useState({ visible: false, position: [0, 0, 0], quaternion: [0, 0, 0, 1], size: VOXEL_SIZE });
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
  const isVoxelBuildContext = activeTab === TABS.PROPS && [TOOLS.BUILD, TOOLS.CORE, TOOLS.MOVE].includes(activeTool);
  
  const canvasRef = useRef(null);
  const sceneOverlayRef = useRef(null);
  const domCanvasRef = useRef(null);
  const sceneRef = useRef(null);
  const glRef = useRef(null);
  const activeCameraRef = useRef(null);
  const raycasterRef = useRef(new THREE.Raycaster());
  const dropPlaneRef = useRef(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0));
  const modelDragStateRef = useRef({ isDragging: false, modelId: null, pointerId: null });
  const lastPointerClientRef = useRef(null);
  const lastMousePosRef = useRef({ x: 0, y: 0 });
  const selectedSceneModelIdRef = useRef(null);
  const sceneModelsRef = useRef(sceneModels);
  const attachDepthCacheRef = useRef(new Map());
  const placementRafRef = useRef(null);
  const partDragActivationRef = useRef({ armed: false, startX: 0, startY: 0 });
  const pendingPlacementModelIdRef = useRef(null);
  
  const tempSnapVectorsRef = useRef({
    pointer: new THREE.Vector2(), hitPoint: new THREE.Vector3(), worldNormal: new THREE.Vector3(),
    worldPosition: new THREE.Vector3(), voxelCenterWorld: new THREE.Vector3(), faceCenterLocal: new THREE.Vector3(),
    faceCenterWorld: new THREE.Vector3(), localPosition: new THREE.Vector3(), localNormal: new THREE.Vector3(),
    normalMatrix: new THREE.Matrix3(), alignQuat: new THREE.Quaternion(), spinQuat: new THREE.Quaternion(), finalQuat: new THREE.Quaternion()
  });

  useEffect(() => { sceneModelsRef.current = sceneModels; }, [sceneModels]);
  useEffect(() => { pendingPlacementModelIdRef.current = pendingPlacementModelId; }, [pendingPlacementModelId]);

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
    let currentVoxels = [...voxels];
    const GRID = 0.075;
    const TOLERANCE = 0.01;
    const getKey = (x, y, z) => `${Math.round(x / GRID)}_${Math.round(y / GRID)}_${Math.round(z / GRID)}`;

    let totalNewBraces = [];
    let iteration = 0;
    const maxIterations = 5;

    while (iteration < maxIterations) {
      const currentWeight = typeof selectedWeightId !== 'undefined' && sceneModels
        ? (sceneModels.find((m) => m.id === selectedWeightId)?.weightValue || 100)
        : 100;

      const redVoxels = currentVoxels.filter((v) => {
        const c = getVoxelStressColor(v, currentVoxels, sceneModels, currentWeight);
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
    let tempVoxels = [...voxels];
    const GRID = 0.075;
    const TOLERANCE = 0.01;
    const getKey = (x, y, z) => `${Math.round(x / GRID)}_${Math.round(y / GRID)}_${Math.round(z / GRID)}`;

    const currentWeight = typeof selectedWeightId !== 'undefined' && sceneModels
      ? (sceneModels.find((m) => m.id === selectedWeightId)?.weightValue || 100)
      : 100;

    // Weist Farben einen Punktwert zu, um Verschlechterungen messbar zu machen
    const getSeverityScore = (vSet) => {
      let score = 0;
      for (const v of vSet) {
        const color = getVoxelStressColor(v, vSet, sceneModels, currentWeight);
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

  const sanitizeDropGlbUrl = (rawUrl) => sanitizeSceneGlbUrl(rawUrl);
  const getDropPositionOnGround = (clientX, clientY) => {
    const domCanvas = domCanvasRef.current; const camera = activeCameraRef.current;
    if (!domCanvas || !camera) return [0, 0, 0];
    const rect = domCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return [0, 0, 0];
    const pointer = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycasterRef.current.setFromCamera(pointer, camera);
    const hitPoint = new THREE.Vector3();
    const didHit = raycasterRef.current.ray.intersectPlane(dropPlaneRef.current, hitPoint);
    if (!didHit) return [0, 0, 0];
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

  const getMirrorPosition = (position) => [-position[0], position[1], position[2]];
  const voxelExistsAt = (pos, excludeVoxels = voxels) => {
    const key = pos.map(n => Number(n.toFixed(4))).join(',');
    return excludeVoxels.some(v => v.position.map(n => Number(n.toFixed(4))).join(',') === key);
  };

  const cleanupUploadedModelUI = () => {
    setGlbUploadMode(false); setUserFile(null);
    setUserModelUrl((prev) => { if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev); return null; });
    setIsCaptureMode(false);
  };

  const refetchPartLibrary = () => { setLibraryRefreshTrigger((prev) => prev + 1); };
  const getUploadModelName = () => { const trimmed = String(wpProjectTitle || '').trim(); return trimmed || 'Modell'; };

  const sanitizeSceneGlbUrl = (rawUrl) => {
    const normalized = String(rawUrl || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, '').trim();
    if (!normalized.startsWith('https://fabets.builders/')) return null;
    if (normalized.startsWith('https://fabets.builders/glb-proxy.php?url=')) {
      const encoded = normalized.split('?url=')[1] || '';
      try { const decoded = decodeURIComponent(encoded); if (!decoded.startsWith('https://fabets.builders/') || !/\.(glb|gltf)(\?|$)/i.test(decoded)) return null; return normalized; } catch { return null; }
    }
    if (!/\.(glb|gltf)(\?|$)/i.test(normalized)) return null;
    return normalized;
  };

  useEffect(() => {
    fetch(process.env.PUBLIC_URL + '/data/fabets_catalog.json')
      .then((res) => res.ok ? res.json() : Promise.reject('Catalog not found'))
      .then((data) => {
        if (data.catalog) { setCatalog(data.catalog); setCatalogJson(JSON.stringify(data.catalog, null, 2)); }
      })
      .catch(() => console.warn('Data Mode catalog konnte nicht geladen werden, benutze Default-Katalog.'));

    fetch(process.env.PUBLIC_URL + '/textures/manifest.json')
      .then((res) => res.ok ? res.json() : Promise.reject('Texture manifest not found'))
      .then((data) => { if (data.categories) setTextureCatalog(data); })
      .catch(() => console.warn('Texture manifest konnte nicht geladen werden, benutze Default-Texturen.'));
  }, []);

  const handleTabChange = (tabId) => {
    setActiveTab(tabId);
    if (tabId === TABS.PROPS) setAppMode(APP_MODES.PROPS);
    else setAppMode(APP_MODES.STRUCTURE); 
    setActiveColor(null);
  };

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

    const newModel = { id: newId, url: finalUrl, position: startPos, quaternion: [0, 0, 0, 1], transformIndex: 0, color: null, placementMode: 'menu_part' };
    setSceneModels((prev) => {
      const next = [...prev, newModel];
      sceneModelsRef.current = next;
      return next;
    });
    setLoadingPropId(null);
    selectedSceneModelIdRef.current = newId;
    // Gezielter Platziermodus: folgt der Maus in der Szene, Klick setzt final.
    setActiveModelId(newId);
    setPendingPlacementModelId(newId);
    setPartPlacementUi({ active: true, ready: false, snapped: false });
    setDragModeUi({ visible: true, freeMove: false });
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
    const isPartPlacement = activeTool === TOOLS.PLACE_PART || currentModel?.placementMode === 'menu_part';
    const isPendingPlacement = pendingPlacementModelId === modelId;

    let activeObj = null;
    contentRoot.traverse((node) => {
      if (!activeObj && node?.userData?.modelId === modelId) activeObj = node;
    });
    if (isPartPlacement) {
      setPartPlacementUi((prev) => (prev.ready === !!activeObj ? prev : { ...prev, active: true, ready: !!activeObj }));
    }
    if (activeObj) activeObj.visible = false;

    let snapIntersections = [];
    try {
      snapIntersections = raycasterRef.current.intersectObjects(contentRoot.children, true).filter((hit) => isSnapTargetHit(hit));
    } finally {
      if (activeObj) activeObj.visible = true;
    }

    // Stabiler Basis-Modus fuer Bedienbarkeit:
    // Props snappen auf Voxel-Hitflaechen (grosse Trefferflaeche),
    // statt auf extrem kleine Socket-Geometrien.
    if (isPartPlacement) {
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

      // Nur Treffer auf der Voxel-Struktur zulassen.
      const voxelHits = snapIntersections.filter((hit) => {
        const flags = getHitFlags(hit);
        return flags.sawVoxel;
      });
      snapIntersections = voxelHits;

      // Anti-Ausreisser: nur Hits in Struktur-Naehe zulassen.
      const structureRoot = exportGroupRef.current || contentRoot;
      if (structureRoot) {
        try {
          const structureBox = new THREE.Box3().setFromObject(structureRoot);
          if (!structureBox.isEmpty()) {
            const structureCenter = structureBox.getCenter(new THREE.Vector3());
            const structureSize = structureBox.getSize(new THREE.Vector3());
            const maxRadius = Math.max(VOXEL_SIZE * 10, Math.max(structureSize.x, structureSize.y, structureSize.z) * 1.5);
            const maxRadiusSq = maxRadius * maxRadius;
            const structureScoped = snapIntersections.filter((hit) => hit.point.distanceToSquared(structureCenter) <= maxRadiusSq);
            // Fallback: wenn Struktur-Filter zu streng ist, nicht alles verlieren.
            if (structureScoped.length > 0) snapIntersections = structureScoped;
          }
        } catch (error) {}
      }

      // Statt "erstem" Ray-Treffer den geometrisch naechsten zur aktuellen Prop-Position nehmen.
      if (snapIntersections.length > 1) {
        const anchorWorld = new THREE.Vector3();
        if (currentModel?.position) {
          anchorWorld.set(currentModel.position[0], currentModel.position[1], currentModel.position[2]);
          contentRoot.localToWorld(anchorWorld);
        } else {
          anchorWorld.copy(snapIntersections[0].point);
        }
        snapIntersections.sort((a, b) => a.point.distanceToSquared(anchorWorld) - b.point.distanceToSquared(anchorWorld));
      }

      // Letzter Schutz gegen Teleport: keine Snap-Hits akzeptieren, die zu weit vom
      // aktuellen Prop entfernt sind (verhindert Spruenge auf entfernte Strukturen).
      if (snapIntersections.length > 0 && currentModel?.position) {
        const anchorWorld = new THREE.Vector3(currentModel.position[0], currentModel.position[1], currentModel.position[2]);
        contentRoot.localToWorld(anchorWorld);
        const maxSnapStepWorld = isPendingPlacement
          ? Math.max(VOXEL_SIZE * 1000, 75)
          : Math.max(VOXEL_SIZE * 24, 1.8);
        const maxSnapStepSq = maxSnapStepWorld * maxSnapStepWorld;
        const anchorScoped = snapIntersections.filter((hit) => hit.point.distanceToSquared(anchorWorld) <= maxSnapStepSq);
        // Fallback: wenn der Distanz-Filter alles killt, lieber auf vorhandenen
        // Voxel-Hits bleiben statt Snap komplett zu verlieren.
        if (anchorScoped.length > 0) snapIntersections = anchorScoped;
      }

      if (snapIntersections.length === 0 && voxelHits.length > 0) {
        snapIntersections = voxelHits;
      }
    }

    // FIX: Nur manuelle Raycasts nutzen, da das Bauteil hierbei korrekt unsichtbar gemacht wird!
    const hit = snapIntersections[0];

    if (!hit) {
      setSnapHighlight((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      if (isPartPlacement) {
        const isManualPropDrag =
          modelDragStateRef.current.isDragging &&
          modelDragStateRef.current.modelId === modelId &&
          partDragActivationRef.current.armed;
        // Pending-Placement strikt magnetisch: nur auf echte Voxel-Treffer reagieren.
        // Kein freies Boden-Follow, damit die Bewegung nicht neben der Struktur "driftet".
        // Optionaler Freimodus nur mit gedrueckter Shift-Taste.
        // Standard bleibt magnetisch/snap-only, um den 60er-Drift zu verhindern.
        const allowUnsnappedFollow = !isPendingPlacement && isManualPropDrag && !!event?.shiftKey;
        if (allowUnsnappedFollow) {
          // Pending-Placement oder manueller Drag: auf Bodenebene folgen.
          const hitGround = raycasterRef.current.ray.intersectPlane(dropPlaneRef.current, temp.hitPoint);
          if (hitGround) {
            temp.worldPosition.copy(temp.hitPoint);
          } else {
            temp.worldPosition.copy(raycasterRef.current.ray.origin);
            temp.worldPosition.addScaledVector(raycasterRef.current.ray.direction, 1.0);
          }
          temp.worldPosition.y = Math.max(temp.worldPosition.y, 0);
          temp.localPosition.copy(temp.worldPosition);
          contentRoot.worldToLocal(temp.localPosition);
          clampPartLocalPosition(temp.localPosition);
          if (!isNaN(temp.localPosition.x) && !isNaN(temp.localPosition.y)) {
            updateSceneModel(modelId, (model) => ({
              ...model,
              position: (() => {
                const rawPos = [
                  Number(temp.localPosition.x.toFixed(4)),
                  Number(temp.localPosition.y.toFixed(4)),
                  Number(temp.localPosition.z.toFixed(4))
                ];
                if (!Array.isArray(model.position)) return rawPos;
                const dx = rawPos[0] - model.position[0];
                const dy = rawPos[1] - model.position[1];
                const dz = rawPos[2] - model.position[2];
                const dist = Math.hypot(dx, dy, dz);
                const maxStep = isPendingPlacement
                  ? Math.max(VOXEL_SIZE * 7, 0.52)
                  : Math.max(VOXEL_SIZE * 3, 0.24);
                if (!Number.isFinite(dist) || dist <= maxStep || dist === 0) return rawPos;
                const s = maxStep / dist;
                return [
                  Number((model.position[0] + dx * s).toFixed(4)),
                  Number((model.position[1] + dy * s).toFixed(4)),
                  Number((model.position[2] + dz * s).toFixed(4))
                ];
              })()
            }));
          }
        }
        setPartPlacementUi((prev) => ({ ...prev, active: true, snapped: false }));
        return;
      }
      temp.worldPosition.copy(raycasterRef.current.ray.origin);
      temp.worldPosition.addScaledVector(raycasterRef.current.ray.direction, 1.5);
      temp.localPosition.copy(temp.worldPosition);
      contentRoot.worldToLocal(temp.localPosition);
      if (!isNaN(temp.localPosition.x) && !isNaN(temp.localPosition.y)) {
        updateSceneModel(modelId, (model) => ({ ...model, position: [temp.localPosition.x, temp.localPosition.y, temp.localPosition.z] }));
      }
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
      const hitVoxelId = voxelObject?.userData?.voxelId;
      const hitVoxel = hitVoxelId != null ? voxels.find((voxel) => voxel.id === hitVoxelId) : null;
      if (isSocketSurfaceHit) {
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
    if (isPartPlacement && activeObj && temp.worldNormal.lengthSq() > 0.0001) {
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
              if (isPendingPlacement) return rawPos;
              const dx = rawPos[0] - model.position[0];
              const dy = rawPos[1] - model.position[1];
              const dz = rawPos[2] - model.position[2];
              const dist = Math.hypot(dx, dy, dz);
              const hardRejectJump = isPendingPlacement ? Math.max(VOXEL_SIZE * 80, 6) : Math.max(VOXEL_SIZE * 8, 0.6);
              if (dist > hardRejectJump) return model.position;
              const maxStep = isPendingPlacement
                ? Math.max(VOXEL_SIZE * 8, 0.6)
                : Math.max(VOXEL_SIZE * 8, 0.6);
              if (!Number.isFinite(dist) || dist <= maxStep || dist === 0) return rawPos;
              const s = maxStep / dist;
              return [
                Number((model.position[0] + dx * s).toFixed(4)),
                Number((model.position[1] + dy * s).toFixed(4)),
                Number((model.position[2] + dz * s).toFixed(4))
              ];
            })()
          : rawPos;
        return {
          ...model,
          position: nextPos,
          quaternion: [temp.finalQuat.x, temp.finalQuat.y, temp.finalQuat.z, temp.finalQuat.w],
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
    const snapIntersections = raycasterRef.current.intersectObjects(contentRoot.children, true).filter((hit) => isSnapTargetHit(hit));
    const hit = snapIntersections[0];
    if (!hit) return;
    if (!getHitWorldNormal(hit, temp.worldNormal, temp.normalMatrix)) return;

    const normal = hit.face.normal;
    const GRID = 0.075;

    // Wir gehen minimal in den Voxel hinein, um die korrekte Grid-Zelle stabil zu treffen.
    const px = hit.point.x - normal.x * 0.001;
    const py = hit.point.y - normal.y * 0.001;
    const pz = hit.point.z - normal.z * 0.001;

    const voxelCenterX = Math.round(px / GRID) * GRID;
    const voxelCenterY = Math.round(py / GRID) * GRID;
    const voxelCenterZ = Math.round(pz / GRID) * GRID;

    const finalPos = [
      voxelCenterX + normal.x * (GRID / 2),
      voxelCenterY + normal.y * (GRID / 2),
      voxelCenterZ + normal.z * (GRID / 2)
    ];

    temp.worldPosition.set(finalPos[0], finalPos[1], finalPos[2]);

    temp.localPosition.copy(temp.worldPosition);
    contentRoot.worldToLocal(temp.localPosition);

    const newWeightId = THREE.MathUtils.generateUUID();
    setSceneModels((prev) => [...prev, {
      id: newWeightId,
      type: 'TEST_WEIGHT',
      position: [Number(temp.localPosition.x.toFixed(4)), Number(temp.localPosition.y.toFixed(4)), Number(temp.localPosition.z.toFixed(4))],
      rotation: [0, 0, 0],
      quaternion: [0, 0, 0, 1],
      transformIndex: 0,
      weightValue: 100,
      color: null
    }]);
    setSelectedWeightId(newWeightId);
  };

  const rotateSceneModel = (modelId, direction = 1) => {
    if (!modelId) return;
    setSceneModels((prev) => prev.map((model) => {
      if (model.id !== modelId) return model;
      return { ...model, transformIndex: ((model.transformIndex || 0) + direction + 24) % 24 };
    }));
  };

  const nudgeSceneModelRotation = (direction = 1) => {
    const modelId = modelDragStateRef.current.modelId || activeModelId || selectedSceneModelIdRef.current;
    if (!modelId) return;
    rotateSceneModel(modelId, direction);
    if (lastPointerClientRef.current) {
      requestAnimationFrame(() => applySceneModelDrag(modelId, { ...lastPointerClientRef.current, intersections: [] }));
    }
  };

  const handleSceneModelWheel = (event) => {
    if (!isPropsMode) return;
    const modelId = modelDragStateRef.current.modelId || selectedSceneModelIdRef.current;
    if (!modelId) return;
    event.preventDefault(); event.stopPropagation();
    const direction = event.deltaY < 0 ? 1 : -1;
    rotateSceneModel(modelId, direction);
    if (modelDragStateRef.current.isDragging && lastPointerClientRef.current) {
      requestAnimationFrame(() => applySceneModelDrag(modelId, { ...lastPointerClientRef.current, intersections: [] }));
    }
  };

  const handleCanvasDrop = (event) => {
    event.preventDefault();
    const finalUrl = sanitizeDropGlbUrl(event.dataTransfer.getData('text/plain'));
    if (!finalUrl) return;
    const dropPosition = getDropPositionOnGround(event.clientX, event.clientY);
    setSceneModels((prev) => [...prev, { id: Date.now() + Math.random(), url: finalUrl, position: dropPosition, quaternion: [0, 0, 0, 1], transformIndex: 0, color: null }]);
  };

  const finalizePendingPlacementAtWorldPoint = useCallback((worldPoint) => {
    if (pendingPlacementModelId == null || !worldPoint || !contentRef.current) return false;
    const localPoint = worldPoint.clone();
    contentRef.current.worldToLocal(localPoint);
    updateSceneModel(pendingPlacementModelId, (model) => ({
      ...model,
      position: [
        Number(localPoint.x.toFixed(4)),
        Number(localPoint.y.toFixed(4)),
        Number(localPoint.z.toFixed(4))
      ]
    }));
    setPendingPlacementModelId(null);
    setActiveModelId(null);
    setDragModeUi({ visible: false, freeMove: false });
    setPartPlacementUi({ active: false, ready: false, snapped: false });
    return true;
  }, [pendingPlacementModelId]);

  const handleGroundClick = (e) => {
    if (e?.nativeEvent?.cancelBubble) return;
    if (pendingPlacementModelId != null && activeTool === TOOLS.PLACE_PART) {
      if (e?.point) {
        const targetWorld = e.point.clone();
        targetWorld.y = Math.max(targetWorld.y, 0);
        if (finalizePendingPlacementAtWorldPoint(targetWorld)) {
          if (e?.stopPropagation) e.stopPropagation();
          return;
        }
      }
      setPendingPlacementModelId(null);
      setActiveModelId(null);
      setDragModeUi({ visible: false, freeMove: false });
      setPartPlacementUi({ active: false, ready: false, snapped: false });
      if (e?.stopPropagation) e.stopPropagation();
      return;
    }
    if (modelDragStateRef.current.isDragging) {
      if (activeTool === TOOLS.PLACE_PART) {
        releaseSceneModelDrag(e);
      } else {
        modelDragStateRef.current.isDragging = false; modelDragStateRef.current.pointerId = null;
        setDragModeUi({ visible: false, freeMove: false }); setActiveModelId(null);
      }
      if (e?.stopPropagation) e.stopPropagation(); return;
    }
    if (activeModelId) return;
    if (isPaintMode) { e.stopPropagation(); return; }
    if (isPropsMode && activeTab === TABS.PROPS && activeTool === TOOLS.PLACE_WEIGHT) {
      createWeightModelFromPointerEvent(e);
      return;
    }
    const x = Number((e.point.x / globalScale).toFixed(4));
    const z = Number((e.point.z / globalScale).toFixed(4));
    if (isPropsMode && activeTab === TABS.PROPS && [TOOLS.PLACE_MANNNIKIN, TOOLS.PLACE_TRIPOD, TOOLS.PLACE_PALLET].includes(activeTool)) {
      setSceneProps([...sceneProps, { id: Date.now(), type: activeTool, position: [x, 0, z], color: null }]); return;
    }
    if (!isStructureMode && !isVoxelBuildContext) return;
    if (activeTool === TOOLS.MOVE && activeTab === TABS.PROPS) { setSelectedVoxels([]); }
  };

  const handleSceneModelPointerDown = (modelId, event) => {
    if (!isPropsMode) return; if (!event?.object?.isMesh) return; event.stopPropagation();
    lastMousePosRef.current = { x: event.clientX, y: event.clientY }; lastPointerClientRef.current = { clientX: event.clientX, clientY: event.clientY, shiftKey: !!event.shiftKey };
    const model = sceneModelsRef.current.find((m) => m.id === modelId);
    if (model?.placementMode === 'menu_part') setActiveTool(TOOLS.PLACE_PART);
    // Robuster Platziermodus: nicht auf Pointer-Capture verlassen.
    // Dadurch bleibt Drag/Folgen auch bei schwierigen Mesh-Hits stabil.
    setActiveModelId(modelId); modelDragStateRef.current = { isDragging: true, modelId, pointerId: null };
    partDragActivationRef.current = { armed: false, startX: event.clientX, startY: event.clientY };
    selectedSceneModelIdRef.current = modelId;
    setDragModeUi({ visible: true, freeMove: !!event.shiftKey });
    if (activeTool === TOOLS.PLACE_PART) {
      setPartPlacementUi((prev) => ({ ...prev, active: true }));
    }
    // WICHTIG: Beim reinen Anklicken NICHT sofort neu positionieren.
    // Erst auf echter Mausbewegung aktualisieren, sonst kann es zu einem Initial-Sprung kommen.
  };

  const handleSceneModelPointerMove = (modelId, event) => {
    if (!isPropsMode) return; event.stopPropagation();
    lastMousePosRef.current = { x: event.clientX, y: event.clientY }; lastPointerClientRef.current = { clientX: event.clientX, clientY: event.clientY, shiftKey: !!event.shiftKey };
    const dragState = modelDragStateRef.current; if (!dragState.isDragging || dragState.modelId !== modelId) return;
    const model = sceneModelsRef.current.find((m) => m.id === modelId);
    const isPartPlacement = activeTool === TOOLS.PLACE_PART || model?.placementMode === 'menu_part';
    if (isPartPlacement && !partDragActivationRef.current.armed) {
      const dx = event.clientX - partDragActivationRef.current.startX;
      const dy = event.clientY - partDragActivationRef.current.startY;
      if (Math.hypot(dx, dy) < 8) return;
      partDragActivationRef.current.armed = true;
    }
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
    setPendingPlacementModelId(null);
    setDragModeUi({ visible: false, freeMove: false }); 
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

  const handleSceneModelPointerUp = (modelId, event) => {
    const dragState = modelDragStateRef.current; if (!dragState.isDragging || dragState.modelId !== modelId) return;
    releaseSceneModelDrag(event);
  };

  const handlePointerDown = (event) => {
    const isBuildTabActive = activeTab === 'build' || (activeTab === TABS.PROPS && activeTool === TOOLS.BUILD);
    if (event.button !== 0 || !isBuildTabActive) return;
    
    // WICHTIG: Kamera nur blockieren, wenn wir ein BAU-Objekt treffen!
    const isBuildHit = (event.object && (event.object.userData.isVoxel || event.object.userData.isGround)) ||
      (event.eventObject && event.eventObject.userData && event.eventObject.userData.isVoxel);
    if (isBuildHit) {
        event.stopPropagation(); // Lässt Klicks ins Leere für OrbitControls durch!

        let normal = [0, 1, 0];
        if (event.object && event.eventObject && event.eventObject.userData.isVoxel) {
            normal = getNormalFromHit(event);
        }

        if (previewVoxel) {
            setIsDrawing(true);
            setStartPos(previewVoxel);
            setExtrudeNormal(normal);
            setTempVoxels([previewVoxel]);
            setStartPixels([event.clientX, event.clientY]);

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
        // --- ZUSTAND 1: HOVER ---
        if (event.object && event.eventObject && event.eventObject.userData.isVoxel) {
            event.stopPropagation();
            const n = getNormalFromHit(event);
            const hitPos = event.eventObject.position; // local coords of voxel (in contentRef space)
            const targetX = snapToGrid(hitPos.x + n[0] * GRID);
            const targetY = Math.max(0, snapToGrid(hitPos.y + n[1] * GRID));
            const targetZ = snapToGrid(hitPos.z + n[2] * GRID);
            setPreviewVoxel([targetX, targetY, targetZ]);
        } else if (event.object && event.object.userData && event.object.userData.isGround) {
            event.stopPropagation();
            const targetX = Math.round(event.point.x / GRID) * GRID;
            const targetZ = Math.round(event.point.z / GRID) * GRID;
            setPreviewVoxel([targetX, 0, targetZ]);
        }
        return;
    }

    // --- ZUSTAND 2: ZIEHEN (Nur aus der Flaeche heraus!) ---
    event.stopPropagation();
    if (!startPixels || !extrudeNormal || !startPos) return;

    const PIXELS_PER_VOXEL = 30;
    const deltaX = event.clientX - startPixels[0];
    const deltaY = event.clientY - startPixels[1]; // Positiv = Maus nach unten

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
            const key = toGridKey(pos);
            if (occupied.has(key)) continue;
            occupied.add(key);
            uniqueNew.push({
              id: THREE.MathUtils.generateUUID(),
              position: pos,
              material: selectedMaterial || 'standard'
            });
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

    setSceneModels((prev) => prev.filter((model) => model.id !== modelId));
    setSelectedWeightId((prev) => (prev === modelId ? null : prev));
    if (selectedSceneModelIdRef.current === modelId) selectedSceneModelIdRef.current = null;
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
      const dragModel = sceneModelsRef.current.find((m) => m.id === dragState.modelId);
      const isPartPlacement = activeTool === TOOLS.PLACE_PART || dragModel?.placementMode === 'menu_part';
      if (isPartPlacement && !partDragActivationRef.current.armed) {
        const dx = (client?.clientX ?? 0) - partDragActivationRef.current.startX;
        const dy = (client?.clientY ?? 0) - partDragActivationRef.current.startY;
        if (Math.hypot(dx, dy) >= 8) partDragActivationRef.current.armed = true;
      }
      if (isPartPlacement && !partDragActivationRef.current.armed) return;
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
      const dragModel = sceneModelsRef.current.find((m) => m.id === targetModelId);
      const isPartPlacement = activeTool === TOOLS.PLACE_PART || dragModel?.placementMode === 'menu_part';
      if (isPartPlacement && !partDragActivationRef.current.armed) {
        const dx = event.clientX - partDragActivationRef.current.startX;
        const dy = event.clientY - partDragActivationRef.current.startY;
        if (Math.hypot(dx, dy) < 8) return;
        partDragActivationRef.current.armed = true;
      }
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
      setUserFile(file); setUserModelUrl(url); setGlbUploadMode(true);
    } catch (err) { alert(`Fehler: ${err.message}`); }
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
          newVoxels.push({ id, position: [voxel.position[0]*VOXEL_SIZE, voxel.position[1]*VOXEL_SIZE, voxel.position[2]*VOXEL_SIZE], scale: voxel.scale || 1, color: voxel.color || null });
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

  const copySelectedVoxelGroup = () => { /* Voxel Copy Logik */ };
  const exportCSV = () => { /* CSV Export Logik */ };
  const handleSaveToWordPress = async () => { /* WP Upload Logik */ };
  const handleSaveUserModelToLibrary = async () => { /* WP Model Upload Logik */ };
  const saveProject = (slot) => { const data = { voxels, paintedFaces, sceneProps }; localStorage.setItem(`fabets_save_${slot}`, JSON.stringify(data)); alert('Gespeichert'); };
  const loadProject = (slot) => { const data = localStorage.getItem(`fabets_save_${slot}`); if(data) { const parsed = JSON.parse(data); setVoxels(parsed.voxels||[]); setPaintedFaces(parsed.paintedFaces||{}); setSceneProps(parsed.sceneProps||[]); }};

  const getHitWorldNormal = (hit, targetNormal, normalMatrix) => {
    if (!hit?.face || !hit?.object) return false;
    normalMatrix.getNormalMatrix(hit.object.matrixWorld); targetNormal.copy(hit.face.normal).applyMatrix3(normalMatrix).normalize();
    return targetNormal.lengthSq() > 0;
  };
  const handleVoxelClick = (e, id, position) => {
    e.stopPropagation();
    if (pendingPlacementModelId != null && activeTool === TOOLS.PLACE_PART) {
      if (e?.point && finalizePendingPlacementAtWorldPoint(e.point.clone())) return;
      setPendingPlacementModelId(null);
      setActiveModelId(null);
      setDragModeUi({ visible: false, freeMove: false });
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
      setDragModeUi({ visible: false, freeMove: false });
      setActiveModelId(null);
      if (e?.stopPropagation) e.stopPropagation();
      return;
    }
    if (activeModelId) return;
    if (isPropsMode && activeTab === TABS.PROPS && activeTool === TOOLS.PLACE_WEIGHT) {
      createWeightModelFromPointerEvent(e);
      return;
    }
    if (isPaintMode && activeColor !== null) {
      if (!e?.object?.isMesh) return;
      setVoxels((prev) => prev.map((voxel) => (voxel.id === id ? { ...voxel, color: activeColor === PAINT_CLEAR ? null : activeColor } : voxel)));
      return;
    }
    if (!isStructureMode && !isVoxelBuildContext) return;

    if (activeTool === TOOLS.CORE && activeTab === TABS.PROPS) {
      setPaintedFaces({...paintedFaces, [`${id}-core`]: { shape: TOOLS.SHAPE_PANEL, material: TOOLS.CORE }});
    } else if (activeTool === TOOLS.MOVE && activeTab === TABS.PROPS) {
      if (e.shiftKey) setSelectedVoxels(prev => prev.includes(id) ? prev.filter(v => v !== id) : [...prev, id]);
      else setSelectedVoxels(prev => (prev.length === 1 && prev[0] === id) ? [] : [id]);
    } else if (activeTab === TABS.MATERIALS) {
      const faceIndex = Math.floor(e.faceIndex / 2); 
      setPaintedFaces({ ...paintedFaces, [`${id}-${faceIndex}`]: { shape: selectedShape, material: selectedMaterial } });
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
        if (isMirrorXActive) {
          const clickedVoxel = voxels.find(v => v.id === id);
          if (clickedVoxel && Math.abs(clickedVoxel.position[0]) > 0.0001) {
            const mirrorPos = getMirrorPosition(clickedVoxel.position);
            const mirrorVoxel = voxels.find(v => Math.abs(v.position[0] - mirrorPos[0]) < 0.0001 && Math.abs(v.position[1] - mirrorPos[1]) < 0.0001 && Math.abs(v.position[2] - mirrorPos[2]) < 0.0001);
            if (mirrorVoxel) delete newFaces[`${mirrorVoxel.id}-${faceIndex}`];
          }
        }
        setPaintedFaces(newFaces);
      } else {
        let updatedVoxels = voxels.filter(v => v.id !== id);
        let newFaces = { ...paintedFaces };
        Object.keys(newFaces).forEach(k => { if (k.startsWith(`${id}-`)) delete newFaces[k]; });
        if (isMirrorXActive) {
          const deletedVoxel = voxels.find(v => v.id === id);
          if (deletedVoxel && Math.abs(deletedVoxel.position[0]) > 0.0001) {
            const mirrorPos = getMirrorPosition(deletedVoxel.position);
            const mirrorVoxel = voxels.find(v => Math.abs(v.position[0] - mirrorPos[0]) < 0.0001 && Math.abs(v.position[1] - mirrorPos[1]) < 0.0001 && Math.abs(v.position[2] - mirrorPos[2]) < 0.0001);
            if (mirrorVoxel) {
              updatedVoxels = updatedVoxels.filter(v => v.id !== mirrorVoxel.id);
              Object.keys(newFaces).forEach(k => { if (k.startsWith(`${mirrorVoxel.id}-`)) delete newFaces[k]; });
            }
          }
        }
        setVoxels(updatedVoxels);
        setPaintedFaces(newFaces);
      }
    } else if (type === 'prop') {
      setSceneProps(sceneProps.filter(p => p.id !== id));
      if (selectedScenePropId === id) setSelectedScenePropId(null);
    } else if (type === 'model') {
      setSceneModels((prev) => prev.filter((model) => model.id !== id));
      setSelectedWeightId((prev) => (prev === id ? null : prev));
      if (selectedSceneModelIdRef.current === id) selectedSceneModelIdRef.current = null;
    }
  };
  const updateScenePropPosition = (propId, axisIndex, value) => { /* Props Position Update */ };
  const USDZ_EMAIL_ENDPOINT = process.env.REACT_APP_USDZ_MAIL_ENDPOINT || 'https://fabets.builders/wp-json/fabets/v1/send-usdz';
  const USDZ_EMAIL_API_KEY = process.env.REACT_APP_USDZ_MAIL_API_KEY || '';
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

      // Aufräumen
      document.body.removeChild(link);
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
      if (USDZ_EMAIL_API_KEY) formData.append('api_key', USDZ_EMAIL_API_KEY);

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
      const key = String(event.key || '').toLowerCase();
      if (!['r', 'q', 'e', 'arrowleft', 'arrowright'].includes(key)) return;
      const modelId = selectedSceneModelIdRef.current;
      if (!modelId) return;
      event.preventDefault();
      const direction = (key === 'q' || key === 'arrowleft') ? -1 : 1;
      rotateSceneModel(modelId, direction);
      if (lastPointerClientRef.current) {
        requestAnimationFrame(() => applySceneModelDrag(modelId, { ...lastPointerClientRef.current, intersections: [] }));
      }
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
  const activePlacementModel = useMemo(
    () => sceneModels.find((m) => m.id === activeModelId) || null,
    [sceneModels, activeModelId]
  );
  const FORM_DEFS = useMemo(() => Object.fromEntries(catalog.panelForms.map(item => [item.id, item])), [catalog.panelForms]);
  
  const TEXTURE_DEFS = useMemo(() => {
    return Object.fromEntries(
      textureCatalog.categories.flatMap((category) =>
        category.items.map((item) => [
          item.id,
          {
            id: item.id,
            name: item.name,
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
  }, [textureCatalog]);

  const MATERIAL_DEFS = useMemo(() => ({ ...Object.fromEntries(catalog.materials.map(item => [item.id, item])), ...TEXTURE_DEFS }), [catalog.materials, TEXTURE_DEFS]);
  
  const groupedMaterials = useMemo(() => {
    const groups = {};
    Object.values(MATERIAL_DEFS).forEach(mat => {
      const cat = mat.category || 'Andere';
      if (!groups[cat]) groups[cat] = [];
      groups[cat].push(mat);
    });
    return groups;
  }, [MATERIAL_DEFS]);

  const voxelStressColors = useMemo(() => {
    if (!isStaticsActive) return {};
    return Object.fromEntries(voxels.map((voxel) => [voxel.id, getVoxelStressColor(voxel, voxels, sceneModels)]));
  }, [isStaticsActive, voxels, sceneModels]);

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

      doc.text(`Basis-Träger (Voxel):`, dataColX, 124);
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
    <div className="bg-[#f4f6f8] text-[#1e293b] h-screen flex flex-col font-sans overflow-hidden">
      <div className="flex flex-1 overflow-hidden">
        <aside className="bg-[#fcfcfc] text-slate-500 text-xs font-semibold flex flex-col items-center py-4 space-y-2 h-full w-20 z-40 border-r border-[#e2e8f0] shadow-sm">
          {[{ id: TABS.PROJECTS, icon: Folder, label: 'Projects' }, { id: TABS.PROPS, icon: Armchair, label: 'Props' }, { id: TABS.MATERIALS, icon: Palette, label: 'Materials' }].map(tab => (
            <button key={tab.id} onClick={() => handleTabChange(tab.id)} className={`flex flex-col items-center gap-1 w-full py-3 transition-all ${activeTab === tab.id ? 'bg-[#eff6ff] text-[#2563eb] border-l-2 border-[#2563eb]' : 'hover:bg-[#f8fafc] hover:text-[#1e293b]'}`}>
              <tab.icon size={20} /><span className="text-[9px] uppercase tracking-tighter mt-1">{tab.label}</span>
            </button>
          ))}
        </aside>

        <aside className="w-72 bg-[#fcfcfc] border-r border-[#e2e8f0] flex flex-col z-30 shadow-sm relative">
          
          <div className="p-6 overflow-y-auto h-full">
            {activeTab === TABS.PROJECTS && (
              <div className="flex flex-col gap-6 text-slate-700">
                <div>
                  <h3 className="text-xs font-bold text-slate-400 mb-3 uppercase tracking-wider">Export & Reports</h3>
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
                    className="w-full bg-white border border-[#e2e8f0] hover:bg-[#f8fafc] text-[#1e293b] p-3 rounded-md text-[10px] font-bold tracking-widest transition-colors shadow-sm disabled:opacity-50"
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
                      className="w-full rounded border border-[#dbe2ea] bg-white p-2 text-xs text-slate-700"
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
                    <div className="mt-2 rounded border border-[#dbe2ea] bg-[#f8fafc] p-2 text-[10px] text-slate-600 space-y-1">
                      <div className="font-semibold text-slate-700">AR-Check (iPhone)</div>
                      <div>1) USDZ zuerst in der Dateien-App speichern und von dort öffnen.</div>
                      <div>2) Alternativ über Safari öffnen (Mail-Preview blockiert AR teils).</div>
                      <div>3) iOS und Kamera-Berechtigung prüfen.</div>
                      <div>4) AR-Schalter erscheint nur auf ARKit-fähigen Geräten.</div>
                    </div>
                  </div>
                </div>

                <div className="h-px bg-slate-200 w-full"></div>

                <div>
                  <h3 className="text-xs font-bold text-slate-400 mb-3 uppercase tracking-wider">Umgebung & HDRI</h3>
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
                      <select value={hdri} onChange={(e) => setHdri(e.target.value)} className="w-full rounded border border-[#dbe2ea] bg-white p-2 text-slate-700">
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
                        <span>HDRI Helligkeit</span>
                        <span className="text-slate-400">{envIntensity.toFixed(1)}</span>
                      </div>
                      <input type="range" min="0" max="2" step="0.1" value={envIntensity} onChange={(e) => setEnvIntensity(parseFloat(e.target.value))} className="w-full accent-indigo-500" />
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
              </div>
            )}

            {activeTab === TABS.MATERIALS && (
              <>
                <div className="grid grid-cols-4 gap-2 mb-5">
                  {PAINT_SWATCHES.map((swatch) => (
                    <button
                      key={swatch.id}
                      onClick={() => {
                        setActiveColor(swatch.id);
                        setAppMode(APP_MODES.PAINT);
                      }}
                      title={swatch.type === 'clear' ? 'Entfaerben' : swatch.color}
                      className={`w-full h-10 rounded border ${activeColor === swatch.id ? 'border-[#0f172a] scale-[1.02]' : 'border-[#dbe2ea]'}`}
                      style={swatch.type !== 'clear' ? { backgroundColor: swatch.color } : { backgroundColor: '#ffffff' }}
                    >
                      {swatch.type === 'clear' ? 'X' : ''}
                    </button>
                  ))}
                </div>
                <div className="space-y-3">
                  {Object.entries(groupedMaterials).map(([catName, items]) => (
                    <div key={catName} className="grid grid-cols-2 gap-3">
                      {items.map((item) => (
                        <button
                          key={item.id}
                          onClick={() => {
                            setSelectedMaterial(item.id);
                            setActiveColor(null);
                            setAppMode(APP_MODES.STRUCTURE);
                          }}
                          className={`aspect-square rounded overflow-hidden border-2 transition-colors ${selectedMaterial === item.id ? 'border-[#0f172a]' : 'border-[#dbe2ea] hover:border-[#94a3b8]'}`}
                          title={item.name}
                        >
                          {item.thumb ? (
                            <img src={process.env.PUBLIC_URL + '/textures/' + item.thumb} alt={item.name} className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full" style={{ backgroundColor: item.color || '#333' }}></div>
                          )}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              </>
            )}

            {activeTab === TABS.PROPS && (
              <>
                <div className="grid grid-cols-2 gap-4">
                  <button onClick={() => { setActiveTool(TOOLS.BUILD); setActiveMenuProp('Basis-Träger (Voxel)'); setSourceMenuId(null); }} title="Basis-Träger (Voxel)" draggable={false} onDragStart={(e) => e.preventDefault()} className={`aspect-square rounded overflow-hidden border-2 flex items-center justify-center transition-colors ${activeTool === TOOLS.BUILD ? 'border-[#00eeff] bg-[#00eeff]/5 text-[#00eeff]' : 'border-white/10 bg-[#2a2a2a] text-gray-400 hover:border-[#00eeff]/50 hover:text-white'}`}>
                    <Box size={40} />
                  </button>
                  <button onClick={() => { setActiveTool(TOOLS.CORE); setActiveMenuProp('Core-Modul (Innen)'); setSourceMenuId(null); }} title="Core-Modul (Innen)" draggable={false} onDragStart={(e) => e.preventDefault()} className={`aspect-square rounded overflow-hidden border-2 flex items-center justify-center transition-colors ${activeTool === TOOLS.CORE ? 'border-[#00eeff] bg-[#00eeff]/5 text-[#00eeff]' : 'border-white/10 bg-[#2a2a2a] text-gray-400 hover:border-[#00eeff]/50 hover:text-white'}`}>
                    <CircleDot size={40} />
                  </button>
                </div>

                <PartLibrary
                  wpUrl={wpUrl}
                  wpUser={wpUser}
                  wpPass={wpPass}
                  refreshTrigger={libraryRefreshTrigger}
                  activePartId={sourceMenuId}
                />

                <div className="grid grid-cols-3 gap-3 mt-4 pt-4 border-t border-[#e2e8f0]">
                  <button onClick={() => { setActiveTool(TOOLS.PLACE_MANNNIKIN); setActiveMenuProp('1.80m Mannikin'); setSourceMenuId(null); }} title="1.80m Mannikin (Referenz)" draggable={false} onDragStart={(e) => e.preventDefault()} className={`h-14 rounded border flex items-center justify-center transition-colors ${activeTool === TOOLS.PLACE_MANNNIKIN ? 'border-[#2563eb] bg-[#eff6ff] text-[#2563eb]' : 'border-[#dbe2ea] bg-white text-[#94a3b8] hover:border-[#94a3b8] hover:text-[#334155]'}`}>
                    <UserRound size={22} />
                  </button>
                  <button onClick={() => { setActiveTool(TOOLS.PLACE_TRIPOD); setActiveMenuProp('Studio Spot'); setSourceMenuId(null); }} title="Studio Spot (Beleuchtung)" draggable={false} onDragStart={(e) => e.preventDefault()} className={`h-14 rounded border flex items-center justify-center transition-colors ${activeTool === TOOLS.PLACE_TRIPOD ? 'border-[#2563eb] bg-[#eff6ff] text-[#2563eb]' : 'border-[#dbe2ea] bg-white text-[#94a3b8] hover:border-[#94a3b8] hover:text-[#334155]'}`}>
                    <Lamp size={22} />
                  </button>
                  <button onClick={() => { setActiveTool(TOOLS.PLACE_WEIGHT); setActiveMenuProp('Prüfgewicht'); setSourceMenuId(null); }} title="Statik-Prüfgewicht" draggable={false} onDragStart={(e) => e.preventDefault()} className={`aspect-square rounded overflow-hidden border-2 flex items-center justify-center transition-colors ${activeTool === TOOLS.PLACE_WEIGHT ? 'border-[#ef4444] bg-[#ef4444]/10 text-[#ef4444]' : 'border-white/10 bg-[#2a2a2a] text-gray-400 hover:border-[#ef4444]/50 hover:text-white'}`}>
                    <Anchor size={32} />
                  </button>
                  <button onClick={applyAiBracing} title="KI-Verstärkung (Experimentell)" className="p-2.5 rounded bg-[#1e293b] hover:bg-[#1e293b]/80 text-[#84cc16]">
                    <WandSparkles size={20} />
                  </button>
                  <button onClick={applyAiOptimization} title="KI-Materialoptimierung (Redundanzen entfernen)" className="p-2.5 rounded bg-[#1e293b] hover:bg-[#1e293b]/80 text-[#38bdf8]">
                    <Scissors size={20} />
                  </button>
                </div>
              </>
            )}
          </div>
        </aside>

        <main className="flex-1 relative bg-[#f5f5f7]">
          {/* SCHWEBENDE CAD CONTROLS */}
          <div className="absolute top-6 right-6 z-50 flex items-center gap-3 bg-white/90 backdrop-blur-sm px-4 py-2 rounded-lg border border-[#e2e8f0] shadow-sm">
            <button onClick={() => setIsPerspective(!isPerspective)} className="text-[10px] font-bold text-slate-600 hover:text-[#00eeff] transition-colors border-r border-[#e2e8f0] pr-3">
              {isPerspective ? '3D PERSPEKTIVE' : '2D ORTHO-PLAN'}
            </button>
            <button onClick={() => setResetCam(prev => prev + 1)} className="text-[10px] font-bold text-[#1e293b] hover:text-[#00eeff] transition-colors pl-1 inline-flex items-center gap-1.5">
              <ScanSearch size={14} /> ZENTRIEREN
            </button>
            <button
              onClick={() => setIsStaticsActive(!isStaticsActive)}
              className={`text-[10px] font-bold transition-colors pl-3 border-l border-[#e2e8f0] ${isStaticsActive ? 'text-red-500' : 'text-slate-600 hover:text-[#00eeff]'}`}
            >
              {isStaticsActive ? 'STATIK: AN' : 'STATIK-CHECK'}
            </button>
            {dragModeUi.visible && (
              <div className="flex items-center gap-1.5 pl-3 border-l border-[#e2e8f0]">
                <button
                  onClick={() => nudgeSceneModelRotation(-1)}
                  title="Bauteil nach links drehen"
                  className="p-1.5 rounded border border-[#dbe2ea] text-slate-600 hover:text-[#0ea5e9] hover:border-[#7dd3fc] transition-colors"
                >
                  <RotateCcw size={14} />
                </button>
                <button
                  onClick={() => nudgeSceneModelRotation(1)}
                  title="Bauteil nach rechts drehen"
                  className="p-1.5 rounded border border-[#dbe2ea] text-slate-600 hover:text-[#0ea5e9] hover:border-[#7dd3fc] transition-colors"
                >
                  <RotateCw size={14} />
                </button>
              </div>
            )}
          </div>
          {isStaticsActive && selectedWeightId && (
            <div className="absolute top-20 right-6 z-50 bg-white/90 backdrop-blur-sm p-4 rounded-lg border border-[#e2e8f0] shadow-sm w-64">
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
                setDragModeUi({ visible: false, freeMove: false });
                setSourceMenuId(null);
                setActiveModelId(null);
                setSnapHighlight((prev) => (prev.visible ? { ...prev, visible: false } : prev));
                setPartPlacementUi({ active: false, ready: false, snapped: false });
                event.stopPropagation();
                return;
              }
            }}
          >
            <Canvas ref={canvasRef} onPointerUp={(event) => { handlePointerUp(event); if (modelDragStateRef.current.pointerId != null) releaseSceneModelDrag(event); }} shadows gl={{ preserveDrawingBuffer: true }} onPointerMissed={(event) => { setPreviewVoxel(null); setTempVoxels([]); setIsDrawing(false); setStartPos(null); setExtrudeNormal(null); setStartPixels(null); if (modelDragStateRef.current.pointerId != null) releaseSceneModelDrag(event); }} onPointerMove={handleCanvasPointerMove} onPointerDown={handlePointerDown} onCreated={({ scene, camera, gl }) => {
              scene.background = new THREE.Color('#f5f5f7');
              activeCameraRef.current = camera;
              domCanvasRef.current = gl.domElement;
              sceneRef.current = scene;
              glRef.current = gl;
            }}>
                <PerspectiveCamera makeDefault position={[1, 1, 1.5]} fov={40} />
                <CameraController resetTrigger={resetCam} contentRef={contentRef} />
                <ambientLight intensity={0.5} /> 
                <directionalLight position={[10, 15, 10]} intensity={1} castShadow />
                <Environment preset={hdri} background={showHdriBackground} blur={envBlur} intensity={envIntensity} />
                {dragModeUi.visible && snapHighlight.visible && (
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
                    {/* Diese Gruppe fasst alle gebauten Voxel für den Export zusammen */}
                    <group ref={exportGroupRef}>
                      {voxels.map((voxel) => (
                        <group
                          key={voxel.id}
                          position={voxel.position}
                          userData={{ isVoxel: true }}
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
                          />
                        </group>
                      ))}
                    </group>
                    {tempVoxels.length > 0 && activeTab === TABS.PROPS && activeTool === TOOLS.BUILD && (
                      tempVoxels.map((pos, index) => {
                        const isLokomotive = index === tempVoxels.length - 1;
                        const wagonColor = MATERIAL_DEFS[selectedMaterial]?.color || '#888888';
                        return (
                        <mesh key={`preview-line-${index}`} position={pos}>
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
                      )})
                    )}
                    {!tempVoxels.length && previewVoxel && activeTab === TABS.PROPS && activeTool === TOOLS.BUILD && (
                      <mesh position={previewVoxel}>
                        <boxGeometry args={[0.0751, 0.0751, 0.0751]} />
                        <meshBasicMaterial color="yellow" transparent opacity={0.4} />
                      </mesh>
                    )}
                    {sceneProps.map((p) => {
                      if (p.type === TOOLS.PLACE_MANNNIKIN) return <mesh key={p.id} onContextMenu={(e) => handleRightClick(e, p.id, 'prop')}><Mannikin position={p.position} /></mesh>;
                      if (p.type === TOOLS.PLACE_TRIPOD) return <mesh key={p.id} onContextMenu={(e) => handleRightClick(e, p.id, 'prop')}><StudioLight position={[p.position[0], p.position[1] + 1.5, p.position[2]]} intensity={tripodLightIntensity} angle={spotAngle} /></mesh>;
                      if (p.type === TOOLS.PLACE_PALLET) return <mesh key={p.id} onContextMenu={(e) => handleRightClick(e, p.id, 'prop')}><PackagedPallet position={p.position} volumeLiters={stats.volume} /></mesh>;
                      if (p.type === 'imported') return <ImportedModel key={p.id} prop={p} onRightClick={(e) => handleRightClick(e, p.id, 'prop')} onClick={(event) => {
                        event.stopPropagation();
                        if (!event?.object?.isMesh) return;
                        if (isPaintMode && activeColor !== null) { setSceneProps((prev) => prev.map((item) => (item.id === p.id ? { ...item, color: activeColor === PAINT_CLEAR ? null : activeColor } : item))); return; }
                        if (isPropsMode) { setSelectedScenePropId(p.id); }
                      }} />;
                      if (p.type === 'library_part') return <LibraryPart key={p.id} part={p} onRightClick={(e) => handleRightClick(e, p.id, 'prop')} onSelect={(event) => {
                        event.stopPropagation();
                        if (isPaintMode && activeColor !== null) { setSceneProps((prev) => prev.map((item) => (item.id === p.id ? { ...item, color: activeColor === PAINT_CLEAR ? null : activeColor } : item))); return; }
                        if (isPropsMode) { setSelectedScenePropId(p.id); }
                      }} withTransformControl={isPropsMode && selectedScenePropId === p.id} />;
                      return null;
                    })}
                    {sceneModels.map((model) => (
                      <Suspense key={model.id} fallback={null}>
                        {model.type === 'TEST_WEIGHT' ? (
                          <group
                            userData={{ modelId: model.id }}
                            position={model.position}
                            rotation={model.rotation || [0, 0, 0]}
                            quaternion={model.quaternion || [0, 0, 0, 1]}
                            onContextMenu={(e) => handleRightClick(e, model.id, 'model')}
                            onPointerDown={(e) => handleSceneModelPointerDown(model.id, e)}
                            onPointerMove={(e) => handleSceneModelPointerMove(model.id, e)}
                            onPointerUp={(e) => handleSceneModelPointerUp(model.id, e)}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedWeightId(model.id);
                              if (isPropsMode) selectedSceneModelIdRef.current = model.id;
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
                              <Html position={[0, 0.08 * Math.max(0.3, Math.cbrt((model.weightValue || 100) / 100)) + 0.02, 0]} center>
                                <div className="bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded shadow-lg">{model.weightValue || 100} kg</div>
                              </Html>
                            )}
                          </group>
                        ) : (
                          <SceneModelInstance
                            model={model}
                            onSelect={() => { if (isPropsMode) selectedSceneModelIdRef.current = model.id; }}
                            onPaint={() => { if (isPaintMode && activeColor !== null) updateSceneModel(model.id, (m) => ({...m, color: activeColor === PAINT_CLEAR ? null : activeColor}))}}
                            activeColor={isPaintMode ? activeColor : null}
                            onContextMenu={(e) => handleRightClick(e, model.id, 'model')}
                            onPointerDown={(e) => handleSceneModelPointerDown(model.id, e)}
                            onPointerMove={(e) => handleSceneModelPointerMove(model.id, e)}
                            onPointerUp={(e) => handleSceneModelPointerUp(model.id, e)}
                          />
                        )}
                      </Suspense>
                    ))}
                    {dragModeUi.visible && activeTool === TOOLS.PLACE_PART && activePlacementModel && (
                      <mesh
                        position={activePlacementModel.position || [0, 0, 0]}
                        quaternion={activePlacementModel.quaternion || [0, 0, 0, 1]}
                        raycast={() => null}
                      >
                        <boxGeometry args={[VOXEL_SIZE * 0.7, VOXEL_SIZE * 0.7, VOXEL_SIZE * 0.7]} />
                        <meshBasicMaterial color="#22d3ee" transparent opacity={0.25} depthWrite={false} />
                      </mesh>
                    )}
                  </group>
                </Suspense>
                
                {showFloor && !isCapturing && (
                  <mesh userData={{ isGround: true }} rotation={[-Math.PI / 2, 0, 0]} position={[0, -VOXEL_SIZE / 2 + floorOffset, 0]} receiveShadow onClick={handleGroundClick} onPointerMove={handlePointerMove} onPointerDown={handlePointerDown} onPointerUp={handlePointerUp} onPointerOut={handlePointerOut}>
                    <planeGeometry args={[100, 100]} />
                    <meshStandardMaterial color="#f8f9fb" roughness={0.95} metalness={0.03} />
                  </mesh>
                )}
                {showGrid && <Grid infiniteGrid fadeDistance={45} fadeStrength={1.5} cellSize={0.075} cellColor="#d1d5db" sectionSize={0.75} sectionColor="#94a3b8" />}
                <OrbitControls
                  makeDefault
                  mouseButtons={{
                    LEFT: null,
                    MIDDLE: THREE.MOUSE.PAN,
                    RIGHT: THREE.MOUSE.ROTATE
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
          </div>
        </main>

        <aside className="w-80 bg-[#fcfcfc] border-l border-[#e2e8f0] flex flex-col z-30 shadow-sm">
          <div className="p-6 flex flex-col h-full gap-4">
            <div className="bg-white rounded-lg p-5 border border-[#e2e8f0] shadow-sm">
              <div className="text-xs font-semibold text-slate-500 mb-1">Total Cost (Est.)</div>
              <div className="text-[28px] leading-tight font-semibold text-[#1e293b]">CHF {stats.cost.toLocaleString()}</div>
            </div>

            <div className="bg-white border border-[#e2e8f0] rounded-lg p-5 relative overflow-hidden shadow-sm">
              <h3 className="text-xs font-semibold text-slate-500 mb-3">Flat-Pack Logistics</h3>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <div className="text-2xl font-semibold text-[#0ea5e9]">{stats.weight.toFixed(1)} <span className="text-xs text-slate-500">kg</span></div>
                  <div className="text-[11px] text-slate-500 mt-1">Total Weight</div>
                </div>
                <div>
                  <div className="text-2xl font-semibold text-[#0ea5e9]">{stats.volume.toFixed(1)} <span className="text-xs text-slate-500">L</span></div>
                  <div className="text-[11px] text-slate-500 mt-1">Pack Volume</div>
                </div>
              </div>
              <button onClick={() => { setActiveTab(TABS.PROPS); setAppMode(APP_MODES.PROPS); setActiveTool(TOOLS.PLACE_PALLET); setActiveMenuProp('Euro-Palette'); }} draggable={false} onDragStart={(e) => e.preventDefault()} className={`w-full mt-4 rounded-lg border p-3.5 flex items-center justify-center gap-3 font-semibold text-sm transition-colors ${activeTool === TOOLS.PLACE_PALLET ? 'border-[#38bdf8] bg-[#eff6ff] text-[#0284c7]' : 'border-[#e2e8f0] bg-[#f8fafc] text-[#334155] hover:border-[#bae6fd] hover:text-[#0f172a]'}`}>
                <Package size={24} />
                <span>Euro-Palette</span>
              </button>
            </div>

            <div className="flex-1 overflow-hidden flex flex-col">
              <h3 className="text-xs font-semibold text-slate-500 mb-3">System Inventory (BOM)</h3>
              <div className="mb-3 p-3 bg-white border border-[#e2e8f0] rounded-lg">
                <div className="text-[11px] font-semibold text-slate-500 mb-1">Gesamtabmessungen</div>
                <div className="text-sm text-slate-700">
                  B {stats.dimensions.width.toFixed(3)} m | H {stats.dimensions.height.toFixed(3)} m | T {stats.dimensions.depth.toFixed(3)} m
                </div>
              </div>
              <div className="flex-1 overflow-y-auto space-y-2 pr-2">
                <div className="flex items-center justify-between p-3 bg-white border border-[#e2e8f0] rounded-lg">
                  <div className="text-xs font-semibold text-[#1e293b]">Main Frame (75mm)</div>
                  <span className="text-xs text-[#0284c7] font-semibold">x{stats.elements}</span>
                </div>
              </div>
            </div>
          </div>
        </aside>

      </div>
    </div>
  );
}