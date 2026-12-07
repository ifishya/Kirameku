import fs from "node:fs";
import path from "node:path";
import PostDetailClient from "./PostDetailClient";

/**
 * 静态导出：构建时把 data.json 里的文章 slug 全部展开成静态页面。
 */
export function generateStaticParams() {
  try {
    const file = path.join(process.cwd(), "public", "data.json");
    const bundle = JSON.parse(fs.readFileSync(file, "utf8"));
    return (bundle.posts || []).map((post: { slug: string }) => ({ slug: post.slug }));
  } catch {
    return [];
  }
}

export default async function PostDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  // 客户端组件内部用 useParams() 取 slug，这里只是为了满足静态导出
  return <PostDetailClient key={slug} />;
}