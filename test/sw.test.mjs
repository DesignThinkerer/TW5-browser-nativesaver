// Runs functions of the loader's service worker (loader/sw.js) in Node, with fakes for what the
// Chrome tests cannot see: the writable a save opens and closes, how often a file is read, and a
// handle without the permission methods, as Firefox gives them.
// The script runs in a context of its own, with the browser globals it uses; its functions are
// called by name from that context.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../loader/sw.js', import.meta.url), 'utf8');
const SCOPE = 'https://example.test/loader/';

// The service worker, loaded afresh: `call(name, ...args)` runs one of its functions. `wikis`
// holds the records it reads from IndexedDB, by name.
function serviceWorker(wikis = {}) {
	const idb = fakeIndexedDB(wikis);
	const context = vm.createContext({
		self: {
			addEventListener() {},
			skipWaiting() {},
			registration: { scope: SCOPE },
			location: new URL(SCOPE + 'sw.js'),
			clients: { claim: async () => {} }
		},
		caches: { open: async () => ({ addAll: async () => {}, put: async () => {}, match: async () => undefined }) },
		indexedDB: idb,
		fetch: () => Promise.reject(new Error('No network in the test')),
		crypto: webcrypto,
		Response, Request, Blob, TextDecoder, TextEncoder, Uint8Array, URL, atob, setTimeout
	});
	vm.runInContext(SOURCE, context, { filename: 'sw.js' });
	return { call: (name, ...args) => vm.runInContext(name, context)(...args), idb };
}

// IndexedDB with the loader's records: `open()` and `get()` answer on the next tick, as the real
// one does, once their `onsuccess` is set. `opens` counts the connections, `last` is the latest,
// which the browser may close (`onclose`).
function fakeIndexedDB(wikis) {
	const answer = (request, result) => {
		setTimeout(() => { request.result = result; request.onsuccess?.(); });
		return request;
	};
	const store = { get: name => answer({}, wikis[name]) };
	const idb = {
		opens: 0,
		last: null,
		open() {
			idb.opens++;
			idb.last = {
				closed: false,
				createObjectStore() {},
				transaction() {
					if (this.closed) {
						throw new DOMException('The database connection is closing.', 'InvalidStateError');
					}
					return { objectStore: () => store };
				},
				close() { this.closed = true; }
			};
			return answer({}, idb.last);
		}
	};
	return idb;
}

// A file as a handle gives it: a Blob of its text, that a Response takes as a body, read as a
// whole or in part, and the reads counted.
function fakeFile(text, lastModified = 1000) {
	const bytes = new TextEncoder().encode(text);
	const file = new Blob([bytes]);
	Object.defineProperty(file, 'lastModified', { value: lastModified });
	file.reads = 0;
	file.text = async () => { file.reads++; return text; };
	file.arrayBuffer = async () => { file.reads++; return bytes.buffer.slice(0); };
	file.slice = (start, end) => {
		const part = new Blob([bytes.slice(start, end)]);
		const read = part.arrayBuffer.bind(part);
		part.arrayBuffer = async () => { file.reads++; return read(); };
		return part;
	};
	return file;
}

// A file's handle whose writable records what a save does with it, and whose file is the body
// once the writable is closed, a tick later. `fails` names the step that fails: "write" or
// "close". Chrome answers abort() before it releases the file's lock: `lockLingers` then says
// that the folder refuses the file's next removal, as Chrome can.
function fakeHandle(file, fails = null) {
	const log = [];
	let current = file;
	const handle = {
		kind: 'file',
		log,
		lockLingers: false,
		getFile: async () => current,
		createWritable: async () => {
			log.push('open');
			let body = null;
			const step = name => async written => {
				log.push(name);
				if (fails === name) {
					throw new Error(`The ${name} failed`);
				}
				if (name === 'write') {
					body = written;
				} else if (name === 'close') {
					current = fakeFile(await new Blob([body]).text(), current.lastModified + 1);
				} else {
					handle.lockLingers = true;
				}
			};
			return { write: step('write'), close: step('close'), abort: step('abort') };
		}
	};
	return handle;
}

// A folder, as a directory handle gives it. `files` maps each name to a file (a Blob, or its
// text) or to a folder (an object). Files and folders are created with { create: true }, deleted
// with removeEntry(), and listed with entries(); `children` is the content now. With `failing`,
// the writes of every file created here fail at that step.
function fakeFolder(files, { name = 'folder', failing = null } = {}) {
	const children = new Map(Object.entries(files).map(([entryName, content]) => [entryName,
		content instanceof Blob ? fakeHandle(content)
		: typeof content === 'string' ? fakeHandle(fakeFile(content))
		: fakeFolder(content, { name: entryName, failing })]));
	const notFound = entryName => new DOMException(`No entry "${entryName}"`, 'NotFoundError');
	const entry = (kind, entryName, create, make) => {
		let found = children.get(entryName);
		if (!found && create) {
			found = make();
			children.set(entryName, found);
		}
		if (!found) {
			throw notFound(entryName);
		}
		if (found.kind !== kind) {
			throw new DOMException(`"${entryName}" is not a ${kind}`, 'TypeMismatchError');
		}
		return found;
	};
	return {
		kind: 'directory',
		name,
		children,
		getFileHandle: async (entryName, { create = false } = {}) => entry('file', entryName, create, () => fakeHandle(fakeFile('', 0), failing)),
		getDirectoryHandle: async (entryName, { create = false } = {}) => entry('directory', entryName, create, () => fakeFolder({}, { name: entryName, failing })),
		removeEntry: async entryName => {
			const found = children.get(entryName);
			if (!found) {
				throw notFound(entryName);
			}
			if (found.lockLingers) {
				found.lockLingers = false;
				throw new DOMException('No modification allowed', 'NoModificationAllowedError');
			}
			children.delete(entryName);
		},
		async *entries() {
			yield* children;
		}
	};
}

// The text of the file at `path` in a fake folder, or null without it.
async function textAt(folder, path) {
	const parts = path.split('/');
	let dir = folder;
	for (const part of parts.slice(0, -1)) {
		dir = dir.children.get(part);
		if (!dir || dir.kind !== 'directory') {
			return null;
		}
	}
	const handle = dir.children.get(parts[parts.length - 1]);
	return handle && handle.kind === 'file' ? (await handle.getFile()).text() : null;
}

// A wiki file whose $:/favicon.ico is `text`, an SVG, in the store as TiddlyWiki writes it.
const wikiWithIcon = text => `<html><script class="tiddlywiki-tiddler-store" type="application/json">${
	JSON.stringify([{ title: '$:/favicon.ico', type: 'image/svg+xml', text }]).replace(/</g, '\\u003C')
}</script></html>`;

