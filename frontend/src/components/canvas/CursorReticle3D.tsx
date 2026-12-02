import { useRef, useMemo, useEffect } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { liveRefs, useHandWallStore } from '@/store/useHandWallStore'

const GESTURE_RING_COLORS: Record<string, string> = {
  SWITCH_COLOR: '#FF2E93',
  UNDO_STROKE: '#FFB800',
  CLEAR_CANVAS: '#FF3B3B',
}

const HOLD_RING_VERT = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

const HOLD_RING_FRAG = `
  uniform float uProgress;
  uniform vec3 uColor;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv - vec2(0.5);
    float angle = atan(p.x, p.y);
    if (angle < 0.0) angle += 6.28318530718;
    float norm = angle / 6.28318530718;
    if (norm > uProgress) discard;
    gl_FragColor = vec4(uColor * 2.0, 0.95);
  }
`

export function CursorReticle3D() {
  const coreRef = useRef<THREE.Mesh>(null)
  const haloRef = useRef<THREE.Mesh>(null)
  const ringRef = useRef<THREE.Mesh>(null)
  const groupRef = useRef<THREE.Group>(null)
  const activeColor = useHandWallStore((s) => s.activeColor)

  const crosshairGeo = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute(
      'position',
      new THREE.BufferAttribute(
        new Float32Array([
          -0.085, 0, 0, -0.03, 0, 0,
          0.03, 0, 0, 0.085, 0, 0,
          0, -0.085, 0, 0, -0.03, 0,
          0, 0.03, 0, 0, 0.085, 0,
        ]),
        3
      )
    )
    return g
  }, [])

  const ringUniforms = useMemo(
    () => ({
      uProgress: { value: 0 },
      uColor: { value: new THREE.Color('#FFB800') },
    }),
    []
  )

  useEffect(() => {
    return () => {
      crosshairGeo.dispose()
    }
  }, [crosshairGeo])

  useFrame(({ clock }) => {
    if (!groupRef.current) return

    const { x, y, z } = liveRefs.cursor3d
    groupRef.current.position.set(x, y, z)

    const isDrawing = liveRefs.isDrawing
    const holdProgress = liveRefs.holdProgress
    const gesture = liveRefs.gesture

    if (coreRef.current) {
      const scale = isDrawing
        ? 1.35 + Math.sin(clock.elapsedTime * 10) * 0.12
        : 1.0 + Math.sin(clock.elapsedTime * 3) * 0.08
      coreRef.current.scale.setScalar(scale)

      const mat = coreRef.current.material as THREE.MeshStandardMaterial
      const resolvedColor = activeColor === 'aurora' ? '#00F0FF' : activeColor
      mat.emissive.set(resolvedColor)
      mat.color.set(resolvedColor)
      mat.emissiveIntensity = isDrawing ? 3.5 : 2.2
    }

    if (haloRef.current) {
      const hMat = haloRef.current.material as THREE.MeshStandardMaterial
      hMat.opacity = isDrawing ? 0.24 : 0.12
    }

    if (ringRef.current) {
      const visible = holdProgress > 0.01
      ringRef.current.visible = visible
      if (visible) {
        const ringColor = GESTURE_RING_COLORS[gesture] || '#FFB800'
        ringUniforms.uProgress.value = holdProgress
        ringUniforms.uColor.value.set(ringColor)
      }
    }
  })

  const resolvedColor = activeColor === 'aurora' ? '#00F0FF' : activeColor

  return (
    <group ref={groupRef}>
      <mesh ref={coreRef}>
        <sphereGeometry args={[0.016, 12, 12]} />
        <meshStandardMaterial
          color={resolvedColor}
          emissive={resolvedColor}
          emissiveIntensity={2.2}
          toneMapped={false}
        />
      </mesh>

      <mesh ref={haloRef}>
        <sphereGeometry args={[0.036, 12, 12]} />
        <meshStandardMaterial
          color={resolvedColor}
          emissive={resolvedColor}
          emissiveIntensity={1.0}
          toneMapped={false}
          transparent
          opacity={0.12}
          side={THREE.BackSide}
        />
      </mesh>

      <lineSegments geometry={crosshairGeo}>
        <lineBasicMaterial
          color={resolvedColor}
          transparent
          opacity={0.7}
          toneMapped={false}
        />
      </lineSegments>

      <mesh ref={ringRef} visible={false}>
        <ringGeometry args={[0.065, 0.09, 48]} />
        <shaderMaterial
          uniforms={ringUniforms}
          vertexShader={HOLD_RING_VERT}
          fragmentShader={HOLD_RING_FRAG}
          transparent
          depthWrite={false}
          side={THREE.DoubleSide}
          toneMapped={false}
        />
      </mesh>
    </group>
  )
}
