# FISH · Kirameku

个站，Next.js 16（App Router）+ React 19 + Tailwind 4，**纯静态导出**，部署在 Cloudflare Workers 静态资源上。
线上地址：<https://k.ifish.dpdns.org>

---

## 本地运行

```bash
npm install
npm run dev          # http://localhost:3000
```

`npm run dev` 之前会自动跑 `scripts/build-data.mjs`，把 markdown 和 data/*.json 编译成 `public/data.json`。

## 后台管理

```bash
npm run admin        # http://127.0.0.1:4322
```

零新增依赖的本地后台，只监听 `127.0.0.1`，不对外，也不需要数据库。
可以改的东西：

| 板块 | 改的地方 |
|------|----------|
| 文章 | `content/posts/*.md` |
| 相册 | `data/albums.json`（第一次保存时自动生成，之后取代 `data/albums.ts`） |
| 说说 | `data/moments.json`（同上，取代 `data/moments.ts`） |

保存时自动重新生成 `public/data.json`。改完点 **发布到 GitHub** → 推送到
`ifishya/Kirameku` → Cloudflare 自动重新构建，1~3 分钟后线上生效。

发布用的 GitHub token 会自动从 git 凭据管理器读取；读不到就先设环境变量：

```powershell
$env:GITHUB_TOKEN = "ghp_xxx"
npm run admin
```

需要 Node 22+（构建脚本会直接 import `data/*.ts`，依赖 Node 的类型剥离）。

## 内容结构

```
content/posts/*.md     文章，YAML frontmatter：title / description / cover / category /
                       tags / status / is_pinned / published_at
data/albums.ts         相册的初始数据（后台保存后会改用 data/albums.json）
data/moments.ts        说说的初始数据（同上）
public/images/         图片放这里，前台用 /images/xxx.webp 引用
public/data.json       构建产物，前端所有接口都从这一份读
siteConfig.ts          站点标题、作者、社交链接、默认封面、网易云歌单 ID
```

## 构建与部署

```bash
npm run build        # 生成 out/ （静态站点）
```

Cloudflare 侧的配置：

| 项 | 值 |
|----|-----|
| 构建命令 | `npm run build` |
| 输出目录 | `out` |
| 根目录 | `Kirameku` |
| 环境变量 | `NODE_VERSION=22` |

**不要提交 `pnpm-lock.yaml`。** 仓库里有 `package-lock.json`，Cloudflare 会用 `npm ci`；
两个 lockfile 同时存在时会走 pnpm，而 pnpm 下 `next/font/google` 的编译产物路径会不匹配，构建直接失败。

`wrangler.jsonc` 声明了静态资源目录和 404 页面，Workers Builds 按它部署。
自定义域名 `k.ifish.dpdns.org` 在 Worker 的 Domains 里绑定，证书由 `*.ifish.dpdns.org` 的通配符覆盖。

## 静态站的取舍

因为没有任何后端，下面这些是**没有**的：

- 评论、留言板、点赞 —— 前端只在内存里模拟，刷新就没了（以后要的话接 Waline，免费）
- 访问统计
- Live2D 看板娘（`components/widgets/Live2D.tsx` 恒返回 null）
- 小说阅读（`/novel` 需要外部阅读服务，现在是空页）
- `/feed` RSS（`app/feed/route.ts` 是动态路由，静态导出时不生成）

`app/api/client.ts` 是唯一的接口层，所有请求都被它拦到 `public/data.json`。
想以后接真后端，只需要改这一个文件。