const put = (body, headers = {}) => new Request(SCOPE + 'w/notes/notes.html', { method: 'PUT', body, headers, duplex: 'half' });
const wiki = { name: 'notes', file: 'notes.html' };

// The answers of a service worker whose wiki "notes", kept in the browser, is in `folder`, to a
// request at `path` in that folder, through respond() as the fetch event calls it: with the
// address it reads from the URL, or with `address` given, as a URL cannot carry "." or "..".
function servedFrom(folder, record = {}) {
	const { call } = serviceWorker({ notes: { ...wiki, folder, storage: 'browser', ...record } });
	return (path, init = {}, address = null) => {
		const url = new URL(SCOPE + 'w/notes/' + path);
		return call('respond', new Request(url, { duplex: 'half', ...init }), url, address || call('addressOf', url));
	};
}

describe('readWiki() of the service worker', () => {
	test('opens IndexedDB once for all its requests, and sees a wiki the page changed', async () => {
		const wikis = { notes: { name: 'notes', file: 'notes.html' } };
		const { call, idb } = serviceWorker(wikis);
		assert.equal((await call('readWiki', 'notes')).file, 'notes.html');
		assert.equal(await call('readWiki', 'other'), null);
		assert.equal(idb.opens, 1);
		wikis.notes = { name: 'notes', file: 'renamed.html' };
		assert.equal((await call('readWiki', 'notes')).file, 'renamed.html');
		assert.equal(idb.opens, 1);
	});

	test('opens it again after the browser closes the connection', async () => {
		const { call, idb } = serviceWorker({ notes: { name: 'notes', file: 'notes.html' } });
		await call('readWiki', 'notes');
		// Chrome closes a connection it needs to, e.g. when the storage is cleared.
		idb.last.close();
		idb.last.onclose?.();
		assert.equal((await call('readWiki', 'notes')).file, 'notes.html');
		assert.equal(idb.opens, 2);
	});
});

describe('respond() of the service worker', () => {
	const address = SCOPE + 'w/notes/notes.html';
	const respond = (call, request) => call('respond', request, new URL(address), { name: 'notes', path: ['notes.html'] });

	test('serves and saves a wiki kept in the browser without asking its handle for permission: Firefox\'s handles cannot be asked', async () => {
		// A handle of the browser's private storage, as Firefox gives it: no queryPermission().
		const folder = fakeFolder({ 'notes.html': fakeFile('<html>kept</html>') });
		const { call } = serviceWorker({ notes: { ...wiki, folder, storage: 'browser' } });
		const got = await respond(call, new Request(address));
		assert.equal(got.status, 200);
		assert.match(await got.text(), /kept/);
		assert.equal((await respond(call, put('<html>saved</html>'))).status, 204);
	});

	test('asks the handle of a folder, and refuses the wiki while access is not granted', async () => {
		const folder = { ...fakeFolder({ 'notes.html': fakeFile('<html>folder</html>') }), queryPermission: async () => 'prompt' };
		const { call } = serviceWorker({ notes: { ...wiki, folder } });
		const got = await respond(call, new Request(address));
		assert.equal(got.status, 403);
		// How to allow it without a reload, which would lose the changes not saved yet.
		const how = `Chrome asks again for access to the folder "folder". To allow it, open ${SCOPE} in another tab and click "Allow access".`;
		assert.equal(await got.text(), how);
		const refused = await respond(call, put('<html>saved</html>'));
		assert.equal(refused.status, 403);
		assert.equal(await refused.text(), how);
	});

	test('keeps the folder of each wiki it served while it runs, and not the one of a wiki that is gone: Chrome withdraws an access that no handle uses', async () => {
		const granted = files => ({ ...fakeFolder(files), queryPermission: async () => 'granted' });
		const folder = granted({ 'notes.html': fakeFile('<html>folder</html>') });
		const other = granted({ 'notes.html': fakeFile('<html>other</html>') });
		const wikis = { notes: { ...wiki, folder } };
		const { call } = serviceWorker(wikis);
		const keptFolder = () => call('(() => folders.get("notes"))');
		assert.equal((await respond(call, new Request(address))).status, 200);
		assert.equal(keptFolder(), folder);
		// The folder of the record as it is now, e.g. once the wiki was added again.
		wikis.notes = { ...wiki, folder: other };
		assert.equal((await respond(call, new Request(address))).status, 200);
		assert.equal(keptFolder(), other);
		delete wikis.notes;
		assert.equal((await respond(call, new Request(address))).status, 404);
		assert.equal(keptFolder(), undefined);
	});

	test('serves the part of a file beside the wiki that a Range header asks for: a video seeks with it', async () => {
		const folder = fakeFolder({ 'notes.html': fakeFile('<html>kept</html>'), 'clip.webm': fakeFile('abcdefghij') });
		const { call } = serviceWorker({ notes: { ...wiki, folder, storage: 'browser' } });
		const get = (path, init = {}) => call('respond', new Request(SCOPE + 'w/notes/' + path, init), new URL(SCOPE + 'w/notes/' + path), { name: 'notes', path: path.split('/') });
		const whole = await get('clip.webm');
		assert.equal(whole.status, 200);
		assert.equal(whole.headers.get('accept-ranges'), 'bytes');
		assert.equal(await whole.text(), 'abcdefghij');
		assert.equal((await get('clip.webm', { method: 'HEAD' })).headers.get('accept-ranges'), 'bytes');
		const part = await get('clip.webm', { headers: { range: 'bytes=2-5' } });
		assert.equal(part.status, 206);
		assert.equal(part.headers.get('content-range'), 'bytes 2-5/10');
		assert.equal(part.headers.get('content-length'), '4');
		assert.equal(part.headers.get('content-type'), 'video/webm');
		assert.equal(await part.text(), 'cdef');
		// From a byte to the end, as Chrome asks, the last bytes, and an end past the file's.
		for (const [range, text, span] of [['bytes=7-', 'hij', '7-9'], ['bytes=-3', 'hij', '7-9'], ['bytes=0-', 'abcdefghij', '0-9'], ['bytes=8-20', 'ij', '8-9']]) {
			const got = await get('clip.webm', { headers: { range } });
			assert.equal(got.status, 206, range);
			assert.equal(got.headers.get('content-range'), `bytes ${span}/10`, range);
			assert.equal(await got.text(), text, range);
		}
		// A range that starts past the end cannot be satisfied.
		const past = await get('clip.webm', { headers: { range: 'bytes=10-' } });
		assert.equal(past.status, 416);
		assert.equal(past.headers.get('content-range'), 'bytes */10');
		// Several parts, a range that ends before it starts, or another unit: the whole file.
		for (const range of ['bytes=0-1,3-4', 'bytes=5-2', 'items=0-1']) {
			const got = await get('clip.webm', { headers: { range } });
			assert.equal(got.status, 200, range);
			assert.equal(await got.text(), 'abcdefghij', range);
		}
		// The wiki's own page is served whole: with its manifest link, it is longer than the file.
		const page = await get('notes.html', { headers: { range: 'bytes=0-3' } });
		assert.equal(page.status, 200);
		assert.equal(page.headers.get('accept-ranges'), null);
		assert.match(await page.text(), /kept/);
	});
});

