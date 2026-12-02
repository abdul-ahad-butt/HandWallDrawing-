import { useRef, useMemo, useEffect } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { liveRefs, useHandWallStore } from '@/store/useHandWallStore'
import { projectNormalizedToARWorld } from '@/utils/arProjection'
import { toStudioWorld3D } from '@/vision/coordinateMapper'

const CONNECTIONS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
  [5, 9], [9, 13], [13, 17],
]

const TIP_INDICES = new Set([4, 8, 12, 16, 20])
const JOINT_COLOR = new THREE.Color('#8B5CF6')
const TIP_COLOR = new THREE.Color('#00F0FF')
const UP = new THREE.Vector3(0, 1, 0)

export function HolographicHandRig() {
  const showHandRig = useHandWallStore((s) => s.showHandRig)
  const viewMode = useHandWallStore((s) => s.viewMode)
  const { camera, size } = useThree()

  const groupRef = useRef<THREE.Group>(null)
  const jointsInstancedRef = useRef<THREE.InstancedMesh>(null)
  const bonesInstancedRef = useRef<THREE.InstancedMesh>(null)

  const jointGeo = useMemo(() => new THREE.SphereGeometry(0.018, 8, 8), [])
  const boneGeo = useMemo(() => new THREE.CylinderGeometry(0.005, 0.005, 1, 6), [])

  const jointMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: new THREE.Color('#ffffff'),
        toneMapped: false,
        transparent: true,
        opacity: viewMode === 'ar' ? 0.72 : 0.9,
      }),
    [viewMode]
  )

  const boneMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#00F0FF',
        toneMapped: false,
        transparent: true,
        opacity: viewMode === 'ar' ? 0.35 : 0.55,
      }),
    [viewMode]
  )

  const positions = useMemo(() => Array.from({ length: 21 }, () => new THREE.Vector3()), [])
  const dummy = useMemo(() => new THREE.Object3D(), [])
  const mid = useMemo(() => new THREE.Vector3(), [])
  const dir = useMemo(() => new THREE.Vector3(), [])
  const hdrTip = useMemo(() => TIP_COLOR.clone().multiplyScalar(1.8), [])
  const hdrJoint = useMemo(() => JOINT_COLOR.clone().multiplyScalar(1.5), [])

  useEffect(() => {
    const inst = jointsInstancedRef.current
    if (!inst) return
    for (let i = 0; i < 21; i++) {
      inst.setColorAt(i, TIP_INDICES.has(i) ? hdrTip : hdrJoint)
    }
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true
  }, [hdrTip, hdrJoint, showHandRig])

  useEffect(() => {
    return () => {
      jointGeo.dispose()
      boneGeo.dispose()
    }
  }, [jointGeo, boneGeo])

  useEffect(() => {
    return () => {
      jointMat.dispose()
      boneMat.dispose()
    }
  }, [jointMat, boneMat])

  useFrame(() => {
    if (!groupRef.current || !showHandRig) return
    const lms = viewMode === 'ar' && liveRefs.arMirroredLandmarks.length >= 21
      ? liveRefs.arMirroredLandmarks
      : liveRefs.landmarks

    if (!liveRefs.handDetected || lms.length < 21) {
      groupRef.current.visible = false
      return
    }
    groupRef.current.visible = true

    for (let i = 0; i < 21; i++) {
      const lm = lms[i]
      if (viewMode === 'ar') {
        const p = projectNormalizedToARWorld(
          lm.x,
          lm.y,
          lm.z,
          size.width,
          size.height,
          liveRefs.videoWidth,
          liveRefs.videoHeight
        )
        positions[i].set(p.x, p.y, p.z)
      } else {
        toStudioWorld3D(lm.x, lm.y, lm.z, camera, positions[i])
      }
    }

    const joints = jointsInstancedRef.current
    if (joints) {
      for (let i = 0; i < 21; i++) {
        dummy.position.copy(positions[i])
        dummy.quaternion.identity()
        dummy.scale.setScalar(TIP_INDICES.has(i) ? 1.3 : 0.85)
        dummy.updateMatrix()
        joints.setMatrixAt(i, dummy.matrix)
      }
      joints.instanceMatrix.needsUpdate = true
    }

    const bones = bonesInstancedRef.current
    if (bones) {
      for (let i = 0; i < CONNECTIONS.length; i++) {
        const [a, b] = CONNECTIONS[i]
        const pa = positions[a]
        const pb = positions[b]
        mid.addVectors(pa, pb).multiplyScalar(0.5)
        const len = pa.distanceTo(pb)
        dir.subVectors(pb, pa)
        if (len > 0.0001) {
          dir.divideScalar(len)
          dummy.quaternion.setFromUnitVectors(UP, dir)
        } else {
          dummy.quaternion.identity()
        }
        dummy.position.copy(mid)
        dummy.scale.set(1, len, 1)
        dummy.updateMatrix()
        bones.setMatrixAt(i, dummy.matrix)
      }
      bones.instanceMatrix.needsUpdate = true
    }
  })

  if (!showHandRig) return null

  return (
    <group ref={groupRef} visible={false}>
      <instancedMesh
        ref={jointsInstancedRef}
        args={[jointGeo, jointMat, 21]}
        frustumCulled={false}
      />
      <instancedMesh
        ref={bonesInstancedRef}
        args={[boneGeo, boneMat, CONNECTIONS.length]}
        frustumCulled={false}
      />
    </group>
  )
}
