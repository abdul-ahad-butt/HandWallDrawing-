import { useRef, useMemo, useEffect } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { useHandWallStore } from '@/store/useHandWallStore'

const MAX_DUST = 300

function AmbientDust({ count }: { count: number }) {
  const dustRef = useRef<THREE.Points>(null)

  const { positions, velocities } = useMemo(() => {
    const positions = new Float32Array(MAX_DUST * 3)
    const velocities = new Float32Array(MAX_DUST * 3)
    for (let i = 0; i < MAX_DUST; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 20
      positions[i * 3 + 1] = Math.random() * 6 - 1
      positions[i * 3 + 2] = (Math.random() - 0.5) * 20
      velocities[i * 3] = (Math.random() - 0.5) * 0.002
      velocities[i * 3 + 1] = Math.random() * 0.003 + 0.001
      velocities[i * 3 + 2] = (Math.random() - 0.5) * 0.002
    }
    return { positions, velocities }
  }, [])

  const posAttr = useMemo(() => {
    const attr = new THREE.BufferAttribute(positions, 3)
    attr.setUsage(THREE.DynamicDrawUsage)
    return attr
  }, [positions])

  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', posAttr)
    return g
  }, [posAttr])

  const mat = useMemo(
    () =>
      new THREE.PointsMaterial({
        color: '#00F0FF',
        size: 0.025,
        transparent: true,
        opacity: 0.3,
        sizeAttenuation: true,
        toneMapped: false,
      }),
    []
  )

  useEffect(() => {
    geo.setDrawRange(0, count)
  }, [geo, count])

  useEffect(() => {
    return () => {
      geo.dispose()
      mat.dispose()
    }
  }, [geo, mat])

  useFrame(() => {
    if (!dustRef.current) return
    const pos = posAttr.array as Float32Array
    for (let i = 0; i < count; i++) {
      pos[i * 3] += velocities[i * 3]
      pos[i * 3 + 1] += velocities[i * 3 + 1]
      pos[i * 3 + 2] += velocities[i * 3 + 2]
      if (pos[i * 3 + 1] > 5) pos[i * 3 + 1] = -1
    }
    posAttr.needsUpdate = true
  })

  return <points ref={dustRef} geometry={geo} material={mat} />
}

export function SpatialGridFloor() {
  const lowPerfMode = useHandWallStore((s) => s.lowPerfMode)
  const grid1Ref = useRef<THREE.GridHelper>(null)
  const grid2Ref = useRef<THREE.GridHelper>(null)
  const mat1Ref = useRef<THREE.LineBasicMaterial | null>(null)
  const mat2Ref = useRef<THREE.LineBasicMaterial | null>(null)

  const fogGeo = useMemo(() => new THREE.SphereGeometry(18, 16, 16), [])
  const fogMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#05070E',
        transparent: true,
        opacity: 0.08,
        side: THREE.BackSide,
      }),
    []
  )

  useEffect(() => {
    const g1 = grid1Ref.current
    const g2 = grid2Ref.current
    return () => {
      fogGeo.dispose()
      fogMat.dispose()
      g1?.dispose()
      g2?.dispose()
    }
  }, [fogGeo, fogMat])

  useFrame(({ clock }) => {
    const pulse = 0.3 + 0.1 * Math.sin(clock.elapsedTime * 0.5)
    if (mat1Ref.current) mat1Ref.current.opacity = pulse
    if (mat2Ref.current) mat2Ref.current.opacity = pulse * 0.5
  })

  return (
    <group>
      <gridHelper
        ref={grid1Ref}
        args={[50, 50, '#00F0FF', '#004A5A']}
        position={[0, -2.6, 0]}
        onUpdate={(self) => {
          const mats = Array.isArray(self.material) ? self.material : [self.material]
          mats.forEach((m, i) => {
            const mat = m as THREE.LineBasicMaterial
            mat.transparent = true
            mat.toneMapped = false
            if (i === 0) {
              mat.opacity = 0.35
              mat1Ref.current = mat
            } else {
              mat.opacity = 0.15
              mat2Ref.current = mat
            }
          })
        }}
      />
      <gridHelper
        ref={grid2Ref}
        args={[50, 10, '#8B5CF6', '#1A0A30']}
        position={[0, -2.595, 0]}
        onUpdate={(self) => {
          const mats = Array.isArray(self.material) ? self.material : [self.material]
          mats.forEach((m) => {
            const mat = m as THREE.LineBasicMaterial
            mat.transparent = true
            mat.toneMapped = false
            mat.opacity = 0.2
          })
        }}
      />
      <AmbientDust count={lowPerfMode ? 100 : MAX_DUST} />
      <mesh position={[0, -2, 0]} geometry={fogGeo} material={fogMat} />
    </group>
  )
}