describe('the files of the folder, in respond() of the service worker', () => {
	const DATED = 'backups/notes/notes.2026-01-01T00-00-00-000Z.html';
	const folderOf = (extra = {}) => fakeFolder({
		'notes.html': '<html>wiki</html>', 'index.html': 'An index', files: { 'photo.png': 'PNG' },
		backups: { notes: { 'notes.2026-01-01T00-00-00-000Z.html': 'a backup', 'other.html': 'not dated' } }, ...extra
	});

	test('PUT under backups/ creates the file and the folders on the way, and never replaces a file', async () => {
		const folder = folderOf();
		const serve = servedFrom(folder);
		const created = await serve('backups/notes/notes.2026-02-02T00-00-00-000Z.html', { method: 'PUT', body: 'new backup' });
		assert.equal(created.status, 201);
		assert.match(created.headers.get('etag'), /^"\d+-10"$/);
		assert.equal(await textAt(folder, 'backups/notes/notes.2026-02-02T00-00-00-000Z.html'), 'new backup');
		assert.equal((await serve('backups/sub/deeper/notes.html', { method: 'PUT', body: 'deep' })).status, 201);
		assert.equal(await textAt(folder, 'backups/sub/deeper/notes.html'), 'deep');
		// An existing file is kept, whatever the headers say.
		for (const headers of [{}, { 'if-match': '*' }, { 'if-none-match': '*' }]) {
			const kept = await serve(DATED, { method: 'PUT', body: 'replaced', headers });
			assert.equal(kept.status, 412, JSON.stringify(headers));
			assert.equal(await kept.text(), 'The folder "folder" already has the file "backups/notes/notes.2026-01-01T00-00-00-000Z.html". Nothing was replaced.');
		}
		assert.equal(await textAt(folder, DATED), 'a backup');
	});

	test('HEAD gives the size of the file, for the plugin to tell a file edited elsewhere from one rewritten unchanged', async () => {
		const serve = servedFrom(folderOf());
		const wiki = await serve('notes.html', { method: 'HEAD' });
		assert.equal(wiki.status, 200);
		assert.equal(wiki.headers.get('content-length'), String('<html>wiki</html>'.length));
		assert.equal(await wiki.text(), '', 'no body');
		assert.equal((await serve('files/photo.png', { method: 'HEAD' })).headers.get('content-length'), '3');
	});

	test('PUT at the wiki\'s address creates the wiki file when it is gone, unless the save names a version to match', async () => {
		const folder = fakeFolder({});
		const serve = servedFrom(folder);
		const refused = await serve('notes.html', { method: 'PUT', body: 'over a version', headers: { 'if-match': '"1-2"' } });
		assert.equal(refused.status, 412);
		assert.equal(await textAt(folder, 'notes.html'), null, 'nothing created');
		const created = await serve('notes.html', { method: 'PUT', body: 'back' });
		assert.equal(created.status, 201);
		assert.match(created.headers.get('etag'), /^"\d+-4"$/);
		assert.equal(await textAt(folder, 'notes.html'), 'back');
		assert.equal((await serve('notes.html', { method: 'PUT', body: 'again', headers: { 'if-match': created.headers.get('etag') } })).status, 204);
		assert.equal(await textAt(folder, 'notes.html'), 'again');
	});

	test('PUT at the wiki\'s address leaves no empty wiki file when it was gone and the write fails', async () => {
		const folder = fakeFolder({}, { failing: 'write' });
		await assert.rejects(servedFrom(folder)('notes.html', { method: 'PUT', body: 'back' }), /The write failed/);
		assert.equal(folder.children.has('notes.html'), false);
	});

	test('...and says why the write failed, also when the file is gone again', async () => {
		const folder = fakeFolder({}, { failing: 'write' });
		const { getFileHandle } = folder;
		folder.getFileHandle = async (name, options = {}) => {
			const handle = await getFileHandle(name, options);
			return !options.create ? handle : { ...handle, getFile: async () => { throw new DOMException('Gone', 'NotFoundError'); } };
		};
		await assert.rejects(servedFrom(folder)('notes.html', { method: 'PUT', body: 'back' }), /The write failed/);
	});

	test('...but keeps a version that a sync tool put there meanwhile', async () => {
		const folder = fakeFolder({}, { failing: 'write' });
		const { getFileHandle } = folder;
		folder.getFileHandle = async (name, options = {}) => {
			if (options.create) {
				folder.children.set(name, fakeHandle(fakeFile('synced'), 'write'));
			}
			return getFileHandle(name, options);
		};
		await assert.rejects(servedFrom(folder)('notes.html', { method: 'PUT', body: 'back' }), /The write failed/);
		assert.equal(await textAt(folder, 'notes.html'), 'synced');
	});

	test('PUT under files/ creates a file (201) or replaces it (204), checking If-Match and If-None-Match', async () => {
		const folder = folderOf();
		const serve = servedFrom(folder);
		assert.equal((await serve('files/sub/missing.txt', { method: 'PUT', body: 'nope', headers: { 'if-match': '"1-1"' } })).status, 412);
		assert.equal(await textAt(folder, 'files/sub/missing.txt'), null);
		const created = await serve('files/sub/note.txt', { method: 'PUT', body: 'one' });
		assert.equal(created.status, 201);
		assert.equal(await textAt(folder, 'files/sub/note.txt'), 'one');
		const replaced = await serve('files/sub/note.txt', { method: 'PUT', body: 'two' });
		assert.equal(replaced.status, 204);
		const etag = replaced.headers.get('etag');
		assert.match(etag, /^"\d+-3"$/);
		assert.equal(await textAt(folder, 'files/sub/note.txt'), 'two');
		for (const headers of [{ 'if-none-match': '*' }, { 'if-none-match': etag }, { 'if-match': '"0-0"' }]) {
			const kept = await serve('files/sub/note.txt', { method: 'PUT', body: 'three', headers });
			assert.equal(kept.status, 412, JSON.stringify(headers));
			assert.equal(await textAt(folder, 'files/sub/note.txt'), 'two');
		}
		const matched = await serve('files/sub/note.txt', { method: 'PUT', body: 'three', headers: { 'if-match': etag } });
		assert.equal(matched.status, 204);
		assert.equal(await textAt(folder, 'files/sub/note.txt'), 'three');
		// As the PUT uploader of File Uploads sends a file: the same name again replaces it.
		assert.equal((await serve('files/photo.png', { method: 'PUT', body: 'PNG2' })).status, 204);
		assert.equal(await textAt(folder, 'files/photo.png'), 'PNG2');
	});

	test('a write that fails (a 500 for the page) leaves no new file, even when Chrome still holds its lock, and keeps a replaced one', async () => {
		const folder = fakeFolder({ 'notes.html': '<html>wiki</html>', files: { 'photo.png': 'PNG' } }, { failing: 'write' });
		const serve = servedFrom(folder);
		await assert.rejects(serve('files/new.txt', { method: 'PUT', body: 'x' }), { message: 'The write failed' });
		assert.equal(folder.children.get('files').children.has('new.txt'), false, 'the new file is removed, at the second try');
		// The writable of a file that is replaced is aborted, and the file stays.
		const handle = folder.children.get('files').children.get('photo.png');
		handle.createWritable = async () => ({ write: async () => { throw new Error('Disk full'); }, close: async () => {}, abort: async () => { handle.log.push('abort'); } });
		await assert.rejects(serve('files/photo.png', { method: 'PUT', body: 'x' }), { message: 'Disk full' });
		assert.deepEqual(handle.log, ['abort']);
		assert.equal(await textAt(folder, 'files/photo.png'), 'PNG');
	});

	test('DELETE deletes a dated backup, backups/<name>/<name>.<time>.html, and nothing else', async () => {
		const folder = folderOf();
		const serve = servedFrom(folder);
		assert.equal((await serve(DATED, { method: 'DELETE' })).status, 204);
		assert.equal(await textAt(folder, DATED), null);
		assert.equal((await serve(DATED, { method: 'DELETE' })).status, 404);
		// A name that is not dated, a backup named after another wiki than its folder, a backup
		// at the top of backups/, a file elsewhere, the wiki.
		for (const [path, status] of [
			['backups/notes/other.html', 403], ['backups/other/notes.2026-01-01T00-00-00-000Z.html', 403],
			['backups/notes.2026-01-01T00-00-00-000Z.html', 403], ['files/photo.png', 405], ['index.html', 405], ['notes.html', 405]
		]) {
			assert.equal((await serve(path, { method: 'DELETE' })).status, status, path);
		}
		assert.equal(await (await serve('backups/notes/other.html', { method: 'DELETE' })).text(), 'Only dated backups, "backups/<name>/<name>.<time>.html", can be deleted');
		assert.equal(await textAt(folder, 'backups/notes/other.html'), 'not dated');
		assert.equal(await textAt(folder, 'files/photo.png'), 'PNG');
		assert.equal(await textAt(folder, 'notes.html'), '<html>wiki</html>');
	});

	test('a backup opened at its address shows the files beside the wiki: backups/<name>/files/ reads files/', async () => {
		const folder = folderOf();
		const serve = servedFrom(folder);
		const got = await serve('backups/notes/files/photo.png');
		assert.equal(got.status, 200);
		assert.equal(await got.text(), 'PNG');
		assert.equal(got.headers.get('content-type'), 'image/png');
		assert.equal((await serve('backups/notes/files/photo.png', { method: 'HEAD' })).status, 200);
		assert.equal((await serve('backups/notes/files/missing.png')).status, 404);
		// A write goes where it says, even over the name of a file in files/, and a file there is its own.
		assert.equal((await serve('backups/notes/files/photo.png', { method: 'PUT', body: 'a backup of its own' })).status, 201);
		assert.equal(await textAt(folder, 'files/photo.png'), 'PNG');
		assert.equal(await (await serve('backups/notes/files/photo.png')).text(), 'a backup of its own');
		assert.equal((await serve('backups/notes/files/new.png', { method: 'PUT', body: 'x' })).status, 201);
		assert.equal(await textAt(folder, 'backups/notes/files/new.png'), 'x');
		assert.equal(await textAt(folder, 'files/new.png'), null);
	});

	test('a folder\'s address with Accept: application/json lists it: folders first, then files, names in order', async () => {
		const folder = folderOf({ 'a.txt': 'aa', zebra: {} });
		const serve = servedFrom(folder);
		const listing = async path => {
			const got = await serve(path, { headers: { accept: 'application/json' } });
			assert.equal(got.status, 200, path);
			assert.equal(got.headers.get('content-type'), 'application/json', path);
			return got.json();
		};
		assert.deepEqual(await listing(''), [
			{ kind: 'directory', name: 'backups' }, { kind: 'directory', name: 'files' }, { kind: 'directory', name: 'zebra' },
			{ kind: 'file', name: 'a.txt', size: 2, lastModified: 1000, etag: '"1000-2"' },
			{ kind: 'file', name: 'index.html', size: 8, lastModified: 1000, etag: '"1000-8"' },
			{ kind: 'file', name: 'notes.html', size: 17, lastModified: 1000, etag: '"1000-17"' }
		]);
		assert.deepEqual(await listing('backups/notes/'), [
			{ kind: 'file', name: 'notes.2026-01-01T00-00-00-000Z.html', size: 8, lastModified: 1000, etag: '"1000-8"' },
			{ kind: 'file', name: 'other.html', size: 9, lastModified: 1000, etag: '"1000-9"' }
		]);
		assert.deepEqual(await listing('zebra/'), []);
		assert.equal((await serve('files/', { method: 'HEAD', headers: { accept: 'application/json' } })).status, 200);
		// Without that Accept, a folder's address has no file, and the wiki's folder opens the wiki.
		assert.equal((await serve('files/')).status, 404);
		assert.equal((await serve('')).status, 302);
		// A folder that is not there, and a file's address, which serves the file.
		assert.equal((await serve('missing/', { headers: { accept: 'application/json' } })).status, 404);
		assert.equal(await (await serve('index.html', { headers: { accept: 'application/json' } })).text(), 'An index');
	});

	test('DELETE tries again a removal Chrome refuses while it still holds the lock of an aborted writable', async () => {
		const folder = folderOf();
		folder.children.get('backups').children.get('notes').children.get('notes.2026-01-01T00-00-00-000Z.html').lockLingers = true;
		assert.equal((await servedFrom(folder)(DATED, { method: 'DELETE' })).status, 204);
		assert.equal(await textAt(folder, DATED), null);
	});

	test('a listing leaves out a file that cannot be read, e.g. one deleted while the folder is listed', async () => {
		const folder = folderOf({ 'a.txt': 'aa' });
		folder.children.set('gone.txt', { kind: 'file', getFile: async () => { throw new DOMException('Gone', 'NotFoundError'); } });
		const got = await servedFrom(folder)('', { headers: { accept: 'application/json' } });
		assert.equal(got.status, 200);
		assert.deepEqual((await got.json()).filter(entry => entry.kind === 'file').map(entry => entry.name), ['a.txt', 'index.html', 'notes.html']);
	});

	test('PUT elsewhere is refused with the methods allowed, and only the wiki\'s address answers dav', async () => {
		const folder = folderOf();
		const serve = servedFrom(folder);
		for (const path of ['index.html', 'other/new.txt', 'files/', 'backups/', 'tiddlers/', 'drafts/', 'files', '']) {
			const refused = await serve(path, { method: 'PUT', body: 'x' });
			assert.equal(refused.status, 405, path);
			assert.equal(refused.headers.get('allow'), 'GET, HEAD, OPTIONS', path);
			assert.equal(await refused.text(), 'Only the wiki, and files under "files/", "backups/", "tiddlers/" and "drafts/", can be written', path);
		}
		assert.equal(await textAt(folder, 'index.html'), 'An index');
		assert.equal(folder.children.has('other'), false);
		assert.equal((await serve('files/photo.png', { method: 'POST', body: 'x' })).status, 405);
		assert.equal((await serve('tiddlers/', { method: 'DELETE' })).status, 405);
		assert.equal((await serve('drafts/', { method: 'DELETE' })).status, 405);
		const allows = async path => {
			const got = await serve(path, { method: 'OPTIONS' });
			return [got.status, got.headers.get('allow'), got.headers.get('dav')];
		};
		assert.deepEqual(await allows('notes.html'), [200, 'GET, HEAD, PUT, OPTIONS', '1']);
		assert.deepEqual(await allows('files/photo.png'), [200, 'GET, HEAD, PUT, OPTIONS', null]);
		assert.deepEqual(await allows('files/new/one.txt'), [200, 'GET, HEAD, PUT, OPTIONS', null]);
		assert.deepEqual(await allows('tiddlers/Hello.tid'), [200, 'GET, HEAD, PUT, DELETE, OPTIONS', null]);
		assert.deepEqual(await allows('drafts/Draft.tid'), [200, 'GET, HEAD, PUT, DELETE, OPTIONS', null]);
		assert.deepEqual(await allows(DATED), [200, 'GET, HEAD, PUT, DELETE, OPTIONS', null]);
		assert.deepEqual(await allows('index.html'), [200, 'GET, HEAD, OPTIONS', null]);
		assert.deepEqual(await allows('files/'), [200, 'GET, HEAD, OPTIONS', null]);
		assert.deepEqual(await allows('tiddlers/'), [200, 'GET, HEAD, OPTIONS', null]);
		assert.deepEqual(await allows('drafts/'), [200, 'GET, HEAD, OPTIONS', null]);
	});

	test('a write needs access to write to the folder, and a path of names', async () => {
		const folder = { ...folderOf({ tiddlers: { 'Keep.tid': 'keep' } }), queryPermission: async ({ mode }) => mode === 'read' ? 'granted' : 'prompt' };
		const serve = servedFrom(folder, { storage: 'folder' });
		assert.equal((await serve('files/photo.png')).status, 200);
		assert.equal((await serve('files/new.txt', { method: 'PUT', body: 'x' })).status, 403);
		assert.equal((await serve('tiddlers/new.tid', { method: 'PUT', body: 'x' })).status, 403);
		assert.equal((await serve('tiddlers/Keep.tid', { method: 'DELETE' })).status, 403);
		assert.equal((await serve(DATED, { method: 'DELETE' })).status, 403);
		assert.equal(await textAt(folder, DATED), 'a backup');
		assert.equal(await textAt(folder, 'tiddlers/Keep.tid'), 'keep');
		assert.equal(folder.children.get('files').children.has('new.txt'), false);
		// A name with a slash, encoded, is not one: nothing is there (404). Nor are "." and
		// "..", which a URL cannot carry (its parser resolves them): as an address of their own.
		const granted = folderOf({ tiddlers: { nested: { 'sub.tid': 'nested' } } });
		const serveGranted = servedFrom(granted);
		for (const path of ['files/a%2Fb.txt', 'files/a%5Cb.txt', 'files/..%2Fnew.txt', 'tiddlers/..%2Fevil.tid']) {
			assert.equal((await serveGranted(path, { method: 'PUT', body: 'x' })).status, 404, path);
		}
		const at = path => ({ name: 'notes', path });
		assert.equal((await serveGranted('files/new.txt', { method: 'PUT', body: 'x' }, at(['files', '..', 'new.txt']))).status, 404);
		assert.equal((await serveGranted('files/new.txt', { method: 'PUT', body: 'x' }, at(['files', '.', 'new.txt']))).status, 404);
		assert.equal((await serveGranted('files/new.txt', { method: 'PUT', body: 'x' }, at(['.', 'new.txt']))).status, 405, 'not under files/ or backups/');
		assert.equal((await serveGranted('tiddlers/nested', { method: 'PUT', body: 'x' })).status, 404, 'cannot PUT over directory');
		assert.equal((await serveGranted('tiddlers/nested', { method: 'DELETE' })).status, 404, 'cannot DELETE directory');
		assert.equal((await serveGranted('tiddlers/new.tid', { method: 'DELETE' }, at(['tiddlers', '..', 'notes.html']))).status, 404);
		assert.equal((await serveGranted(DATED, { method: 'DELETE' }, at(['backups', '..', '...2026-01-01T00-00-00-000Z.html']))).status, 404);
		assert.equal((await serveGranted('files/', { headers: { accept: 'application/json' } }, at(['files', '..', '']))).status, 404);
		assert.equal(await textAt(granted, 'new.txt'), null);
		assert.equal(await textAt(granted, 'files/new.txt'), null);
		assert.equal(await textAt(granted, 'tiddlers/nested/sub.tid'), 'nested');
		assert.equal(await textAt(granted, DATED), 'a backup');
	});

	test('PUT and DELETE under tiddlers/ and drafts/ verify If-Match / If-None-Match before reading bodies or modifying disk', async () => {
		for (const dir of ['tiddlers', 'drafts']) {
			const folder = fakeFolder({ 'notes.html': '<html>wiki</html>' });
			const serve = servedFrom(folder);
			const path = `${dir}/Hello.tid`;

			// PUT with If-Match on a missing file fails 412 before opening a writable or reading the body.
			const missingPut = await serve(path, { method: 'PUT', body: 'nope', headers: { 'if-match': '"1-2"' } });
			assert.equal(missingPut.status, 412);
			assert.equal(folder.children.has(dir), false);

			// Create with If-None-Match: * -> 201 + SHA-256 content-hash ETag.
			const v1 = await serve(path, { method: 'PUT', body: 'v1', headers: { 'if-none-match': '*' } });
			assert.equal(v1.status, 201);
			const etag1 = v1.headers.get('etag');
			assert.match(etag1, /^"[0-9a-f]{64}"$/);
			assert.equal(await textAt(folder, path), 'v1');

			// GET, HEAD, and JSON folder listing expose the matching ETag.
			const head = await serve(path, { method: 'HEAD' });
			assert.equal(head.status, 200);
			assert.equal(head.headers.get('etag'), etag1);
			assert.equal(head.headers.get('content-type'), 'text/plain; charset=utf-8');
			assert.equal((await serve(path)).headers.get('etag'), etag1);
			const list = await (await serve(`${dir}/`, { headers: { accept: 'application/json' } })).json();
			assert.deepEqual(list.map(e => [e.kind, e.name, e.etag]), [['file', 'Hello.tid', etag1]]);

			// If-None-Match: * and matching If-None-Match: <etag> both refuse replacement (412) without opening a writable.
			const handle = folder.children.get(dir).children.get('Hello.tid');
			const logBefore = handle.log.length;
			for (const noneHeader of ['*', etag1, `W/${etag1}`]) {
				const blocked = await serve(path, { method: 'PUT', body: 'dup', headers: { 'if-none-match': noneHeader } });
				assert.equal(blocked.status, 412, noneHeader);
				assert.equal(handle.log.length, logBefore, 'no writable opened on 412');
			}

			// Conditional PUT succeeds with exact ETag, weak ETag, comma list, and *, and returns updated ETag.
			const v2 = await serve(path, { method: 'PUT', body: 'version 2', headers: { 'if-match': `W/${etag1}, "0-0"` } });
			assert.equal(v2.status, 204);
			const etag2 = v2.headers.get('etag');
			assert.match(etag2, /^"[0-9a-f]{64}"$/);
			assert.notEqual(etag2, etag1);
			assert.equal(await textAt(folder, path), 'version 2');

			// Stale If-Match refuses without opening writable or altering file; unconditional PUT succeeds.
			const staleLog = handle.log.length;
			assert.equal((await serve(path, { method: 'PUT', body: 'stale', headers: { 'if-match': etag1 } })).status, 412);
			assert.equal(handle.log.length, staleLog);
			assert.equal(await textAt(folder, path), 'version 2');
			const v3 = await serve(path, { method: 'PUT', body: 'v3!' });
			assert.equal(v3.status, 204);
			const etag3 = v3.headers.get('etag');

			// Conditional DELETE: stale If-Match / If-None-Match: * / matching If-None-Match refuse 412 with distinct messages; exact or weak If-Match deletes (204).
			const staleDel = await serve(path, { method: 'DELETE', headers: { 'if-match': etag2 } });
			assert.equal(staleDel.status, 412);
			assert.equal(await staleDel.text(), `Another tab or program saved "${path}" since this page read it. Nothing was deleted.`);
			const starDel = await serve(path, { method: 'DELETE', headers: { 'if-none-match': '*' } });
			assert.equal(starDel.status, 412);
			assert.equal(await starDel.text(), `The folder "folder" already has the file "${path}". Nothing was deleted.`);
			const matchingNoneDel = await serve(path, { method: 'DELETE', headers: { 'if-none-match': etag3 } });
			assert.equal(matchingNoneDel.status, 412);
			assert.equal(await matchingNoneDel.text(), `The folder "folder" still has that version of "${path}". Nothing was deleted.`);
			assert.equal(await textAt(folder, path), 'v3!');
			assert.equal((await serve(path, { method: 'DELETE', headers: { 'if-match': `W/${etag3}` } })).status, 204);
			assert.equal(await textAt(folder, path), null);

			// DELETE on missing file returns 404 even when If-Match is present.
			assert.equal((await serve(path, { method: 'DELETE', headers: { 'if-match': etag3 } })).status, 404);

			// Same-size, same-lastModified rewrite (as on FAT32/exFAT/HFS+) still changes the SHA-256 ETag and rejects stale If-Match.
			const samePath = `${dir}/CoarseTick.tid`;
			folder.children.get(dir).children.set('CoarseTick.tid', fakeHandle(fakeFile('title: A\n\nv1', 5000)));
			const tickEtag1 = (await serve(samePath, { method: 'HEAD' })).headers.get('etag');
			assert.match(tickEtag1, /^"[0-9a-f]{64}"$/);
			folder.children.get(dir).children.set('CoarseTick.tid', fakeHandle(fakeFile('title: A\n\nv2', 5000)));
			const tickEtag2 = (await serve(samePath, { method: 'HEAD' })).headers.get('etag');
			assert.notEqual(tickEtag2, tickEtag1);
			assert.equal((await serve(samePath)).headers.get('etag'), tickEtag2);
			const tickList = await (await serve(`${dir}/`, { headers: { accept: 'application/json' } })).json();
			assert.deepEqual(tickList.map(e => [e.name, e.etag]), [['CoarseTick.tid', tickEtag2]]);
			assert.equal((await serve(samePath, { method: 'PUT', body: 'stale', headers: { 'if-match': tickEtag1 } })).status, 412);
			assert.equal((await serve(samePath, { method: 'DELETE', headers: { 'if-match': tickEtag1 } })).status, 412);
			assert.equal((await serve(samePath, { method: 'DELETE', headers: { 'if-match': tickEtag2 } })).status, 204);

			// Unconditional DELETE + lingering lock retry works under tiddlers/ and drafts/.
			assert.equal((await serve(`${dir}/Retry.tid`, { method: 'PUT', body: 'retry' })).status, 201);
			folder.children.get(dir).children.get('Retry.tid').lockLingers = true;
			assert.equal((await serve(`${dir}/Retry.tid`, { method: 'DELETE' })).status, 204);
			assert.equal(await textAt(folder, `${dir}/Retry.tid`), null);
		}
	});
});

