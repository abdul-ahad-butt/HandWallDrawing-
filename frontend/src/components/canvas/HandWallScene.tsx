import React, { useRef, useEffect, useState } from 'react'
import { Canvas, useThree, useFrame } from '@react-three/fiber'
import { PerformanceMonitor } from '@react-three/drei'
import { EffectComposer, Bloom } from '@react-three/postprocessing'
import * as THREE from 'three'

import { NeonStrokeMesh } from './NeonStrokeMesh'
import { HolographicHandRig } from './HolographicHandRig'
import { SpatialGridFloor } from './SpatialGridFloor'
import { ParticleTrailSystem } from './ParticleTrailSystem'
import { CursorReticle3D } from './CursorReticle3D'
import { useHandWallStore, liveRefs } from '@/store/useHandWallStore'
import {
  distanceToStudioZoom,
  studioZoomToDistance,
  toStudioWorld3D,
} from '@/vision/coordinateMapper'

const STUDIO_INIT_CAM = new THREE.Vector3(0, 1.5, 6.5)
const STUDIO_INIT_RADIUS = STUDIO_INIT_CAM.length()
const STUDIO_INIT_PHI = Math.acos(STUDIO_INIT_CAM.y / STUDIO_INIT_RADIUS)
const STUDIO_INIT_THETA = 0
const _studioCursorVec = new THREE.Vector3()

