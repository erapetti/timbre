import type { NextConfig } from 'next';

const config: NextConfig = {
  poweredByHeader: false,
  compress: false, // comprime nginx; acá rompería el flush de SSE
  serverExternalPackages: ['mysql2', 'ws'],
};
export default config;