describe('save() of the service worker', () => {
	test('writes the body, then closes the writable, and answers with the new ETag', async () => {
		const { call } = serviceWorker();
		const handle = fakeHandle(fakeFile('old'));
		const response = await call('save', put('new'), wiki, handle);
		assert.equal(response.status, 204);
		assert.equal(response.headers.get('etag'), '"1001-3"');
		assert.deepEqual(handle.log, ['open', 'write', 'close']);
	});

	test('opens no writable for a body that cannot be read: an open writable keeps a swap file beside the wiki', async () => {
		const { call } = serviceWorker();
		const handle = fakeHandle(fakeFile('old'));
		const cutOff = new ReadableStream({ start: controller => controller.error(new Error('The request was cut off')) });
		await assert.rejects(call('save', put(cutOff), wiki, handle), { message: 'The request was cut off' });
		assert.deepEqual(handle.log, []);
	});

	test('aborts the writable when the write fails, and when the close fails', async () => {
		for (const [fails, log] of [['write', ['open', 'write', 'abort']], ['close', ['open', 'write', 'close', 'abort']]]) {
			const { call } = serviceWorker();
			const handle = fakeHandle(fakeFile('old'), fails);
			await assert.rejects(call('save', put('new'), wiki, handle), { message: `The ${fails} failed` });
			assert.deepEqual(handle.log, log, fails);
		}
	});

	test('refuses a save whose If-Match is not the file\'s ETag, before any write', async () => {
		const { call } = serviceWorker();
		const handle = fakeHandle(fakeFile('old'));
		const response = await call('save', put('new', { 'if-match': '"999-3"' }), wiki, handle);
		assert.equal(response.status, 412);
		assert.deepEqual(handle.log, []);
		// TiddlyWiki shows the text after its own line, "File changed on server": it names the
		// file and says what to do, since that tab cannot save again until it is reloaded.
		assert.equal(await response.text(), 'Another tab or program saved "notes.html" since this page read it. Export your changes, then reload the page to see that version. Nothing was replaced.');
	});
});

