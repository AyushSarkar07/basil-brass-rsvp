import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Native/WASM server libraries must not be bundled.
  serverExternalPackages: ["@electric-sql/pglite", "exceljs", "postgres", "nodemailer", "imapflow", "mailparser"],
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
