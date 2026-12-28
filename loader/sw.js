// The loader's service worker. It serves each wiki that the loader page added at an address of
// its own, w/<name>/<file>, from the wiki's folder, through the handle kept in IndexedDB, and
// the files beside it at theirs, in parts when asked (a video seeks that way). It is a file
// server with rules. The wiki's own address has the manifest link, answers OPTIONS with DAV, and
// takes PUT with If-Match (TiddlyWiki's own saver for http(s), and the plugin's). Under files/,
// tiddlers/ and drafts/, PUT creates or replaces a file, checking If-Match and If-None-Match;
// under tiddlers/ and drafts/, DELETE removes a file, checking If-Match and If-None-Match, and
// ETags are SHA-256 hashes of the file's content (elsewhere, time and size). Under backups/, PUT
// only creates a file, and DELETE deletes a dated backup. A folder lists itself as JSON, with
// each file's ETag. Every other file of the folder is read-only, so that a backup opened at its
// address is never saved over. A read of backups/<name>/files/<file> that finds no file there
// gets files/<file>, for such a backup.
'use strict';

// The flag 404.html puts in the address when it reloads a page after a hard reload.
const RETRY = 'loader-retry';
const MANIFEST = 'manifest.webmanifest';
// The folders of the wiki's folder that take new files: the companion's, and the plugin's.
const FILES = 'files';
const BACKUPS = 'backups';
const TIDDLERS = 'tiddlers';
const DRAFTS = 'drafts';
// The time in a dated backup's name, as the plugin writes it: notes.2026-11-29T10-15-00-000Z.html.
const BACKUP_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.html$/;
// The tag the manifest link goes after, and how much of the wiki's file is read to find it:
// TiddlyWiki writes it near the top.
const HEAD_TAG = /<head(\s[^>]*)?>/i;
const HEAD_SEARCH_BYTES = 64 * 1024;

// The loader page and its icon are kept, for when the network fails. The network comes first,
// so that the files of a new release show at once.
const COPIES = 'nativesaver-loader-page';

self.addEventListener('install', event => {
	self.skipWaiting();
	// The first copies. Without them, the service worker still installs.
	event.waitUntil(caches.open(COPIES).then(cache => cache.addAll([loaderAddress(), iconAddress()])).catch(() => {}));
});
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

// The database the loader page writes the wikis to, opened once for all requests: a page with
// thirty images asks for thirty files. Opened again after the browser closes it.
let database = null;
function openDatabase() {
	if (!database) {
		database = new Promise((resolve, reject) => {
			const open = indexedDB.open('nativesaver-loader', 1);
			open.onupgradeneeded = () => open.result.createObjectStore('wikis', { keyPath: 'name' });
			open.onerror = () => { database = null; reject(open.error); };
			open.onsuccess = () => {
				const db = open.result;
				db.onclose = db.onversionchange = () => { db.close(); database = null; };
				resolve(db);
			};
		});
	}
	return database;
}

// The wiki added under `name`: { name, folder, file }, or null. The loader page writes them.
async function readWiki(name, retry = true) {
	const db = await openDatabase();
	let get;
	try {
		get = db.transaction('wikis').objectStore('wikis').get(name);
	} catch (error) {
		// The connection closed since: once more, on a new one.
		database = null;
		if (!retry) {
			throw error;
		}
		return readWiki(name, false);
	}
	return new Promise((resolve, reject) => {
		get.onsuccess = () => resolve(keepFolder(name, get.result || null));
		get.onerror = () => reject(get.error);
	});
}

// Chrome withdraws the access to a folder once no handle of it is left, and on Android does not
// give it back without a click. So the folder last read for each wiki stays here while the worker
// runs. The record is still read at each request: the loader page may change it.
const folders = new Map();

function keepFolder(name, wiki) {
	if (wiki) {
		folders.set(name, wiki.folder);
	} else {
		folders.delete(name);
	}
	return wiki;
}

const loaderAddress = () => self.registration.scope;
const iconAddress = () => new URL('icon.svg', loaderAddress()).href;
const wikisPath = () => new URL(loaderAddress()).pathname + 'w/';

// What an address under w/ is for: the wiki's name, and the path of a file in its folder,
// decoded, which is empty for the folder itself. Null for any other address.
function addressOf(url) {
	if (url.origin !== self.location.origin || !url.pathname.startsWith(wikisPath())) {
		return null;
	}
	const [name, ...path] = url.pathname.slice(wikisPath().length).split('/');
	try {
		const parts = path.map(decodeURIComponent);
		return { name: decodeURIComponent(name), path: parts.length === 1 && !parts[0] ? [] : parts };
	} catch (error) {
		return { name: '', path: [] };
	}
}

