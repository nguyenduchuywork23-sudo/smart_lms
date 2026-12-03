import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  transpilePackages: ['@smart-lms/shared'],
  experimental: {
    outputFileTracingRoot: path.join(__dirname, '../../'),
    workerThreads: false,
    cpus: 1,
  },
};

export default nextConfig;
