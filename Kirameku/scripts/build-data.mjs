// 把仓库里的 markdown / data/*.ts 编译成一份前端直接读的 data.json
// 用法：node scripts/build-data.mjs
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";

const root = process.cwd();
const outFile = path.join(root, "public", "data.json");

const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(root, rel));

/* ---------------- 文章：content/posts/*.md ---------------- */

function readPosts() {
	const dir = path.join(root, "content", "posts");
	if (!fs.existsSync(dir)) return [];

	const files = fs
		.readdirSync(dir)
		.filter((f) => f.endsWith(".md") || f.endsWith(".mdx"));

	const posts = files.map((file) => {
		const raw = fs.readFileSync(path.join(dir, file), "utf8");
		const { data, content } = matter(raw);
		// 未加引号的日期会被 YAML 解析成 Date 对象，这里直接读原文，避免时区偏移
		const fmRaw = (raw.match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || "";
		const fmStr = (key) => {
			const m = new RegExp(`^[ \\t]*${key}[ \\t]*:[ \\t]*(.*)$`, "m").exec(fmRaw);
			return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
		};
		const slug = data.slug || file.replace(/\.mdx?$/, "");
		const body = content.trim();
		const words = body.replace(/\s/g, "").length;
		const published = fmStr("published_at") || fmStr("date") || "2026-01-01T00:00:00";
		// 封面文件不在 public 里就当没封面，避免线上 404
		let cover = data.cover || "";
		if (cover.startsWith("/") && !fs.existsSync(path.join(root, "public", cover))) {
			cover = "";
		}

		return {
			slug,
			title: data.title || slug,
			description: data.description || "",
			cover,
			category: data.category || "",
			tags: Array.isArray(data.tags) ? data.tags : [],
			status: data.status || "published",
			is_pinned: Boolean(data.is_pinned),
			views: Number(data.views) || 0,
			likes: Number(data.likes) || 0,
			word_count: words,
			reading_time: Math.max(1, Math.round(words / 400)),
			published_at: published,
			created_at: fmStr("created_at") || published,
			updated_at: fmStr("updated_at") || published,
			content: body,
		};
	});

	// 新的在前，id 按这个顺序编号
	posts.sort((a, b) => new Date(b.published_at) - new Date(a.published_at));
	return posts.map((p, i) => ({ id: i + 1, ...p }));
}

/* ---------------- 分类：从文章里汇总 ---------------- */

function buildCategories(posts) {
	const map = new Map();
	for (const post of posts) {
		if (!post.category) continue;
		const slug = post.category;
		if (!map.has(slug)) {
			map.set(slug, {
				id: map.size + 1,
				name: post.category,
				slug,
				description: "",
				sort: map.size,
				post_count: 0,
			});
		}
		map.get(slug).post_count += 1;
	}
	return [...map.values()];
}

/* ---------------- 相册 / 照片 ----------------
 * 优先读 data/albums.json（本地后台写这个），
 * 没有再回落到作者留下的 data/albums.ts。
 */

async function loadAlbumSource() {
	if (exists("data/albums.json")) {
		try {
			const json = JSON.parse(fs.readFileSync(path.join(root, "data", "albums.json"), "utf8"));
			return json.albums || [];
		} catch {
			/* 落到 ts */
		}
	}
	if (!exists("data/albums.ts")) return [];
	try {
		const { albums = [] } = await import("../data/albums.ts");
		return albums;
	} catch (error) {
		console.log(`[data] 读取 data/albums.ts 失败（${error?.message || error}），相册留空`);
		return [];
	}
}

async function readAlbums() {
	const albums = await loadAlbumSource();
	if (!albums.length) return { albums: [], photos: [] };

	let photoId = 0;
	const photos = [];
	const out = albums.map((album, index) => {
		const albumId = index + 1;
		for (const photo of album.photos || []) {
			photoId += 1;
			photos.push({
				id: photoId,
				album_id: albumId,
				url: photo.url,
				caption: photo.caption || "",
				orientation: "landscape",
				sort: photoId,
				created_at: album.date || "",
			});
		}
		return {
			id: albumId,
			title: album.title,
			description: album.description || "",
			cover: album.cover || (album.photos?.[0]?.url ?? ""),
			photo_count: (album.photos || []).length,
			sort: index,
			created_at: album.date || "",
			updated_at: album.date || "",
		};
	});

	return { albums: out, photos };
}

/* ---------------- 说说 ----------------
 * 同样优先 data/moments.json（后台写的），再回落 data/moments.ts。
 */

async function loadMomentSource() {
	if (exists("data/moments.json")) {
		try {
			const json = JSON.parse(fs.readFileSync(path.join(root, "data", "moments.json"), "utf8"));
			return json.moments || [];
		} catch {
			/* 落到 ts */
		}
	}
	if (!exists("data/moments.ts")) return [];
	try {
		const { momentsData = [] } = await import("../data/moments.ts");
		return momentsData;
	} catch (error) {
		console.log(`[data] 读取 data/moments.ts 失败（${error?.message || error}），说说留空`);
		return [];
	}
}

async function readChatters() {
	const momentsData = await loadMomentSource();

	return momentsData
		.map((m, i) => ({
			id: Number(m.id) || i + 1,
			content: m.content,
			images: m.images || [],
			mood: m.mood || "",
			likes: Number(m.likes) || 0,
			comments_count: 0,
			status: "published",
			created_at: m.created_at,
			updated_at: m.created_at,
		}))
		.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
}

/* ---------------- 其它：可选 JSON 文件 ---------------- */

function readJson(rel, fallback) {
	const file = path.join(root, rel);
	if (!fs.existsSync(file)) return fallback;
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return fallback;
	}
}