describe('faviconOf() of the service worker', () => {
	test('reads the wiki file once for requests that come together, e.g. the manifest and favicon.ico', async () => {
		const { call } = serviceWorker();
		const file = fakeFile(wikiWithIcon('<svg/>'));
		const wiki = { name: 'notes', file: 'notes.html', folder: fakeFolder({ 'notes.html': file }) };
		const icons = await Promise.all([call('faviconOf', wiki), call('faviconOf', wiki)]);
		assert.equal(new TextDecoder().decode(icons[0].bytes), '<svg/>');
		assert.deepEqual(icons[1], icons[0]);
		assert.equal(file.reads, 1);
	});

	test('reads the file again after a read that failed, and when the file changed', async () => {
		const { call } = serviceWorker();
		const file = fakeFile(wikiWithIcon('<svg/>'));
		const wiki = { name: 'notes', file: 'notes.html', folder: fakeFolder({ 'notes.html': file }) };
		const text = file.text;
		file.text = async () => { throw new Error('The disk went away'); };
		await assert.rejects(call('faviconOf', wiki), { message: 'The disk went away' });
		file.text = text;
		assert.equal(new TextDecoder().decode((await call('faviconOf', wiki)).bytes), '<svg/>');
		assert.equal(file.reads, 1);
		wiki.folder = fakeFolder({ 'notes.html': fakeFile(wikiWithIcon('<svg>2</svg>'), 2000) });
		assert.equal(new TextDecoder().decode((await call('faviconOf', wiki)).bytes), '<svg>2</svg>');
	});

	test('a read that fails after a newer one failed leaves no error behind', async () => {
		const rejections = [];
		const unhandled = reason => rejections.push(reason);
		process.on('unhandledRejection', unhandled);
		try {
			const { call } = serviceWorker();
			let failOlder;
			const older = fakeFile(wikiWithIcon('<svg/>'), 1000);
			older.text = () => new Promise((resolve, reject) => { failOlder = reject; });
			const newer = fakeFile(wikiWithIcon('<svg/>'), 2000);
			newer.text = async () => { throw new Error('The disk went away'); };
			const wiki = { name: 'notes', file: 'notes.html', folder: fakeFolder({ 'notes.html': older }) };
			const first = call('faviconOf', wiki);
			await new Promise(resolve => setTimeout(resolve, 10));
			wiki.folder = fakeFolder({ 'notes.html': newer });
			await assert.rejects(call('faviconOf', wiki), { message: 'The disk went away' });
			failOlder(new Error('Gone too'));
			await assert.rejects(first, { message: 'Gone too' });
			await new Promise(resolve => setTimeout(resolve, 10));
			assert.deepEqual(rejections, []);
		} finally {
			process.off('unhandledRejection', unhandled);
		}
	});

	test('prefers the file favicon.ico beside the wiki, without reading the wiki', async () => {
		const { call } = serviceWorker();
		const file = fakeFile(wikiWithIcon('<svg/>'));
		const wiki = { name: 'notes', file: 'notes.html', folder: fakeFolder({ 'notes.html': file, 'favicon.ico': fakeFile('ICO') }) };
		const icon = await call('faviconOf', wiki);
		assert.equal(icon.type, 'image/x-icon');
		assert.equal(new TextDecoder().decode(icon.bytes), 'ICO');
		assert.equal(file.reads, 0);
	});

	test('does not redirect favicon.ico to itself when $:/favicon.ico points to favicon.ico', async () => {
		const wikiWithUri = uri => `<html><script class="tiddlywiki-tiddler-store" type="application/json">${
			JSON.stringify([{ title: '$:/favicon.ico', _canonical_uri: uri }]).replace(/</g, '\\u003C')
		}</script></html>`;
		const other = await servedFrom(fakeFolder({ 'notes.html': wikiWithUri('files/icon.png') }))('favicon.ico');
		assert.equal(other.status, 302);
		assert.equal(other.headers.get('location'), SCOPE + 'w/notes/files/icon.png');
		for (const selfUri of ['favicon.ico', './favicon.ico', 'favicon.ico?v=1']) {
			const got = await servedFrom(fakeFolder({ 'notes.html': wikiWithUri(selfUri) }))('favicon.ico');
			assert.equal(got.status, 404, selfUri);
		}
	});
});

