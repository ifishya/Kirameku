#!/usr/bin/env node
// FISH 本地后台服务器
// 1) 托管作者原版 vue-pure-admin（Kirameku-backend/admin/dist）
// 2) 接管全部 /api/*，直接读写仓库里的 markdown / JSON
// 3) 右上角注入「发布到 GitHub」，走 Contents API 推到仓库，Cloudflare 自动重建
//
// 用法：npm run admin        然后打开 http://127.0.0.1:4322
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile, execFileSync } from "node:child_process";
import { createApi, createStore } from "./admin-api.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, ".."); // .../Kirameku
const repoRoot = path.dirname(root); // 仓库根
const adminDist = path.join(repoRoot, "Kirameku-backend", "admin", "dist");
const HOST = "127.0.0.1";
const PORT = Number(process.env.ADMIN_PORT || 4322);

const store = createStore(root);
const api = createApi(root, store);

/* ---------------- 首次启动：把 data/*.ts 的演示数据灌进 json ---------------- */

async function seedFromTs() {
	const { pathToFileURL } = await import("node:url");
	const jobs = [
		{ json: "data/albums.json", ts: "data/albums.ts", exportName: "albums", build: (albums) => ({ albums }) },
		{ json: "data/moments.json", ts: "data/moments.ts", exportName: "momentsData", build: (moments) => ({ moments }) },
	];
	for (const job of jobs) {
		const jsonAbs = path.join(root, job.json);
		const tsAbs = path.join(root, job.ts);
		if (fs.existsSync(jsonAbs) || !fs.existsSync(tsAbs)) continue;
		try {
			const mod = await import(pathToFileURL(tsAbs).href);
			const data = mod[job.exportName];
			if (Array.isArray(data) && data.length) {
				fs.writeFileSync(jsonAbs, JSON.stringify(job.build(data), null, 2), "utf8");
				console.log(`[seed] ${job.ts} → ${job.json}（${data.length} 条）`);
			}
		} catch (error) {
			console.log(`[seed] ${job.ts} 失败：${error?.message || error}`);
		}
	}
}

await seedFromTs();

/* ---------------- 静态文件 ---------------- */

const MIME = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".map": "application/json",
	".txt": "text/plain; charset=utf-8",
};

function sendFile(res, file) {
	const body = fs.readFileSync(file);
	res.writeHead(200, {
		"content-type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
		"cache-control": "no-store",
		"content-length": body.length,
	});
	res.end(body);
}

function sendJson(res, code, obj) {
	const body = JSON.stringify(obj);
	res.writeHead(code, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"content-length": Buffer.byteLength(body),
	});
	res.end(body);
}

function readBody(req, limit = 20 * 1024 * 1024) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		req.on("data", (c) => {
			size += c.length;
			if (size > limit) {
				reject(new Error("请求体太大"));
				req.destroy();
				return;
			}
			chunks.push(c);
		});
		req.on("end", () => resolve(Buffer.concat(chunks)));
		req.on("error", reject);
	});
}

/* ---------------- 图片上传（multipart） ---------------- */

function parseMultipart(buf, boundary) {
	const parts = [];
	const delim = Buffer.from(`--${boundary}`);
	let start = buf.indexOf(delim);
	while (start !== -1) {
		const next = buf.indexOf(delim, start + delim.length);
		if (next === -1) break;
		const section = buf.subarray(start + delim.length, next);
		const headerEnd = section.indexOf("\r\n\r\n");
		if (headerEnd !== -1) {
			const headers = section.subarray(0, headerEnd).toString("utf8");
			let data = section.subarray(headerEnd + 4);
			// 去掉结尾的 \r\n
			if (data.length >= 2 && data[data.length - 2] === 13 && data[data.length - 1] === 10) {
				data = data.subarray(0, data.length - 2);
			}
			const name = (/name="([^"]*)"/.exec(headers) || [])[1] || "";
			const filename = (/filename="([^"]*)"/.exec(headers) || [])[1] || "";
			parts.push({ name, filename, data });
		}
		start = next;
	}
	return parts;
}

async function handleUpload(req, res) {
	const boundary = (/boundary=(?:"([^"]+)"|([^;]+))/.exec(req.headers["content-type"] || "") || []);
	const b = boundary[1] || boundary[2];
	if (!b) return sendJson(res, 400, { detail: "缺少 boundary" });

	const buf = await readBody(req);
	const parts = parseMultipart(buf, b.trim());
	const filePart = parts.find((p) => p.filename) || parts[0];
	if (!filePart || !filePart.data?.length) return sendJson(res, 400, { detail: "没有文件" });

	const ext = (path.extname(filePart.filename || "") || ".png").toLowerCase();
	const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
	fs.mkdirSync(store.imagesDir, { recursive: true });
	fs.writeFileSync(path.join(store.imagesDir, name), filePart.data);
	return sendJson(res, 200, { url: `/images/${name}`, orientation: "landscape" });
}

