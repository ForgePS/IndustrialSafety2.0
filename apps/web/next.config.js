const path = require('path')

/** @type {import("next").NextConfig} */
module.exports = {
  basePath: process.env.BASEPATH,
  // The base path for client code that builds URLs itself (src/lib/appPath.ts): fetch does not add basePath.
  env: { NEXT_PUBLIC_FORGE_BASEPATH: process.env.BASEPATH || '' },
  // A self-contained server for the container image (apps/web/Dockerfile). Tracing starts at the
  // repo root so the workspace packages (@repo/*) are included.
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../../'),
  reactStrictMode: true,
  // TypeScript runs as a separate CI gate; legacy lint findings are tracked separately.
  eslint: { ignoreDuringBuilds: true },
  transpilePackages: ['@repo/ui'],
  // Native PNG renderer for printer bridge jobs (port slice 32b): loaded from node_modules, not bundled.
  serverExternalPackages: ['@resvg/resvg-js'],
  images: {
    remotePatterns: [
      ...(process.env.NEXT_PUBLIC_APP_DOMAIN ? [{
        protocol: process.env.NODE_ENV === 'development' ? 'http' : 'https',
        hostname: process.env.NEXT_PUBLIC_APP_DOMAIN
      }] : []),
      {
        protocol: 'https',
        hostname: 'lh3.googleusercontent.com'
      }
    ]
  }
}
