/* eslint-env node */

// 'wasm-unsafe-eval' allows WebAssembly, and only that: the echo canceller of
// online calls is a .wasm file (see echo-canceller.ts).
const ContentSecurityPolicy = `
  default-src 'self';
  script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' ${process.env.NODE_ENV === "production" ? "" : "'unsafe-eval'"} https://va.vercel-scripts.com;
  style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob:;
  font-src 'self' data:;
  connect-src 'self' https://api.openai.com https://va.vercel-scripts.com https://vitals.vercel-insights.com https://vercel.com/api/blob https://vercel.com/api/blob/;
  media-src 'self' blob:;
  frame-src 'none';
  object-src 'none';
  base-uri 'self';
  form-action 'self';
  frame-ancestors 'none';
  worker-src 'self' blob:;
  manifest-src 'self';
  block-all-mixed-content;
`.replace(/\s{2,}/g, ' ').trim()

const securityHeaders = [
  {
    key: 'Content-Security-Policy',
    value: ContentSecurityPolicy,
  },
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=63072000; includeSubDomains; preload',
  },
  {
    key: 'Referrer-Policy',
    value: 'strict-origin-when-cross-origin',
  },
  {
    key: 'X-Content-Type-Options',
    value: 'nosniff',
  },
  {
    key: 'X-DNS-Prefetch-Control',
    value: 'off',
  },
  {
    key: 'X-Frame-Options',
    value: 'DENY',
  },
  {
    key: 'Permissions-Policy',
    value: 'accelerometer=(), camera=(), geolocation=(), gyroscope=(), payment=(), usb=()',
  },
]

import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

/** @type {import('next').NextConfig} */
const nextConfig = {
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    unoptimized: true,
  },
  experimental: {
    // With a middleware/proxy file present, Next buffers every request body
    // and truncates it at 10 MB by default; the multipart parser then fails
    // with "expected boundary after body". Match the upload route's own cap so
    // a self-hosted server can take a full-quality recording in the request.
    // (On Vercel the platform's 4.5 MB limit applies first; long recordings go
    // through the Blob store there and never hit this path.)
    proxyClientMaxBodySize: '100mb',
  },
  output: 'standalone',
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: securityHeaders,
      },
    ]
  },
  webpack: (config) => {
    // Add aliases for monorepo packages to match tsconfig.json paths
    // Note: Webpack aliases are simple prefix replacements, not glob patterns
    // Don't use wildcards (*) - point to directories and webpack appends the rest
    config.resolve.alias = {
      ...config.resolve.alias,
      '@audio': path.resolve(__dirname, '../packages/pipeline/audio-ingest/src'),
      '@transcription': path.resolve(__dirname, '../packages/pipeline/transcribe/src'),
      '@transcript-assembly': path.resolve(__dirname, '../packages/pipeline/assemble/src'),
      '@note-core': path.resolve(__dirname, '../packages/pipeline/note-core/src'),
      '@note-rendering': path.resolve(__dirname, '../packages/pipeline/render/src'),
      '@llm': path.resolve(__dirname, '../packages/llm/src'),
      '@llm-medgemma': path.resolve(__dirname, '../packages/llm-medgemma/src'),
      '@medgemma-scribe': path.resolve(__dirname, '../packages/pipeline/medgemma-scribe/src'),
      '@pipeline-errors': path.resolve(__dirname, '../packages/pipeline/shared/src'),
      '@storage': path.resolve(__dirname, '../packages/storage/src'),
      '@ui': path.resolve(__dirname, '../packages/ui/src'),
      '@ui/lib': path.resolve(__dirname, '../packages/ui/src/lib'),
    }
    // Resolve third-party packages from the web app's node_modules too. This lets
    // `packages/*` source (imported via the aliases above) find deps like
    // `lucide-react`/`date-fns` when the app is deployed with the web app as the
    // install root (e.g. Vercel Root Directory = apps/web), where node's default
    // upward resolution from `packages/` would otherwise miss them.
    config.resolve.modules = [
      path.resolve(__dirname, '../apps/web/node_modules'),
      ...(config.resolve.modules ?? ['node_modules']),
    ]
    return config
  },
}

export default nextConfig
