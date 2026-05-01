import React, { useEffect, useMemo } from 'react';
import { useGLTF, TransformControls } from '@react-three/drei';

const LibraryPartContent = ({ part, onRightClick, onSelect, withTransformControl }) => {
  const { scene } = useGLTF(part.glbUrl);
  const clonedScene = useMemo(() => scene.clone(true), [scene]);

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
    />
  );

  return withTransformControl ? (
    <TransformControls mode="translate">{modelNode}</TransformControls>
  ) : (
    modelNode
  );
};

const LibraryPart = ({ part, onRightClick, onSelect, withTransformControl = false }) => {
  if (!part?.glbUrl) {
    return null;
  }

  return (
    <LibraryPartContent
      part={part}
      onRightClick={onRightClick}
      onSelect={onSelect}
      withTransformControl={withTransformControl}
    />
  );
};

export default LibraryPart;
