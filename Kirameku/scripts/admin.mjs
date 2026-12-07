#!/usr/bin/env node
// FISH 本地后台 —— 只绑 127.0.0.1，零新增依赖
// 直接读写仓库里的 content/posts/*.md、data/albums.json、data/moments.json
// 用法：npm run admin   然后打开 http://127.0.0.1:4322
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFile, execFileSync } from "node:child_process";
import matter from "gray-matter";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const postsDir = path.join(root, "content", "posts");
const dataDir = path.join(root, "data");
const uiFile = path.join(__dirname, "admin-ui.html");
const markedFile = path.join(root, "node_modules", "marked", "lib", "marked.umd.js");

const HOST = "127.0.0.1";
const PORT = Number(process.env.ADMIN_PORT || 4322);

/* ---------------- git 仓库信息（发布用） ---------------- */

function git(args) {
	try {
		return execFileSync("git", args, { cwd: root, encoding: "utf8", timeout: 15000 }).trim();
	} catch {
		return "";
	}
}

const repoRoot = git(["rev-parse", "--show-toplevel"]) || root;
// 仓库根到本项目目录的相对路径，比如 "Kirameku"
const repoPrefix = path.relative(repoRoot, root).split(path.sep).join("/");
const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]) || "main";
const remoteUrl = git(["remote", "get-url", "origin"]);
const repoSlug = (/github\.com[:/]+([^/]+\/[^/\s]+?)(?:\.git)?$/.exec(remoteUrl) || [])[1] || "";

/* ---------------- 小工具 ---------------- */

const pad = (n) => String(n).padStart(2, "0");
function nowLocal() {
	const d = new Date();
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function sanitizeSlug(input) {
	const base = String(input || "")
		.trim()
		.toLowerCase()
		.replace(/\s+/g, "-")
		.replace(/[^0-9a-z\u4e00-\u9fa5._-]+/g, "")
		.replace(/-{2,}/g, "-")
		.replace(/^[-._]+|[-._]+$/g, "");
	return base || `post-${Date.now()}`;
}

function safePostFile(file) {
	const base = path.basename(String(file || ""));
	if (!base || base !== String(file) || !/\.mdx?$/.test(base)) {
		throw new Error("非法文件名");
	}
	return path.join(postsDir, base);
}

/* ---------------- 文章读写 ---------------- */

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
		if (v === undefined) return;
		lines.push(`${k}: ${yamlValue(v)}`);
	};
	for (const k of POST_KEYS) emit(k, obj[k]);
	for (const k of Object.keys(obj)) {
		if (!POST_KEYS.includes(k)) emit(k, obj[k]);
	}
	lines.push("---");
	return lines.join("\n");
}

