import { useRef, useMemo, useEffect } from 'react'
import { useFrame } from '@react-three/fiber'
import { Text } from '@react-three/drei'
import * as THREE from 'three'
import { liveRefs, useHandWallStore } from '@/store/useHandWallStore'
import type { Stroke3D, StrokeKind, TextStamp } from '@/types/handwall'

const MAX_ACTIVE_POINTS = 1024
const MAX_TUBE_SEGMENTS = 256
const RADIAL_SEGMENTS = 8
const RING_VERTS = RADIAL_SEGMENTS + 1
const MAX_VERTICES = (MAX_TUBE_SEGMENTS + 1) * RING_VERTS
const MAX_INDICES = MAX_TUBE_SEGMENTS * RADIAL_SEGMENTS * 6
const MIN_SAMPLE_DIST = 0.012 // crisp letter curves without excessive vertices

const AURORA_A = new THREE.Color('#00F0FF')
const AURORA_B = new THREE.Color('#8B5CF6')
const AURORA_C = new THREE.Color('#FF2E93')

function sampleAuroraColor(t: number, out: THREE.Color): THREE.Color {
  if (t < 0.5) {
    out.copy(AURORA_A).lerp(AURORA_B, t * 2.0)
  } else {
    out.copy(AURORA_B).lerp(AURORA_C, (t - 0.5) * 2.0)
  }
  return out
}

function applyAuroraVertexColors(
  geo: THREE.TubeGeometry,
  tubularSegments: number,
  radialSegments = RADIAL_SEGMENTS
) {
  const posAttr = geo.attributes.position
  const count = posAttr.count
  const ringVerts = radialSegments + 1
  const colors = new Float32Array(count * 3)
  const tmp = new THREE.Color()
  const hdrScale = 2.0

  for (let i = 0; i <= tubularSegments; i++) {
    const t = tubularSegments > 0 ? i / tubularSegments : 0
    sampleAuroraColor(t, tmp)
    const r = tmp.r * hdrScale
    const g = tmp.g * hdrScale
    const b = tmp.b * hdrScale
    for (let j = 0; j < ringVerts; j++) {
      const vIdx = i * ringVerts + j
      if (vIdx < count) {
        colors[vIdx * 3] = r
        colors[vIdx * 3 + 1] = g
        colors[vIdx * 3 + 2] = b
      }
    }
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
}

function StrokeHalo({
  curve,
  tubularSegments,
  brushSize,
  color,
}: {
  curve: THREE.CatmullRomCurve3
  tubularSegments: number
  brushSize: number
  color: string
}) {
  const geo = useMemo(() => {
    try {
      return new THREE.TubeGeometry(curve, Math.min(tubularSegments, 96), brushSize * 2.0, 6, false)
    } catch {
      return new THREE.BufferGeometry()
    }
  }, [curve, tubularSegments, brushSize])

  const resolvedColor = color === 'aurora' ? '#8B5CF6' : color

  const mat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: resolvedColor,
        emissive: resolvedColor,
        emissiveIntensity: 0.55,
        toneMapped: false,
        transparent: true,
        opacity: 0.14,
        side: THREE.BackSide,
        depthWrite: false,
      }),
    [resolvedColor]
  )

  useEffect(() => {
    return () => {
      geo.dispose()
    }
  }, [geo])

  useEffect(() => {
    return () => {
      mat.dispose()
    }
  }, [mat])

  return <mesh geometry={geo} material={mat} />
}

