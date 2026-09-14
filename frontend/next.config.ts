import path from "node:path";
import type { NextConfig } from "next";

// The pnpm workspace root, where pnpm keeps the real package files that
// frontend/node_modules links to. Without this, Next picks frontend/ as the
// root (it has its own .git) and can't resolve the `next` package.
const workspaceRoot = path.join(__dirname, "..");

const nextConfig: NextConfig = {
  turbopack: { root: workspaceRoot },
  outputFileTracingRoot: workspaceRoot,
};

export default nextConfig;
