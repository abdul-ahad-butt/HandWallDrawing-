import React, { useState } from 'react'
import { motion } from 'framer-motion'
import { Eye, EyeOff, Lock, User, Sparkles, Loader2, Cpu } from 'lucide-react'
import { apiClient } from '@/lib/apiClient'
import { useHandWallStore } from '@/store/useHandWallStore'

interface AuthGateProps {
  onAuthSuccess?: () => void
}

const USERNAME_RE = /^[a-zA-Z0-9_-]{3,24}$/

export function AuthGate({ onAuthSuccess }: AuthGateProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const setAuth = useHandWallStore((s) => s.setAuth)
  const deviceProfile = useHandWallStore((s) => s.deviceProfile)

  const switchMode = (next: 'login' | 'register') => {
    setMode(next)
    setError(null)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting) return
    setError(null)

    const cleanUsername = username.trim()
    if (!USERNAME_RE.test(cleanUsername)) {
      setError('Username must be 3–24 characters using letters, numbers, _ or -.')
      return
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.')
      return
    }
    if (mode === 'register' && password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }

    setSubmitting(true)
    const res =
      mode === 'login'
        ? await apiClient.authLogin(cleanUsername, password)
        : await apiClient.authRegister(cleanUsername, password)
    setSubmitting(false)

    if (!res.ok) {
      setError(res.error)
      return
    }

    setAuth(res.user, res.token)
    onAuthSuccess?.()
  }

  const tierLabel =
    deviceProfile.activeTier === 'low'
      ? 'Low-End Smooth Mode'
      : deviceProfile.activeTier === 'high'
        ? 'High 60 FPS Studio'
        : 'Balanced Adaptive Mode'

  return (
    <div className="fixed inset-0 bg-obsidian text-primary-text flex items-center justify-center p-4 overflow-y-auto">
      <div
        className="pointer-events-none fixed inset-0 opacity-45"
        style={{
          background:
            'radial-gradient(circle at 20% 20%, rgba(0,240,255,0.14), transparent 45%), radial-gradient(circle at 80% 78%, rgba(139,92,246,0.16), transparent 48%)',
        }}
      />

      <motion.div
        className="relative glass-panel w-full max-w-[420px] p-5 sm:p-7 flex flex-col gap-5 border border-cyan-400/25 shadow-[0_24px_64px_rgba(0,0,0,0.65)]"
        initial={{ opacity: 0, y: 16, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 320, damping: 28 }}
      >
        {/* Header */}
        <div className="flex flex-col items-center text-center gap-2">
          <div className="w-11 h-11 rounded-2xl bg-cyan-500/15 border border-neon-cyan/40 flex items-center justify-center shadow-[0_0_20px_rgba(0,240,255,0.22)]">
            <Sparkles size={20} className="text-neon-cyan" />
          </div>
          <h1 className="font-display font-bold text-2xl sm:text-3xl tracking-tight aurora-text">
            HandWall
          </h1>
          <p className="font-sans text-xs text-muted-slate">
            Sign in to save your spatial AR canvases &amp; 3D artwork across devices
          </p>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/[0.04] border border-white/10 text-[10px] font-mono text-slate-300">
            <Cpu size={11} className="text-matrix-emerald" />
            <span>
              {deviceProfile.deviceClass.toUpperCase()} · {deviceProfile.osName} · {tierLabel}
            </span>
          </div>
        </div>

        {/* Sign In / Create Account Tabs */}
        <div
          className="grid grid-cols-2 p-1 rounded-xl bg-white/[0.04] border border-white/10"
          role="tablist"
          aria-label="Authentication mode"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            onClick={() => switchMode('login')}
            className={`min-h-[40px] rounded-lg font-sans text-xs font-semibold transition-all ${
              mode === 'login'
                ? 'bg-cyan-500/20 text-neon-cyan border border-neon-cyan/40 shadow-sm'
                : 'text-muted-slate hover:text-primary-text border border-transparent'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            onClick={() => switchMode('register')}
            className={`min-h-[40px] rounded-lg font-sans text-xs font-semibold transition-all ${
              mode === 'register'
                ? 'bg-violet-500/20 text-electric-violet border border-violet-400/40 shadow-sm'
                : 'text-muted-slate hover:text-primary-text border border-transparent'
            }`}
          >
            Create Account
          </button>
        </div>

        {/* Credentials Form */}
        <form onSubmit={handleSubmit} className="flex flex-col gap-3.5" noValidate>
          <label className="flex flex-col gap-1.5">
            <span className="font-sans text-xs font-medium text-slate-300">Username</span>
            <div className="relative flex items-center">
              <User size={15} className="absolute left-3.5 text-muted-slate pointer-events-none" />
              <input
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="3–24 chars (letters, numbers, _ -)"
                className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl bg-black/45 border border-white/15 text-sm text-primary-text placeholder:text-muted-slate/60 focus:border-neon-cyan outline-none transition-colors"
                required
              />
            </div>
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="font-sans text-xs font-medium text-slate-300">Password</span>
            <div className="relative flex items-center">
              <Lock size={15} className="absolute left-3.5 text-muted-slate pointer-events-none" />
              <input
                type={showPassword ? 'text' : 'password'}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 6 characters"
                className="w-full min-h-[44px] pl-10 pr-11 rounded-xl bg-black/45 border border-white/15 text-sm text-primary-text placeholder:text-muted-slate/60 focus:border-neon-cyan outline-none transition-colors"
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-1.5 min-w-[38px] min-h-[38px] flex items-center justify-center rounded-lg text-muted-slate hover:text-primary-text transition-colors"
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </label>

          {mode === 'register' && (
            <label className="flex flex-col gap-1.5">
              <span className="font-sans text-xs font-medium text-slate-300">Confirm Password</span>
              <div className="relative flex items-center">
                <Lock size={15} className="absolute left-3.5 text-muted-slate pointer-events-none" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl bg-black/45 border border-white/15 text-sm text-primary-text placeholder:text-muted-slate/60 focus:border-neon-cyan outline-none transition-colors"
                  required
                />
              </div>
            </label>
          )}

          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded-xl bg-red-500/15 border border-red-400/35 text-xs text-red-200 font-sans"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="mt-1 w-full min-h-[46px] rounded-xl font-sans text-sm font-semibold bg-gradient-to-r from-cyan-500/30 via-violet-500/25 to-pink-500/25 border border-neon-cyan/50 text-white hover:brightness-110 disabled:opacity-60 transition-all flex items-center justify-center gap-2 shadow-[0_0_24px_rgba(0,240,255,0.2)]"
          >
            {submitting ? (
              <>
                <Loader2 size={16} className="animate-spin text-neon-cyan" />
                <span>{mode === 'login' ? 'Signing in...' : 'Creating account...'}</span>
              </>
            ) : mode === 'login' ? (
              'Sign In & Enter Studio'
            ) : (
              'Create Account & Start'
            )}
          </button>
        </form>
      </motion.div>
    </div>
  )
}
