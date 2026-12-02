import { useRef, useMemo, useEffect } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { liveRefs, useHandWallStore } from '@/store/useHandWallStore'
import type { StrokePoint } from '@/types/handwall'

const MAX_SPARKS = 160
const SPARK_LIFETIME = 0.75

interface Particle {
  position: THREE.Vector3
  velocity: THREE.Vector3
  life: number
  maxLife: number
  active: boolean
}

function FingertipSparks({ color, cap }: { color: string; cap: number }) {
  const pointsRef = useRef<THREE.Points>(null)
  const particles = useRef<Particle[]>([])
  const prevCursor = useRef(new THREE.Vector3())
  const tmpCursor = useMemo(() => new THREE.Vector3(), [])
  const colorObj = useMemo(
    () => new THREE.Color(color === 'aurora' ? '#00F0FF' : color),
    [color]
  )

  const posAttr = useMemo(() => {
    const arr = new Float32Array(MAX_SPARKS * 3)
    for (let i = 0; i < MAX_SPARKS; i++) arr[i * 3 + 1] = -1000
    const attr = new THREE.BufferAttribute(arr, 3)
    attr.setUsage(THREE.DynamicDrawUsage)
    return attr
  }, [])

  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', posAttr)
    return g
  }, [posAttr])

  const mat = useMemo(
    () =>
      new THREE.PointsMaterial({
        color: colorObj,
        size: 0.045,
        transparent: true,
        opacity: 0.9,
        sizeAttenuation: true,
        toneMapped: false,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    [colorObj]
  )

  useEffect(() => {
    particles.current = Array.from({ length: MAX_SPARKS }, () => ({
      position: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      life: 0,
      maxLife: SPARK_LIFETIME,
      active: false,
    }))
    return () => {
      geo.dispose()
    }
  }, [geo])

  useEffect(() => {
    return () => {
      mat.dispose()
    }
  }, [mat])

  useFrame((_, delta) => {
    if (!pointsRef.current) return
    const isDrawing = liveRefs.isDrawing
    const { x, y, z } = liveRefs.cursor3d
    tmpCursor.set(x, y, z)
    const moved = tmpCursor.distanceTo(prevCursor.current) > 0.008

    if (isDrawing && moved) {
      let emitted = 0
      const emitMax = cap < 64 ? 2 : 4
      for (let i = 0; i < cap && emitted < emitMax; i++) {
        const p = particles.current[i]
        if (!p.active) {
          p.position.copy(tmpCursor)
          p.velocity.set(
            (Math.random() - 0.5) * 0.08,
            Math.random() * 0.06 + 0.02,
            (Math.random() - 0.5) * 0.08
          )
          p.life = SPARK_LIFETIME
          p.active = true
          emitted++
        }
      }
    }
    prevCursor.current.copy(tmpCursor)

    const posArr = posAttr.array as Float32Array
    for (let i = 0; i < MAX_SPARKS; i++) {
      const p = particles.current[i]
      if (p.active) {
        p.life -= delta
        p.position.addScaledVector(p.velocity, delta * 60)
        p.velocity.y -= delta * 0.05
        posArr[i * 3] = p.position.x
        posArr[i * 3 + 1] = p.position.y
        posArr[i * 3 + 2] = p.position.z
        if (p.life <= 0) p.active = false
      } else {
        posArr[i * 3] = 0
        posArr[i * 3 + 1] = -1000
        posArr[i * 3 + 2] = 0
      }
    }
    posAttr.needsUpdate = true
  })

  return <points ref={pointsRef} geometry={geo} material={mat} frustumCulled={false} />
}

function ShatterBurst({
  points,
  color,
  onComplete,
}: {
  points: StrokePoint[]
  color: string
  onComplete: () => void
}) {
  const ref = useRef<THREE.Points>(null)
  const lifeRef = useRef(0.75)
  const completedRef = useRef(false)
  const count = Math.max(1, Math.min(points.length, 256))

  const { posAttr, initPositions, velocities, geo } = useMemo(() => {
    const arr = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      const pt = points[i % points.length]
      arr[i * 3] = pt.x
      arr[i * 3 + 1] = pt.y
      arr[i * 3 + 2] = pt.z
    }
    const init = arr.slice()
    const vels = Array.from({ length: count }, () =>
      new THREE.Vector3(
        (Math.random() - 0.5) * 0.55,
        Math.random() * 0.35 + 0.08,
        (Math.random() - 0.5) * 0.55
      )
    )
    const attr = new THREE.BufferAttribute(arr, 3)
    attr.setUsage(THREE.DynamicDrawUsage)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', attr)
    return { posAttr: attr, initPositions: init, velocities: vels, geo: g }
  }, [count, points])

  const mat = useMemo(
    () =>
      new THREE.PointsMaterial({
        color: new THREE.Color(color === 'aurora' ? '#FF2E93' : color),
        size: 0.06,
        transparent: true,
        opacity: 0.95,
        sizeAttenuation: true,
        toneMapped: false,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    [color]
  )

  useEffect(() => {
    return () => {
      geo.dispose()
      mat.dispose()
    }
  }, [geo, mat])

  useFrame((_, delta) => {
    if (completedRef.current) return
    lifeRef.current -= delta
    if (lifeRef.current <= 0) {
      completedRef.current = true
      onComplete()
      return
    }
    const arr = posAttr.array as Float32Array
    const t = Math.max(0, lifeRef.current / 0.75)
    const elapsed = 1 - t
    for (let i = 0; i < count; i++) {
      arr[i * 3] = initPositions[i * 3] + velocities[i].x * elapsed * 2.2
      arr[i * 3 + 1] = initPositions[i * 3 + 1] + velocities[i].y * elapsed * 2.2 - elapsed * elapsed * 0.4
      arr[i * 3 + 2] = initPositions[i * 3 + 2] + velocities[i].z * elapsed * 2.2
    }
    posAttr.needsUpdate = true
    mat.opacity = t * 0.95
  })

  return <points ref={ref} geometry={geo} material={mat} frustumCulled={false} />
}

export function ParticleTrailSystem() {
  const activeColor = useHandWallStore((s) => s.activeColor)
  const shatterBursts = useHandWallStore((s) => s.shatterBursts)
  const removeShatterBurst = useHandWallStore((s) => s.removeShatterBurst)
  const lowPerfMode = useHandWallStore((s) => s.lowPerfMode)
  const studioParticleCount = useHandWallStore((s) => s.deviceProfile.studioParticleCount)
  const sparkCap = Math.min(
    MAX_SPARKS,
    lowPerfMode ? Math.min(30, studioParticleCount) : studioParticleCount
  )

  return (
    <group>
      <FingertipSparks color={activeColor} cap={sparkCap} />
      {shatterBursts.map((burst) => (
        <ShatterBurst
          key={burst.id}
          points={burst.points}
          color={burst.color}
          onComplete={() => removeShatterBurst(burst.id)}
        />
      ))}
    </group>
  )
}
