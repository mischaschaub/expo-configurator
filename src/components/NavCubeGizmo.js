import * as React from 'react';
import * as THREE from 'three';
import { useThree, useFrame } from '@react-three/fiber';
import { Hud, OrthographicCamera, useGLTF } from '@react-three/drei';

const NAV_CUBE_URL = `${process.env.PUBLIC_URL || ''}/NaviCube.glb`;
const Y_AXIS = new THREE.Vector3(0, 1, 0);
/** Zielgröße der Bounding-Box in HUD-Einheiten (ähnlich GizmoViewcube). */
const TARGET_NAV_SIZE = 56;

function dominantFaceFromVector(v) {
  const ax = Math.abs(v.x);
  const ay = Math.abs(v.y);
  const az = Math.abs(v.z);
  if (ax >= ay && ax >= az) return v.x > 0 ? 'right' : 'left';
  if (ay >= ax && ay >= az) return v.y > 0 ? 'top' : 'bottom';
  return v.z > 0 ? 'front' : 'back';
}

const _triA = new THREE.Vector3();
const _triB = new THREE.Vector3();
const _triC = new THREE.Vector3();

function pickFaceFromHit(hit, syncGroup, hudCamera) {
  if (!hit?.point || !syncGroup) return null;
  syncGroup.updateWorldMatrix(true, true);
  hit.object.updateWorldMatrix(true, true);

  const invSyncWorld = new THREE.Matrix4().copy(syncGroup.matrixWorld).invert();

  let nWorld;
  if (hit.normal && hit.normal.lengthSq() > 1e-10) {
    /** Shading-Normale, vom Raycaster zur Kamera ausgerichtet — unterscheidet echte Würzelflächen. */
    nWorld = hit.normal.clone().transformDirection(hit.object.matrixWorld).normalize();
  } else if (hit.face && hit.object.geometry?.attributes?.position) {
    const pos = hit.object.geometry.attributes.position;
    _triA.fromBufferAttribute(pos, hit.face.a);
    _triB.fromBufferAttribute(pos, hit.face.b);
    _triC.fromBufferAttribute(pos, hit.face.c);
    const nObj = new THREE.Vector3();
    THREE.Triangle.getNormal(_triA, _triB, _triC, nObj);
    nWorld = nObj.transformDirection(hit.object.matrixWorld).normalize();
    if (hudCamera?.isCamera) {
      const camPos = new THREE.Vector3().setFromMatrixPosition(hudCamera.matrixWorld);
      const toCam = camPos.sub(hit.point).normalize();
      if (nWorld.dot(toCam) < 0) nWorld.negate();
    }
  } else {
    /** Ohne Normale: lokaler Oberflächenpunkt (funktioniert nur zuverlässig, wenn alle Flächen klickbar sind). */
    const lp = hit.point.clone();
    syncGroup.worldToLocal(lp);
    return dominantFaceFromVector(lp);
  }

  const nSync = nWorld.clone().transformDirection(invSyncWorld).normalize();
  return dominantFaceFromVector(nSync);
}

function prepareNavScene(gltfScene) {
  const root = gltfScene.clone(true);
  root.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(root);
  const c = box.getCenter(new THREE.Vector3());
  root.position.sub(c);
  const size = box.getSize(new THREE.Vector3());
  const max = Math.max(size.x, size.y, size.z, 1e-6);
  root.scale.setScalar(TARGET_NAV_SIZE / max);
  return root;
}

/**
 * Navigations-Würfel aus NaviCube.glb im Screen-HUD (vgl. drei GizmoHelper).
 * mainCamera muss von außen kommen: im Hud-Portal ist useThree().camera die HUD-Orthokamera.
 */