// 从原始 frontmatter 文本里取字段，躲开 YAML 把裸日期变成 Date 的问题
function rawField(raw, key) {
	const fm = (raw.match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || "";
	const m = new RegExp(`^[ \\t]*${key}[ \\t]*:[ \\t]*(.*)$`, "m").exec(fm);
	return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
}

function normDate(v) {
	if (!v) return "";
	if (typeof v === "string") return v;
	if (v instanceof Date && !Number.isNaN(v.getTime())) {
		return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}T${pad(v.getHours())}:${pad(v.getMinutes())}:${pad(v.getSeconds())}`;
	}
	return String(v);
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
			return {
				file,
				slug: d.slug || file.replace(/\.mdx?$/, ""),
				title: d.title || "",
				description: d.description || "",
				cover: d.cover || "",
				category: d.category || "",
				tags: Array.isArray(d.tags) ? d.tags : [],
				status: d.status || "published",
				is_pinned: Boolean(d.is_pinned),
				published_at:
					rawField(raw, "published_at") || rawField(raw, "date") || normDate(d.published_at || d.date),
				content: parsed.content.replace(/^\n+/, "").replace(/\s+$/, ""),
			};
		})
		.sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)));
}

function savePost(input) {
	fs.mkdirSync(postsDir, { recursive: true });

	const slug = sanitizeSlug(input.slug);
	const target = path.join(postsDir, `${slug}.md`);
	const oldFile = input.file ? safePostFile(input.file) : null;

	// 保留原文件里后台不认识的字段（created_at / views 之类）
	let extras = {};
	if (oldFile && fs.existsSync(oldFile)) {
		extras = matter(fs.readFileSync(oldFile, "utf8")).data || {};
	}

	const fm = {
		title: String(input.title || "").trim() || "无标题",
		description: String(input.description || "").trim(),
		cover: String(input.cover || "").trim(),
		category: String(input.category || "").trim(),
		tags: (Array.isArray(input.tags) ? input.tags : String(input.tags || "").split(","))
			.map((t) => String(t).trim())
			.filter(Boolean),
		status: input.status === "draft" ? "draft" : "published",
		is_pinned: Boolean(input.is_pinned),
		published_at: String(input.published_at || "").trim() || nowLocal(),
	};
	for (const [k, v] of Object.entries(extras)) {
		if (!(k in fm) && k !== "date" && k !== "slug") fm[k] = v;
	}

	const body = String(input.content || "")
		.replace(/^\n+/, "")
		.replace(/\s+$/, "");
	fs.writeFileSync(target, `${emitFrontmatter(fm)}\n\n${body}\n`, "utf8");

	if (oldFile && path.resolve(oldFile) !== path.resolve(target) && fs.existsSync(oldFile)) {
		fs.unlinkSync(oldFile);
	}
	return path.basename(target);
}

function deletePost(file) {
	const abs = safePostFile(file);
	if (!fs.existsSync(abs)) throw new Error("文件不存在");
	fs.unlinkSync(abs);
	return path.basename(abs);
}

/* ---------------- 相册 / 说说 ---------------- */

function readJson(abs) {
	if (!fs.existsSync(abs)) return null;
	try {
		return JSON.parse(fs.readFileSync(abs, "utf8"));
	} catch {
		return null;
	}
}

async function loadTs(file, exportName) {
	const abs = path.join(dataDir, file);
	if (!fs.existsSync(abs)) return null;
	try {
		const mod = await import(pathToFileURL(abs).href);
		return mod[exportName] || null;
	} catch (error) {
		console.log(`[admin] 读取 data/${file} 失败：${error?.message || error}`);
		return null;
	}
}

async function readAlbums() {
	const json = readJson(path.join(dataDir, "albums.json"));
	if (json && Array.isArray(json.albums)) return json.albums;
	const ts = await loadTs("albums.ts", "albums");
	return Array.isArray(ts) ? ts : [];
}

async function readMoments() {
	const json = readJson(path.join(dataDir, "moments.json"));
	if (json && Array.isArray(json.moments)) return json.moments;
	const ts = await loadTs("moments.ts", "momentsData");
	return Array.isArray(ts) ? ts : [];
}

function writeAlbums(list) {
	const albums = (Array.isArray(list) ? list : []).map((a) => ({
		id: String(a.id || "").trim() || sanitizeSlug(a.title) || `album-${Date.now()}`,
		title: String(a.title || "").trim() || "未命名相册",
		description: String(a.description || "").trim(),
		cover: String(a.cover || "").trim(),
		date: String(a.date || "").trim(),
		photos: (Array.isArray(a.photos) ? a.photos : [])
			.map((p) => ({ url: String(p.url || "").trim(), caption: String(p.caption || "").trim() }))
			.filter((p) => p.url),
	}));
	fs.mkdirSync(dataDir, { recursive: true });
	fs.writeFileSync(path.join(dataDir, "albums.json"), JSON.stringify({ albums }, null, 2), "utf8");
	return albums.length;
}

function writeMoments(list) {
	let seq = 0;
	const moments = (Array.isArray(list) ? list : []).map((m) => {
		seq += 1;
		return {
			id: String(m.id || "").trim() || String(seq),
			content: String(m.content || "").trim(),
			images: (Array.isArray(m.images) ? m.images : String(m.images || "").split(","))
				.map((s) => String(s).trim())
				.filter(Boolean),
			mood: String(m.mood || "").trim(),
			likes: Number(m.likes) || 0,
			created_at: String(m.created_at || "").trim() || nowLocal(),
		};
	});
	fs.mkdirSync(dataDir, { recursive: true });
	fs.writeFileSync(path.join(dataDir, "moments.json"), JSON.stringify({ moments }, null, 2), "utf8");
	return moments.length;
}

/* ---------------- 重新生成 data.json ---------------- */

function rebuild() {
	return new Promise((resolve) => {
		execFile(
			process.execPath,
			[path.join(root, "scripts", "build-data.mjs")],
			{ cwd: root, timeout: 180000, maxBuffer: 8 * 1024 * 1024 },
			(error, stdout, stderr) => {
				resolve({
					ok: !error,
					log: `${stdout || ""}${stderr || ""}`.trim() || (error ? String(error.message) : ""),
				});
			},
		);
	});
}

/* ---------------- 发布到 GitHub ---------------- */

let cachedToken;

function getToken() {
	if (cachedToken !== undefined) return Promise.resolve(cachedToken);
	if (process.env.GITHUB_TOKEN) {
		cachedToken = process.env.GITHUB_TOKEN.trim();
		return Promise.resolve(cachedToken);
	}
	// 从 Windows 凭据管理器 / git credential helper 里取
	return new Promise((resolve) => {
		const child = execFile("git", ["credential", "fill"], { cwd: repoRoot, timeout: 20000 }, (err, stdout) => {
			if (err) {
				cachedToken = "";
				return resolve("");
			}
			const m = /^password=(.+)$/m.exec(String(stdout));
			cachedToken = m ? m[1].trim() : "";
			resolve(cachedToken);
		});
		if (child.stdin) {
			child.stdin.end("protocol=https\nhost=github.com\n\n");
		} else {
			cachedToken = "";
			resolve("");
		}
	});
}

// 后台能改到的源码文件：content/**/*.md、data/*.json
function collectSourceFiles() {
	const out = [];
	const walk = (dir) => {
		if (!fs.existsSync(dir)) return;
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const abs = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(abs);
			} else if (/\.(mdx?|json)$/.test(entry.name)) {
				out.push(abs);
			}
		}
	};
	walk(path.join(root, "content"));
	walk(path.join(root, "data"));
	return out.filter((abs) => !/[\\/]node_modules[\\/]/.test(abs));
}

async function publish() {
	const token = await getToken();
	if (!token) {
		return {
			ok: false,
			error:
				"没找到 GitHub token。二选一：\n1) 在当前终端先 set GITHUB_TOKEN=ghp_xxx 再启动后台\n2) 让 git 记住凭据：git config --global credential.helper manager",
			log: "",
		};
	}
	if (!repoSlug) {
		return { ok: false, error: `读不到 GitHub 仓库地址（remote=${remoteUrl || "空"}）`, log: "" };
	}

	const api = `https://api.github.com/repos/${repoSlug}/contents`;
	const headers = {
		authorization: `Bearer ${token}`,
		accept: "application/vnd.github+json",
		"x-github-api-version": "2022-11-28",
		"content-type": "application/json",
	};

	const pushed = [];
	const skipped = [];
	const failed = [];

	for (const abs of collectSourceFiles()) {
		const rel = path.relative(root, abs).split(path.sep).join("/");
		const repoPath = repoPrefix ? `${repoPrefix}/${rel}` : rel;
		const b64 = fs.readFileSync(abs).toString("base64");

		try {
			let sha = null;
			const g = await fetch(`${api}/${repoPath}?ref=${branch}`, { headers });
			if (g.ok) {
				const meta = await g.json();
				sha = meta.sha;
				if (String(meta.content || "").replace(/\s/g, "") === b64.replace(/\s/g, "")) {
					skipped.push(repoPath);
					continue;
				}
			} else if (g.status !== 404) {
				failed.push(`${repoPath} → 读取失败 ${g.status}`);
				continue;
			}

			const body = {
				message: `content: 更新 ${rel}（本地后台）`,
				content: b64,
				branch,
				...(sha ? { sha } : {}),
			};
			const p = await fetch(`${api}/${repoPath}`, {
				method: "PUT",
				headers,
				body: JSON.stringify(body),
			});
			if (p.ok) pushed.push(repoPath);
			else failed.push(`${repoPath} → 写入失败 ${p.status} ${(await p.text()).slice(0, 160)}`);
		} catch (error) {
			failed.push(`${repoPath} → ${error?.message || error}`);
		}
	}

	const lines = [];
	lines.push(`仓库 ${repoSlug}  分支 ${branch}`);
	lines.push(`已推送 ${pushed.length} 个 · 无变化 ${skipped.length} 个 · 失败 ${failed.length} 个`);
	if (pushed.length) lines.push("", "推送：", ...pushed.map((x) => `  + ${x}`));
	if (failed.length) lines.push("", "失败：", ...failed.map((x) => `  ! ${x}`));
	if (pushed.length) lines.push("", "Cloudflare 会自动开始重新构建，1~3 分钟后生效。");

	return { ok: failed.length === 0, pushed, skipped, failed, log: lines.join("\n") };
}

/* ---------------- HTTP ---------------- */

function sendJson(res, code, obj) {
	const body = JSON.stringify(obj);
	res.writeHead(code, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"content-length": Buffer.byteLength(body),
	});
	res.end(body);
}