// --- Unified Mouse / Trackpad / Multi-Touch Air-Write & Orbit Controller ---
function PointerAndTouchController() {
  const { camera, gl } = useThree()
  const isMouseDown = useRef(false)
  const isRightDown = useRef(false)
  const lastMouse = useRef({ x: 0, y: 0 })

  const touchMode = useRef<'none' | 'draw' | 'pinch' | 'cooldown'>('none')
  const prevPinchDist = useRef(0)
  const prevPinchMid = useRef({ x: 0, y: 0 })

  useEffect(() => {
    const canvas = gl.domElement
    const raycaster = new THREE.Raycaster()
    const ndc = new THREE.Vector2()
    const planeNormal = new THREE.Vector3()
    const origin = new THREE.Vector3(0, 0, 0)
    const drawPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0)
    const hitPoint = new THREE.Vector3()

    const canPointerDrive = () => {
      const state = useHandWallStore.getState()
      return state.mouseMode || !liveRefs.handDetected
    }

    const canOrbit = () => {
      const state = useHandWallStore.getState()
      return state.viewMode === 'studio' || state.arInspectOrbit
    }

    const projectTo3D = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return
      ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1
      ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1
      camera.getWorldDirection(planeNormal)
      drawPlane.setFromNormalAndCoplanarPoint(planeNormal.negate(), origin)
      raycaster.setFromCamera(ndc, camera)
      if (raycaster.ray.intersectPlane(drawPlane, hitPoint)) {
        liveRefs.cursor3d = {
          x: hitPoint.x,
          y: hitPoint.y,
          z: hitPoint.z,
        }
      }
    }

    const onMouseDown = (e: MouseEvent) => {
      if (e.target !== canvas || !canPointerDrive()) return
      liveRefs.mouseActive = true
      projectTo3D(e.clientX, e.clientY)
      lastMouse.current = { x: e.clientX, y: e.clientY }

      if (e.button === 0 && !e.shiftKey) {
        isMouseDown.current = true
        liveRefs.isDrawing = true
        liveRefs.gesture = 'DRAW_3D'
        useHandWallStore.getState().setGestureState('DRAW_3D', 0)
      } else if ((e.button === 2 || (e.button === 0 && e.shiftKey)) && canOrbit()) {
        isRightDown.current = true
        liveRefs.isDrawing = false
        liveRefs.gesture = 'ORBIT_3D'
        useHandWallStore.getState().setGestureState('ORBIT_3D', 0)
      }
    }

    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 0 && isMouseDown.current) {
        isMouseDown.current = false
        liveRefs.isDrawing = false
        liveRefs.gesture = 'IDLE'
        useHandWallStore.getState().setGestureState('IDLE', 0)
      }
      if (e.button === 2 || isRightDown.current) {
        isRightDown.current = false
        liveRefs.gesture = 'IDLE'
        useHandWallStore.getState().setGestureState('IDLE', 0)
      }
    }

    const onMouseMove = (e: MouseEvent) => {
      if (!canPointerDrive()) return
      // Don't hijack cursor if hand tracking is actively locked on in browser/backend cam
      if (liveRefs.handDetected) return
      liveRefs.mouseActive = true
      const rect = canvas.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return

      if ((isRightDown.current || (isMouseDown.current && e.shiftKey)) && canOrbit()) {
        const dx = ((e.clientX - lastMouse.current.x) / rect.width) * 1.8
        const dy = ((e.clientY - lastMouse.current.y) / rect.height) * 1.8
        liveRefs.orbitDelta = {
          dx: liveRefs.orbitDelta.dx - dx,
          dy: liveRefs.orbitDelta.dy - dy,
        }
        liveRefs.isDrawing = false
        liveRefs.gesture = 'ORBIT_3D'
      } else {
        projectTo3D(e.clientX, e.clientY)
        if (isMouseDown.current) {
          liveRefs.isDrawing = true
          liveRefs.gesture = 'DRAW_3D'
        }
      }

      lastMouse.current = { x: e.clientX, y: e.clientY }
    }

    const onWheel = (e: WheelEvent) => {
      if (!canPointerDrive() || !canOrbit()) return
      liveRefs.zoomDelta += -e.deltaY * 0.0025
    }

    const getTouchMetrics = (touches: TouchList) => {
      const t0 = touches[0]
      const t1 = touches[1]
      return {
        dist: Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY),
        midX: (t0.clientX + t1.clientX) * 0.5,
        midY: (t0.clientY + t1.clientY) * 0.5,
      }
    }

    const onTouchStart = (e: TouchEvent) => {
      if (e.target !== canvas || !canPointerDrive()) return
      e.preventDefault()
      liveRefs.mouseActive = true

      if (e.touches.length === 1 && touchMode.current !== 'cooldown') {
        const t = e.touches[0]
        touchMode.current = 'draw'
        projectTo3D(t.clientX, t.clientY)
        liveRefs.isDrawing = true
        liveRefs.gesture = 'DRAW_3D'
        useHandWallStore.getState().setGestureState('DRAW_3D', 0)
      } else if (e.touches.length >= 2 && canOrbit()) {
        if (touchMode.current === 'draw') {
          liveRefs.cancelActiveStroke = true
        }
        touchMode.current = 'pinch'
        liveRefs.isDrawing = false
        const { dist, midX, midY } = getTouchMetrics(e.touches)
        prevPinchDist.current = dist
        prevPinchMid.current = { x: midX, y: midY }
        liveRefs.gesture = 'ZOOM_3D'
        useHandWallStore.getState().setGestureState('ZOOM_3D', 0)
      }
    }

    const onTouchMove = (e: TouchEvent) => {
      if (e.target !== canvas || !canPointerDrive()) return
      e.preventDefault()

      if (e.touches.length === 1 && touchMode.current === 'draw') {
        const t = e.touches[0]
        projectTo3D(t.clientX, t.clientY)
        liveRefs.isDrawing = true
        liveRefs.gesture = 'DRAW_3D'
      } else if (e.touches.length >= 2 && touchMode.current === 'pinch' && canOrbit()) {
        const rect = canvas.getBoundingClientRect()
        const { dist, midX, midY } = getTouchMetrics(e.touches)
        liveRefs.zoomDelta += (dist - prevPinchDist.current) * 0.014

        if (rect.width > 0 && rect.height > 0) {
          const dx = ((midX - prevPinchMid.current.x) / rect.width) * 1.8
          const dy = ((midY - prevPinchMid.current.y) / rect.height) * 1.8
          liveRefs.orbitDelta = {
            dx: liveRefs.orbitDelta.dx - dx,
            dy: liveRefs.orbitDelta.dy - dy,
          }
        }
        prevPinchDist.current = dist
        prevPinchMid.current = { x: midX, y: midY }
      }
    }

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length === 0) {
        touchMode.current = 'none'
        liveRefs.isDrawing = false
        liveRefs.gesture = 'IDLE'
        useHandWallStore.getState().setGestureState('IDLE', 0)
      } else if (e.touches.length === 1 && touchMode.current === 'pinch') {
        touchMode.current = 'cooldown'
        liveRefs.isDrawing = false
        liveRefs.gesture = 'IDLE'
      }
    }

    const onContextMenu = (e: Event) => e.preventDefault()

    canvas.addEventListener('mousedown', onMouseDown)
    window.addEventListener('mouseup', onMouseUp)
    window.addEventListener('mousemove', onMouseMove)
    canvas.addEventListener('wheel', onWheel, { passive: true })
    canvas.addEventListener('contextmenu', onContextMenu)
    canvas.addEventListener('touchstart', onTouchStart, { passive: false })
    canvas.addEventListener('touchmove', onTouchMove, { passive: false })
    canvas.addEventListener('touchend', onTouchEnd, { passive: true })
    canvas.addEventListener('touchcancel', onTouchEnd, { passive: true })

    return () => {
      canvas.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('mouseup', onMouseUp)
      window.removeEventListener('mousemove', onMouseMove)
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('contextmenu', onContextMenu)
      canvas.removeEventListener('touchstart', onTouchStart)
      canvas.removeEventListener('touchmove', onTouchMove)
      canvas.removeEventListener('touchend', onTouchEnd)
      canvas.removeEventListener('touchcancel', onTouchEnd)
      liveRefs.isDrawing = false
      liveRefs.mouseActive = false
      liveRefs.gesture = 'IDLE'
    }
  }, [camera, gl.domElement])

  return null
}

