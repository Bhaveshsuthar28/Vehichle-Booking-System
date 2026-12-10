/** @type {import('tailwindcss').Config} */
export default {
  content: [
    './index.html',
    './src/**/*.{js,ts,jsx,tsx}'
  ],
  theme: {
    extend: {
      colors: {
        rm: {
          yellow: '#FFC928',
          'yellow-hover': '#F0B815',
          navy: '#17243A',
          'navy-light': '#223352',
          white: '#FFFFFF',
          bg: '#F5F6F8',
          muted: '#687386',
          border: '#E2E6ED',
          success: '#16A36A',
          error: '#DC4545',
          warning: '#E7A522',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
      },
      boxShadow: {
        'rm-sm': '0 2px 8px rgba(23, 36, 58, 0.06)',
        'rm-md': '0 8px 24px rgba(23, 36, 58, 0.10)',
        'rm-sheet': '0 -8px 32px rgba(23, 36, 58, 0.12)',
      },
    },
  },
  plugins: [],
}