function readBody(req) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		req.on("data", (c) => {
			size += c.length;
			if (size > 8 * 1024 * 1024) {
				reject(new Error("请求体太大"));
				req.destroy();
				return;
			}
			chunks.push(c);
		});
		req.on("end", () => {
			if (!chunks.length) return resolve({});
			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
			} catch (error) {
				reject(new Error(`JSON 解析失败：${error.message}`));
			}
		});
		req.on("error", reject);
	});
}

function sendFile(res, file, type) {
	if (!fs.existsSync(file)) {
		res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
		res.end("找不到文件");
		return;
	}
	const body = fs.readFileSync(file);
	res.writeHead(200, {
		"content-type": type,
		"cache-control": "no-store",
		"content-length": body.length,
	});
	res.end(body);
}

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, `http://${HOST}:${PORT}`);
	const p = url.pathname;

	try {
		if (p === "/" || p === "/index.html") {
			return sendFile(res, uiFile, "text/html; charset=utf-8");
		}
		if (p === "/marked.js") {
			return sendFile(res, markedFile, "text/javascript; charset=utf-8");
		}

		if (p === "/api/state" && req.method === "GET") {
			return sendJson(res, 200, {
				posts: readPosts(),
				albums: await readAlbums(),
				moments: await readMoments(),
				root,
			});
		}

		if (p === "/api/post" && req.method === "POST") {
			const body = await readBody(req);
			const file = savePost(body);
			return sendJson(res, 200, { ok: true, file, ...(await rebuild()) });
		}

		if (p === "/api/post" && req.method === "DELETE") {
			const file = deletePost(url.searchParams.get("file"));
			return sendJson(res, 200, { ok: true, file, ...(await rebuild()) });
		}

		if (p === "/api/albums" && req.method === "POST") {
			const body = await readBody(req);
			const count = writeAlbums(body.albums);
			return sendJson(res, 200, { ok: true, count, ...(await rebuild()) });
		}

		if (p === "/api/moments" && req.method === "POST") {
			const body = await readBody(req);
			const count = writeMoments(body.moments);
			return sendJson(res, 200, { ok: true, count, ...(await rebuild()) });
		}

		if (p === "/api/rebuild" && req.method === "POST") {
			return sendJson(res, 200, { ok: true, ...(await rebuild()) });
		}

		if (p === "/api/publish-info" && req.method === "GET") {
			return sendJson(res, 200, {
				ok: true,
				repo: repoSlug,
				branch,
				remote: remoteUrl,
				prefix: repoPrefix,
				hasToken: Boolean(await getToken()),
				files: collectSourceFiles().length,
			});
		}

		if (p === "/api/publish" && req.method === "POST") {
			const result = await publish();
			return sendJson(res, result.ok ? 200 : 500, result);
		}

		res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
		res.end("404");
	} catch (error) {
		sendJson(res, 500, { ok: false, error: error?.message || String(error) });
	}
});

server.on("error", (error) => {
	if (error.code === "EADDRINUSE") {
		console.log(`\n[admin] 端口 ${PORT} 被占用了，换一个：$env:ADMIN_PORT=4323; npm run admin\n`);
	} else {
		console.log(`\n[admin] 启动失败：${error.message}\n`);
	}
	process.exit(1);
});

server.listen(PORT, HOST, () => {
	console.log(`\n  FISH 后台已启动  →  http://${HOST}:${PORT}`);
	console.log(`  仓库根目录：${root}`);
	console.log(`  文章：content/posts/*.md    相册/说说：data/*.json`);
	console.log(`  保存后自动重新生成 public/data.json，按 Ctrl+C 退出\n`);
});