// --- Camera Controller: Locked AR Inspect / Free Camera-Plane-Aligned Orbit & Wide Studio Zoom (2.5..16.0) ---
function CameraRig() {
  const { camera, gl } = useThree()
  const viewMode = useHandWallStore((s) => s.viewMode)
  const arInspectOrbit = useHandWallStore((s) => s.arInspectOrbit)
  const cameraResetTrigger = useHandWallStore((s) => s.cameraResetTrigger)
  const studioZoom = useHandWallStore((s) => s.studioZoom)

  const phi = useRef(Math.PI / 2)
  const theta = useRef(0)
  const radius = useRef(studioZoomToDistance(studioZoom))
  const targetVec = useRef(new THREE.Vector3(0, 0, 6.5))
  const lastSyncedZoom = useRef(studioZoom)

  useEffect(() => {
    gl.setClearColor(new THREE.Color(viewMode === 'ar' ? '#000000' : '#05070E'), 1)
  }, [gl, viewMode])

  // Keep camera distance synced when Dock Zoom +/-/100% buttons or keys update studioZoom
  useEffect(() => {
    if (Math.abs(studioZoom - lastSyncedZoom.current) > 0.005) {
      radius.current = studioZoomToDistance(studioZoom)
      lastSyncedZoom.current = studioZoom
    }
  }, [studioZoom])

  useEffect(() => {
    if (viewMode === 'ar' && !arInspectOrbit) {
      phi.current = Math.PI / 2
      theta.current = 0
      radius.current = 5
      camera.position.set(0, 0, 5)
      camera.lookAt(0, 0, 0)
      if ((camera as THREE.PerspectiveCamera).fov !== 45) {
        ;(camera as THREE.PerspectiveCamera).fov = 45
        ;(camera as THREE.PerspectiveCamera).updateProjectionMatrix()
      }
      liveRefs.orbitDelta.dx = 0
      liveRefs.orbitDelta.dy = 0
      liveRefs.zoomDelta = 0
    } else if (viewMode === 'studio') {
      phi.current = STUDIO_INIT_PHI
      theta.current = STUDIO_INIT_THETA
      const dist = studioZoomToDistance(useHandWallStore.getState().studioZoom)
      radius.current = dist
      lastSyncedZoom.current = useHandWallStore.getState().studioZoom
      if ((camera as THREE.PerspectiveCamera).fov !== 55) {
        ;(camera as THREE.PerspectiveCamera).fov = 55
        ;(camera as THREE.PerspectiveCamera).updateProjectionMatrix()
      }
    }
  }, [viewMode, arInspectOrbit, cameraResetTrigger, camera])

  useFrame(() => {
    const st = useHandWallStore.getState()
    const isArLocked = viewMode === 'ar' && !arInspectOrbit

    if (isArLocked) {
      liveRefs.orbitDelta.dx = 0
      liveRefs.orbitDelta.dy = 0
      liveRefs.zoomDelta = 0
      camera.position.set(0, 0, 5)
      camera.lookAt(0, 0, 0)
    } else {
      const { dx, dy } = liveRefs.orbitDelta
      if (dx !== 0 || dy !== 0) {
        theta.current += dx * 2.5
        phi.current = Math.max(0.15, Math.min(Math.PI - 0.15, phi.current - dy * 2.5))
        liveRefs.orbitDelta.dx = 0
        liveRefs.orbitDelta.dy = 0
      }

      if (liveRefs.zoomDelta !== 0) {
        radius.current = Math.max(2.0, Math.min(18.0, radius.current - liveRefs.zoomDelta * 2.6))
        liveRefs.zoomDelta = 0
        const nextZoom = Number(distanceToStudioZoom(radius.current).toFixed(2))
        if (Math.abs(nextZoom - lastSyncedZoom.current) >= 0.03) {
          lastSyncedZoom.current = nextZoom
          st.setStudioZoom(nextZoom)
        }
      }

      targetVec.current.set(
        radius.current * Math.sin(phi.current) * Math.sin(theta.current),
        radius.current * Math.cos(phi.current),
        radius.current * Math.sin(phi.current) * Math.cos(theta.current)
      )
      camera.position.lerp(targetVec.current, 0.16)
      camera.lookAt(0, 0, 0)
    }

    // Align hand drawing cursor directly to active camera's right/up plane at any orbit angle
    if (!st.mouseMode && liveRefs.handDetected && liveRefs.tipMirrored) {
      toStudioWorld3D(
        liveRefs.tipMirrored.x,
        liveRefs.tipMirrored.y,
        liveRefs.tipMirrored.z,
        camera,
        _studioCursorVec
      )
      liveRefs.cursor3d = {
        x: _studioCursorVec.x,
        y: _studioCursorVec.y,
        z: _studioCursorVec.z,
      }
    }
  })

  return null
}

