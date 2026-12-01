import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Native/WASM server libraries must not be bundled.
  serverExternalPackages: ["@electric-sql/pglite", "exceljs", "postgres"],
  poweredByHeader: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
