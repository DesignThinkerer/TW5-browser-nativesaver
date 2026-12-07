// Runs functions of the loader's service worker (loader/sw.js) in Node, with fakes for what the
// Chrome tests cannot see: the writable a save opens and closes, how often a file is read, and a
// handle without the permission methods, as Firefox gives them.
// The script runs in a context of its own, with the browser globals it uses; its functions are
// called by name from that context.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
		Response, Request, Blob, TextDecoder, TextEncoder, URL, atob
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

// A file's handle whose writable records what the save does with it. `fails` names the step
// that fails: "write" or "close".
function fakeHandle(file, fails = null) {
	const log = [];
	return {
		log,
		getFile: async () => file,
		createWritable: async () => {
			log.push('open');
			const step = name => async () => {
				log.push(name);
				if (fails === name) {
					throw new Error(`The ${name} failed`);
				}
			};
			return { write: step('write'), close: step('close'), abort: step('abort') };
		}
	};
}

// A folder of files: `getFileHandle` gives a handle for each, and NotFoundError for any other.
function fakeFolder(files) {
	return {
		name: 'folder',
		getFileHandle: async name => {
			if (!(name in files)) {
				throw new DOMException(`No file "${name}"`, 'NotFoundError');
			}
			return fakeHandle(files[name]);
		}
	};
}

// A wiki file whose $:/favicon.ico is `text`, an SVG, in the store as TiddlyWiki writes it.
const wikiWithIcon = text => `<html><script class="tiddlywiki-tiddler-store" type="application/json">${
	JSON.stringify([{ title: '$:/favicon.ico', type: 'image/svg+xml', text }]).replace(/</g, '\\u003C')
}</script></html>`;

const put = (body, headers = {}) => new Request(SCOPE + 'w/notes/notes.html', { method: 'PUT', body, headers, duplex: 'half' });
const wiki = { name: 'notes', file: 'notes.html' };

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
		assert.match(await got.text(), /asks again for access to the folder "folder"/);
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

describe('save() of the service worker', () => {
	test('writes the body, then closes the writable, and answers with the new ETag', async () => {
		const { call } = serviceWorker();
		const handle = fakeHandle(fakeFile('old'));
		const response = await call('save', put('new'), wiki, handle);
		assert.equal(response.status, 204);
		assert.equal(response.headers.get('etag'), '"1000-3"');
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

	test('prefers the file favicon.ico beside the wiki, without reading the wiki', async () => {
		const { call } = serviceWorker();
		const file = fakeFile(wikiWithIcon('<svg/>'));
		const wiki = { name: 'notes', file: 'notes.html', folder: fakeFolder({ 'notes.html': file, 'favicon.ico': fakeFile('ICO') }) };
		const icon = await call('faviconOf', wiki);
		assert.equal(icon.type, 'image/x-icon');
		assert.equal(new TextDecoder().decode(icon.bytes), 'ICO');
		assert.equal(file.reads, 0);
	});
});
