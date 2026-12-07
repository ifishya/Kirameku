import type { NextConfig } from "next";

/**
 * 静态站配置：全部页面在构建时生成，扔到 Cloudflare Pages / 任意静态托管。
 * 原来的 /api rewrites 指向 FastAPI，静态化后不再需要。
 */
const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  compress: true,

  images: {
    // 静态导出必须关闭图片优化服务
    unoptimized: true,
    formats: ["image/avif", "image/webp"],
  },

  experimental: {
    optimizePackageImports: [
      "framer-motion",
      "lucide-react",
      "@dnd-kit/core",
      "@dnd-kit/sortable",
      "@dnd-kit/utilities",
    ],
  },
};

export default nextConfig;