/* ---------------- 汇总 ---------------- */

const posts = readPosts();
const { albums, photos } = await readAlbums();
const chatters = await readChatters();

const data = {
	generatedAt: new Date().toISOString(),
	posts,
	categories: buildCategories(posts),
	albums,
	photos,
	chatters,
	// 下面这些以后由本地后台生成
	chatterComments: readJson("content/chatter-comments.json", {}),
	comments: readJson("content/comments.json", {}),
	messages: readJson("content/messages.json", []),
	projects: readJson("content/projects.json", []),
	friendLinks: readJson("content/friends.json", []),
	bookmarkCategories: readJson("content/bookmarks.json", []),
	siteConfig: readJson("content/site-config.json", []),
};

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(data), "utf8");

const size = (fs.statSync(outFile).size / 1024).toFixed(1);
console.log(
	`[data] 文章 ${posts.length} · 分类 ${data.categories.length} · 相册 ${albums.length} · 照片 ${photos.length} · 说说 ${chatters.length}  →  public/data.json (${size} KB)`,
);

/* ---------------- 歌单：构建时从网易云拉一次 ---------------- */

/** 探测歌曲是否可播（版权受限的歌会 404） */
async function probeAudio(url) {
	try {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 5000);
		const res = await fetch(url, {
			redirect: "follow",
			headers: { range: "bytes=0-0" },
			signal: controller.signal,
		});
		clearTimeout(timer);
		const type = res.headers.get("content-type") || "";
		res.body?.cancel?.();
		if (res.status === 404 || res.status === 403) return false;
		return !type || /audio|octet-stream/.test(type);
	} catch {
		// 网络抖动时保留这首歌，别因为一次探测把整张歌单丢掉
		return true;
	}
}

/** 从歌曲详情拿专辑封面（meting 的 pic() 给的地址会 404） */
async function neteaseCoverUrl(id) {
	try {
		const res = await fetch(`https://music.163.com/api/song/detail?ids=[${id}]`, {
			headers: { referer: "https://music.163.com/", "user-agent": "Mozilla/5.0" },
		});
		if (!res.ok) return "";
		const json = await res.json();
		return json?.songs?.[0]?.album?.picUrl || "";
	} catch {
		return "";
	}
}

async function buildMusic() {
	const musicFile = path.join(root, "public", "music.json");
	const lrcDir = path.join(root, "public", "music");
	let playlistId = "";
	try {
		const raw = fs.readFileSync(path.join(root, "siteConfig.ts"), "utf8");
		playlistId = /cloudMusicPlaylistId:\s*"([^"]+)"/.exec(raw)?.[1] || "";
	} catch {
		/* ignore */
	}

	if (!playlistId) {
		fs.writeFileSync(musicFile, "[]", "utf8");
		console.log("[music] 没有配置歌单 ID，写入空列表");
		return;
	}

	try {
		const { default: Meting } = await import("@meting/core");
		const meting = new Meting("netease");
		meting.format(true);
		const raw = await meting.playlist(String(playlistId));
		const list = JSON.parse(raw);

		// 清掉上次生成的歌词，避免残留
		if (fs.existsSync(lrcDir)) fs.rmSync(lrcDir, { recursive: true, force: true });
		fs.mkdirSync(lrcDir, { recursive: true });

		const songs = [];
		let skipped = 0;
		for (const item of list) {
			const id = item.url_id || item.id;
			if (!id) continue;

			// 官方 outer 直链，不签名不过期；VIP/版权歌会 404
			const src = `https://music.163.com/song/media/outer/url?id=${id}.mp3`;
			if (!(await probeAudio(src))) {
				skipped += 1;
				console.log(`[music] 跳过（版权受限）${item.name}`);
				continue;
			}

			// 封面：构建期下载到本地，避免 CDN 防盗链/失效
			let cover = "";
			try {
				const picUrl = await neteaseCoverUrl(id);
				if (picUrl) {
					const img = await fetch(`${picUrl}?param=300y300`);
					if (img.ok) {
						const buf = Buffer.from(await img.arrayBuffer());
						if (buf.length > 1024) {
							fs.writeFileSync(path.join(lrcDir, `${id}.jpg`), buf);
							cover = `/music/${id}.jpg`;
						}
					}
				}
			} catch {
				/* ignore */
			}

			// 歌词存成本地文件，前端直接 fetch
			let lrcUrl = "";
			try {
				const rawLrc = await meting.lyric(id);
				let text = "";
				try {
					text = JSON.parse(rawLrc)?.lyric || "";
				} catch {
					text = String(rawLrc || "");
				}
				if (text.trim()) {
					fs.writeFileSync(path.join(lrcDir, `${id}.lrc`), text, "utf8");
					lrcUrl = `/music/${id}.lrc`;
				}
			} catch {
				/* ignore */
			}

			songs.push({
				id: Number(id),
				name: item.name || "",
				artist: Array.isArray(item.artist) ? item.artist.join(" / ") : String(item.artist || ""),
				album: item.album || "",
				src,
				cover,
				lrcUrl,
			});
		}

		fs.writeFileSync(musicFile, JSON.stringify(songs, null, 2), "utf8");
		console.log(`[music] 歌单 ${playlistId} → ${songs.length} 首可播${skipped ? `（跳过 ${skipped} 首）` : ""}`);
	} catch (error) {
		fs.writeFileSync(musicFile, "[]", "utf8");
		console.log(`[music] 拉取失败（${error?.message || error}），写入空列表`);
	}
}

await buildMusic();