/* ---------------- 发布到 GitHub ---------------- */

function git(args) {
	try {
		return execFileSync("git", args, { cwd: root, encoding: "utf8", timeout: 15000 }).trim();
	} catch {
		return "";
	}
}

const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]) || "main";
const repoPrefix = path.relative(repoRoot, root).split(path.sep).join("/");
const remoteUrl = git(["remote", "get-url", "origin"]);
const repoSlug = (/github\.com[:/]+([^/]+\/[^/\s]+?)(?:\.git)?$/.exec(remoteUrl) || [])[1] || "";

let cachedToken;
function getToken() {
	if (cachedToken !== undefined) return Promise.resolve(cachedToken);
	if (process.env.GITHUB_TOKEN) {
		cachedToken = process.env.GITHUB_TOKEN.trim();
		return Promise.resolve(cachedToken);
	}
	return new Promise((resolve) => {
		const child = execFile("git", ["credential", "fill"], { cwd: root, timeout: 20000 }, (err, stdout) => {
			cachedToken = err ? "" : (/^password=(.+)$/m.exec(String(stdout)) || [])[1]?.trim() || "";
			resolve(cachedToken);
		});
		if (child.stdin) child.stdin.end("protocol=https\nhost=github.com\n\n");
		else {
			cachedToken = "";
			resolve("");
		}
	});
}

function collectSourceFiles() {
	const out = [];
	const walk = (dir) => {
		if (!fs.existsSync(dir)) return;
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const abs = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(abs);
			else if (/\.(mdx?|json)$/.test(entry.name)) out.push(abs);
		}
	};
	walk(path.join(root, "content"));
	walk(path.join(root, "data"));
	// 自己上传的音乐：只推 public/music 顶层，_auto 是构建期生成的不用推
	const musicDir = path.join(root, "public", "music");
	if (fs.existsSync(musicDir)) {
		for (const entry of fs.readdirSync(musicDir, { withFileTypes: true })) {
			if (entry.isFile() && /\.(mp3|m4a|ogg|flac|wav|lrc|jpe?g|png|webp)$/i.test(entry.name)) {
				out.push(path.join(musicDir, entry.name));
			}
		}
	}
	return out;
}

async function publish() {
	const token = await getToken();
	if (!token) {
		return { ok: false, log: "没找到 GitHub token。先 set GITHUB_TOKEN=ghp_xxx 再启动后台。" };
	}
	if (!repoSlug) return { ok: false, log: `读不到仓库地址（remote=${remoteUrl || "空"}）` };

	const apiBase = `https://api.github.com/repos/${repoSlug}/contents`;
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
			const g = await fetch(`${apiBase}/${repoPath}?ref=${branch}`, { headers });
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
			const p = await fetch(`${apiBase}/${repoPath}`, {
				method: "PUT",
				headers,
				body: JSON.stringify({
					message: `content: 更新 ${rel}（本地后台）`,
					content: b64,
					branch,
					...(sha ? { sha } : {}),
				}),
			});
			if (p.ok) pushed.push(repoPath);
			else failed.push(`${repoPath} → 写入失败 ${p.status}`);
		} catch (error) {
			failed.push(`${repoPath} → ${error.message}`);
		}
	}

	const lines = [
		`仓库 ${repoSlug}  分支 ${branch}`,
		`已推送 ${pushed.length} · 无变化 ${skipped.length} · 失败 ${failed.length}`,
	];
	if (pushed.length) lines.push("", ...pushed.map((x) => `+ ${x}`));
	if (failed.length) lines.push("", ...failed.map((x) => `! ${x}`));
	if (pushed.length) lines.push("", "Cloudflare 会自动重新构建，1~3 分钟后线上生效。");
	return { ok: failed.length === 0, pushed, skipped, failed, log: lines.join("\n") };
}

/* ---------------- 注入到后台页面里的小部件 ---------------- */