function CompletedStrokeMesh({
  stroke,
  radialSegments,
  enableHalo,
}: {
  stroke: Stroke3D
  radialSegments: number
  enableHalo: boolean
}) {
  const isAurora = stroke.color === 'aurora'
  const strokeKind: StrokeKind = stroke.strokeKind ?? 'neon'
  const tubularSegments = Math.min(Math.max(12, stroke.points.length * 3), 384)
  const firstPt = stroke.points[0]
  const lastPt = stroke.points[stroke.points.length - 1]

  const effectiveRadius =
    strokeKind === 'color'
      ? stroke.brushSize * 2.4
      : strokeKind === 'sketch'
        ? Math.max(0.008, stroke.brushSize * 0.72)
        : stroke.brushSize

  const curve = useMemo(() => {
    if (stroke.points.length < 2) return null
    const pts = stroke.points.map((p) => new THREE.Vector3(p.x, p.y, p.z))
    return new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5)
  }, [stroke.points])

  const geo = useMemo(() => {
    if (!curve) return new THREE.BufferGeometry()
    try {
      const g = new THREE.TubeGeometry(curve, tubularSegments, effectiveRadius, radialSegments, false)
      if (isAurora) {
        applyAuroraVertexColors(g, tubularSegments, radialSegments)
      }
      return g
    } catch {
      return new THREE.BufferGeometry()
    }
  }, [curve, tubularSegments, effectiveRadius, radialSegments, isAurora])

  const capGeo = useMemo(
    () => new THREE.SphereGeometry(effectiveRadius, 10, 10),
    [effectiveRadius]
  )

  const mat = useMemo(() => {
    const isColorTool = strokeKind === 'color'
    const isSketchTool = strokeKind === 'sketch'
    if (isAurora) {
      return new THREE.MeshBasicMaterial({
        vertexColors: true,
        toneMapped: false,
        transparent: true,
        opacity: isColorTool ? 0.34 : isSketchTool ? 0.88 : 0.98,
        depthWrite: !isColorTool,
      })
    }
    return new THREE.MeshStandardMaterial({
      color: stroke.color,
      emissive: stroke.color,
      emissiveIntensity: isColorTool ? 1.05 : isSketchTool ? 1.65 : 2.0,
      toneMapped: false,
      transparent: true,
      opacity: isColorTool ? 0.34 : isSketchTool ? 0.88 : 0.98,
      depthWrite: !isColorTool,
    })
  }, [isAurora, stroke.color, strokeKind])

  const startCapMat = useMemo(() => {
    const col = isAurora ? '#00F0FF' : stroke.color
    return new THREE.MeshStandardMaterial({
      color: col,
      emissive: col,
      emissiveIntensity: strokeKind === 'color' ? 1.0 : 2.0,
      toneMapped: false,
      transparent: strokeKind === 'color',
      opacity: strokeKind === 'color' ? 0.34 : 1.0,
      depthWrite: strokeKind !== 'color',
    })
  }, [isAurora, stroke.color, strokeKind])

  const endCapMat = useMemo(() => {
    const col = isAurora ? '#FF2E93' : stroke.color
    return new THREE.MeshStandardMaterial({
      color: col,
      emissive: col,
      emissiveIntensity: strokeKind === 'color' ? 1.0 : 2.0,
      toneMapped: false,
      transparent: strokeKind === 'color',
      opacity: strokeKind === 'color' ? 0.34 : 1.0,
      depthWrite: strokeKind !== 'color',
    })
  }, [isAurora, stroke.color, strokeKind])

  useEffect(() => {
    return () => {
      geo.dispose()
      capGeo.dispose()
    }
  }, [geo, capGeo])

  useEffect(() => {
    return () => {
      mat.dispose()
      startCapMat.dispose()
      endCapMat.dispose()
    }
  }, [mat, startCapMat, endCapMat])

  if (!curve || stroke.points.length < 2) return null

  return (
    <group>
      <mesh geometry={geo} material={mat} />
      <mesh
        position={[firstPt.x, firstPt.y, firstPt.z]}
        geometry={capGeo}
        material={startCapMat}
      />
      <mesh
        position={[lastPt.x, lastPt.y, lastPt.z]}
        geometry={capGeo}
        material={endCapMat}
      />
      {enableHalo && strokeKind === 'neon' && (
        <StrokeHalo
          curve={curve}
          tubularSegments={tubularSegments}
          brushSize={effectiveRadius}
          color={stroke.color}
        />
      )}
    </group>
  )
}

function TextStamp3D({ stamp }: { stamp: TextStamp }) {
  const resolved = stamp.color === 'aurora' ? '#00F0FF' : stamp.color
  return (
    <Text
      position={[stamp.x, stamp.y, stamp.z + 0.03]}
      fontSize={Math.max(0.2, Math.min(0.65, stamp.fontSize))}
      color={resolved}
      anchorX="center"
      anchorY="middle"
      textAlign="center"
      material-toneMapped={false}
    >
      {stamp.text}
    </Text>
  )
}

