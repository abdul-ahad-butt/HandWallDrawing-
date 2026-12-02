/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        'obsidian': '#05070E',
        'neon-cyan': '#00F0FF',
        'plasma-magenta': '#FF2E93',
        'electric-violet': '#8B5CF6',
        'solar-gold': '#FFB800',
        'matrix-emerald': '#00FF9D',
        'primary-text': '#F8FAFC',
        'muted-slate': '#94A3B8',
        'deep-glass': 'rgba(12,16,28,0.72)',
      },
      fontFamily: {
        display: ['"Space Grotesk"', 'sans-serif'],
        sans: ['"Plus Jakarta Sans"', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'monospace'],
      },
      backdropBlur: {
        '20': '20px',
      },
      boxShadow: {
        'neon-cyan': '0 0 20px rgba(0,240,255,0.4)',
        'neon-magenta': '0 0 20px rgba(255,46,147,0.4)',
        'neon-violet': '0 0 20px rgba(139,92,246,0.4)',
        'glass': '0 8px 32px rgba(0,0,0,0.6)',
      },
      animation: {
        'pulse-glow': 'pulse-glow 2s ease-in-out infinite',
        'float': 'float 3s ease-in-out infinite',
        'shimmer': 'shimmer 2s linear infinite',
      },
      keyframes: {
        'pulse-glow': {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.6' },
        },
        'float': {
          '0%, 100%': { transform: 'translateY(0px)' },
          '50%': { transform: 'translateY(-4px)' },
        },
        'shimmer': {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
      },
    },
  },
  plugins: [],
}
