import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Arena previews are served from a port-prefixed e2b.app origin.
  allowedDevOrigins: ['*.e2b.app'],
};

export default nextConfig;
