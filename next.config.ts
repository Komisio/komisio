import type { NextConfig } from 'next'
import { createHash } from 'node:crypto'
import { loadPlanEmailPack } from './lib/platform/plan-email-pack'
import {
  PHASE_DEVELOPMENT_SERVER,
  PHASE_PRODUCTION_BUILD,
} from 'next/constants.js'
import { installStoreAppearance } from './scripts/store-appearance'
const config: NextConfig = {
  // Vercel packages its own functions; standalone is for self-hosting.
  output: process.env.VERCEL === '1' ? undefined : 'standalone',
  poweredByHeader: false,
  devIndicators: false,
  serverExternalPackages: ['pdfkit'],
  outputFileTracingIncludes: {
    '/developers/api/assets/*': [
      './node_modules/swagger-ui-dist/swagger-ui.css',
      './node_modules/swagger-ui-dist/swagger-ui-bundle.js',
    ],
    '/api/items/labels': ['./assets/fonts/*'],
    '/api/statements/pdf': ['./assets/fonts/*'],
    '/api/sales/summary': ['./assets/fonts/*'],
    '/api/seller/statement/pdf': ['./assets/fonts/*'],
    '/api/agreements/pdf': ['./assets/fonts/*'],
    '/api/seller/agreement/pdf': ['./assets/fonts/*'],
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
      {
        source: '/review/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
      {
        source: '/join/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
          { key: 'Cache-Control', value: 'private, no-store' },
        ],
      },
      {
        source: '/auth/activate',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
          { key: 'Cache-Control', value: 'private, no-store' },
        ],
      },
      ...['/login', '/register'].map((source) => ({
        source,
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
          { key: 'Cache-Control', value: 'private, no-store' },
        ],
      })),
    ]
  },
}
export default async function nextConfig(phase: string): Promise<NextConfig> {
  if (phase !== PHASE_DEVELOPMENT_SERVER && phase !== PHASE_PRODUCTION_BUILD)
    return config
  const source = process.env.KOMISIO_PLAN_EMAIL
  if (source) {
    const bundle = loadPlanEmailPack(source)
    console.log(
      'Validated subscription mail templates',
      Object.keys(bundle!.templates).length,
      createHash('sha256').update(source).digest('hex'),
    )
  }
  const prefix = await installStoreAppearance(
    process.env.KOMISIO_APPEARANCE,
    process.cwd(),
  )
  if (!prefix) return config
  return {
    ...config,
    env: { KOMISIO_THEME_PATH: prefix },
    async rewrites() {
      return {
        beforeFiles: [
          'favicon.ico',
          'icon.svg',
          'icon1.png',
          'icon2.png',
          'apple-icon.png',
        ].map((file) => ({
          source: '/' + file,
          destination:
            prefix + (file.endsWith('.png') ? '/icon.png' : '/favicon.svg'),
        })),
        afterFiles: [],
        fallback: [],
      }
    },
  }
}
