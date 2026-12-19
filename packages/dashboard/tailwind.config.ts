import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: 'hsl(var(--canvas))',
        surface: 'hsl(var(--surface))',
        sunken: 'hsl(var(--surface-sunken))',
        ink: {
          DEFAULT: 'hsl(var(--ink))',
          soft: 'hsl(var(--ink-soft))',
          faint: 'hsl(var(--ink-faint))',
        },
        line: 'hsl(var(--line))',
        brand: {
          DEFAULT: 'hsl(var(--brand))',
          strong: 'hsl(var(--brand-strong))',
          soft: 'hsl(var(--brand-soft))',
          ink: 'hsl(var(--brand-ink))',
        },
        zk: {
          DEFAULT: 'hsl(var(--zk))',
          soft: 'hsl(var(--zk-soft))',
          ink: 'hsl(var(--zk-ink))',
        },
        risk: {
          low: 'hsl(var(--risk-low))',
          moderate: 'hsl(var(--risk-moderate))',
          high: 'hsl(var(--risk-high))',
          critical: 'hsl(var(--risk-critical))',
        },
      },
      fontFamily: {
        sans: ['ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
    },
  },
  plugins: [],
};
export default config;
