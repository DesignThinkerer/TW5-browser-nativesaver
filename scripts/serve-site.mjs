// Serve the site on this computer, as GitHub Pages serves it: under the site's path,
// /TW5-browser-nativesaver/, each file at its path, a folder's index.html at the folder's
// address, and the site's 404.html, with the status 404, at any other address under it. A part
// of a file is sent when a Range header asks for one, as GitHub Pages does: "Get more plugins"
// reads the demo's library that way. Links that start at the site's path, as in 404.html, work
// as they are. Chrome treats localhost as secure, so the loader and its service worker run there.
//
// Usage:
//   npm run site                          build the site into dist/site, then serve it
//   node scripts/serve-site.mjs [PORT]    serve dist/site at http://localhost:PORT/TW5-browser-nativesaver/ (8080)
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SITE_FOLDER, SITE } from './plugin-files.mjs';

export const SITE_PATH = new URL(SITE).pathname;

const TYPES = {
	'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
	'.json': 'application/json', '.woff2': 'font/woff2',
	'.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain'
};

// The part of a file of `size` bytes that a Range header asks for, as [start, end], both
// included. Null without one, and for a range this does not serve, e.g. several parts: the
// whole file then. False when no byte of the file is in the range.
function rangeOf(header, size) {
	const match = /^bytes=(\d*)-(\d*)$/.exec(header || '');
	if (!match || !(match[1] || match[2])) {
		return null;
	}
	const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
	const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
	if (match[1] && match[2] && Number(match[2]) < start) {
		return null;
	}
	return start < size ? [start, end] : false;
}

// Starts the server on `port` (0 for any free one), for the site in `folder`. `onRequest` sees
// each request's method and path.
export async function serveSite({ folder = DEFAULT_SITE_FOLDER, port = 0, onRequest = () => {} } = {}) {
	const root = resolve(folder);
	const isFolder = path => existsSync(path) && statSync(path).isDirectory();
	const server = createServer((req, res) => {
		const { pathname } = new URL(req.url, 'http://localhost');
		onRequest(req.method, pathname);
		if (pathname === SITE_PATH.slice(0, -1)) {
			res.writeHead(301, { location: SITE_PATH }).end();
			return;
		}
		let path = null;
		try {
			path = pathname.startsWith(SITE_PATH) ? join(root, normalize('/' + decodeURIComponent(pathname.slice(SITE_PATH.length)))) : null;
		} catch {
			res.writeHead(400).end();
			return;
		}
		if (path && isFolder(path) && !pathname.endsWith('/')) {
			res.writeHead(301, { location: pathname + '/' }).end();
			return;
		}
		const file = path && (isFolder(path) ? join(path, 'index.html') : path);
		const notFound = join(root, '404.html');
		const found = file && existsSync(file) ? file : path && existsSync(notFound) ? notFound : null;
		if (!found) {
			res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
			return;
		}
		const body = readFileSync(found);
		const headers = { 'content-type': TYPES[extname(found)] || 'application/octet-stream', 'accept-ranges': 'bytes' };
		const range = found === file ? rangeOf(req.headers.range, body.length) : null;
		if (range === false) {
			res.writeHead(416, { ...headers, 'content-range': `bytes */${body.length}` }).end();
			return;
		}
		const part = range ? body.subarray(range[0], range[1] + 1) : body;
		if (range) {
			headers['content-range'] = `bytes ${range[0]}-${range[1]}/${body.length}`;
		}
		res.writeHead(found !== file ? 404 : range ? 206 : 200, { ...headers, 'content-length': part.length });
		res.end(req.method === 'HEAD' ? undefined : part);
	});
	await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
	return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const server = await serveSite({ port: Number(process.argv[2] || 8080) });
	console.log(`The site is at http://localhost:${server.address().port}${SITE_PATH}`);
}