const folderAddress = wiki => new URL(wikisPath() + encodeURIComponent(wiki.name) + '/', self.location.origin).href;
const wikiAddress = wiki => folderAddress(wiki) + encodeURIComponent(wiki.file);
const isWikiPath = (wiki, path) => path.length === 1 && path[0] === wiki.file;
// A folder's address ends with a slash: the wiki's folder itself, or one in it.
const isFolderPath = path => path.length === 0 || path[path.length - 1] === '';
// A dated backup, as the plugin names them: <stem>.<time>.html in backups/<stem>/. Only these
// are ever deleted.
const isDatedBackup = path => path.length === 3 && path[0] === BACKUPS
	&& path[2].startsWith(path[1] + '.') && BACKUP_TIME.test(path[2].slice(path[1].length + 1));
const isTiddlerFolder = folder => folder === TIDDLERS || folder === DRAFTS;

// The methods an address answers. The wiki's own takes PUT. Under files/, backups/, tiddlers/ and
// drafts/, a file takes PUT, and under backups/, tiddlers/ and drafts/ DELETE. Everything else is
// read-only.
function methodsOf(wiki, path) {
	if (isWikiPath(wiki, path)) {
		return 'GET, HEAD, PUT, OPTIONS';
	}
	if (path.length < 2 || isFolderPath(path)) {
		return 'GET, HEAD, OPTIONS';
	}
	return path[0] === FILES ? 'GET, HEAD, PUT, OPTIONS'
		: path[0] === BACKUPS || isTiddlerFolder(path[0]) ? 'GET, HEAD, PUT, DELETE, OPTIONS'
		: 'GET, HEAD, OPTIONS';
}

// Whether the request asks for JSON: a folder's listing, rather than a file.
const wantsJSON = request => (request.headers.get('accept') || '').split(',')
	.some(type => type.split(';')[0].trim() === 'application/json');

self.addEventListener('fetch', event => {
	const url = new URL(event.request.url);
	const address = addressOf(url);
	if (address) {
		event.respondWith(respond(event.request, url, address).catch(error => text(500, String(error))));
		return;
	}
	const kept = keptAddress(url);
	if (kept && event.request.method === 'GET') {
		event.respondWith(networkElseCopy(event, kept));
	}
});

// The address of the copy kept for the loader page, with or without index.html, or for its
// icon. Null for any other address.
function keptAddress(url) {
	const at = url.origin + url.pathname;
	return at === loaderAddress() || at === loaderAddress() + 'index.html' ? loaderAddress() : at === iconAddress() ? at : null;
}

// The copy when the network fails, or when the site answers a server error (5xx), as GitHub
// Pages does when it is down. Any other answer is the site's, e.g. a page that is gone.
async function networkElseCopy(event, kept) {
	let response;
	try {
		response = await fetch(event.request);
	} catch (error) {
		return (await keptCopy(kept)) || Promise.reject(error);
	}
	if (response.ok) {
		const copy = response.clone();
		event.waitUntil(caches.open(COPIES).then(cache => cache.put(kept, copy)));
	} else if (response.status >= 500) {
		return (await keptCopy(kept)) || response;
	}
	return response;
}

const keptCopy = kept => caches.open(COPIES).then(cache => cache.match(kept));