// Zero-GC, zero-re-render active stroke controller
export function NeonStrokeMesh() {
  const strokes = useHandWallStore((s) => s.strokes)
  const textStamps = useHandWallStore((s) => s.textStamps)
  const activeColor = useHandWallStore((s) => s.activeColor)
  const brushSize = useHandWallStore((s) => s.brushSize)
  const toolMode = useHandWallStore((s) => s.toolMode)
  const deviceProfile = useHandWallStore((s) => s.deviceProfile)
  const pushStroke = useHandWallStore((s) => s.pushStroke)

  const activeMeshRef = useRef<THREE.Mesh>(null)
  const startCapRef = useRef<THREE.Mesh>(null)
  const endCapRef = useRef<THREE.Mesh>(null)
  const activePointsRef = useRef<THREE.Vector3[]>([])
  const lastCursorRef = useRef<THREE.Vector3>(new THREE.Vector3())
  const wasDrawingRef = useRef(false)
  const strokeIdRef = useRef(0)

  const tmpCur = useMemo(() => new THREE.Vector3(), [])
  const tmpP = useMemo(() => new THREE.Vector3(), [])
  const tmpCol = useMemo(() => new THREE.Color(), [])
  const solidCol = useMemo(() => new THREE.Color(), [])

  const { activeGeo, posAttr, normAttr, colAttr } = useMemo(() => {
    const g = new THREE.BufferGeometry()
    const positions = new Float32Array(MAX_VERTICES * 3)
    const normals = new Float32Array(MAX_VERTICES * 3)
    const colors = new Float32Array(MAX_VERTICES * 3)
    const indices = new Uint16Array(MAX_INDICES)

    let ptr = 0
    for (let i = 0; i < MAX_TUBE_SEGMENTS; i++) {
      for (let j = 0; j < RADIAL_SEGMENTS; j++) {
        const a = i * RING_VERTS + j
        const b = (i + 1) * RING_VERTS + j
        const c = (i + 1) * RING_VERTS + (j + 1)
        const d = i * RING_VERTS + (j + 1)
        indices[ptr++] = a
        indices[ptr++] = b
        indices[ptr++] = d
        indices[ptr++] = b
        indices[ptr++] = c
        indices[ptr++] = d
      }
    }

    const pAttr = new THREE.BufferAttribute(positions, 3)
    pAttr.setUsage(THREE.DynamicDrawUsage)
    const nAttr = new THREE.BufferAttribute(normals, 3)
    nAttr.setUsage(THREE.DynamicDrawUsage)
    const cAttr = new THREE.BufferAttribute(colors, 3)
    cAttr.setUsage(THREE.DynamicDrawUsage)

    g.setAttribute('position', pAttr)
    g.setAttribute('normal', nAttr)
    g.setAttribute('color', cAttr)
    g.setIndex(new THREE.BufferAttribute(indices, 1))
    g.setDrawRange(0, 0)
    return { activeGeo: g, posAttr: pAttr, normAttr: nAttr, colAttr: cAttr }
  }, [])

  const activeCapGeo = useMemo(() => new THREE.SphereGeometry(1, 10, 10), [])
  const activeMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        toneMapped: false,
        transparent: true,
        opacity: 0.98,
      }),
    []
  )
  const capMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: new THREE.Color('#00F0FF').multiplyScalar(2.1),
        toneMapped: false,
      }),
    []
  )

  useEffect(() => {
    return () => {
      activeGeo.dispose()
      activeCapGeo.dispose()
      activeMat.dispose()
      capMat.dispose()
    }
  }, [activeGeo, activeCapGeo, activeMat, capMat])

  const commitActiveStroke = (zHint: number) => {
    if (activePointsRef.current.length >= 2) {
      const pts = activePointsRef.current.map((v) => ({ x: v.x, y: v.y, z: v.z }))
      const adaptBrush = Math.max(0.01, Math.min(0.065, brushSize + zHint * 0.004))
      const kind: StrokeKind =
        toolMode === 'sketch' ? 'sketch' : toolMode === 'color' ? 'color' : 'neon'
      pushStroke({
        id: `stroke-${Date.now()}-${++strokeIdRef.current}`,
        color: activeColor,
        points: pts,
        brushSize: adaptBrush,
        strokeKind: kind,
        createdAt: Date.now(),
      })
    }
    activePointsRef.current = []
    wasDrawingRef.current = false
    if (activeMeshRef.current) activeMeshRef.current.visible = false
    if (startCapRef.current) startCapRef.current.visible = false
    if (endCapRef.current) endCapRef.current.visible = false
    activeGeo.setDrawRange(0, 0)
  }

  useFrame(() => {
    if (liveRefs.cancelActiveStroke) {
      liveRefs.cancelActiveStroke = false
      activePointsRef.current = []
      wasDrawingRef.current = false
      if (activeMeshRef.current) activeMeshRef.current.visible = false
      if (startCapRef.current) startCapRef.current.visible = false
      if (endCapRef.current) endCapRef.current.visible = false
      activeGeo.setDrawRange(0, 0)
      return
    }

    if (liveRefs.breakActiveStroke) {
      liveRefs.breakActiveStroke = false
      commitActiveStroke(lastCursorRef.current.z)
      return
    }

    const isDrawing = liveRefs.isDrawing && toolMode !== 'keyboard'
    const { x, y, z } = liveRefs.cursor3d
    tmpCur.set(x, y, z)
    const dist = tmpCur.distanceTo(lastCursorRef.current)

    let dirty = false

    if (isDrawing) {
      if (!wasDrawingRef.current) {
        activePointsRef.current = [tmpCur.clone()]
        lastCursorRef.current.copy(tmpCur)
        wasDrawingRef.current = true
        dirty = true
      } else if (dist >= MIN_SAMPLE_DIST) {
        activePointsRef.current.push(tmpCur.clone())
        lastCursorRef.current.copy(tmpCur)
        if (activePointsRef.current.length > MAX_ACTIVE_POINTS) {
          activePointsRef.current.shift()
        }
        dirty = true
      }
    } else if (wasDrawingRef.current) {
      commitActiveStroke(z)
      lastCursorRef.current.copy(tmpCur)
    } else {
      lastCursorRef.current.copy(tmpCur)
    }

    const pts = activePointsRef.current
    if (dirty && pts.length >= 1) {
      const radius = Math.max(0.01, Math.min(0.065, brushSize + z * 0.004))
      const capColor = activeColor === 'aurora' ? '#00F0FF' : activeColor
      capMat.color.set(capColor).multiplyScalar(2.1)

      if (startCapRef.current) {
        startCapRef.current.position.copy(pts[0])
        startCapRef.current.scale.setScalar(radius)
        startCapRef.current.visible = true
      }
      if (endCapRef.current) {
        endCapRef.current.position.copy(pts[pts.length - 1])
        endCapRef.current.scale.setScalar(radius)
        endCapRef.current.visible = pts.length >= 2
      }

      if (pts.length >= 2 && activeMeshRef.current) {
        const segs = Math.min(MAX_TUBE_SEGMENTS, Math.max(8, pts.length * 4))
        const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5)
        const frames = curve.computeFrenetFrames(segs, false)
        const isAurora = activeColor === 'aurora'
        const hdrScale = 2.1

        if (!isAurora) {
          solidCol.set(activeColor)
        }

        const posArr = posAttr.array as Float32Array
        const normArr = normAttr.array as Float32Array
        const colArr = colAttr.array as Float32Array

        for (let i = 0; i <= segs; i++) {
          const t = i / segs
          curve.getPointAt(t, tmpP)
          const N = frames.normals[i]
          const B = frames.binormals[i]

          const c = isAurora ? sampleAuroraColor(t, tmpCol) : solidCol
          const cr = c.r * hdrScale
          const cg = c.g * hdrScale
          const cb = c.b * hdrScale

          for (let j = 0; j <= RADIAL_SEGMENTS; j++) {
            const theta = (j / RADIAL_SEGMENTS) * Math.PI * 2
            const sin = Math.sin(theta)
            const cos = -Math.cos(theta)
            const nx = cos * N.x + sin * B.x
            const ny = cos * N.y + sin * B.y
            const nz = cos * N.z + sin * B.z

            const vIdx = (i * RING_VERTS + j) * 3
            posArr[vIdx] = tmpP.x + radius * nx
            posArr[vIdx + 1] = tmpP.y + radius * ny
            posArr[vIdx + 2] = tmpP.z + radius * nz

            normArr[vIdx] = nx
            normArr[vIdx + 1] = ny
            normArr[vIdx + 2] = nz

            colArr[vIdx] = cr
            colArr[vIdx + 1] = cg
            colArr[vIdx + 2] = cb
          }
        }

        posAttr.needsUpdate = true
        normAttr.needsUpdate = true
        colAttr.needsUpdate = true
        activeGeo.setDrawRange(0, segs * RADIAL_SEGMENTS * 6)
        activeMeshRef.current.visible = true
      }
    }
  })

  return (
    <group>
      {strokes.map((stroke) => (
        <CompletedStrokeMesh
          key={stroke.id}
          stroke={stroke}
          radialSegments={deviceProfile.studioTubeRadialSegments}
          enableHalo={deviceProfile.activeTier !== 'low'}
        />
      ))}
      {textStamps.map((stamp) => (
        <TextStamp3D key={stamp.id} stamp={stamp} />
      ))}
      <mesh
        ref={activeMeshRef}
        geometry={activeGeo}
        material={activeMat}
        visible={false}
        frustumCulled={false}
      />
      <mesh
        ref={startCapRef}
        geometry={activeCapGeo}
        material={capMat}
        visible={false}
        frustumCulled={false}
      />
      <mesh
        ref={endCapRef}
        geometry={activeCapGeo}
        material={capMat}
        visible={false}
        frustumCulled={false}
      />
    </group>
  )
}
