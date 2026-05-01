import React from 'react';
import { PivotControls } from '@react-three/drei';

export default function Mannikin({ position = [0, 0, 0] }) {
  return (
    <group position={position}>
      <PivotControls 
        anchor={[0, 0, 0]} 
        depthTest={false} 
        lineWidth={2} 
        scale={0.5}
        activeAxes={[true, false, true]}
        disableRotations={true}
        disableScaling={true}
        disableSliders={true}
      >
      {/* Kopf */}
      <mesh position={[0, 1.75, 0]}>
        <sphereGeometry args={[0.1, 16, 16]} />
        <meshStandardMaterial color="#888888" />
      </mesh>
      
      {/* Rumpf */}
      <mesh position={[0, 1.25, 0]}>
        <cylinderGeometry args={[0.15, 0.12, 0.7, 16]} />
        <meshStandardMaterial color="#888888" />
      </mesh>
      
      {/* Beine */}
      <mesh position={[-0.07, 0.45, 0]}>
        <cylinderGeometry args={[0.05, 0.04, 0.9, 16]} />
        <meshStandardMaterial color="#888888" />
      </mesh>
      
      <mesh position={[0.07, 0.45, 0]}>
        <cylinderGeometry args={[0.05, 0.04, 0.9, 16]} />
        <meshStandardMaterial color="#888888" />
      </mesh>
      </PivotControls>
    </group>
  );
}