async function respond(request, url, { name, path }) {
	if (url.searchParams.has(RETRY)) {
		url.searchParams.delete(RETRY);
		return Response.redirect(url.href, 302);
	}
	const wiki = name ? await readWiki(name) : null;
	if (!wiki) {
		return notFound(request, `No wiki has the name "${name}" in the loader`);
	}
	const listing = isFolderPath(path) && wantsJSON(request);
	if (path.length === 0 && !listing && (request.method === 'GET' || request.method === 'HEAD')) {
		return Response.redirect(wikiAddress(wiki), 302);
	}
	if (path.length === 1 && path[0] === MANIFEST) {
		return manifest(wiki);
	}
	const isWiki = isWikiPath(wiki, path);
	const allow = methodsOf(wiki, path);
	if (request.method === 'OPTIONS') {
		return new Response(null, { headers: isWiki ? { allow, dav: '1' } : { allow } });
	}
	if (!allow.split(', ').includes(request.method)) {
		return text(405, request.method === 'DELETE'
			? 'Only dated backups under "backups/", and files under "tiddlers/" and "drafts/", can be deleted'
			: 'Only the wiki, and files under "files/", "backups/", "tiddlers/" and "drafts/", can be written', { allow });
	}
	// The wiki's page needs to write, so that TiddlyWiki's saver is not refused later. A wiki kept
	// in the browser's storage needs no permission, and Firefox's handles cannot be asked.
	const writes = request.method === 'PUT' || request.method === 'DELETE';
	const mode = writes || (isWiki && request.mode === 'navigate') ? 'readwrite' : 'read';
	if (wiki.storage !== 'browser' && await wiki.folder.queryPermission({ mode }) !== 'granted') {
		return request.mode === 'navigate'
			? accessPage(wiki, isWiki)
			: text(403, `Chrome asks again for access to the folder "${wiki.folder.name}". To allow it, open ${loaderAddress()} in another tab and click "Allow access".`);
	}
	if (listing) {
		return list(request, wiki, path);
	}
	if (request.method === 'DELETE') {
		return remove(request, wiki, path);
	}
	if (request.method === 'PUT') {
		return isWiki ? save(request, wiki) : write(request, wiki, path);
	}
	let file;
	try {
		({ file } = await fileAt(wiki.folder, path));
	} catch (error) {
		if (!['NotFoundError', 'TypeMismatchError', 'TypeError'].includes(error.name)) {
			throw error;
		}
		const icon = path.length === 1 && path[0] === FAVICON ? await faviconTiddler(wiki).catch(() => null) : null;
		if (icon && (!icon.uri || new URL(icon.uri).origin + new URL(icon.uri).pathname !== url.origin + url.pathname)) {
			return icon.uri
				? Response.redirect(icon.uri, 302)
				: new Response(request.method === 'HEAD' ? null : icon.bytes, { headers: { 'content-type': icon.type, 'cache-control': 'no-cache' } });
		}
		return noFile(request, wiki, path);
	}
	let body = file;
	let etag;
	if (!isWiki && isTiddlerFolder(path[0])) {
		const bytes = new Uint8Array(await file.arrayBuffer());
		etag = await sha256Etag(bytes);
		body = bytes;
	} else {
		etag = etagOf(file);
	}
	const headers = {
		'content-type': typeOf(path[path.length - 1], file),
		'last-modified': new Date(file.lastModified).toUTCString(),
		'cache-control': 'no-cache',
		etag
	};
	if (request.method === 'HEAD') {
		// The file's size: the plugin tells a file edited elsewhere from one rewritten unchanged.
		headers['content-length'] = String(file.size);
	}
	if (isWiki) {
		// The page is served whole: with the manifest link, it is longer than the file.
		return new Response(request.method === 'HEAD' ? null : await withManifestLink(file), { headers });
	}
	// Chrome asks for parts of a video or an audio file, to seek in it. Served whole instead, the
	// file cannot be seeked at all.
	headers['accept-ranges'] = 'bytes';
	const range = request.method === 'HEAD' ? null : rangeOf(request.headers.get('range'), file.size);
	if (range === false) {
		return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${file.size}` } });
	}
	if (range) {
		headers['content-range'] = `bytes ${range.start}-${range.end}/${file.size}`;
		headers['content-length'] = String(range.end - range.start + 1);
		const slice = body instanceof Uint8Array ? body.subarray(range.start, range.end + 1) : file.slice(range.start, range.end + 1);
		return new Response(slice, { status: 206, headers });
	}
	return new Response(request.method === 'HEAD' ? null : body, { headers });
}

// The part of a file of `size` bytes that a Range header asks for, as { start, end }, both
// included. Null without one, and for a range this does not serve, e.g. several parts or an
// end before the start: the whole file then. False when no byte of the file is in the range.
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
	return start < size ? { start, end } : false;
}

// A name of one entry of a folder: not "." or "..", and nothing with a slash.
const isName = part => !!part && part !== '.' && part !== '..' && !/[\/\\]/.test(part);

// The folder at `parts` in `folder`, created on the way with `create`.
async function folderIn(folder, parts, create = false) {
	if (!parts.every(isName)) {
		throw new TypeError('Not a folder name');
	}
	let dir = folder;
	for (const part of parts) {
		dir = await dir.getDirectoryHandle(part, { create });
	}
	return dir;
}

// The file at `path` in `folder`, created with its folders with `create`.
async function fileIn(folder, path, create = false) {
	const name = path[path.length - 1];
	if (!isName(name)) {
		throw new TypeError('Not a file name');
	}
	return (await folderIn(folder, path.slice(0, -1), create)).getFileHandle(name, { create });
}

// Whether the wiki's folder still exists: listing a moved or deleted folder fails with NotFoundError.
async function folderExists(folder) {
	try {
		await folder.entries().next();
		return true;
	} catch (error) {
		return error.name !== 'NotFoundError';
	}
}

const folderGone = (request, wiki) => notFound(request, `The folder "${wiki.folder.name}" was moved or deleted. Add it again in the loader.`);

const noFile = async (request, wiki, path) => await folderExists(wiki.folder)
	? notFound(request, `The folder "${wiki.folder.name}" has no file "${path.join('/')}"`)
	: folderGone(request, wiki);

// The file at `path` in `folder`, and its handle. A backup opened at its address,
// backups/<name>/<name>.<time>.html, asks for the files beside the wiki at backups/<name>/files/,
// as its relative addresses give: when no file is there, the one in files/. A PUT there goes to
// write(), never here.
async function fileAt(folder, path) {
	try {
		const handle = await fileIn(folder, path);
		return { handle, file: await handle.getFile() };
	} catch (error) {
		if (error.name !== 'NotFoundError' || path.length < 4 || path[0] !== BACKUPS || path[2] !== FILES) {
			throw error;
		}
		const handle = await fileIn(folder, path.slice(2));
		return { handle, file: await handle.getFile() };
	}
}

const etagOf = file => `"${file.lastModified}-${file.size}"`;

// For tiddlers/ and drafts/, the ETag is the SHA-256 hash of the file's bytes: small files edited
// twice within a coarse filesystem timestamp tick (FAT32, HFS+, exFAT) can keep the same time and
// size, and must not share an ETag.
async function sha256Etag(buffer) {
	const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
	return `"${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}"`;
}

const etagFor = async (path, file) => isTiddlerFolder(path[0])
	? sha256Etag(await file.arrayBuffer())
	: etagOf(file);

// Whether an If-Match or If-None-Match header value matches `etag` (null when no file is there):
// "*" matches any existing file, and weak W/ prefixes are stripped to match the plugin's client.
function etagMatches(header, etag) {
	if (!etag) {
		return false;
	}
	if (header.trim() === '*') {
		return true;
	}
	return header.split(',').some(tag => tag.trim().replace(/^W\//, '') === etag);
}

// The writes to one wiki's folder run one after the other, so that a save checks the file it
// replaces, and a write that creates a file checks that none has its name.
const writing = new Map();

function queued(wiki, task) {
	const next = (writing.get(wiki.name) || Promise.resolve()).then(task);
	writing.set(wiki.name, next.catch(() => {}));
	return next;
}

// Writes `body` as the file's whole content. A failed write is abandoned: a writable closed
// after one would keep a part.
async function writeWhole(handle, body) {
	const writable = await handle.createWritable();
	try {
		await writable.write(body);
		await writable.close();
	} catch (error) {
		await writable.abort().catch(() => {});
		throw error;
	}
}

// Removes `name` from `folder`. Chrome answers abort() on a writable before it releases the
// file's lock, so a removal right after can be refused: it is tried again, for half a second.
async function removeFromFolder(folder, name) {
	for (let attempt = 1; ; attempt++) {
		try {
			return await folder.removeEntry(name);
		} catch (error) {
			if (error.name !== 'NoModificationAllowedError' || attempt === 10) {
				throw error;
			}
			await new Promise(resolve => setTimeout(resolve, 50));
		}
	}
}

// Saves the wiki, for TiddlyWiki's own saver and the plugin's: with If-Match, only over the
// version the page read. When the file is gone, it is created again (201), unless the save names
// a version to match, or the wiki's folder itself is gone (404).
function save(request, wiki, givenHandle) {
	return queued(wiki, async () => {
		let handle = givenHandle;
		let file = null;
		if (handle === undefined) {
			try {
				({ handle, file } = await fileAt(wiki.folder, [wiki.file]));
			} catch (error) {
				if (error.name !== 'NotFoundError') {
					throw error;
				}
				if (!await folderExists(wiki.folder)) {
					return folderGone(request, wiki);
				}
				handle = null;
			}
		} else if (handle) {
			file = await handle.getFile();
		}
		const match = request.headers.get('if-match');
		if (match && !etagMatches(match, file && etagOf(file))) {
			// TiddlyWiki's own saver shows this after "File changed on server", and cannot save
			// again from that tab until the page is reloaded.
			return text(412, `Another tab or program saved "${wiki.file}" since this page read it. Export your changes, then reload the page to see that version. Nothing was replaced.`);
		}
		// The body first: an open writable is a swap file beside the wiki until it is closed.
		const body = await request.blob();
		const created = !handle;
		if (created) {
			try {
				handle = await fileIn(wiki.folder, [wiki.file], true);
			} catch (error) {
				if (error.name === 'NotFoundError' && !await folderExists(wiki.folder)) {
					return folderGone(request, wiki);
				}
				throw error;
			}
		}
		try {
			await writeWhole(handle, body);
		} catch (error) {
			if (created && await handle.getFile().then(file => !file.size, () => false)) {
				// The next save would find an empty file there, and stop as a conflict. One that is
				// not empty was put there meanwhile, e.g. by a sync tool.
				await removeFromFolder(wiki.folder, wiki.file).catch(() => {});
			}
			throw error;
		}
		// The new ETag: with the old one, the next save would find a false conflict.
		return new Response(null, { status: created ? 201 : 204, headers: { etag: etagOf(await handle.getFile()) } });
	});
}

// Writes a file under files/, backups/, tiddlers/, or drafts/: created (201), or replaced (204).
// Under backups/, an existing file is never replaced (412). If-Match and If-None-Match are
// verified before reading the request body or opening a writable: a request cut off or refused
// leaves no file.
function write(request, wiki, path) {
	return queued(wiki, async () => {
		let handle = null;
		try {
			handle = await fileIn(wiki.folder, path);
		} catch (error) {
			if (error.name !== 'NotFoundError') {
				if (['TypeMismatchError', 'TypeError'].includes(error.name)) {
					return noFile(request, wiki, path);
				}
				throw error;
			}
		}
		const noneMatch = request.headers.get('if-none-match');
		const noneStar = Boolean(noneMatch && noneMatch.trim() === '*');
		if (handle && (path[0] === BACKUPS || noneStar)) {
			return text(412, `The folder "${wiki.folder.name}" already has the file "${path.join('/')}". Nothing was replaced.`);
		}
		const match = request.headers.get('if-match');
		const checkNone = noneMatch && !noneStar ? noneMatch : null;
		if (match || checkNone) {
			if (!handle && !await folderExists(wiki.folder)) {
				return folderGone(request, wiki);
			}
			const etag = handle ? await etagFor(path, await handle.getFile()) : null;
			if (checkNone && etagMatches(checkNone, etag)) {
				return text(412, `The folder "${wiki.folder.name}" already has that version of "${path.join('/')}". Nothing was replaced.`);
			}
			if (match && !etagMatches(match, etag)) {
				return text(412, `Another tab or program saved "${path.join('/')}" since this page read it. Nothing was replaced.`);
			}
		}
		const body = await request.blob();
		const created = !handle;
		if (created) {
			try {
				handle = await fileIn(wiki.folder, path, true);
			} catch (error) {
				if (error.name === 'NotFoundError' && !await folderExists(wiki.folder)) {
					return folderGone(request, wiki);
				}
				throw error;
			}
		}
		try {
			await writeWhole(handle, body);
		} catch (error) {
			if (created) {
				// Not an empty file where the plugin would see a backup.
				await folderIn(wiki.folder, path.slice(0, -1)).then(dir => removeFromFolder(dir, path[path.length - 1])).catch(() => {});
			}
			throw error;
		}
		return new Response(null, { status: created ? 201 : 204, headers: { etag: await etagFor(path, await handle.getFile()) } });
	});
}

// Deletes a dated backup under backups/ or a tiddler/draft file under tiddlers/ or drafts/ (204),
// or finds none (404), after the writes before it. Any other path or a stale If-Match / matching
// If-None-Match is refused (403 / 412).
function remove(request, wiki, path) {
	if (path[0] === BACKUPS && !isDatedBackup(path)) {
		return text(403, 'Only dated backups, "backups/<name>/<name>.<time>.html", can be deleted');
	}
	return queued(wiki, async () => {
		let dir, handle;
		try {
			dir = await folderIn(wiki.folder, path.slice(0, -1));
			handle = await fileIn(dir, [path[path.length - 1]]);
		} catch (error) {
			if (!['NotFoundError', 'TypeMismatchError', 'TypeError'].includes(error.name)) {
				throw error;
			}
			return noFile(request, wiki, path);
		}
		if (isTiddlerFolder(path[0])) {
			const match = request.headers.get('if-match');
			const noneMatch = request.headers.get('if-none-match');
			if (noneMatch && noneMatch.trim() === '*') {
				return text(412, `The folder "${wiki.folder.name}" already has the file "${path.join('/')}". Nothing was deleted.`);
			}
			if (match || noneMatch) {
				const etag = await etagFor(path, await handle.getFile());
				if (noneMatch && etagMatches(noneMatch, etag)) {
					return text(412, `The folder "${wiki.folder.name}" still has that version of "${path.join('/')}". Nothing was deleted.`);
				}
				if (match && !etagMatches(match, etag)) {
					return text(412, `Another tab or program saved "${path.join('/')}" since this page read it. Nothing was deleted.`);
				}
			}
		}
		try {
			await removeFromFolder(dir, path[path.length - 1]);
		} catch (error) {
			if (!['NotFoundError', 'TypeMismatchError', 'TypeError'].includes(error.name)) {
				throw error;
			}
			return noFile(request, wiki, path);
		}
		return new Response(null, { status: 204 });
	});
}

const LIST_BATCH = 64;

// The content of a folder, for a page that asks for JSON: its folders, then its files, by name,
// each file with its size, time and ETag. TiddlyStow's shape, plus the size, the time and ETag. A
// file Chrome cannot read, e.g. one deleted meanwhile or a broken link, is left out.
async function list(request, wiki, path) {
	const entries = [];
	const hashContent = isTiddlerFolder(path[0]);
	try {
		const dir = await folderIn(wiki.folder, path.slice(0, -1));
		const files = [];
		for await (const [name, handle] of dir.entries()) {
			if (handle.kind === 'directory') {
				entries.push({ kind: 'directory', name });
			} else {
				files.push([name, handle]);
			}
		}
		for (let at = 0; at < files.length; at += LIST_BATCH) {
			const batch = await Promise.all(files.slice(at, at + LIST_BATCH).map(async ([name, handle]) => {
				try {
					const file = await handle.getFile();
					const etag = hashContent ? await sha256Etag(await file.arrayBuffer()) : etagOf(file);
					return { kind: 'file', name, size: file.size, lastModified: file.lastModified, etag };
				} catch (error) {
					return null;
				}
			}));
			for (const entry of batch) {
				if (entry) {
					entries.push(entry);
				}
			}
		}
	} catch (error) {
		if (!['NotFoundError', 'TypeMismatchError', 'TypeError'].includes(error.name)) {
			throw error;
		}
		return await folderExists(wiki.folder)
			? notFound(request, `The folder "${wiki.folder.name}" has no folder "${path.join('/')}"`)
			: folderGone(request, wiki);
	}
	entries.sort((a, b) => a.kind !== b.kind ? (a.kind === 'directory' ? -1 : 1) : a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
	return new Response(request.method === 'HEAD' ? null : JSON.stringify(entries), { headers: { 'content-type': 'application/json', 'cache-control': 'no-cache' } });
}

// Lets the wiki be installed as an app of its own: one manifest per wiki, at its folder. Its
// icon is the wiki's favicon, else the loader's.
async function manifest(wiki) {
	const icon = await faviconOf(wiki).catch(() => null);
	const body = {
		id: folderAddress(wiki),
		name: wiki.name,
		short_name: wiki.name,
		start_url: wikiAddress(wiki),
		scope: folderAddress(wiki),
		display: 'standalone',
		icons: [!icon ? { src: iconAddress(), sizes: 'any', type: 'image/svg+xml' }
			: icon.uri ? { src: icon.uri, sizes: 'any' }
			: { src: folderAddress(wiki) + FAVICON, type: icon.type, sizes: sizesOf(icon.bytes) }]
	};
	return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache' } });
}

const FAVICON = 'favicon.ico';

// The wiki's favicon: the file favicon.ico beside it, else its $:/favicon.ico. Either
// { type, bytes }, or { uri } for a tiddler with a _canonical_uri, the address of its image
// resolved from the wiki's. Null for neither.
async function faviconOf(wiki) {
	try {
		const file = await (await wiki.folder.getFileHandle(FAVICON)).getFile();
		return { type: 'image/x-icon', bytes: new Uint8Array(await file.arrayBuffer()) };
	} catch (error) {
		return faviconTiddler(wiki);
	}
}

// The tiddler stores of a wiki file, from TiddlyWiki 5.2.0 on: JSON, with "<" escaped.
const STORE = /<script class="tiddlywiki-tiddler-store" type="application\/json">([\s\S]*?)<\/script>/g;
// The $:/favicon.ico of each wiki, as a promise kept from the first request on, so that the
// requests that come together read the file once. Read again when the wiki file changes.
const favicons = new Map();

async function faviconTiddler(wiki) {
	const file = await (await wiki.folder.getFileHandle(wiki.file)).getFile();
	const etag = etagOf(file);
	const known = favicons.get(wiki.name);
	if (known && known.etag === etag) {
		return known.icon;
	}
	const icon = faviconIn(file, wikiAddress(wiki));
	favicons.set(wiki.name, { etag, icon });
	icon.catch(() => {
		const kept = favicons.get(wiki.name);
		if (kept && kept.icon === icon) {
			favicons.delete(wiki.name);
		}
	});
	return icon;
}

async function faviconIn(file, base) {
	// As TiddlyWiki reads them: a later tiddler replaces an earlier one.
	let fields = null;
	for (const [, store] of (await file.text()).matchAll(STORE)) {
		try {
			for (const tiddler of [].concat(JSON.parse(store))) {
				fields = tiddler && tiddler.title === '$:/favicon.ico' ? tiddler : fields;
			}
		} catch (error) {
			// Not a store this loader can read.
		}
	}
	return fields && iconFrom(fields, base);
}

// An image tiddler's image. Its text is base64, except for SVG. Its _canonical_uri, resolved
// from `base`: none for a value that is not an address, e.g. "http://".
function iconFrom({ type = '', text, _canonical_uri: uri }, base) {
	if (uri) {
		try {
			return { uri: new URL(uri, base).href };
		} catch (error) {
			return null;
		}
	}
	if (!type.startsWith('image/') || !text) {
		return null;
	}
	try {
		const bytes = type === 'image/svg+xml' ? new TextEncoder().encode(text) : Uint8Array.from(atob(text), c => c.charCodeAt(0));
		return { type, bytes };
	} catch (error) {
		return null;
	}
}

// The sizes of an icon, for the manifest: from the header of a PNG, or of each image of an ICO,
// where 0 stands for 256. "any" for any other image, e.g. an SVG.
function sizesOf(bytes) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47) {
		return `${view.getUint32(16)}x${view.getUint32(20)}`;
	}
	if (bytes.length >= 6 && view.getUint32(0) === 0x00000100) {
		const sizes = [];
		for (let entry = 6; entry + 16 <= bytes.length && sizes.length < view.getUint16(4, true); entry += 16) {
			sizes.push(`${bytes[entry] || 256}x${bytes[entry + 1] || 256}`);
		}
		return [...new Set(sizes)].join(' ') || 'any';
	}
	return 'any';
}

// The page with the link to the wiki's manifest. The link is not saved: TiddlyWiki saves from
// its templates, not from the page. The page is the file's own bytes around the link, read as
// they are sent: the file is not decoded. Its start is read as Latin-1, one character for each
// byte, so that the place of <head> there is its place in bytes; the whole file only when the
// start has none.
async function withManifestLink(file) {
	const link = `<link rel="manifest" href="${MANIFEST}">`;
	const latin1 = async blob => new TextDecoder('latin1').decode(await blob.arrayBuffer());
	let head = HEAD_TAG.exec(await latin1(file.slice(0, HEAD_SEARCH_BYTES)));
	if (!head && file.size > HEAD_SEARCH_BYTES) {
		head = HEAD_TAG.exec(await latin1(file));
	}
	const at = head ? head.index + head[0].length : 0;
	return new Blob([file.slice(0, at), link, file.slice(at)]);
}

const TYPES = {
	html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
	js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json',
	txt: 'text/plain; charset=utf-8', tid: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8',
	csv: 'text/csv; charset=utf-8', xml: 'application/xml', svg: 'image/svg+xml', png: 'image/png',
	jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
	ico: 'image/x-icon', bmp: 'image/bmp', pdf: 'application/pdf', mp3: 'audio/mpeg', m4a: 'audio/mp4',
	ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', mp4: 'video/mp4',
	m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime', woff: 'font/woff',
	woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', wasm: 'application/wasm', zip: 'application/zip'
};

const typeOf = (name, file) => TYPES[name.split('.').pop().toLowerCase()] || file.type || 'application/octet-stream';

const text = (status, body, headers = {}) =>
	new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...headers } });

const escape = value => String(value).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// A small page of the loader, for a person rather than a script.
function page(status, title, body, { headers = {}, head = '', script = '' } = {}) {
	const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>${head}
<style>
@font-face {
	font-family: "Atkinson Hyperlegible Next";
	src: url("${escape(new URL('../fonts/', loaderAddress()).href)}atkinson-hyperlegible-next-latin-wght-normal.woff2") format("woff2");
	font-weight: 200 800;
	font-display: swap;
}
</style>
<style>
:root {
	color-scheme: light dark;
	--paper: #f5f6f8; --panel: #ffffff; --ink: #1b2230; --muted: #566072; --rule: #cfd5de;
	--link: #2f50c2; --on-link: #ffffff; --warn: #d97706;
	--text: "Atkinson Hyperlegible Next", system-ui, sans-serif;
	--mono: "Atkinson Hyperlegible Mono", ui-monospace, monospace;
}
@media (prefers-color-scheme: dark) {
	:root {
		--paper: #14171c; --panel: #1b1f26; --ink: #e3e6eb; --muted: #a0a9b8; --rule: #343b46;
		--link: #93abf6; --on-link: #10131a; --warn: #f0a63a;
	}
}
html { background: var(--paper); color: var(--ink); font-family: var(--text); line-height: 1.55; accent-color: var(--link); }
body { max-width: 42rem; margin: 0 auto; padding: 0 clamp(1rem, 4vw, 2rem) 3rem; font-size: 1.0625rem; }
a { color: var(--link); text-underline-offset: 0.18em; }
:focus-visible { outline: 3px solid var(--link); outline-offset: 3px; }
[hidden] { display: none !important; }
h1 { margin: 1.75rem 0 0.5rem; font-size: 2rem; font-weight: 760; line-height: 1.1; letter-spacing: -0.02em; }
h2 { margin: 2rem 0 0.75rem; font-size: 1.375rem; line-height: 1.25; }
p { margin: 0 0 0.75rem; }
code { font-family: var(--mono); font-size: 0.92em; padding: 0.05em 0.35em; border: 1px solid var(--rule); border-radius: 4px; background: var(--panel); }
button, input, select { font: inherit; }
button { min-block-size: 2.5rem; padding: 0.45rem 1rem; border: 2px solid var(--link); border-radius: 6px; background: transparent; color: var(--link); font-weight: 650; cursor: pointer; }
button.primary { background: var(--link); color: var(--on-link); }
button:disabled { opacity: 0.5; cursor: default; }
.site { display: flex; flex-wrap: wrap; gap: 0.5rem 1.5rem; justify-content: space-between; align-items: baseline; padding: 1.25rem 0; border-bottom: 1px solid var(--rule); }
.site-name { color: inherit; font-weight: 700; text-decoration: none; }
.muted { color: var(--muted); }
.warning { margin: 1rem 0; border-left: 4px solid var(--warn); padding-left: 0.75rem; }
</style>
<main>
<h1>${escape(title)}</h1>
${body}
<p><a href="${escape(loaderAddress())}">Open the loader</a></p>
</main>${script ? `\n<script>\n${script}\n</script>` : ''}
`;
	return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
}

const notFound = (request, message) => request.mode === 'navigate'
	? page(404, 'Not found', `<p>${escape(message)}</p>`)
	: text(404, message);

// The page at the wiki's address while Chrome asks again for access, e.g. on the first visit
// after Chrome restarts. A service worker cannot ask: the page asks on a click, then reloads.
// The address, and its #permalink, stay as they are.
function accessPage(wiki, isWiki) {
	const script = `
const name = ${JSON.stringify(wiki.name)};
const text = document.getElementById('text'), allow = document.getElementById('allow');
let folder;
const open = indexedDB.open('nativesaver-loader', 1);
open.onupgradeneeded = () => open.result.createObjectStore('wikis', { keyPath: 'name' });
open.onerror = () => { text.textContent = open.error ? open.error.message : 'Could not open the loader database'; };
open.onsuccess = () => {
	const db = open.result;
	let get;
	try {
		get = db.transaction('wikis').objectStore('wikis').get(name);
	} catch (error) {
		db.close();
		text.textContent = error.message;
		return;
	}
	get.onerror = () => {
		db.close();
		text.textContent = get.error ? get.error.message : 'Could not read the wiki';
	};
	get.onsuccess = () => {
		db.close();
		if (!get.result) {
			text.textContent = 'No wiki has the name "' + name + '" in the loader';
			return;
		}
		folder = get.result.folder;
		allow.disabled = false;
	};
};
allow.onclick = async () => {
	try {
		if (await folder.requestPermission({ mode: 'readwrite' }) === 'granted') {
			location.reload();
		} else {
			text.textContent = 'Chrome did not allow access to the folder';
		}
	} catch (error) {
		text.textContent = error.message;
	}
};`;
	return page(200, wiki.name, `<p id="text">Chrome asks again for access to the folder "${escape(wiki.folder.name)}"</p>
<p><button id="allow" disabled>Allow access</button></p>`, {
		headers: { 'cache-control': 'no-store' },
		head: isWiki ? `\n<link rel="manifest" href="${escape(folderAddress(wiki) + MANIFEST)}">` : '',
		script
	});
}
