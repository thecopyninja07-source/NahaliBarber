import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // NEXT_DIST_DIR lets a build run beside a running dev server without
  // clobbering its artifacts (used to verify the service worker in production
  // mode). Unset, behaviour is exactly as before.
  distDir: process.env.NEXT_DIST_DIR || '.next',
};

export default nextConfig;
