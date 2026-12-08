// 只为 /music/* 补上分段下载（Range）支持。
// 背景：Cloudflare Workers 静态资源对带 Range 的请求一律返回 200 + 整个文件，
// 浏览器因此拿不到可跳转区间，音频进度条一拖就回到 0。
// 官方建议：用 run_worker_first 把这些路径交给 Worker，自己返回 206。

const RANGE_RE = /^bytes=(\d*)-(\d*)$/;

function sliced(buf, start, end) {
	return buf.slice(start, end + 1);
}

export default {
	async fetch(request, env) {
		const range = request.headers.get("range");

		// 不带 Range（或复合 Range）就原样交给静态资源
		if (!range || range.includes(",")) {
			return env.ASSETS.fetch(request);
		}

		const match = RANGE_RE.exec(range.trim());
		if (!match) {
			return env.ASSETS.fetch(request);
		}

		// 静态资源那边总是给整个文件，拿全量再自己切
		const req = new Request(request);
		req.headers.delete("range");
		const asset = await env.ASSETS.fetch(req);
		if (!asset.ok) return asset;

		const buf = new Uint8Array(await asset.arrayBuffer());
		const size = buf.byteLength;
		const startRaw = match[1];
		const endRaw = match[2];

		let start;
		let end;
		if (startRaw === "") {
			// bytes=-N：最后 N 字节
			start = Math.max(0, size - Number(endRaw || 0));
			end = size - 1;
		} else {
			start = Number(startRaw);
			end = endRaw === "" ? size - 1 : Math.min(Number(endRaw), size - 1);
		}

		if (Number.isNaN(start) || Number.isNaN(end) || start >= size || start > end) {
			return new Response(null, {
				status: 416,
				headers: { "content-range": `bytes */${size}`, "accept-ranges": "bytes" },
			});
		}

		const headers = new Headers(asset.headers);
		headers.set("accept-ranges", "bytes");
		headers.set("content-range", `bytes ${start}-${end}/${size}`);
		headers.set("content-length", String(end - start + 1));

		if (request.method === "HEAD") {
			return new Response(null, { status: 206, headers });
		}

		return new Response(sliced(buf, start, end), { status: 206, headers });
	},
};