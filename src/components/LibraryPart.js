import React, { useEffect, useMemo, useCallback, useRef } from 'react';
import { useGLTF, TransformControls } from '@react-three/drei';

const TOUCH_HOLD_DELETE_MS = 550;
const TOUCH_HOLD_MOVE_CANCEL_PX2 = 14 * 14;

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

const LibraryPartContent = ({ part, onRightClick, onSelect, withTransformControl, getClientPoint, touchHoldDisabled }) => {
  const { scene } = useGLTF(part.glbUrl);
  const clonedScene = useMemo(() => scene.clone(true), [scene]);

  const hold = useTouchHoldDelete(
    getClientPoint,
    (e) => onRightClick?.(e),
    { disabled: !!touchHoldDisabled || !onRightClick }
  );

  useEffect(() => {
    clonedScene.traverse((child) => {
      if (!child?.isMesh || !child.material) return;
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      const nextMaterials = materials.map((material) => {
        const nextMaterial = material.clone();
        if (part.color && nextMaterial?.color) {
          nextMaterial.color.set(part.color);
        }
        return nextMaterial;
      });
      child.material = Array.isArray(child.material) ? nextMaterials : nextMaterials[0];
      child.castShadow = true;
      child.receiveShadow = true;
    });
  }, [clonedScene, part.color]);

  const modelNode = (
    <primitive
      object={clonedScene}
      position={part.position}
      scale={part.scale || 1}
      onContextMenu={onRightClick}
      onClick={(event) => {
        event.stopPropagation();
        if (onSelect) onSelect(event);
      }}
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

  return withTransformControl ? (
    <TransformControls mode="translate">{modelNode}</TransformControls>
  ) : (
    modelNode
  );
};

const LibraryPart = ({ part, onRightClick, onSelect, withTransformControl = false, getClientPoint, touchHoldDisabled = false }) => {
  if (!part?.glbUrl) {
    return null;
  }

  return (
    <LibraryPartContent
      part={part}
      onRightClick={onRightClick}
      onSelect={onSelect}
      withTransformControl={withTransformControl}
      getClientPoint={getClientPoint}
      touchHoldDisabled={touchHoldDisabled}
    />
  );
};

export default LibraryPart;
