// Serve loader/ on this computer, as GitHub Pages serves it from a repository of its own: at
// /loader/, each file at its path, and 404.html, with the status 404, at any other address
// under it. Chrome treats localhost as secure, so the loader and its service worker run there.
//
// Usage:
//   node scripts/serve-loader.mjs [PORT]    serve the loader at http://localhost:PORT/loader/ (8080)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const LOADER_FOLDER = new URL('../loader/', import.meta.url);
export const LOADER_FILES = ['index.html', 'sw.js', '404.html', 'icon.svg'];

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', svg: 'image/svg+xml' };

// Starts the server on `port` (0 for any free one), with the loader at `base`. `onRequest`
// sees each request's method and path, e.g. to tell which ones the service worker let through.
// `failWith`, given the same, can answer with an error status instead of the file, as a site
// that is down would.
export async function serveLoader({ port = 0, base = '/loader/', onRequest = () => {}, failWith = () => null } = {}) {
	const server = createServer(async (req, res) => {
		onRequest(req.method, req.url);
		const failure = failWith(req.method, req.url);
		if (failure) {
			res.writeHead(failure, { 'content-type': 'text/plain' });
			res.end('The site is down');
			return;
		}
		let path;
		try {
			path = decodeURIComponent(req.url.split('?')[0]);
		} catch {
			res.writeHead(400);
			res.end();
			return;
		}
		if (path === base.slice(0, -1)) {
			res.writeHead(301, { location: base });
			res.end();
			return;
		}
		const name = path === base ? 'index.html' : path.startsWith(base) ? path.slice(base.length) : null;
		const file = LOADER_FILES.includes(name) ? name : name === null ? null : '404.html';
		if (!file) {
			res.writeHead(404, { 'content-type': 'text/plain' });
			res.end('Not found');
			return;
		}
		res.writeHead(file === name ? 200 : 404, { 'content-type': TYPES[file.split('.').pop()] });
		res.end(req.method === 'HEAD' ? undefined : await readFile(new URL(file, LOADER_FOLDER)));
	});
	await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
	return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const server = await serveLoader({ port: Number(process.argv[2] || 8080) });
	console.log(`The loader is at http://localhost:${server.address().port}/loader/`);
}
