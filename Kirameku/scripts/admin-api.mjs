// 本地 API —— 顶替作者的 FastAPI，直接把数据读写到 markdown / JSON
// 契约来源：Kirameku-backend/app/api/*.py + app/schemas/*.py
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";

const pad = (n) => String(n).padStart(2, "0");

function nowLocal(d = new Date()) {
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function slugify(input) {
	const s = String(input || "")
		.trim()
		.toLowerCase()
		.replace(/\s+/g, "-")
		.replace(/[^0-9a-z\u4e00-\u9fa5._-]+/g, "")
		.replace(/-{2,}/g, "-")
		.replace(/^[-._]+|[-._]+$/g, "");
	return s || `item-${Date.now()}`;
}

/* ================= 存储层 ================= */

export function createStore(root) {
	const postsDir = path.join(root, "content", "posts");
	const dataDir = path.join(root, "data");
	const imagesDir = path.join(root, "public", "images");

	const abs = (rel) => path.join(root, rel);

	function readJson(rel, fallback) {
		const file = abs(rel);
		if (!fs.existsSync(file)) return structuredClone(fallback);
		try {
			return JSON.parse(fs.readFileSync(file, "utf8"));
		} catch {
			return structuredClone(fallback);
		}
	}

	function writeJson(rel, value) {
		const file = abs(rel);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf8");
	}

	/* ---------- 文章 ---------- */

	const POST_KEYS = ["title", "description", "cover", "category", "tags", "status", "is_pinned", "published_at"];

	function yamlValue(v) {
		if (Array.isArray(v)) return `[${v.map((x) => JSON.stringify(String(x))).join(", ")}]`;
		if (typeof v === "boolean") return String(v);
		if (typeof v === "number" && Number.isFinite(v)) return String(v);
		if (v === null || v === undefined) return '""';
		return JSON.stringify(String(v));
	}

	function emitFrontmatter(obj) {
		const lines = ["---"];
		const emit = (k, v) => {
			if (v !== undefined) lines.push(`${k}: ${yamlValue(v)}`);
		};
		for (const k of POST_KEYS) emit(k, obj[k]);
		for (const k of Object.keys(obj)) if (!POST_KEYS.includes(k)) emit(k, obj[k]);
		lines.push("---");
		return lines.join("\n");
	}

	function rawField(raw, key) {
		const fm = (raw.match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || "";
		const m = new RegExp(`^[ \\t]*${key}[ \\t]*:[ \\t]*(.*)$`, "m").exec(fm);
		return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
	}

	function readPosts() {
		if (!fs.existsSync(postsDir)) return [];
		return fs
			.readdirSync(postsDir)
			.filter((f) => /\.mdx?$/.test(f))
			.map((file) => {
				const raw = fs.readFileSync(path.join(postsDir, file), "utf8");
				const parsed = matter(raw);
				const d = parsed.data || {};
				const slug = d.slug || file.replace(/\.mdx?$/, "");
				return {
					file,
					slug,
					title: d.title || "",
					description: d.description || "",
					cover: d.cover || "",
					category: d.category || "",
					tags: Array.isArray(d.tags) ? d.tags.map(String) : [],
					status: d.status || "published",
					is_pinned: Boolean(d.is_pinned),
					views: Number(d.views) || 0,
					likes: Number(d.likes) || 0,
					published_at: rawField(raw, "published_at") || rawField(raw, "date") || "",
					created_at: rawField(raw, "created_at") || "",
					updated_at: rawField(raw, "updated_at") || "",
					extra: d,
					content: parsed.content.replace(/^\n+/, "").replace(/\s+$/, ""),
				};
			})
			.sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)));
	}

	// 文章 id 按排序位置生成，和 build-data.mjs 保持一致
	function listPosts() {
		return readPosts().map((p, i) => ({ id: i + 1, ...p }));
	}

	function writePostFile(rec) {
		fs.mkdirSync(postsDir, { recursive: true });
		const slug = slugify(rec.slug || rec.title);
		const target = path.join(postsDir, `${slug}.md`);
		const old = rec.file ? path.join(postsDir, path.basename(rec.file)) : null;
		const fm = {
			title: rec.title || "无标题",
			description: rec.description || "",
			cover: rec.cover || "",
			category: rec.category || "",
			tags: rec.tags || [],
			status: rec.status || "draft",
			is_pinned: Boolean(rec.is_pinned),
			published_at: rec.published_at || nowLocal(),
		};
		const body = String(rec.content || "").replace(/^\n+/, "").replace(/\s+$/, "");
		fs.writeFileSync(target, `${emitFrontmatter(fm)}\n\n${body}\n`, "utf8");
		if (old && path.resolve(old) !== path.resolve(target) && fs.existsSync(old)) fs.unlinkSync(old);
		return path.basename(target);
	}

	function deletePostFile(rec) {
		const file = path.join(postsDir, path.basename(rec.file));
		if (fs.existsSync(file)) fs.unlinkSync(file);
	}

	/* ---------- 分类 / 标签（从文章汇总，可增删改） ---------- */

	function readTaxonomy(kind) {
		const rel = `data/${kind}.json`;
		const list = readJson(rel, null);
		if (Array.isArray(list)) return list;
		// 首次：从文章里扒
		const seen = new Map();
		for (const p of readPosts()) {
			const names = kind === "categories" ? (p.category ? [p.category] : []) : p.tags;
			for (const name of names) {
				if (!seen.has(name)) seen.set(name, { id: seen.size + 1, name, slug: slugify(name) });
			}
		}
		const seeded = [...seen.values()];
		writeJson(rel, seeded);
		return seeded;
	}

	function categoryCounts() {
		const map = new Map();
		for (const p of readPosts()) if (p.category) map.set(p.category, (map.get(p.category) || 0) + 1);
		return map;
	}

	function tagCounts() {
		const map = new Map();
		for (const p of readPosts()) for (const t of p.tags) map.set(t, (map.get(t) || 0) + 1);
		return map;
	}

	/* ---------- 相册 ---------- */

	function readAlbums() {
		const j = readJson("data/albums.json", null);
		let albums = j && Array.isArray(j.albums) ? j.albums : null;
		if (!albums) {
			// 首次：从 data/albums.ts 的等价内容起步（这里直接用空表，由后台自己建）
			albums = [];
		}
		let photoId = 0;
		const photos = [];
		const out = albums.map((a, i) => {
			const aid = i + 1;
			const list = (a.photos || []).map((ph) => {
				photoId += 1;
				photos.push({
					id: photoId,
					album_id: aid,
					url: ph.url,
					caption: ph.caption || "",
					orientation: ph.orientation || "landscape",
					sort: photoId,
					created_at: ph.created_at || a.created_at || nowLocal(),
				});
				return ph;
			});
			return {
				_id: aid,
				title: a.title || "",
				description: a.description || "",
				cover: a.cover || "",
				date: a.date || "",
				sort: i,
				created_at: a.created_at || nowLocal(),
				updated_at: a.updated_at || a.created_at || nowLocal(),
				photos: list,
			};
		});
		return { albums: out, photos, raw: albums };
	}

	function writeAlbums(albums) {
		writeJson("data/albums.json", {
			albums: albums.map((a) => ({
				title: a.title || "未命名相册",
				description: a.description || "",
				cover: a.cover || "",
				date: a.date || "",
				created_at: a.created_at || nowLocal(),
				updated_at: nowLocal(),
				photos: (a.photos || []).map((p) => ({ url: p.url, caption: p.caption || "" })).filter((p) => p.url),
			})),
		});
	}

	/* ---------- 说说 ---------- */

	function readChatters() {
		const j = readJson("data/moments.json", null);
		const list = j && Array.isArray(j.moments) ? j.moments : [];
		return list.map((m, i) => ({
			id: Number(m.id) || i + 1,
			content: m.content || "",
			images: Array.isArray(m.images) ? m.images : [],
			mood: m.mood || "",
			likes: Number(m.likes) || 0,
			comments_count: 0,
			status: m.status || "published",
			created_at: m.created_at || nowLocal(),
			updated_at: m.updated_at || m.created_at || nowLocal(),
		}));
	}

	function writeChatters(list) {
		writeJson("data/moments.json", {
			moments: list.map((m) => ({
				id: String(m.id),
				content: m.content || "",
				images: m.images || [],
				mood: m.mood || "",
				likes: Number(m.likes) || 0,
				created_at: m.created_at || nowLocal(),
			})),
		});
	}

	/* ---------- 通用 CRUD（项目/友链/书签/留言/评论/站点配置/访客） ---------- */

	const simple = {
		projects: { rel: "content/projects.json", key: "name" },
		friends: { rel: "content/friends.json", key: "name" },
		bookmarks: { rel: "content/bookmarks.json", key: "name" },
		messages: { rel: "content/messages.json", key: "content" },
		comments: { rel: "content/comments.json", key: "content" },
		siteConfig: { rel: "content/site-config.json", key: "key" },
		visitors: { rel: "data/visitors.json", key: "ip" },
	};

	function readList(name) {
		const v = readJson(simple[name].rel, []);
		return Array.isArray(v) ? v : [];
	}

	function writeList(name, list) {
		writeJson(simple[name].rel, list);
	}

	function nextId(list) {
		return list.reduce((n, x) => Math.max(n, Number(x.id) || 0), 0) + 1;
	}

	return {
		root,
		postsDir,
		dataDir,
		imagesDir,
		readJson,
		writeJson,
		nowLocal,
		slugify,
		readPosts,
		listPosts,
		writePostFile,
		deletePostFile,
		readTaxonomy,
		categoryCounts,
		tagCounts,
		readAlbums,
		writeAlbums,
		readChatters,
		writeChatters,
		readList,
		writeList,
		nextId,
	};
}

