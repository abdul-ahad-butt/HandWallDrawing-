import { useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { X, Hand } from 'lucide-react'
import { useHandWallStore } from '@/store/useHandWallStore'

export function OnboardingToast() {
  const dismissed = useHandWallStore((s) => s.onboardingDismissed)
  const dismiss = useHandWallStore((s) => s.dismissOnboarding)
  const mouseMode = useHandWallStore((s) => s.mouseMode)
  const cameraActive = useHandWallStore((s) => s.cameraActive)
  const browserCamActive = useHandWallStore((s) => s.browserCamActive)
  const toggleMouseMode = useHandWallStore((s) => s.toggleMouseMode)
  const camReady = browserCamActive || cameraActive

  useEffect(() => {
    if (dismissed) return
    const t = setTimeout(dismiss, 9000)
    return () => clearTimeout(t)
  }, [dismissed, dismiss])

  return (
    <AnimatePresence>
      {!dismissed && (
        <motion.div
          className="fixed bottom-24 left-5 z-40 max-w-xs hidden sm:block"
          initial={{ x: -80, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          exit={{ x: -80, opacity: 0 }}
          transition={{ type: 'spring', stiffness: 300, damping: 30, delay: 1.0 }}
        >
          <div className="glass-panel px-4 py-3.5 relative">
            <button
              onClick={dismiss}
              aria-label="Dismiss welcome hint"
              className="absolute top-2.5 right-2.5 p-1 rounded-md text-muted-slate hover:text-primary-text"
            >
              <X size={12} />
            </button>
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-xl bg-cyan-900/30 border border-neon-cyan/20 flex items-center justify-center flex-shrink-0">
                <Hand size={16} className="text-neon-cyan" />
              </div>
              <div className="pr-3">
                <p className="font-sans text-xs font-semibold text-primary-text mb-1">
                  Welcome to HandWall
                </p>
                <p className="font-sans text-[11px] text-muted-slate leading-relaxed">
                  {camReady && !mouseMode
                    ? 'Point your index finger at the camera to write glowing 3D ink. Raise 2 fingers to lift pen.'
                    : 'Left-drag to write glowing 3D strokes, right-drag in 3D Studio / Inspect to orbit.'}
                </p>
                {!mouseMode && !camReady && (
                  <button
                    onClick={() => {
                      toggleMouseMode()
                      dismiss()
                    }}
                    className="mt-2 font-sans text-[11px] text-neon-cyan hover:underline"
                  >
                    Switch to Mouse Mode →
                  </button>
                )}
              </div>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