const WIDGET_JS = `
(function(){
  if (window.__fishWidget) return; window.__fishWidget = true;
  var box = document.createElement('div');
  box.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:99999;display:flex;gap:8px;font:13px system-ui,"Microsoft YaHei"';
  var btn = document.createElement('button');
  btn.textContent = '发布到 GitHub';
  btn.style.cssText = 'background:#409eff;color:#fff;border:0;border-radius:6px;padding:9px 16px;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.25)';
  btn.onclick = async function(){
    if (!confirm('把 content/、data/ 和自己上传的音乐推送到 GitHub？\\n\\n推送后 Cloudflare 会重新构建，1~3 分钟后线上生效。')) return;
    btn.disabled = true; btn.textContent = '推送中…';
    try {
      var r = await fetch('/__local/publish', { method: 'POST' });
      var j = await r.json();
      alert(j.log || (j.ok ? '完成' : '失败'));
    } catch (e) { alert('失败：' + e.message); }
    btn.disabled = false; btn.textContent = '发布到 GitHub';
  };
  var site = document.createElement('a');
  site.textContent = '打开站点';
  site.href = 'https://k.ifish.dpdns.org/'; site.target = '_blank';
  site.style.cssText = 'background:#fff;color:#409eff;border:1px solid #b3d8ff;border-radius:6px;padding:9px 16px;text-decoration:none;box-shadow:0 4px 14px rgba(0,0,0,.15)';
  box.appendChild(site); box.appendChild(btn);
  document.body.appendChild(box);
})();
`;

/* ---------------- HTTP ---------------- */

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, `http://${HOST}:${PORT}`);
	const pathname = decodeURIComponent(url.pathname);
	const query = Object.fromEntries(url.searchParams.entries());

	try {
		if (pathname === "/__local/publish" && req.method === "POST") {
			return sendJson(res, 200, await publish());
		}
		if (pathname === "/__local/publish.js") {
			res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
			return res.end(WIDGET_JS);
		}

		if (pathname === "/api/upload/image" && req.method === "POST") {
			return await handleUpload(req, res);
		}

		if (pathname.startsWith("/api/")) {
			let body = {};
			if (req.method !== "GET" && req.method !== "DELETE") {
				const raw = await readBody(req);
				body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
			}
			const result = api(req.method, pathname, query, body);
			if (result === undefined) {
				console.log(`[404] ${req.method} ${pathname}`);
				return sendJson(res, 404, { detail: "接口未实现：" + pathname });
			}
			return sendJson(res, 200, result);
		}

		// 后台界面挂在 /admin/（和作者线上部署一致，dist 里的资源就是按 /admin/ 打的）
		if (pathname === "/" || pathname === "") {
			res.writeHead(302, { location: "/admin/" });
			return res.end();
		}

		if (!fs.existsSync(adminDist)) {
			res.writeHead(500, { "content-type": "text/html; charset=utf-8" });
			return res.end(
				`<meta charset="utf-8"><body style="font:15px system-ui;padding:40px">
				<h2>还没构建后台界面</h2>
				<p>先执行一次：</p>
				<pre style="background:#f5f5f5;padding:14px;border-radius:8px">cd Kirameku-backend/admin
pnpm install
pnpm build</pre>
				<p>然后重新 <code>npm run admin</code>。</p></body>`,
			);
		}

		if (pathname.startsWith("/admin")) {
			const rel = pathname.replace(/^\/admin\/?/, "") || "index.html";
			const file = path.join(adminDist, rel);
			if (file.startsWith(adminDist) && fs.existsSync(file) && fs.statSync(file).isFile()) {
				if (rel === "index.html") {
					let html = fs.readFileSync(file, "utf8");
					html = html.replace("</body>", '<script src="/__local/publish.js"></script></body>');
					const buf = Buffer.from(html, "utf8");
					res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-length": buf.length });
					return res.end(buf);
				}
				return sendFile(res, file);
			}
			// hash 路由，兜底回首页
			return sendFile(res, path.join(adminDist, "index.html"));
		}

		res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
		return res.end("404");
	} catch (error) {
		sendJson(res, error.status || 500, { detail: error.message || String(error) });
	}
});

server.on("error", (error) => {
	console.log(error.code === "EADDRINUSE" ? `\n端口 ${PORT} 被占用，换一个：$env:ADMIN_PORT=4323; npm run admin\n` : `\n启动失败：${error.message}\n`);
	process.exit(1);
});

server.listen(PORT, HOST, () => {
	console.log(`\n  FISH 后台  →  http://${HOST}:${PORT}`);
	console.log(`  数据目录：${root}`);
	console.log(`  登录：账号随意，密码 admin123（本地不校验）`);
	console.log(`  改完点右下角「发布到 GitHub」→ Cloudflare 自动重建`);
	console.log(`  按 Ctrl+C 退出\n`);
});