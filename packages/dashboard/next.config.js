const createNextIntlPlugin = require('next-intl/plugin');

// No i18n routing: the locale comes from a cookie, so every existing route
// keeps working and a farmer never sees a path segment change.
const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  async rewrites() {
    return [
      { source: '/api/satellite/:path*', destination: `${process.env.SATELLITE_API || 'http://localhost:8001'}/:path*` },
      { source: '/api/ml/:path*', destination: `${process.env.ML_API || 'http://localhost:8002'}/:path*` },
      { source: '/api/zk/:path*', destination: `${process.env.ZK_API || 'http://localhost:8003'}/api/:path*` },
    ];
  },
};
module.exports = withNextIntl(nextConfig);