describe('failure and concurrency cases in respond() and accessPage()', () => {
	test('when the wiki\'s folder was moved or deleted, reads, writes, deletes and listings answer 404 with what to do, never 500', async () => {
		const notFound = () => { throw new DOMException('Folder gone', 'NotFoundError'); };
		const gone = {
			kind: 'directory', name: 'notes',
			getFileHandle: async () => notFound(),
			getDirectoryHandle: async () => notFound(),
			removeEntry: async () => notFound(),
			async *entries() { notFound(); }
		};
		const serve = servedFrom(gone);
		const expected = 'The folder "notes" was moved or deleted. Add it again in the loader.';
		for (const [path, init] of [
			['notes.html', { method: 'HEAD' }],
			['notes.html', { method: 'GET' }],
			['notes.html', { method: 'PUT', body: '<html>saved</html>' }],
			['files/photo.png', { method: 'PUT', body: 'PNG' }],
			['tiddlers/Hello.tid', { method: 'PUT', body: 'title: Hello\n\nhi' }],
			['tiddlers/Hello.tid', { method: 'PUT', body: 'title: Hello\n\nhi', headers: { 'if-match': '"1-2"' } }],
			['backups/notes/notes.2026-01-01T00-00-00-000Z.html', { method: 'DELETE' }],
			['drafts/Draft.tid', { method: 'DELETE' }],
			['drafts/Draft.tid', { method: 'DELETE', headers: { 'if-match': '"1-2"' } }],
			['', { headers: { accept: 'application/json' } }],
			['files/', { headers: { accept: 'application/json' } }],
			['tiddlers/', { headers: { accept: 'application/json' } }]
		]) {
			const got = await serve(path, init);
			assert.equal(got.status, 404, `${init.method || 'GET'} ${path}`);
			assert.equal(await got.text(), expected, `${init.method || 'GET'} ${path}`);
		}
	});

	test('unexpected handle errors on HEAD, GET and PUT reject (for a 500) instead of answering 404', async () => {
		const locked = {
			kind: 'file',
			getFile: async () => { throw new DOMException('File locked', 'NotReadableError'); }
		};
		const deniedDir = {
			kind: 'directory',
			name: 'denied',
			getFileHandle: async () => { throw new DOMException('Access lost', 'NotAllowedError'); },
			getDirectoryHandle: async () => deniedDir
		};
		const folder = fakeFolder({});
		folder.children.set('notes.html', locked);
		folder.children.set('files', deniedDir);
		folder.children.set('backups', deniedDir);
		folder.children.set('tiddlers', deniedDir);
		const serve = servedFrom(folder);
		await assert.rejects(serve('notes.html', { method: 'HEAD' }), { name: 'NotReadableError' });
		await assert.rejects(serve('notes.html', { method: 'GET' }), { name: 'NotReadableError' });
		await assert.rejects(serve('files/photo.png', { method: 'PUT', body: 'PNG' }), { name: 'NotAllowedError' });
		await assert.rejects(serve('backups/notes/notes.2026-03-03T00-00-00-000Z.html', { method: 'PUT', body: 'bak' }), { name: 'NotAllowedError' });
		await assert.rejects(serve('tiddlers/Hello.tid', { method: 'PUT', body: 'hi' }), { name: 'NotAllowedError' });
	});

	test('two PUTs arriving together while the wiki file is missing run one after the other inside the queue', async () => {
		const folder = fakeFolder({});
		const serve = servedFrom(folder);
		const slowBody = new ReadableStream({
			start(controller) {
				setTimeout(() => {
					controller.enqueue(new TextEncoder().encode('created'));
					controller.close();
				}, 20);
			}
		});
		const [first, second] = await Promise.all([
			serve('notes.html', { method: 'PUT', body: slowBody }),
			serve('notes.html', { method: 'PUT', body: 'updated', headers: { 'if-match': '"1-7"' } })
		]);
		assert.equal(first.status, 201);
		assert.equal(first.headers.get('etag'), '"1-7"');
		assert.equal(second.status, 204);
		assert.equal(await textAt(folder, 'notes.html'), 'updated');
	});

	test('concurrent conditional PUTs and DELETEs on tiddlers/ and drafts/ serialize through the folder queue', async () => {
		const folder = fakeFolder({});
		const serve = servedFrom(folder);
		const slowBody = text => new ReadableStream({
			start(controller) {
				setTimeout(() => {
					controller.enqueue(new TextEncoder().encode(text));
					controller.close();
				}, 20);
			}
		});
		// Two create-only PUTs race: first creates (201), second gets 412 without clobbering.
		const [c1, c2] = await Promise.all([
			serve('tiddlers/Race.tid', { method: 'PUT', body: slowBody('first'), headers: { 'if-none-match': '*' } }),
			serve('tiddlers/Race.tid', { method: 'PUT', body: 'second', headers: { 'if-none-match': '*' } })
		]);
		assert.equal(c1.status, 201);
		assert.equal(c2.status, 412);
		assert.equal(await textAt(folder, 'tiddlers/Race.tid'), 'first');

		// Queued conditional replace + stale conditional delete: replace updates ETag first, delete sees stale ETag (412).
		const etag = c1.headers.get('etag');
		const [upd, del] = await Promise.all([
			serve('tiddlers/Race.tid', { method: 'PUT', body: slowBody('updated'), headers: { 'if-match': etag } }),
			serve('tiddlers/Race.tid', { method: 'DELETE', headers: { 'if-match': etag } })
		]);
		assert.equal(upd.status, 204);
		assert.equal(del.status, 412);
		assert.equal(await textAt(folder, 'tiddlers/Race.tid'), 'updated');

		// Sequential PUT then DELETE with new ETag in drafts/.
		const draftPut = await serve('drafts/DraftRace.tid', { method: 'PUT', body: 'draft v1', headers: { 'if-none-match': '*' } });
		assert.equal(draftPut.status, 201);
		const draftDel = await serve('drafts/DraftRace.tid', { method: 'DELETE', headers: { 'if-match': draftPut.headers.get('etag') } });
		assert.equal(draftDel.status, 204);
		assert.equal(await textAt(folder, 'drafts/DraftRace.tid'), null);
	});

	test('accessPage() creates the wikis object store on a fresh database when storage was cleared', async () => {
		const { call } = serviceWorker();
		const response = await call('accessPage', { name: 'notes', file: 'notes.html', folder: { name: 'notes' } }, true);
		const html = await response.text();
		const script = /<script>\n([\s\S]*?)\n<\/script>/.exec(html)[1];
		const stores = [];
		const elements = { text: { textContent: '' }, allow: { disabled: true } };
		const ctx = vm.createContext({
			document: { getElementById: id => elements[id] },
			indexedDB: {
				open() {
					const req = {};
					setTimeout(() => {
						req.result = {
							createObjectStore: name => stores.push(name),
							transaction: name => {
								assert.ok(stores.includes(name), 'store must exist before transaction');
								return { objectStore: () => ({ get: () => { const g = {}; setTimeout(() => g.onsuccess?.()); return g; } }) };
							},
							close() {}
						};
						req.onupgradeneeded?.();
						req.onsuccess?.();
					});
					return req;
				}
			}
		});
		vm.runInContext(script, ctx);
		await new Promise(resolve => setTimeout(resolve, 20));
		assert.deepEqual(stores, ['wikis']);
		assert.equal(elements.text.textContent, 'No wiki has the name "notes" in the loader');
	});

	test('list() reads file entries in bounded parallel batches rather than one by one', async () => {
		let inFlight = 0;
		let peak = 0;
		const makeHandle = idx => ({
			kind: 'file',
			async getFile() {
				inFlight++;
				peak = Math.max(peak, inFlight);
				await new Promise(resolve => setTimeout(resolve, 0));
				inFlight--;
				return { size: idx, lastModified: 1000 + idx };
			}
		});
		const folder = {
			kind: 'directory',
			name: 'notes',
			async *entries() {
				for (let i = 0; i < 150; i++) {
					yield [`note-${String(i).padStart(3, '0')}.tid`, makeHandle(i)];
				}
			}
		};
		const got = await servedFrom(folder)('', { headers: { accept: 'application/json' } });
		assert.equal(got.status, 200);
		assert.equal((await got.json()).length, 150);
		assert.equal(peak, 64, 'reads 64 file entries concurrently per batch');
	});
});

