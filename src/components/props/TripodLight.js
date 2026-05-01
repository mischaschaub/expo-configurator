import React, { useRef, useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';

export default function TripodLight({ position, color = '#ffffff', intensity = 10 }) {
  const lightRef = useRef();
  const targetRef = useRef();
  const { scene } = useThree();

  useEffect(() => {
    if (lightRef.current && targetRef.current) {
      lightRef.current.target = targetRef.current;
      // Target muss zur Szene hinzugefügt werden, damit es funktioniert
      scene.add(targetRef.current);
      return () => {
        scene.remove(targetRef.current);
      };
    }
  }, [scene]);

  return (
    <group position={position}>
      {/* Tripod Legs */}
      <mesh position={[-0.2, 0.5, -0.2]} rotation={[0.2, 0, 0.2]}>
        <cylinderGeometry args={[0.015, 0.015, 1.05]} />
        <meshStandardMaterial color="#222" metalness={0.8} roughness={0.2} />
      </mesh>
      <mesh position={[0.2, 0.5, -0.2]} rotation={[0.2, 0, -0.2]}>
        <cylinderGeometry args={[0.015, 0.015, 1.05]} />
        <meshStandardMaterial color="#222" metalness={0.8} roughness={0.2} />
      </mesh>
      <mesh position={[0, 0.5, 0.25]} rotation={[-0.2, 0, 0]}>
        <cylinderGeometry args={[0.015, 0.015, 1.05]} />
        <meshStandardMaterial color="#222" metalness={0.8} roughness={0.2} />
      </mesh>

      {/* Center Pole */}
      <mesh position={[0, 1.2, 0]}>
        <cylinderGeometry args={[0.02, 0.02, 1.2]} />
        <meshStandardMaterial color="#111" metalness={0.9} roughness={0.1} />
      </mesh>
      
      {/* Connector / Joint */}
      <mesh position={[0, 1.8, 0]}>
        <sphereGeometry args={[0.05]} />
        <meshStandardMaterial color="#111" />
      </mesh>

      {/* Light Head */}
      <group position={[0, 1.8, 0]} rotation={[-Math.PI / 4, 0, 0]}>
        <mesh position={[0, 0.1, 0]}>
          <cylinderGeometry args={[0.15, 0.1, 0.2]} />
          <meshStandardMaterial color="#333" />
        </mesh>
        
        {/* Glowing Face */}
        <mesh position={[0, 0.21, 0]}>
          <cylinderGeometry args={[0.14, 0.14, 0.01]} />
          <meshStandardMaterial color={color} emissive={color} emissiveIntensity={intensity > 0 ? 1 : 0} />
        </mesh>
        
        {/* Light Source */}
        <spotLight
          ref={lightRef}
          position={[0, 0.22, 0]}
          angle={0.6}
          penumbra={0.5}
          intensity={intensity}
          color={color}
          castShadow
          distance={15}
        />
        {/* Dummy object for light target, positioned in front of the light */}
        <object3D ref={targetRef} position={[0, 5, 0]} />
      </group>
    </group>
  );
}
