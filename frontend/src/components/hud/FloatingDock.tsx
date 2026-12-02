import React, { useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Undo2,
  Redo2,
  Trash2,
  Download,
  Save,
  Eye,
  EyeOff,
  Mouse,
  Camera,
  RotateCcw,
  SlidersHorizontal,
  Orbit,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useHandWallStore } from '@/store/useHandWallStore'
import { NEON_PALETTE } from '@/types/handwall'
import { getRenderedVideoRect } from '@/vision/coordinateMapper'

interface FloatingDockProps {
  glRef: React.MutableRefObject<import('three').WebGLRenderer | null>
  arCanvasRef?: React.MutableRefObject<HTMLCanvasElement | null>
  videoRef?: React.RefObject<HTMLVideoElement | null>
  onSaveSession: () => void
}

const COLOR_LABELS: Record<string, string> = {
  '#00F0FF': 'Cyan',
  '#FF2E93': 'Magenta',
  '#8B5CF6': 'Violet',
  '#FFB800': 'Gold',
  '#00FF9D': 'Emerald',
  aurora: 'Aurora',
}

export function FloatingDock({ glRef, arCanvasRef, videoRef, onSaveSession }: FloatingDockProps) {
  const {
    activeColor,
    setColor,
    brushSize,
    setBrushSize,
    bloomIntensity,
    setBloomIntensity,
    undoStroke,
    redoStroke,
    clearStrokes,
    resetCamera,
    showHandRig,
    toggleHandRig,
    showCameraPiP,
    toggleCameraPiP,
    mouseMode,
    toggleMouseMode,
    viewMode,
    arInspectOrbit,
    toggleArInspectOrbit,
    arZoom,
    studioZoom,
    zoomIn,
    zoomOut,
    resetZoom,
    lowLightActive,
    strokes,
    redoStack,
    showToast,
  } = useHandWallStore()

  const [mobileToolsOpen, setMobileToolsOpen] = useState(false)

  const activeZoom = viewMode === 'ar' && !arInspectOrbit ? arZoom : studioZoom
  const zoomPercent = Math.round(activeZoom * 100)

  const handleExportPng = () => {
    const arCanvas = arCanvasRef?.current ?? null
    const glCanvas = glRef.current?.domElement ?? null
    const overlayCanvas = viewMode === 'ar' && !arInspectOrbit ? arCanvas : glCanvas ?? arCanvas
    if (!overlayCanvas) return

    let dataUrl: string | null = null
    try {
      const videoEl = videoRef?.current
      const cw = Math.max(1, overlayCanvas.width)
      const ch = Math.max(1, overlayCanvas.height)
      const vwCss = Math.max(1, window.innerWidth)
      const vhCss = Math.max(1, window.innerHeight)

      if (
        viewMode === 'ar' &&
        videoEl &&
        videoEl.readyState >= 2 &&
        videoEl.videoWidth > 0 &&
        videoEl.videoHeight > 0
      ) {
        const outCanvas = document.createElement('canvas')
        outCanvas.width = cw
        outCanvas.height = ch
        const ctx = outCanvas.getContext('2d')
        if (ctx) {
          ctx.fillStyle = '#05070E'
          ctx.fillRect(0, 0, cw, ch)

          const vRect = getRenderedVideoRect(videoEl, arZoom, vwCss, vhCss)
          const scaleX = cw / vwCss
          const scaleY = ch / vhCss
          const dx = vRect.left * scaleX
          const dy = vRect.top * scaleY
          const dw = vRect.width * scaleX
          const dh = vRect.height * scaleY

          ctx.save()
          ctx.translate(dx + dw, dy)
          ctx.scale(-1, 1)
          if (lowLightActive) {
            ctx.filter = 'brightness(1.22) contrast(1.1)'
          }
          ctx.drawImage(videoEl, 0, 0, dw, dh)
          ctx.restore()

          ctx.globalCompositeOperation = overlayCanvas === arCanvas ? 'source-over' : 'screen'
          ctx.drawImage(overlayCanvas, 0, 0, cw, ch)
          ctx.globalCompositeOperation = 'source-over'
          dataUrl = outCanvas.toDataURL('image/png')
        }
      }
    } catch {
      dataUrl = null
    }

    if (!dataUrl) {
      dataUrl = overlayCanvas.toDataURL('image/png')
    }

    const link = document.createElement('a')
    link.href = dataUrl
    link.download = `handwall-${viewMode}-${Date.now()}.png`
    link.click()
    showToast(viewMode === 'ar' ? 'Exported AR HD PNG' : 'Exported HD PNG')
  }

  return (
    <div className="fixed safe-bottom inset-x-0 z-50 flex flex-col items-center px-2 sm:px-4 pointer-events-none">
      {/* Mobile expandable Brush / Bloom / Zoom / Toggle popover */}
      <AnimatePresence>
        {mobileToolsOpen && (
          <motion.div
            className="md:hidden pointer-events-auto mb-2 glass-panel px-4 py-3 w-[min(92vw,340px)] flex flex-col gap-3"
            initial={{ opacity: 0, y: 10, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.96 }}
          >
            <div className="flex items-center justify-between gap-3">
              <span className="font-mono text-[11px] text-muted-slate w-14">BRUSH</span>
              <input
                type="range"
                min="0.010"
                max="0.065"
                step="0.002"
                value={brushSize}
                data-hand-clickable="true"
                aria-label="Brush size mobile"
                onChange={(e) => setBrushSize(parseFloat(e.target.value))}
                className="flex-1"
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="font-mono text-[11px] text-muted-slate w-14">BLOOM</span>
              <input
                type="range"
                min="0.4"
                max="2.0"
                step="0.05"
                value={bloomIntensity}
                data-hand-clickable="true"
                aria-label="Bloom glow intensity mobile"
                onChange={(e) => setBloomIntensity(parseFloat(e.target.value))}
                className="flex-1"
              />
            </div>
            <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/10">
              <span className="font-mono text-[11px] text-muted-slate">ZOOM</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-hand-clickable="true"
                  onClick={zoomOut}
                  className="min-w-[40px] min-h-[38px] flex items-center justify-center rounded-lg bg-white/5 text-muted-slate hover:text-neon-cyan"
                  aria-label="Zoom Out (Mobile)"
                >
                  <ZoomOut size={16} />
                </button>
                <button
                  type="button"
                  data-hand-clickable="true"
                  onClick={resetZoom}
                  className="min-w-[48px] min-h-[38px] px-2 rounded-lg bg-white/5 font-mono text-[11px] text-primary-text"
                  aria-label="Reset Zoom (Mobile)"
                >
                  {zoomPercent}%
                </button>
                <button
                  type="button"
                  data-hand-clickable="true"
                  onClick={zoomIn}
                  className="min-w-[40px] min-h-[38px] flex items-center justify-center rounded-lg bg-white/5 text-muted-slate hover:text-neon-cyan"
                  aria-label="Zoom In (Mobile)"
                >
                  <ZoomIn size={16} />
                </button>
              </div>
            </div>
            <div className="flex items-center justify-around pt-1 border-t border-white/10">
              {viewMode === 'ar' && (
                <button
                  type="button"
                  data-hand-clickable="true"
                  onClick={toggleArInspectOrbit}
                  className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl ${arInspectOrbit ? 'text-electric-violet bg-violet-900/30' : 'text-muted-slate'}`}
                  aria-label="Toggle 3D Inspect Orbit (Mobile)"
                >
                  <Orbit size={18} />
                </button>
              )}
              <button
                type="button"
                data-hand-clickable="true"
                onClick={resetCamera}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-muted-slate hover:text-neon-cyan"
                aria-label="Reset 3D Camera (Mobile)"
              >
                <RotateCcw size={18} />
              </button>
              <button
                type="button"
                data-hand-clickable="true"
                onClick={toggleHandRig}
                className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl ${showHandRig ? 'text-electric-violet bg-violet-900/25' : 'text-muted-slate'}`}
                aria-label="Toggle Hand Rig (Mobile)"
              >
                {showHandRig ? <Eye size={18} /> : <EyeOff size={18} />}
              </button>
              <button
                type="button"
                data-hand-clickable="true"
                onClick={toggleMouseMode}
                className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl ${mouseMode ? 'text-neon-cyan bg-cyan-900/25' : 'text-muted-slate'}`}
                aria-label="Toggle Mouse Mode (Mobile)"
              >
                <Mouse size={18} />
              </button>
              {viewMode === 'studio' && (
                <button
                  type="button"
                  data-hand-clickable="true"
                  onClick={toggleCameraPiP}
                  className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl ${showCameraPiP ? 'text-matrix-emerald bg-emerald-900/25' : 'text-muted-slate'}`}
                  aria-label="Toggle Camera PiP (Mobile)"
                >
                  <Camera size={18} />
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <motion.div
        className="pointer-events-auto max-w-full"
        initial={{ y: 80, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 300, damping: 30, delay: 0.35 }}
      >
        <div className="glass-panel px-2.5 sm:px-3.5 lg:px-5 py-1.5 sm:py-2.5 flex flex-col sm:flex-row items-center gap-1 sm:gap-2 lg:gap-3.5 max-w-full">
          {/* Neon ink swatches */}
          <div className="flex items-center justify-center gap-1 sm:gap-1.5 lg:gap-2 shrink-0">
            {NEON_PALETTE.map((color) => {
              const isActive = activeColor === color
              const isAurora = color === 'aurora'
              return (
                <button
                  type="button"
                  key={color}
                  data-hand-clickable="true"
                  onClick={() => setColor(color)}
                  data-tooltip={COLOR_LABELS[color]}
                  aria-label={`Select ${COLOR_LABELS[color]} ink`}
                  className="flex items-center justify-center min-w-[44px] min-h-[40px] sm:min-w-0 sm:min-h-0"
                >
                  <span
                    className="block w-6 h-6 lg:w-7 lg:h-7 rounded-full transition-all duration-200 hover:scale-110"
                    style={{
                      background: isAurora
                        ? 'linear-gradient(135deg, #00F0FF, #8B5CF6, #FF2E93)'
                        : color,
                      boxShadow: isActive
                        ? `0 0 0 2px rgba(255,255,255,0.85), 0 0 12px ${isAurora ? '#8B5CF6' : color}`
                        : `0 0 6px ${isAurora ? '#8B5CF6' : color}44`,
                      transform: isActive ? 'scale(1.16)' : undefined,
                    }}
                  />
                </button>
              )
            })}
          </div>

          {/* Desktop/Tablet inline Brush & Bloom sliders */}
          <div className="hidden md:block w-px h-6 bg-white/10 shrink-0" />

          <div className="hidden md:flex flex-col gap-1 w-14 lg:w-20 shrink-0" data-tooltip="Brush Size">
            <span className="font-mono text-[10px] text-muted-slate leading-none">BRUSH</span>
            <input
              type="range"
              min="0.010"
              max="0.065"
              step="0.002"
              value={brushSize}
              data-hand-clickable="true"
              aria-label="Brush size"
              onChange={(e) => setBrushSize(parseFloat(e.target.value))}
              className="w-full"
            />
          </div>

          <div className="hidden md:flex flex-col gap-1 w-14 lg:w-20 shrink-0" data-tooltip="Bloom Glow">
            <span className="font-mono text-[10px] text-muted-slate leading-none">BLOOM</span>
            <input
              type="range"
              min="0.4"
              max="2.0"
              step="0.05"
              value={bloomIntensity}
              data-hand-clickable="true"
              aria-label="Bloom glow intensity"
              onChange={(e) => setBloomIntensity(parseFloat(e.target.value))}
              className="w-full"
            />
          </div>

          {/* Wide Pull-Back Zoom Out / 100% / Zoom In */}
          <div className="hidden md:block w-px h-6 bg-white/10 shrink-0" />
          <div
            className="hidden md:flex items-center gap-0.5 rounded-lg bg-white/5 border border-white/10 px-1 py-0.5 shrink-0"
            role="group"
            aria-label="Camera Zoom Controls"
          >
            <button
              type="button"
              data-hand-clickable="true"
              onClick={zoomOut}
              aria-label="Zoom Out"
              data-tooltip="Zoom Out (-)"
              className="p-1.5 rounded-md text-muted-slate hover:text-neon-cyan hover:bg-white/5 transition-colors"
            >
              <ZoomOut size={14} />
            </button>
            <button
              type="button"
              data-hand-clickable="true"
              onClick={resetZoom}
              aria-label="Reset Zoom to Default"
              data-tooltip="Reset Zoom (0)"
              className="px-1.5 py-1 rounded-md font-mono text-[10px] text-primary-text hover:text-neon-cyan hover:bg-white/5 transition-colors min-w-[40px]"
            >
              {zoomPercent}%
            </button>
            <button
              type="button"
              data-hand-clickable="true"
              onClick={zoomIn}
              aria-label="Zoom In"
              data-tooltip="Zoom In (+)"
              className="p-1.5 rounded-md text-muted-slate hover:text-neon-cyan hover:bg-white/5 transition-colors"
            >
              <ZoomIn size={14} />
            </button>
          </div>

          <div className="hidden sm:block w-px h-6 bg-white/10 shrink-0" />

          {/* Actions */}
          <div className="flex items-center justify-center gap-0.5 sm:gap-1 shrink-0">
            <button
              type="button"
              data-hand-clickable="true"
              onClick={undoStroke}
              disabled={strokes.length === 0}
              aria-label="Undo Stroke"
              className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:p-1.5 lg:p-2 flex items-center justify-center rounded-lg text-muted-slate hover:text-primary-text hover:bg-white/5 disabled:opacity-30 transition-all"
              data-tooltip="Undo"
            >
              <Undo2 size={16} />
            </button>
            <button
              type="button"
              data-hand-clickable="true"
              onClick={redoStroke}
              disabled={redoStack.length === 0}
              aria-label="Redo Stroke"
              className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:p-1.5 lg:p-2 flex items-center justify-center rounded-lg text-muted-slate hover:text-primary-text hover:bg-white/5 disabled:opacity-30 transition-all"
              data-tooltip="Redo"
            >
              <Redo2 size={16} />
            </button>
            <button
              type="button"
              data-hand-clickable="true"
              onClick={resetCamera}
              aria-label="Reset 3D Camera"
              className="hidden md:flex md:p-1.5 lg:p-2 items-center justify-center rounded-lg text-muted-slate hover:text-neon-cyan hover:bg-cyan-900/20 transition-all"
              data-tooltip="Reset Camera"
            >
              <RotateCcw size={15} />
            </button>
            <button
              type="button"
              data-hand-clickable="true"
              onClick={() => clearStrokes(false)}
              disabled={strokes.length === 0}
              aria-label="Clear Canvas"
              className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:p-1.5 lg:p-2 flex items-center justify-center rounded-lg text-muted-slate hover:text-red-400 hover:bg-red-900/20 disabled:opacity-30 transition-all"
              data-tooltip="Clear Canvas"
            >
              <Trash2 size={16} />
            </button>

            <div className="hidden md:block w-px h-6 bg-white/10 mx-1 shrink-0" />

            {viewMode === 'ar' && (
              <button
                type="button"
                data-hand-clickable="true"
                onClick={toggleArInspectOrbit}
                aria-label="Toggle 3D Inspect Orbit"
                aria-pressed={arInspectOrbit}
                className={`hidden md:flex items-center gap-1 p-1.5 lg:px-2 lg:py-1.5 rounded-lg text-xs transition-all ${
                  arInspectOrbit
                    ? 'text-electric-violet bg-violet-900/30 border border-violet-400/30'
                    : 'text-muted-slate hover:bg-white/5 border border-transparent'
                }`}
                data-tooltip={arInspectOrbit ? '3D Inspect ON (Orbit)' : '3D Inspect (Lock AR Camera)'}
              >
                <Orbit size={15} />
                <span className="hidden xl:inline font-medium">3D Inspect</span>
              </button>
            )}
            <button
              type="button"
              data-hand-clickable="true"
              onClick={toggleHandRig}
              aria-label={showHandRig ? 'Hide 3D Hand Rig' : 'Show 3D Hand Rig'}
              className={`hidden md:flex p-1.5 lg:p-2 rounded-lg transition-all ${showHandRig ? 'text-electric-violet bg-violet-900/20' : 'text-muted-slate hover:bg-white/5'}`}
              data-tooltip={showHandRig ? 'Hide Hand Rig' : 'Show Hand Rig'}
            >
              {showHandRig ? <Eye size={15} /> : <EyeOff size={15} />}
            </button>
            <button
              type="button"
              data-hand-clickable="true"
              onClick={toggleMouseMode}
              aria-label="Toggle Mouse Air-Write Mode"
              className={`hidden md:flex p-1.5 lg:p-2 rounded-lg transition-all ${mouseMode ? 'text-neon-cyan bg-cyan-900/20' : 'text-muted-slate hover:bg-white/5'}`}
              data-tooltip={mouseMode ? 'Mouse Air-Write ON' : 'Hand Tracking Mode'}
            >
              <Mouse size={15} />
            </button>
            {viewMode === 'studio' && (
              <button
                type="button"
                data-hand-clickable="true"
                onClick={toggleCameraPiP}
                aria-label="Toggle Camera PiP"
                className={`hidden md:flex p-1.5 lg:p-2 rounded-lg transition-all ${showCameraPiP ? 'text-matrix-emerald bg-emerald-900/20' : 'text-muted-slate hover:bg-white/5'}`}
                data-tooltip="Toggle Camera PiP"
              >
                <Camera size={15} />
              </button>
            )}

            <div className="hidden sm:block w-px h-6 bg-white/10 mx-1 shrink-0" />

            <button
              type="button"
              data-hand-clickable="true"
              onClick={() => setMobileToolsOpen((v) => !v)}
              aria-label="Brush and view options"
              className={`md:hidden min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg transition-all ${mobileToolsOpen ? 'text-neon-cyan bg-cyan-900/25' : 'text-muted-slate'}`}
            >
              <SlidersHorizontal size={16} />
            </button>
            <button
              type="button"
              data-hand-clickable="true"
              onClick={onSaveSession}
              disabled={strokes.length === 0}
              aria-label="Save Session"
              className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:p-1.5 lg:p-2 flex items-center justify-center rounded-lg text-muted-slate hover:text-solar-gold hover:bg-yellow-900/20 disabled:opacity-30 transition-all"
              data-tooltip="Save Session"
            >
              <Save size={16} />
            </button>
            <button
              type="button"
              data-hand-clickable="true"
              onClick={handleExportPng}
              aria-label="Export HD PNG"
              className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:p-1.5 lg:p-2 flex items-center justify-center rounded-lg text-muted-slate hover:text-matrix-emerald hover:bg-emerald-900/20 transition-all"
              data-tooltip="Export PNG"
            >
              <Download size={16} />
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  )
}
