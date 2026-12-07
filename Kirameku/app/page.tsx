import fs from "fs";
import path from "path";
import HomeClient from "./HomeClient";

/** 构建期直接读 public/data.json（由 scripts/build-data.mjs 生成），不再请求后端 */
function readBundle(): Record<string, any> {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "public", "data.json"), "utf8")
    );
  } catch {
    return {};
  }
}

export default function Home() {
  const bundle = readBundle();
  const posts: any[] = bundle.posts || [];
  const chatters: any[] = bundle.chatters || [];
  const photos: any[] = bundle.photos || [];

  return (
    <HomeClient
      postCount={posts.filter((p) => p.status === "published").length}
      chatterCount={chatters.filter((c) => c.status !== "draft").length}
      photoCount={photos.length}
    />
  );
}