/* ================= 路由 ================= */

export function createApi(root, store = createStore(root)) {
	const routes = [];
	const on = (method, pattern, handler) => routes.push({ method, pattern: pattern.split("/"), handler });

	const num = (v) => Number(v) || 0;
	const str = (v) => (v === undefined || v === null ? "" : String(v));

	/* ---- 鉴权 ---- */
	const TOKEN = "local-dev-token";
	const userOut = {
		avatar: "/images/hong.jpg",
		username: "admin",
		nickname: "站长",
		email: "",
		phone: "",
		description: "",
		roles: ["admin"],
		permissions: ["*:*:*"],
	};

	on("POST", "/api/auth/login", ({ body }) => {
		// 本地只绑 127.0.0.1，不校验密码；用户名随便填
		void body;
		return {
			code: 0,
			message: "success",
			data: {
				accessToken: TOKEN,
				refreshToken: "",
				expires: new Date(Date.now() + 7 * 864e5).toISOString(),
				avatar: userOut.avatar,
				username: userOut.username,
				nickname: userOut.nickname,
				roles: userOut.roles,
				permissions: userOut.permissions,
			},
		};
	});
	/* ---- 菜单（作者后端就是返回空数组，菜单全靠前端静态模块） ---- */
	on("GET", "/api/routes", () => ({ code: 0, message: "success", data: [] }));
	on("GET", "/api/health", () => ({ status: "ok" }));

	on("GET", "/api/auth/me", () => ({ code: 0, message: "success", data: userOut }));
	on("PUT", "/api/auth/me", () => ({ code: 0, message: "更新成功" }));
	on("POST", "/api/auth/refresh-token", () => ({
		code: 0,
		message: "success",
		data: { accessToken: TOKEN, refreshToken: "", expires: new Date(Date.now() + 7 * 864e5).toISOString() },
	}));

	/* ---- 文章 ---- */
	const postOut = (p) => ({
		id: p.id,
		title: p.title,
		slug: p.slug,
		description: p.description,
		cover: p.cover,
		category: p.category,
		tags: p.tags,
		status: p.status,
		is_pinned: p.is_pinned,
		views: p.views,
		likes: p.likes,
		word_count: p.content.replace(/\s/g, "").length,
		reading_time: Math.max(1, Math.round(p.content.replace(/\s/g, "").length / 400)),
		published_at: p.published_at || null,
		created_at: p.created_at || p.published_at || store.nowLocal(),
		updated_at: p.updated_at || p.published_at || store.nowLocal(),
	});

	on("GET", "/api/posts", ({ query }) => {
		let list = store.listPosts();
		if (query.status) list = list.filter((p) => p.status === query.status);
		if (query.category) list = list.filter((p) => p.category === query.category);
		if (query.tag) list = list.filter((p) => p.tags.includes(query.tag));
		const size = num(query.size) || 100;
		const page = num(query.page) || 1;
		return list.slice((page - 1) * size, page * size).map(postOut);
	});
	on("GET", "/api/posts/count", ({ query }) => {
		let list = store.listPosts();
		if (query.status) list = list.filter((p) => p.status === query.status);
		return { count: list.length };
	});
	on("GET", "/api/posts/detail/:id", ({ params }) => {
		const p = store.listPosts().find((x) => x.id === num(params.id));
		if (!p) throw Object.assign(new Error("文章不存在"), { status: 404 });
		return { ...postOut(p), content: p.content };
	});
	on("GET", "/api/posts/:slug", ({ params }) => {
		const p = store.listPosts().find((x) => x.slug === params.slug);
		if (!p) throw Object.assign(new Error("文章不存在"), { status: 404 });
		return { ...postOut(p), content: p.content };
	});
	on("POST", "/api/posts", ({ body }) => {
		const cats = store.readTaxonomy("categories");
		const cat = body.category_id ? cats.find((c) => c.id === num(body.category_id)) : null;
		const rec = {
			title: str(body.title) || "无标题",
			slug: str(body.slug) || str(body.title),
			description: str(body.description),
			content: str(body.content),
			cover: str(body.cover),
			category: cat ? cat.name : "",
			tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
			status: str(body.status) || "draft",
			is_pinned: Boolean(body.is_pinned),
			published_at: store.nowLocal(),
		};
		rec.file = store.writePostFile(rec);
		const found = store.listPosts().find((p) => p.file === rec.file);
		return postOut(found);
	});
	on("PUT", "/api/posts/:id", ({ params, body }) => {
		const cur = store.listPosts().find((x) => x.id === num(params.id));
		if (!cur) throw Object.assign(new Error("文章不存在"), { status: 404 });
		const cats = store.readTaxonomy("categories");
		const cat = body.category_id ? cats.find((c) => c.id === num(body.category_id)) : null;
		const rec = {
			...cur,
			file: cur.file,
			title: body.title !== undefined ? str(body.title) : cur.title,
			slug: body.slug !== undefined ? str(body.slug) : cur.slug,
			description: body.description !== undefined ? str(body.description) : cur.description,
			content: body.content !== undefined ? str(body.content) : cur.content,
			cover: body.cover !== undefined ? str(body.cover) : cur.cover,
			category: cat ? cat.name : body.category_id === 0 || body.category_id === null ? "" : cur.category,
			tags: Array.isArray(body.tags) ? body.tags.map(String) : cur.tags,
			status: body.status !== undefined ? str(body.status) : cur.status,
			is_pinned: body.is_pinned !== undefined ? Boolean(body.is_pinned) : cur.is_pinned,
		};
		rec.file = store.writePostFile(rec);
		const found = store.listPosts().find((p) => p.file === rec.file);
		return postOut(found);
	});
	on("DELETE", "/api/posts/:id", ({ params }) => {
		const cur = store.listPosts().find((x) => x.id === num(params.id));
		if (cur) store.deletePostFile(cur);
		return { ok: true };
	});

	/* ---- 分类 ---- */
	const catOut = (c) => ({
		id: c.id,
		name: c.name,
		slug: c.slug,
		description: c.description || "",
		sort: c.sort || 0,
		post_count: store.categoryCounts().get(c.name) || 0,
		created_at: c.created_at || store.nowLocal(),
		updated_at: c.updated_at || c.created_at || store.nowLocal(),
	});
	on("GET", "/api/categories", () => store.readTaxonomy("categories").map(catOut));
	on("POST", "/api/categories", ({ body }) => {
		const list = store.readTaxonomy("categories");
		const rec = {
			id: store.nextId(list),
			name: str(body.name),
			slug: str(body.slug) || store.slugify(body.name),
			description: str(body.description),
			sort: num(body.sort),
			created_at: store.nowLocal(),
		};
		list.push(rec);
		store.writeJson("data/categories.json", list);
		return catOut(rec);
	});
	on("PUT", "/api/categories/:id", ({ params, body }) => {
		const list = store.readTaxonomy("categories");
		const rec = list.find((c) => c.id === num(params.id));
		if (!rec) throw Object.assign(new Error("分类不存在"), { status: 404 });
		Object.assign(rec, {
			name: body.name !== undefined ? str(body.name) : rec.name,
			slug: body.slug !== undefined ? str(body.slug) : rec.slug,
			description: body.description !== undefined ? str(body.description) : rec.description,
			sort: body.sort !== undefined ? num(body.sort) : rec.sort,
			updated_at: store.nowLocal(),
		});
		store.writeJson("data/categories.json", list);
		return catOut(rec);
	});
	on("DELETE", "/api/categories/:id", ({ params }) => {
		const list = store.readTaxonomy("categories").filter((c) => c.id !== num(params.id));
		store.writeJson("data/categories.json", list);
		return { ok: true };
	});

	/* ---- 标签 ---- */
	const tagOut = (t) => ({
		id: t.id,
		name: t.name,
		slug: t.slug,
		post_count: store.tagCounts().get(t.name) || 0,
	});
	on("GET", "/api/tags", () => store.readTaxonomy("tags").map(tagOut));
	on("POST", "/api/tags", ({ body }) => {
		const list = store.readTaxonomy("tags");
		const rec = { id: store.nextId(list), name: str(body.name), slug: str(body.slug) || store.slugify(body.name) };
		list.push(rec);
		store.writeJson("data/tags.json", list);
		return tagOut(rec);
	});
	on("PUT", "/api/tags/:id", ({ params, body }) => {
		const list = store.readTaxonomy("tags");
		const rec = list.find((t) => t.id === num(params.id));
		if (!rec) throw Object.assign(new Error("标签不存在"), { status: 404 });
		if (body.name !== undefined) rec.name = str(body.name);
		if (body.slug !== undefined) rec.slug = str(body.slug);
		store.writeJson("data/tags.json", list);
		return tagOut(rec);
	});
	on("DELETE", "/api/tags/:id", ({ params }) => {
		store.writeJson("data/tags.json", store.readTaxonomy("tags").filter((t) => t.id !== num(params.id)));
		return { ok: true };
	});

	/* ---- 相册 ---- */
	const albumOut = (a) => ({
		id: a._id,
		title: a.title,
		description: a.description,
		cover: a.cover,
		photo_count: a.photos.length,
		sort: a.sort,
		created_at: a.created_at,
		updated_at: a.updated_at,
	});
	const photoOut = (p) => ({
		id: p.id,
		album_id: p.album_id,
		url: p.url,
		caption: p.caption,
		orientation: p.orientation,
		sort: p.sort,
		created_at: p.created_at,
	});

	on("GET", "/api/albums", () => store.readAlbums().albums.map(albumOut));
	on("GET", "/api/albums/:id", ({ params }) => {
		const a = store.readAlbums().albums.find((x) => x._id === num(params.id));
		if (!a) throw Object.assign(new Error("相册不存在"), { status: 404 });
		return albumOut(a);
	});
	on("GET", "/api/albums/:id/photos", ({ params }) =>
		store
			.readAlbums()
			.photos.filter((p) => p.album_id === num(params.id))
			.map(photoOut),
	);
	on("POST", "/api/albums", ({ body }) => {
		const { albums } = store.readAlbums();
		albums.push({
			title: str(body.title) || "未命名相册",
			description: str(body.description),
			cover: str(body.cover),
			date: str(body.date),
			sort: num(body.sort),
			created_at: store.nowLocal(),
			photos: [],
		});
		store.writeAlbums(albums);
		const list = store.readAlbums().albums;
		return albumOut(list[list.length - 1]);
	});
	on("PUT", "/api/albums/:id", ({ params, body }) => {
		const { albums } = store.readAlbums();
		const a = albums.find((x) => x._id === num(params.id));
		if (!a) throw Object.assign(new Error("相册不存在"), { status: 404 });
		if (body.title !== undefined) a.title = str(body.title);
		if (body.description !== undefined) a.description = str(body.description);
		if (body.cover !== undefined) a.cover = str(body.cover);
		if (body.date !== undefined) a.date = str(body.date);
		if (body.sort !== undefined) a.sort = num(body.sort);
		store.writeAlbums(albums);
		const fresh = store.readAlbums().albums.find((x) => x._id === num(params.id));
		return albumOut(fresh);
	});
	on("DELETE", "/api/albums/:id", ({ params }) => {
		const { albums } = store.readAlbums();
		store.writeAlbums(albums.filter((x) => x._id !== num(params.id)));
		return { ok: true };
	});
	on("POST", "/api/albums/photos", ({ body }) => {
		const { albums } = store.readAlbums();
		const a = albums.find((x) => x._id === num(body.album_id));
		if (!a) throw Object.assign(new Error("相册不存在"), { status: 404 });
		a.photos.push({ url: str(body.url), caption: str(body.caption), orientation: str(body.orientation) || "landscape" });
		store.writeAlbums(albums);
		const all = store.readAlbums().photos.filter((p) => p.album_id === num(body.album_id));
		return photoOut(all[all.length - 1]);
	});
	on("DELETE", "/api/albums/photos/:id", ({ params }) => {
		const { albums, photos } = store.readAlbums();
		const target = photos.find((p) => p.id === num(params.id));
		if (target) {
			const a = albums.find((x) => x._id === target.album_id);
			if (a) a.photos = a.photos.filter((ph) => !(ph.url === target.url && (ph.caption || "") === target.caption));
			store.writeAlbums(albums);
		}
		return { ok: true };
	});

	/* ---- 说说 ---- */
	const chatterOut = (c) => ({
		id: c.id,
		content: c.content,
		images: c.images,
		mood: c.mood,
		likes: c.likes,
		comments_count: c.comments_count || 0,
		status: c.status || "published",
		created_at: c.created_at,
		updated_at: c.updated_at,
	});
	on("GET", "/api/chatters", ({ query }) => {
		let list = store.readChatters();
		if (query.status) list = list.filter((c) => c.status === query.status);
		return list.map(chatterOut);
	});
	on("GET", "/api/chatters/admin", () => store.readChatters().map(chatterOut));
	on("GET", "/api/chatters/count", () => ({ count: store.readChatters().length }));
	on("GET", "/api/chatters/:id", ({ params }) => {
		const c = store.readChatters().find((x) => x.id === num(params.id));
		if (!c) throw Object.assign(new Error("说说不存在"), { status: 404 });
		return chatterOut(c);
	});
	on("POST", "/api/chatters", ({ body }) => {
		const list = store.readChatters();
		const rec = {
			id: store.nextId(list),
			content: str(body.content),
			images: Array.isArray(body.images) ? body.images.map(String) : [],
			mood: str(body.mood),
			likes: 0,
			status: str(body.status) || "published",
			created_at: store.nowLocal(),
		};
		list.push(rec);
		store.writeChatters(list);
		return chatterOut(rec);
	});
	on("PUT", "/api/chatters/:id", ({ params, body }) => {
		const list = store.readChatters();
		const rec = list.find((c) => c.id === num(params.id));
		if (!rec) throw Object.assign(new Error("说说不存在"), { status: 404 });
		if (body.content !== undefined) rec.content = str(body.content);
		if (Array.isArray(body.images)) rec.images = body.images.map(String);
		if (body.mood !== undefined) rec.mood = str(body.mood);
		if (body.status !== undefined) rec.status = str(body.status);
		store.writeChatters(list);
		return chatterOut(rec);
	});
	on("DELETE", "/api/chatters/:id", ({ params }) => {
		store.writeChatters(store.readChatters().filter((c) => c.id !== num(params.id)));
		return { ok: true };
	});

	/* ---- 项目 ---- */
	const projectOut = (p) => ({
		id: p.id,
		name: p.name || "",
		slug: p.slug || "",
		description: p.description || "",
		long_description: p.long_description || "",
		cover_image: p.cover_image || "",
		tech_stack: p.tech_stack || [],
		link_github: p.link_github || "",
		link_gitee: p.link_gitee || "",
		link_live: p.link_live || "",
		link_docs: p.link_docs || "",
		status: p.status || "developing",
		status_label: p.status_label || "",
		is_featured: Boolean(p.is_featured),
		sort: num(p.sort),
		created_at: p.created_at || store.nowLocal(),
	});
	on("GET", "/api/projects", () => store.readList("projects").map(projectOut));
	on("POST", "/api/projects", ({ body }) => {
		const list = store.readList("projects");
		const rec = { id: store.nextId(list), created_at: store.nowLocal(), ...body };
		list.push(rec);
		store.writeList("projects", list);
		return projectOut(rec);
	});
	on("PUT", "/api/projects/:id", ({ params, body }) => {
		const list = store.readList("projects");
		const rec = list.find((x) => x.id === num(params.id));
		if (!rec) throw Object.assign(new Error("项目不存在"), { status: 404 });
		Object.assign(rec, body);
		store.writeList("projects", list);
		return projectOut(rec);
	});
	on("DELETE", "/api/projects/:id", ({ params }) => {
		store.writeList("projects", store.readList("projects").filter((x) => x.id !== num(params.id)));
		return { ok: true };
	});

	/* ---- 友链 ---- */
	const friendOut = (f) => ({
		id: f.id,
		name: f.name || "",
		url: f.url || "",
		avatar: f.avatar || "",
		description: f.description || "",
		sort: num(f.sort),
		is_approved: f.is_approved !== false,
		created_at: f.created_at || store.nowLocal(),
		updated_at: f.updated_at || f.created_at || store.nowLocal(),
	});
	on("GET", "/api/friend-links", () => store.readList("friends").map(friendOut));
	on("GET", "/api/friend-links/admin", () => store.readList("friends").map(friendOut));
	on("POST", "/api/friend-links", ({ body }) => {
		const list = store.readList("friends");
		const rec = { id: store.nextId(list), created_at: store.nowLocal(), ...body, is_approved: true };
		list.push(rec);
		store.writeList("friends", list);
		return friendOut(rec);
	});
	on("PUT", "/api/friend-links/:id", ({ params, body }) => {
		const list = store.readList("friends");
		const rec = list.find((x) => x.id === num(params.id));
		if (!rec) throw Object.assign(new Error("友链不存在"), { status: 404 });
		Object.assign(rec, body, { updated_at: store.nowLocal() });
		store.writeList("friends", list);
		return friendOut(rec);
	});
	on("DELETE", "/api/friend-links/:id", ({ params }) => {
		store.writeList("friends", store.readList("friends").filter((x) => x.id !== num(params.id)));
		return { ok: true };
	});

	/* ---- 书签 ---- */
	on("GET", "/api/bookmarks", () => {
		const cats = store.readList("bookmarks");
		return cats.map((c) => ({ ...c, sites: c.sites || [] }));
	});
	on("GET", "/api/bookmarks/categories", () => store.readList("bookmarks").map((c) => ({ ...c, sites: undefined })));
	on("POST", "/api/bookmarks/categories", ({ body }) => {
		const list = store.readList("bookmarks");
		const rec = { id: store.nextId(list), created_at: store.nowLocal(), sites: [], ...body };
		list.push(rec);
		store.writeList("bookmarks", list);
		return rec;
	});
	on("PUT", "/api/bookmarks/categories/:id", ({ params, body }) => {
		const list = store.readList("bookmarks");
		const rec = list.find((x) => x.id === num(params.id));
		if (!rec) throw Object.assign(new Error("分类不存在"), { status: 404 });
		Object.assign(rec, body, { updated_at: store.nowLocal() });
		store.writeList("bookmarks", list);
		return rec;
	});
	on("DELETE", "/api/bookmarks/categories/:id", ({ params }) => {
		store.writeList("bookmarks", store.readList("bookmarks").filter((x) => x.id !== num(params.id)));
		return { ok: true };
	});
	on("GET", "/api/bookmarks/sites", ({ query }) => {
		const cats = store.readList("bookmarks");
		const all = cats.flatMap((c) => (c.sites || []).map((s) => ({ ...s, category_id: c.id })));
		return query.category_id ? all.filter((s) => s.category_id === num(query.category_id)) : all;
	});
	on("POST", "/api/bookmarks/sites", ({ body }) => {
		const list = store.readList("bookmarks");
		const cat = list.find((c) => c.id === num(body.category_id));
		if (!cat) throw Object.assign(new Error("分类不存在"), { status: 404 });
		cat.sites = cat.sites || [];
		const rec = { id: store.nextId(cat.sites), created_at: store.nowLocal(), ...body };
		cat.sites.push(rec);
		store.writeList("bookmarks", list);
		return { ...rec, category_id: cat.id };
	});
	on("PUT", "/api/bookmarks/sites/:id", ({ params, body }) => {
		const list = store.readList("bookmarks");
		for (const cat of list) {
			const rec = (cat.sites || []).find((s) => s.id === num(params.id));
			if (rec) {
				Object.assign(rec, body, { updated_at: store.nowLocal() });
				store.writeList("bookmarks", list);
				return { ...rec, category_id: cat.id };
			}
		}
		throw Object.assign(new Error("站点不存在"), { status: 404 });
	});
	on("DELETE", "/api/bookmarks/sites/:id", ({ params }) => {
		const list = store.readList("bookmarks");
		for (const cat of list) cat.sites = (cat.sites || []).filter((s) => s.id !== num(params.id));
		store.writeList("bookmarks", list);
		return { ok: true };
	});

	/* ---- 站点配置 ---- */
	on("GET", "/api/site-config/list", () =>
		store.readList("siteConfig").map((c, i) => ({ id: c.id || i + 1, key: c.key, value: c.value, description: c.description || "" })),
	);
	on("GET", "/api/site-config/:key", ({ params }) => {
		const rec = store.readList("siteConfig").find((c) => c.key === params.key);
		if (!rec) throw Object.assign(new Error("配置不存在"), { status: 404 });
		return { id: rec.id, key: rec.key, value: rec.value, description: rec.description || "" };
	});
	on("POST", "/api/site-config", ({ body }) => {
		const list = store.readList("siteConfig");
		const rec = { id: store.nextId(list), key: str(body.key), value: str(body.value), description: str(body.description) };
		list.push(rec);
		store.writeList("siteConfig", list);
		return rec;
	});
	on("PUT", "/api/site-config/:key", ({ params, body }) => {
		const list = store.readList("siteConfig");
		const rec = list.find((c) => c.key === params.key);
		if (!rec) throw Object.assign(new Error("配置不存在"), { status: 404 });
		if (body.value !== undefined) rec.value = str(body.value);
		if (body.description !== undefined) rec.description = str(body.description);
		store.writeList("siteConfig", list);
		return rec;
	});
	on("DELETE", "/api/site-config/:key", ({ params }) => {
		store.writeList("siteConfig", store.readList("siteConfig").filter((c) => c.key !== params.key));
		return { ok: true };
	});

	/* ---- 留言板 ---- */
	const msgOut = (m) => ({
		id: m.id,
		github_user_id: m.github_user_id ?? null,
		parent_id: m.parent_id ?? null,
		content: m.content || "",
		ip: m.ip || "",
		status: m.status || "approved",
		likes: num(m.likes),
		created_at: m.created_at || store.nowLocal(),
		github_user: m.github_user || null,
		replies: m.replies || [],
	});
	on("GET", "/api/messages/admin", ({ query }) => {
		let list = store.readList("messages");
		if (query.status) list = list.filter((m) => m.status === query.status);
		return list.map(msgOut);
	});
	on("GET", "/api/messages/admin/count", ({ query }) => {
		let list = store.readList("messages");
		if (query.status) list = list.filter((m) => m.status === query.status);
		return { count: list.length };
	});
	on("PUT", "/api/messages/:id/status", ({ params, body }) => {
		const list = store.readList("messages");
		const rec = list.find((m) => m.id === num(params.id));
		if (rec) rec.status = str(body.status);
		store.writeList("messages", list);
		return { ok: true };
	});
	on("DELETE", "/api/messages/:id", ({ params }) => {
		store.writeList("messages", store.readList("messages").filter((m) => m.id !== num(params.id)));
		return { ok: true };
	});

	/* ---- 评论 ---- */
	on("GET", "/api/comments/admin", ({ query }) => {
		let list = store.readList("comments");
		if (query.status) list = list.filter((c) => c.status === query.status);
		return list.map((c) => ({
			id: c.id,
			post_id: c.post_id,
			parent_id: c.parent_id ?? null,
			content: c.content || "",
			likes: num(c.likes),
			status: c.status || "approved",
			created_at: c.created_at || store.nowLocal(),
			github_user: c.github_user || null,
			replies: [],
		}));
	});
	on("PUT", "/api/comments/:id/status", ({ params, body }) => {
		const list = store.readList("comments");
		const rec = list.find((c) => c.id === num(params.id));
		if (rec) rec.status = str(body.status);
		store.writeList("comments", list);
		return { ok: true };
	});
	on("DELETE", "/api/comments/:id", ({ params }) => {
		store.writeList("comments", store.readList("comments").filter((c) => c.id !== num(params.id)));
		return { ok: true };
	});

	/* ---- 仪表盘 ---- */
	on("GET", "/api/dashboard/stats", () => {
		const posts = store.listPosts();
		const visitors = store.readList("visitors");
		const days = [];
		for (let i = 29; i >= 0; i--) {
			const d = new Date(Date.now() - i * 864e5);
			days.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
		}
		const trend = (list, field) => {
			const map = new Map();
			for (const item of list) {
				const day = str(item[field]).slice(0, 10);
				map.set(day, (map.get(day) || 0) + 1);
			}
			return days.map((d) => ({ date: d, count: map.get(d) || 0 }));
		};
		const catMap = store.categoryCounts();
		return {
			counts: {
				posts: posts.filter((p) => p.status === "published").length,
				drafts: posts.filter((p) => p.status === "draft").length,
				categories: store.readTaxonomy("categories").length,
				tags: store.readTaxonomy("tags").length,
				comments: store.readList("comments").length,
				messages: store.readList("messages").length,
				visitors: visitors.length,
			},
			post_trend: trend(posts.filter((p) => p.status === "published"), "published_at"),
			visitor_trend: trend(visitors, "created_at"),
			category_distribution: [...catMap.entries()].map(([name, value]) => ({ name, value })),
			browser_distribution: [],
		};
	});

	/* ---- 访客 ---- */
	on("GET", "/api/visitors", ({ query }) => {
		const list = store.readList("visitors");
		const size = num(query.size) || 20;
		const page = num(query.page) || 1;
		return { code: 0, data: list.slice((page - 1) * size, page * size) };
	});
	on("GET", "/api/visitors/count", () => ({ code: 0, count: store.readList("visitors").length }));
	on("DELETE", "/api/visitors/:id", ({ params }) => {
		store.writeList("visitors", store.readList("visitors").filter((v) => v.id !== num(params.id)));
		return { code: 0, message: "ok" };
	});
	on("DELETE", "/api/visitors", () => {
		store.writeList("visitors", []);
		return { code: 0, message: "ok" };
	});

	/* ---- 匹配 ---- */
	return function handle(method, pathname, query, body) {
		for (const route of routes) {
			if (route.method !== method) continue;
			const parts = pathname.split("/").filter(Boolean);
			const pat = route.pattern.filter(Boolean);
			if (parts.length !== pat.length) continue;
			const params = {};
			let ok = true;
			for (let i = 0; i < pat.length; i++) {
				if (pat[i].startsWith(":")) params[pat[i].slice(1)] = decodeURIComponent(parts[i]);
				else if (pat[i] !== parts[i]) {
					ok = false;
					break;
				}
			}
			if (!ok) continue;
			return route.handler({ params, query, body: body || {} });
		}
		return undefined;
	};
}