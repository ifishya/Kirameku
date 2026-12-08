# FISH · Kirameku

个站，Next.js 16（App Router）+ React 19 + Tailwind 4，**纯静态导出**，部署在 Cloudflare Workers 静态资源上。
线上地址：<https://k.ifish.dpdns.org>

前台是作者 [Xinghongia/Kirameku](https://github.com/Xinghongia/Kirameku) 的原版，只把「运行时调接口」改成了「构建期读 `public/data.json`」。
后台就是作者那套 **vue-pure-admin**，在本地跑，接口换成本地读写 markdown / JSON。

---

## 本地运行

```bash
npm install
npm run dev          # http://localhost:3000
```

`npm run dev` 之前会自动跑 `scripts/build-data.mjs`，把 markdown 和 `content/*.json`、`data/*.json` 编译成 `public/data.json`。

> 国内网络下 `npm run build` 可能卡在 `next/font/google`（要连 fonts.googleapis.com）。
> 部署走 Cloudflare 构建，不受影响；本地想看构建结果就挂个代理。

## 后台管理

```bash
npm run admin        # http://127.0.0.1:4322  → 自动跳到 /admin/
```

跑的是作者原版后台（`Kirameku-backend/admin`，vue-pure-admin v7），**左侧菜单和页面跟线上一模一样**：

文章列表 / 分类 / 标签 / 评论 / 留言 / 说说 / 相册 / 项目 / 友链 / 站点配置 / 收藏夹 / 访客记录

登录：账号随便填，密码随便填，验证码照图里抄（纯前端校验，本地不验后端）。

第一次用要先构建一次后台界面（`dist` 不进仓库）：

```bash
cd Kirameku-backend/admin
pnpm install
pnpm build
```

然后回到 `Kirameku/` 目录 `npm run admin`。

### 改完之后怎么上线

右下角 **发布到 GitHub** → 推 `content/` 和 `data/` → Cloudflare 自动重建，1~3 分钟后线上生效。

发布用的 token 自动从 git 凭据管理器读取；读不到就先设环境变量：

```powershell
$env:GITHUB_TOKEN = "ghp_xxx"
npm run admin
```

### 数据存在哪

后台调的所有接口都由 `scripts/admin-api.mjs` 接管，直接落到仓库文件里，没有数据库：

| 后台页面 | 存到 |
|----------|------|
| 文章列表 / 分类 / 标签 | `content/posts/*.md` + `data/categories.json`、`data/tags.json` |
| 相册管理 | `data/albums.json` |
| 说说管理 | `data/moments.json` |
| 项目管理 | `content/projects.json` |
| 友链管理 | `content/friends.json` |
| 收藏夹管理 | `content/bookmarks.json` |
| 留言管理 | `content/messages.json` |
| 评论管理 | `content/comments.json` |
| 站点配置 | `content/site-config.json` |
| 访客记录 | `data/visitors.json`（纯本地记录，线上不采集） |
| 图片上传 | `public/images/` |

第一次启动时，如果 `data/albums.json`、`data/moments.json` 不存在，会自动从 `data/albums.ts`、`data/moments.ts` 灌一份进去。

需要 Node 22+（构建脚本直接 import `data/*.ts`，靠 Node 的类型剥离）。

## 音乐

歌单有两个来源，构建时（`scripts/build-data.mjs`）合并后写进 `public/music.json`：

**一、自己传的歌（推荐，什么平台都行）**

把文件丢进 `public/music/`，文件名按 `歌手 - 歌名.mp3` 起，构建时自动识别：

```
public/music/
├── 周杰伦 - 晴天.mp3      ← 音频（mp3 / m4a / ogg / flac / wav）
├── 周杰伦 - 晴天.lrc      ← 歌词，可选；同名就自动用
├── 周杰伦 - 晴天.jpg      ← 封面，可选；同名就自动用
└── _auto/                 ← 构建期生成的，别手改，已 gitignore
```

没有 `.lrc` 也没关系：在 `content/music.json` 里给它标一个网易云 ID，构建时会自动去拉歌词和封面：

```json
{
  "songs": [
    { "file": "周杰伦 - 晴天.mp3", "neteaseId": 186016, "name": "晴天", "artist": "周杰伦" }
  ]
}
```

`name` / `artist` 不填就用文件名拆出来的。

**二、网易云歌单**

改 `siteConfig.ts` 里的 `cloudMusicPlaylistId`，构建时用 Meting 拉歌单。播放地址用官方 `song/media/outer/url` 直链。

⚠️ 歌单里的 **VIP / 版权受限的歌会匿名拉流失败**（跟账号有没有黑胶无关，那个接口不带你的登录态），前端会自动跳到下一首。想听这类歌，用第一种方式传本地文件。

## 内容结构

```
content/posts/*.md     文章，YAML frontmatter：title / slug / description / cover / category /
                       tags / status / is_pinned / published_at
content/*.json         项目、友链、收藏夹、留言、评论、站点配置
data/*.json            相册、说说、分类、标签（后台维护）
data/*.ts              上面几个的初始演示数据
public/images/         图片，前台用 /images/xxx.webp 引用
public/live2d/         看板娘资源和模型（作者原版，别删）
public/data.json       构建产物，前端所有接口都从这一份读
siteConfig.ts          站点标题、作者、社交链接、默认封面、网易云歌单 ID
scripts/build-data.mjs 生成 public/data.json
scripts/admin.mjs      后台服务器（静态托管 + 发布按钮）
scripts/admin-api.mjs  后台接口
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

前台只读构建期生成的 `public/data.json`，所以：

- **评论、留言、点赞**：能显示已有内容，但在网页上发的新留言/新评论只存在内存里，刷新就没了。
  要能真正提交，接 [Waline](https://waline.js.org/)（免费，十来分钟，需要个 LeanCloud 账号）。
- **访客统计**：线上不采集，后台的「访客记录」是空的。
- **Live2D 看板娘**：正常工作的，资源在 `public/live2d/`，由站点自己托管。
- **小说 `/novel`**：作者的实现依赖外部阅读接口，静态站里是空页。
- **`/feed` RSS**：`app/feed/route.ts` 是动态路由，静态导出不会生成；站内也没有入口链到它。
- **站点配置**：后台能编辑 `content/site-config.json`，但前台目前没有读它（作者也是前端写死的）。

`app/api/client.ts` 是唯一的接口层，所有请求都被它拦到 `public/data.json`。
想以后接真后端，只需要改这一个文件。