interface HandWallSceneProps {
  glRef?: React.MutableRefObject<THREE.WebGLRenderer | null>
}

export function HandWallScene({ glRef }: HandWallSceneProps) {
  const bloomIntensity = useHandWallStore((s) => s.bloomIntensity)
  const viewMode = useHandWallStore((s) => s.viewMode)
  const lowPerfMode = useHandWallStore((s) => s.lowPerfMode)
  const setLowPerfMode = useHandWallStore((s) => s.setLowPerfMode)
  const deviceProfile = useHandWallStore((s) => s.deviceProfile)
  const [dpr, setDpr] = useState(() => deviceProfile.studioMaxDpr)

  const clampedDpr = Math.min(dpr, deviceProfile.studioMaxDpr)

  useEffect(() => {
    setDpr(deviceProfile.studioMaxDpr)
  }, [deviceProfile.studioMaxDpr])

  useEffect(() => {
    return () => {
      if (glRef?.current) {
        try {
          glRef.current.dispose()
        } catch {
          // ignore
        }
        glRef.current = null
      }
    }
  }, [glRef])

  return (
    <Canvas
      className="canvas-stage"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10,
        mixBlendMode: viewMode === 'ar' ? 'screen' : 'normal',
      }}
      dpr={clampedDpr}
      camera={{ position: [0, 0, 5], fov: 45, near: 0.01, far: 200 }}
      gl={{
        antialias: deviceProfile.activeTier !== 'low',
        powerPreference: deviceProfile.activeTier === 'low' ? 'low-power' : 'high-performance',
        preserveDrawingBuffer: true,
        alpha: false,
        toneMapping: THREE.ACESFilmicToneMapping,
        toneMappingExposure: 1.0,
      }}
      onCreated={({ gl }) => {
        if (glRef) glRef.current = gl
        gl.setClearColor(new THREE.Color(viewMode === 'ar' ? '#000000' : '#05070E'), 1)
      }}
      shadows={false}
    >
      <PerformanceMonitor
        bounds={() => [35, 60]}
        onIncline={() => {
          setDpr((prev) => Math.min(deviceProfile.studioMaxDpr, +(prev + 0.25).toFixed(2)))
          setLowPerfMode(deviceProfile.activeTier === 'low')
        }}
        onDecline={() => {
          setDpr(1)
          setLowPerfMode(true)
        }}
      />

      <ambientLight intensity={0.08} />
      <pointLight position={[0, 3, 2]} intensity={0.35} color="#00F0FF" />
      <pointLight position={[2, 1, 2]} intensity={0.15} color="#8B5CF6" />
      <pointLight position={[-2, 1, -2]} intensity={0.1} color="#FF2E93" />

      {viewMode === 'studio' && <SpatialGridFloor />}
      <NeonStrokeMesh />
      <HolographicHandRig />
      <ParticleTrailSystem />
      <CursorReticle3D />

      <CameraRig />
      <PointerAndTouchController />

      {deviceProfile.studioEnableBloom && (
        <EffectComposer multisampling={0}>
          <Bloom
            mipmapBlur
            luminanceThreshold={0.28}
            luminanceSmoothing={0.4}
            intensity={lowPerfMode ? Math.min(0.65, bloomIntensity * 0.55) : bloomIntensity}
            radius={0.38}
          />
        </EffectComposer>
      )}
    </Canvas>
  )
}
