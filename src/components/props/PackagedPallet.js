import React from 'react';
import { Edges, PivotControls } from '@react-three/drei';

export default function PackagedPallet({ position, volumeLiters }) {
  const v_m3 = volumeLiters / 1000;
  let w = 0, d = 0, h = 0;
  
  if (v_m3 > 0) {
    const s = Math.cbrt(v_m3);
    if (s <= 0.8) {
      w = s; d = s; h = s;
    } else {
      const w_h = Math.sqrt(v_m3 / 0.8);
      if (w_h <= 1.2) {
        d = 0.8; w = w_h; h = w_h;
      } else {
        d = 0.8; w = 1.2; h = v_m3 / 0.96;
      }
    }
  }

  const woodMat = <meshStandardMaterial color="#8b7355" roughness={0.9} />;
  const blockMat = <meshStandardMaterial color="#5c4a3d" roughness={0.9} />;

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
        <group>
          {/* Pallet Top Boards */}
          {[-0.35, -0.175, 0, 0.175, 0.35].map((z, i) => (
            <mesh key={`top-${i}`} position={[0, 0.13, z]} receiveShadow castShadow>
              <boxGeometry args={[1.2, 0.02, 0.1]} />{woodMat}
            </mesh>
          ))}
          {/* Pallet Cross Boards */}
          {[-0.55, 0, 0.55].map((x, i) => (
            <mesh key={`cross-${i}`} position={[x, 0.11, 0]} receiveShadow castShadow>
              <boxGeometry args={[0.1, 0.02, 0.8]} />{woodMat}
            </mesh>
          ))}
          {/* Pallet Blocks */}
          {[-0.55, 0, 0.55].map((x) => 
            [-0.35, 0, 0.35].map((z) => (
              <mesh key={`block-${x}-${z}`} position={[x, 0.06, z]} receiveShadow castShadow>
                <boxGeometry args={[0.1, 0.08, 0.1]} />{blockMat}
              </mesh>
            ))
          )}
          {/* Pallet Bottom Boards */}
          {[-0.35, 0, 0.35].map((z, i) => (
            <mesh key={`bot-${i}`} position={[0, 0.01, z]} receiveShadow castShadow>
              <boxGeometry args={[1.2, 0.02, 0.1]} />{woodMat}
            </mesh>
          ))}

          {/* Package Box (grows dynamically) */}
          {h > 0 && (
            <mesh position={[0, 0.14 + h / 2, 0]} receiveShadow castShadow>
              <boxGeometry args={[w, h, d]} />
              <meshStandardMaterial color="#c29b6e" roughness={0.8} />
              <Edges scale={1} threshold={15} color="#8b5a2b" />
            </mesh>
          )}
        </group>
      </PivotControls>
    </group>
  );
}
