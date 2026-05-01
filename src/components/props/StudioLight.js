
import React, { useState } from 'react';
import { PivotControls } from '@react-three/drei';
import * as THREE from 'three';

export default function StudioLight({ position, color = '#ffffff', intensity = 10, angle = 0.6 }) {
  const [target] = useState(() => new THREE.Object3D());

  return (
    <group position={position}>
      <PivotControls 
        anchor={[0, 0, 0]} 
        depthTest={false} 
        lineWidth={2} 
        scale={0.4} 
        activeAxes={[true, true, true]}
        rotationAxes={[true, true, true]}
        disableScaling={true}
        disableSliders={true}
      >
        <group>
          {/* Light Housing */}
          <mesh position={[0, 0, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.15, 0.1, 0.3]} />
            <meshStandardMaterial color="#222" metalness={0.8} roughness={0.2} />
          </mesh>
          
          {/* Back Cover */}
          <mesh position={[0, 0, 0.15]} rotation={[Math.PI / 2, 0, 0]}>
            <sphereGeometry args={[0.1, 16, 16, 0, Math.PI * 2, 0, Math.PI / 2]} />
            <meshStandardMaterial color="#111" />
          </mesh>

          {/* Glowing Face */}
          <mesh position={[0, 0, -0.16]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.14, 0.14, 0.01]} />
            <meshStandardMaterial color={color} emissive={color} emissiveIntensity={intensity > 0 ? 1 : 0} />
          </mesh>
          
          {/* Light Source */}
          <spotLight
            position={[0, 0, -0.17]}
            angle={angle}
            penumbra={0.5}
            intensity={intensity}
            color={color}
            castShadow
            distance={20}
            target={target}
          />
          {/* Target attached to the local group so it moves/rotates with it */}
          <primitive object={target} position={[0, 0, -5]} />
        </group>
      </PivotControls>
    </group>
  );
}
