import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: 'export',
  images: {
    unoptimized: true,
  },
  env: {
    NEXT_PUBLIC_ERP_DEV: process.env.NEXT_PUBLIC_ERP_DEV === '1' ? '1' : '0',
  },
};

export default nextConfig;