export function NavCubeGizmo({
  mainCamera,
  cameraView,
  orbitControlsRef,
  setCameraPreset,
  onBeginOrbitDrag,
  dragThresholdPx = 8,
  margin = [88, 72],
}) {
  const size = useThree((s) => s.size);
  const gl = useThree((s) => s.gl);
  const syncRef = React.useRef(null);
  const quatInv = React.useRef(new THREE.Quaternion());
  const qY180 = React.useRef(new THREE.Quaternion());
  const quatNav = React.useRef(new THREE.Quaternion());
  const ptrRef = React.useRef({ active: false, x0: 0, y0: 0, px: 0, py: 0, dragged: false });
  const lastHitRef = React.useRef(null);
  const hudCameraRef = React.useRef(null);

  const { scene: src } = useGLTF(NAV_CUBE_URL);
  const scene = React.useMemo(() => prepareNavScene(src), [src]);

  useFrame(() => {
    if (!mainCamera?.quaternion || !syncRef.current) return;
    quatInv.current.copy(mainCamera.quaternion).invert();
    if (cameraView === 'top' || cameraView === 'bottom') {
      qY180.current.setFromAxisAngle(Y_AXIS, Math.PI);
      quatNav.current.copy(qY180.current).multiply(quatInv.current);
    } else {
      quatNav.current.copy(quatInv.current);
    }
    syncRef.current.quaternion.copy(quatNav.current);
  });

  const [mx, my] = margin;
  const posX = size.width / 2 - mx;
  const posY = size.height / 2 - my;

  const onPointerDown = React.useCallback(
    (e) => {
      e.stopPropagation();
      lastHitRef.current = e.intersections[0] || null;
      ptrRef.current = {
        active: true,
        x0: e.clientX,
        y0: e.clientY,
        px: e.clientX,
        py: e.clientY,
        dragged: false,
      };
      try {
        gl.domElement?.setPointerCapture?.(e.pointerId);
      } catch (err) {
        /* ignore */
      }
    },
    [gl],
  );

  const onPointerMove = React.useCallback(
    (e) => {
      const d = ptrRef.current;
      if (!d.active) return;
      e.stopPropagation();
      if (e.intersections?.length) lastHitRef.current = e.intersections[0];
      const dx = e.clientX - d.px;
      const dy = e.clientY - d.py;
      d.px = e.clientX;
      d.py = e.clientY;
      if (!d.dragged) {
        if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) <= dragThresholdPx) return;
        d.dragged = true;
        onBeginOrbitDrag?.();
      }
      const ctrl = orbitControlsRef.current;
      if (!ctrl) return;
      /** OrbitControls mit enableDamping wenden pro update() nur ~dampingFactor der Delta-Rotation an; ohne höheren Faktor bleibt der HUD-Würfel fast unbeweglich. */
      const damp = typeof ctrl.dampingFactor === 'number' ? ctrl.dampingFactor : 0.08;
      const rotScale = ctrl.enableDamping ? Math.min(1 / Math.max(damp, 0.01), 20) : 1;
      if (typeof ctrl.rotateLeft === 'function') {
        ctrl.rotateLeft(dx * 0.006 * rotScale);
        ctrl.rotateUp(-dy * 0.006 * rotScale);
      } else {
        const el = ctrl.domElement;
        const h = el && el.clientHeight > 0 ? el.clientHeight : 600;
        const rs = ctrl.rotateSpeed ?? 1;
        const angleLeft = ((2 * Math.PI * dx * rs) / h) * rotScale;
        const angleUp = ((2 * Math.PI * dy * rs) / h) * rotScale;
        if (typeof ctrl.getAzimuthalAngle === 'function' && typeof ctrl.setAzimuthalAngle === 'function') {
          ctrl.setAzimuthalAngle(ctrl.getAzimuthalAngle() + angleLeft);
        }
        if (typeof ctrl.getPolarAngle === 'function' && typeof ctrl.setPolarAngle === 'function') {
          ctrl.setPolarAngle(ctrl.getPolarAngle() - angleUp);
        }
      }
      ctrl.update();
    },
    [orbitControlsRef, dragThresholdPx, onBeginOrbitDrag],
  );

  const finishPointer = React.useCallback(
    (e, applyFaceClick) => {
      try {
        if (gl.domElement?.releasePointerCapture) {
          gl.domElement.releasePointerCapture(e.pointerId);
        }
      } catch (err) {
        /* ignore */
      }
      const d = ptrRef.current;
      const wasDrag = d.dragged;
      const hit =
        e.intersections && e.intersections.length > 0 ? e.intersections[0] : lastHitRef.current;
      ptrRef.current = { active: false, x0: 0, y0: 0, px: 0, py: 0, dragged: false };
      lastHitRef.current = null;
      e.stopPropagation();
      if (applyFaceClick !== false && !wasDrag && hit && syncRef.current) {
        const face = pickFaceFromHit(hit, syncRef.current, hudCameraRef.current);
        if (face) setCameraPreset(face);
      }
    },
    [gl, setCameraPreset],
  );

  const onPointerUp = React.useCallback((e) => finishPointer(e, true), [finishPointer]);
  const onPointerCancel = React.useCallback((e) => finishPointer(e, false), [finishPointer]);

  return (
    <Hud renderPriority={1}>
      <OrthographicCamera ref={hudCameraRef} makeDefault position={[0, 0, 200]} near={0.1} far={2000} />
      <ambientLight intensity={1.15} />
      <directionalLight position={[3, 5, 6]} intensity={0.9} />
      <group position={[posX, posY, 0]}>
        <group ref={syncRef}>
          <primitive
            object={scene}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
          />
        </group>
      </group>
    </Hud>
  );
}

export function NavCubeGizmoHost(props) {
  const mainCamera = useThree((s) => s.camera);
  return <NavCubeGizmo {...props} mainCamera={mainCamera} />;
}

useGLTF.preload(NAV_CUBE_URL);
