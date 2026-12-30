/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        leaf: {
          DEFAULT: '#2f6b3f',
          50: '#f2f7f1',
          100: '#e4efe3',
          200: '#c8dfc7',
          300: '#9cc7a0',
          400: '#6ba874',
          500: '#4fae6a',
          600: '#2f6b3f',
          700: '#265733',
          800: '#1f4a2c',
          900: '#16371f',
        },
        turm: {
          DEFAULT: '#e0a21b',
          50: '#fdf8ea',
          100: '#fbefcf',
          200: '#f0d58a',
          300: '#e9c25c',
          400: '#e0a21b',
          500: '#c98a10',
          600: '#a56f0a',
          700: '#7a5600',
        },
        clay: {
          DEFAULT: '#c4553a',
          50: '#fdf1ed',
          100: '#f8e0d8',
          200: '#f0bfae',
          300: '#e59679',
          400: '#c4553a',
          500: '#9a3a22',
          600: '#7a2c19',
        },
        cream: '#fcf9f2',
        ivory: '#fcf9f2',
        warm: '#f7f2e7',
        sand: '#efe9da',
        line: '#e4dcc9',
        ink: {
          DEFAULT: '#1c2920',
          soft: '#536156',
        },
      },
      fontFamily: {
        display: ['"Plus Jakarta Sans"', '"DM Sans"', 'system-ui', '-apple-system', 'sans-serif'],
        sans: ['"DM Sans"', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
      },
      boxShadow: {
        card: '0 2px 10px rgba(42,36,20,0.045), 0 1px 2px rgba(31,42,34,0.04)',
        cardHover: '0 10px 26px rgba(42,36,20,0.08), 0 2px 6px rgba(31,42,34,0.05)',
        hero: '0 16px 38px rgba(22,55,31,0.22), 0 2px 8px rgba(22,55,31,0.12)',
        pop: '0 18px 46px rgba(28,41,32,0.16), 0 2px 8px rgba(28,41,32,0.06)',
      },
    },
  },
  plugins: [],
};
