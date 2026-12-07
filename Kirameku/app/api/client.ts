import { siteConfig } from "@/siteConfig";

const BASE_URL = siteConfig.apiBaseUrl;

class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/* ------------------------------------------------------------------
 * 静态数据层
 *
 * 原版这里 fetch 到 FastAPI。静态化之后改成读 public/data.json
 * （由 scripts/build-data.mjs 在构建前从 markdown / data/*.ts 生成）。
 * 对页面来说完全透明：函数签名不变，仍然是 Promise。
 * ------------------------------------------------------------------ */

type Bundle = Record<string, any>;

let bundlePromise: Promise<Bundle> | null = null;

function loadBundle(): Promise<Bundle> {
  if (!bundlePromise) {
    bundlePromise = fetch("/data.json", { cache: "force-cache" }).then((res) => {
      if (!res.ok) throw new ApiError(`本地数据加载失败 (${res.status})`, res.status);
      return res.json() as Promise<Bundle>;
    });
  }
  return bundlePromise;
}

const byDateDesc = (a: any, b: any) =>
  new Date(b.created_at).getTime() - new Date(a.created_at).getTime();

function paginate<T>(items: T[], params: URLSearchParams): T[] {
  const page = Number(params.get("page") || 1);
  const size = Number(params.get("size") || 0);
  if (!size) return items;
  const start = (page - 1) * size;
  return items.slice(start, start + size);
}

function findPost(bundle: Bundle, key: string) {
  const posts: any[] = bundle.posts || [];
  return (
    posts.find((p) => p.slug === key) ||
    posts.find((p) => String(p.id) === key) ||
    null
  );
}

/** 把 /api/xxx 映射到本地数据 */
function resolve(bundle: Bundle, path: string, method: string, body?: any): any {
  const [rawPath, rawQuery] = path.split("?");
  const params = new URLSearchParams(rawQuery || "");
  const parts = rawPath.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  const [head, second, third, fourth] = parts;
  const posts: any[] = bundle.posts || [];
  const isWrite = method !== "GET";

  /* ---------------- 文章 ---------------- */
  if (head === "posts") {
    if (second === "count") {
      const status = params.get("status");
      const list = status ? posts.filter((p) => p.status === status) : posts;
      return { count: list.length };
    }
    if (second === "detail") return findPost(bundle, third) || null;
    if (second && parts.length === 3 && (third === "like" || third === "unlike")) {
      const post = findPost(bundle, second);
      const likes = (post?.likes || 0) + (third === "unlike" ? -1 : 1);
      if (post) post.likes = likes;
      return { likes };
    }
    if (!second) {
      let list = [...posts];
      const status = params.get("status");
      const category = params.get("category");
      const tag = params.get("tag");
      if (status) list = list.filter((p) => p.status === status);
      if (category) list = list.filter((p) => p.category === category);
      if (tag) list = list.filter((p) => (p.tags || []).includes(tag));
      list.sort((a, b) => new Date(b.published_at || 0).getTime() - new Date(a.published_at || 0).getTime());
      list.sort((a, b) => Number(b.is_pinned) - Number(a.is_pinned));
      return paginate(list, params);
    }
    // /api/posts/:slug
    const post = findPost(bundle, second);
    return post ? post : null;
  }

  /* ---------------- 分类 ---------------- */
  if (head === "categories") {
    return [...(bundle.categories || [])].sort((a, b) => a.sort - b.sort);
  }

  /* ---------------- 相册 / 照片 ---------------- */
  if (head === "albums") {
    const albums: any[] = bundle.albums || [];
    if (!second) return [...albums].sort((a, b) => a.sort - b.sort);
    const album = albums.find((a) => String(a.id) === second);
    if (!album) return null;
    if (third === "photos") {
      return (bundle.photos || [])
        .filter((p: any) => String(p.album_id) === second)
        .sort((a: any, b: any) => a.sort - b.sort);
    }
    return album;
  }

  /* ---------------- 说说 ---------------- */
  if (head === "chatters") {
    const chatters: any[] = bundle.chatters || [];
    const commentsMap = bundle.chatterComments || {};

    if (second === "count") return { count: chatters.length };

    if (second === "comments") {
      if (!third) {
        return Object.values(commentsMap).flat() as any[];
      }
      // /api/chatters/comments/:id/like
      return { likes: 1 };
    }

    if (!second) return [...chatters].sort(byDateDesc);

    const chatter = chatters.find((c) => String(c.id) === second);
    if (third === "comments" && !fourth) {
      const list = commentsMap[second] || [];
      return method === "POST" ? { id: Date.now(), content: body?.content ?? "", replies: [] } : list;
    }
    if (third === "like" || third === "unlike") {
      const likes = (chatter?.likes || 0) + (third === "unlike" ? -1 : 1);
      if (chatter) chatter.likes = likes;
      return { likes };
    }
    if (isWrite) return { id: Date.now(), ...body };
    return chatter || null;
  }

  /* ---------------- 留言板 ---------------- */
  if (head === "messages") {
    const messages: any[] = bundle.messages || [];
    if (second === "count") return { count: messages.length };
    if (!second) {
      if (isWrite) return { id: Date.now(), ...body, replies: [] };
      return messages;
    }
    if (second === "like" || third === "like" || third === "unlike") return { likes: 1 };
    return messages.find((m) => String(m.id) === second) || null;
  }

  /* ---------------- 文章评论 ---------------- */
  if (head === "comments") {
    const comments: Record<string, any[]> = bundle.comments || {};
    if (second === "post") return comments[third] || [];
    if (isWrite) return { id: Date.now(), ...body, replies: [] };
    if (third === "like" || third === "unlike") return { likes: 1 };
    return Object.values(comments).flat() as any[];
  }

  /* ---------------- 项目 ---------------- */
  if (head === "projects") {
    const projects: any[] = bundle.projects || [];
    if (!second) return [...projects].sort((a, b) => a.sort - b.sort);
    return projects.find((p) => p.slug === second || String(p.id) === second) || null;
  }

  /* ---------------- 友链 ---------------- */
  if (head === "friend-links") return bundle.friendLinks || [];

  /* ---------------- 收藏夹 ---------------- */
  if (head === "bookmarks") return bundle.bookmarkCategories || [];

  /* ---------------- 站点配置 ---------------- */
  if (head === "site-config") {
    const list: any[] = bundle.siteConfig || [];
    if (!second) return list;
    return list.find((c) => c.key === second) || null;
  }

  /* ---------------- GitHub 登录（静态站没有） ---------------- */
  if (head === "auth") return null;

  return undefined;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const method = (options?.method || "GET").toUpperCase();
  const body = options?.body ? JSON.parse(String(options.body)) : undefined;
  const bundle = await loadBundle();
  const result = resolve(bundle, path, method, body);
  if (result === undefined) {
    throw new ApiError(`静态数据里没有这个接口：${path}`, 404);
  }
  return result as T;
}

function qs(params?: Record<string, string | number | undefined>): string {
  if (!params) return "";
  const entries = Object.entries(params).filter(
    ([, v]) => v !== undefined && v !== ""
  );
  if (!entries.length) return "";
  return "?" + new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString();
}

export { request, qs, ApiError, BASE_URL };