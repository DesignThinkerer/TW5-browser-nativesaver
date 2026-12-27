// A small fake browser for testing the saver outside Chrome.
//
// It follows the File System Access and File System specs where the saver depends on them:
// - the pickers need a recent user interaction, reject with AbortError when cancelled,
//   and the save picker empties the chosen file;
// - getFile() only checks the existing permission, while createWritable() may ask again
//   (and only shows a prompt after a recent interaction);
// - writes go to a buffer that replaces the file on close(), so a failed write keeps the old file;
// - file handles survive being stored in IndexedDB (fake-indexeddb, with a structuredClone shim).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { DOMParser as XmlParser } from '@xmldom/xmldom';
import { readTid } from '../scripts/plugin-files.mjs';
import tiddlywiki from 'tiddlywiki';

// TiddlyWiki's own helpers, as the plugin calls them. Nothing is booted: those of the core's
// utils module come from running it alone.
const coreUtils = tiddlywiki.TiddlyWiki().utils;
const utilsModule = {};
new Function('exports', readFileSync(new URL('../node_modules/tiddlywiki/core/modules/utils/utils.js', import.meta.url), 'utf8'))(utilsModule);

export const PLUGIN = '$:/plugins/slaymaker1907/browser-nativesaver';
export const SETTINGS = PLUGIN + '/settings-data';
export const STATUS = '$:/temp/plugins/slaymaker1907/browser-nativesaver/status';
export const DIALOG = PLUGIN + '/dialog';

// Real FileSystemHandle objects are serializable, so they can be put in IndexedDB.
// fake-indexeddb uses the global structuredClone, which would strip our fakes' methods.
const handleRegistry = new WeakSet();
const realStructuredClone = globalThis.structuredClone;
globalThis.structuredClone = (value, options) =>
	handleRegistry.has(value) ? value : realStructuredClone(value, options);

const domError = (name, message = name) => new DOMException(message, name);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// The user's machine: files on disk, the permission Chrome holds for them, whether the user
// has just clicked, and what the user will pick in the next file pickers.
export class World {
	constructor() {
		this.files = new Map(); // path -> { content, mtime }
		this.dirs = new Set();
		this.permission = 'granted'; // 'granted' | 'prompt' | 'denied'
		this.answerToPrompt = 'granted';
		this.activation = true; // the user has just clicked or pressed a key
		this.nextPicks = []; // queued answers: a path, or 'cancel'
		this.pickerCalls = [];
		this.reads = 0;
		this.textReads = 0; // whole-file reads
		this.headReads = 0; // reads of the start of a file only
		this.listings = []; // the folders the page listed, by path, once for each listing
		this.lookups = []; // the files and folders the page opened by name, by path
		this.permissionRequests = 0;
		this.hidden = false; // the page is in a tab out of view
		this.confirmAnswer = true; // what the user answers to confirm() dialogs
		this.confirms = [];
		this.modals = []; // tiddlers shown with $tw.modal.display()
		this.closedModals = 0; // how many of them the user has closed
		this.events = []; // messages sent to $tw.rootWidget, e.g. tm-save-wiki
		this.blobs = new Map(); // addresses made with URL.createObjectURL() -> the file, until revoked
		this.downloads = []; // files the page downloaded: { name, content }
		this.failNextRead = false;
		// Paths whose getFile() fails though their folder lists them: a file another program
		// deletes while the folder is listed, or a broken link.
		this.unreadable = new Set();
		this.blobCount = 0;
		// The web server that sent the page: the folder it serves files from ('' for the top), as
		// a local web server run in the wiki's folder does, or null for a website with a copy of
		// its own.
		this.served = null;
		// A server that takes PUT, as the loader does, serving `served` with the rules of
		// loader/sw.js: { etags, listing, tiddlers }. `etags: false` gives no ETag and checks no
		// If-Match, as TiddlyStow; `listing: false` opens the wiki at a folder's address instead of
		// listing it, as the loader did before 0.41.0; `tiddlers` enables PUT/DELETE and SHA-256
		// ETags under tiddlers/ and drafts/, and defaults to Boolean(listing). `webDav: true` is a
		// WebDAV server instead, with rules of its own (serveWebDav). `ifMatch: 'ignored'`: a PUT
		// replaces the file whatever its If-Match says, as nginx; 'refused': no If-Match matches, as
		// Apache with a file dated ahead of its clock, whose ETag is weak.
		this.putServer = null;
		this.fetches = []; // requests the page made to its server: { url, method, headers? }, and the body of a PROPFIND
		this.offline = false;
		this.silentServer = false; // the server never answers
		this.answerDelayMs = 0; // how long the server takes to answer
		this.beforeRequest = null; // called with (method, path) before the server acts on a request
		// Called with (method, path): an answer { status, headers, body } the server gives in place
		// of its own, e.g. an expired login, or null for its own.
		this.answerWith = null;
		this.streamed = 0; // bytes of response bodies the page read
		this.cancelledReads = 0; // response bodies the page stopped reading
		this.longestWait = null; // a cap in ms on how long the page waits for it, so that tests need not
		this.requestDeadlines = true; // AbortSignal.timeout(), which Chrome has from version 103
		this.failNextWrite = false;
		this.failNextClose = false; // the write goes through, and closing the file fails
		this.failWritesTo = new Set(); // paths whose writes fail, e.g. the wiki file and not its backups
		this.openWritables = 0; // created and neither closed nor aborted: Chrome keeps a swap file for each
		// Chrome answers abort() before it releases the file's lock: the next removeEntry() of the
		// file can be refused. The fake refuses it once, and counts.
		this.lockedAfterAbort = new Set();
		this.removalsRefused = 0;
		this.writeDelayMs = 0;
		// Web Locks, shared by the tabs of a site: for each name, the tabs holding or waiting for it.
		this.locksAvailable = true; // navigator.locks, which Chrome has from version 69
		this.locksRefused = false; // Chrome refuses every request, as on a page without an origin
		this.compressionAvailable = true; // CompressionStream, which Chrome has from version 80
		this.broadcastAvailable = true; // BroadcastChannel, shared by same-origin http(s) tabs
		this.channels = new Map();
		// Installing the page as an app: whether the browser has navigator.install(), whether the
		// page links a manifest, as the loader gives each wiki, whether it runs as an app already,
		// and the calls made, each with its arguments.
		this.installable = false;
		this.manifestLink = false;
		this.standalone = false;
		this.installs = [];
		this.lockQueues = new Map();
		this.lockRequests = [];
		// Wall-clock time in ms. Every write advances it, so a write is always later than
		// the moment a page was opened before it.
		this.clock = Date.UTC(2026, 0, 1);
	}

	// navigator.locks.request(): runs `callback` once no one else holds the lock `name`, and
	// releases it when the callback's promise settles. Aborting `signal` gives up waiting.
	requestLock(name, options, callback) {
		if (typeof options === 'function') {
			[options, callback] = [{}, options];
		}
		this.lockRequests.push(name);
		if (this.locksRefused) {
			return Promise.reject(domError('SecurityError', 'Access to the Web Locks API is denied in this context.'));
		}
		const queue = this.lockQueues.get(name) || [];
		this.lockQueues.set(name, queue);
		return new Promise((resolve, reject) => {
			const waiter = { granted: false };
			const next = () => {
				queue.shift();
				if (queue.length) {
					queue[0].grant();
				}
			};
			waiter.grant = () => {
				waiter.granted = true;
				Promise.resolve().then(() => callback({ name, mode: 'exclusive' })).then(
					value => { next(); resolve(value); },
					err => { next(); reject(err); });
			};
			if (options.signal) {
				options.signal.addEventListener('abort', () => {
					if (!waiter.granted) {
						queue.splice(queue.indexOf(waiter), 1);
						reject(domError('AbortError', 'The request was aborted.'));
					}
				});
			}
			queue.push(waiter);
			if (queue.length === 1) {
				waiter.grant();
			}
		});
	}

	// Another tab takes every lock the page asks for from now on, until the returned function
	// is called.
	holdLocks() {
		const held = [];
		const original = this.requestLock;
		this.requestLock = (name, options, callback) => {
			if (!held.some(lock => lock.name === name)) {
				let release;
				const done = new Promise(resolve => { release = resolve; });
				held.push({ name, release });
				original.call(this, name, () => done);
			}
			return original.call(this, name, options, callback);
		};
		return () => {
			this.requestLock = original;
			held.forEach(lock => lock.release());
		};
	}

	content(path) {
		return this.files.get(path)?.content;
	}

	writeFile(path, content) {
		this.clock += 5000;
		this.files.set(path, { content, mtime: this.clock });
	}

	filesUnder(prefix) {
		return [...this.files.keys()].filter(path => path.startsWith(prefix));
	}

	// Rewrites a file unchanged, as a sync tool does: only its time changes.
	touch(path) {
		this.writeFile(path, this.content(path));
	}

	// The ETag the fake server gives for a file, as loader/sw.js does: a SHA-256 content hash
	// under tiddlers/ and drafts/ when tiddler support is on, and time and size elsewhere.
	etagOf(path) {
		const file = this.files.get(path);
		const hasTiddlers = Boolean(this.putServer && (this.putServer.tiddlers ?? this.putServer.listing));
		const prefix = this.served ? this.served + '/' : '';
		const relative = this.served !== null && path.startsWith(prefix) ? path.slice(prefix.length) : '';
		if (hasTiddlers && (relative.startsWith('tiddlers/') || relative.startsWith('drafts/'))) {
			return `"${createHash('sha256').update(file.content, 'utf8').digest('hex')}"`;
		}
		return `"${file.mtime}-${file.content.length}"`;
	}

	// The names of the folders and files directly in the folder `dir` ('' for the top).
	entriesOf(dir) {
		const prefix = dir ? dir + '/' : '';
		const childName = path => path.startsWith(prefix) && !path.slice(prefix.length).includes('/') ? path.slice(prefix.length) : null;
		return {
			dirs: [...this.dirs].map(childName).filter(Boolean),
			files: [...this.files.keys()].map(childName).filter(Boolean)
		};
	}
}

class FakeHandle {
	constructor(world, path) {
		this.world = world;
		this.path = path;
		handleRegistry.add(this);
	}

	get name() {
		return this.path.split('/').pop();
	}

	async queryPermission() {
		return this.world.permission;
	}

	async requestPermission() {
		const world = this.world;
		world.permissionRequests++;
		if (world.permission !== 'prompt') {
			return world.permission;
		}
		if (!world.activation) {
			throw domError('SecurityError', 'User activation is required to request permissions.');
		}
		world.permission = world.answerToPrompt;
		return world.permission;
	}

	// "request access" in the File System standard: may prompt, but only after a recent interaction.
	requestAccess() {
		const world = this.world;
		if (world.permission === 'prompt' && world.activation) {
			world.permission = world.answerToPrompt;
		}
		if (world.permission !== 'granted') {
			throw domError('NotAllowedError', 'The request is not allowed.');
		}
	}

	async isSameEntry(other) {
		return other instanceof FakeHandle && other.kind === this.kind && other.world === this.world && other.path === this.path;
	}
}

export class FakeFileHandle extends FakeHandle {
	kind = 'file';

	async getFile() {
		const world = this.world;
		world.reads++;
		// "query access" only: never prompts.
		if (world.permission !== 'granted') {
			throw domError('NotAllowedError', 'The request is not allowed.');
		}
		const file = world.files.get(this.path);
		if (!file || world.unreadable.has(this.path)) {
			throw domError('NotFoundError');
		}
		if (world.failNextRead) {
			world.failNextRead = false;
			throw domError('NotReadableError', 'The file could not be read.');
		}
		// As Chrome: once the file has changed, what getFile() gave before cannot be read any more.
		const content = () => {
			if (world.files.get(this.path) !== file) {
				throw domError('NotReadableError', 'The requested file could not be read.');
			}
			return file.content;
		};
		return {
			path: this.path,
			name: this.name,
			size: file.content.length,
			lastModified: file.mtime,
			text: async () => {
				world.textReads++;
				return content();
			},
			arrayBuffer: async () => new TextEncoder().encode(content()).buffer,
			slice: (start = 0, end = file.content.length) => ({
				text: async () => {
					world.headReads++;
					return content().slice(start, end);
				}
			})
		};
	}

	async createWritable() {
		const world = this.world;
		this.requestAccess();
		// The handle's file must still exist (moved or deleted: "not found").
		if (!world.files.has(this.path)) {
			throw domError('NotFoundError', 'A requested file or directory could not be found at the time an operation was processed.');
		}
		const path = this.path;
		let buffer = '';
		let state = 'writable';
		world.openWritables++;
		return {
			write: async data => {
				if (state !== 'writable') {
					throw new TypeError('Stream is ' + state);
				}
				if (world.failNextWrite || world.failWritesTo.has(path)) {
					world.failNextWrite = false;
					state = 'errored';
					throw domError('QuotaExceededError', 'Disk full');
				}
				if (world.writeDelayMs) {
					await sleep(world.writeDelayMs);
				}
				// A string, or a File as getFile() gives.
				buffer += typeof data === 'string' ? data : await data.text();
			},
			close: async () => {
				if (state !== 'writable') {
					throw new TypeError('Stream is ' + state);
				}
				if (world.failNextClose) {
					world.failNextClose = false;
					state = 'errored';
					throw domError('QuotaExceededError', 'Disk full');
				}
				if (world.permission !== 'granted') {
					throw domError('NotAllowedError', 'The request is not allowed.');
				}
				state = 'closed';
				world.openWritables--;
				world.writeFile(this.path, buffer);
			},
			abort: async () => {
				if (state === 'writable' || state === 'errored') {
					world.openWritables--;
				}
				state = 'aborted';
				world.lockedAfterAbort.add(path);
			}
		};
	}
}

// Chrome refuses a name that is a path.
function mustBeName(name, method) {
	if (!name || name === '.' || name === '..' || /[\/\\]/.test(name)) {
		throw new TypeError(`Failed to execute '${method}' on 'FileSystemDirectoryHandle': Name is not allowed.`);
	}
}

export class FakeDirectoryHandle extends FakeHandle {
	kind = 'directory';

	async getFileHandle(name, { create = false } = {}) {
		mustBeName(name, 'getFileHandle');
		this.requestAccessIf(create);
		this.mustExist();
		const path = this.path + '/' + name;
		this.world.lookups.push(path);
		if (!this.world.files.has(path)) {
			if (!create) {
				throw domError('NotFoundError');
			}
			this.world.writeFile(path, '');
		}
		return new FakeFileHandle(this.world, path);
	}

	async getDirectoryHandle(name, { create = false } = {}) {
		mustBeName(name, 'getDirectoryHandle');
		this.requestAccessIf(create);
		this.mustExist();
		const path = this.path + '/' + name;
		this.world.lookups.push(path);
		if (!this.world.dirs.has(path)) {
			if (!create) {
				throw domError('NotFoundError');
			}
			this.world.dirs.add(path);
		}
		return new FakeDirectoryHandle(this.world, path);
	}

	// Lists direct children, like the real handle's async iterator.
	async *entries() {
		this.requestAccessIf(false);
		this.mustExist();
		this.world.listings.push(this.path);
		const prefix = this.path + '/';
		const childName = path => path.startsWith(prefix) && !path.slice(prefix.length).includes('/') ? path.slice(prefix.length) : null;
		for (const dir of this.world.dirs) {
			const name = childName(dir);
			if (name) {
				yield [name, new FakeDirectoryHandle(this.world, dir)];
			}
		}
		for (const file of this.world.files.keys()) {
			const name = childName(file);
			if (name) {
				yield [name, new FakeFileHandle(this.world, file)];
			}
		}
	}

	async *values() {
		for await (const [, handle] of this.entries()) {
			yield handle;
		}
	}

	[Symbol.asyncIterator]() {
		return this.entries();
	}

	// Removes a file, or an empty folder (a folder with anything in it is refused, as in Chrome
	// without { recursive: true }). The first removal of a file whose writable was aborted is
	// refused, as Chrome can.
	async removeEntry(name) {
		this.requestAccess();
		this.mustExist();
		const path = this.path + '/' + name;
		if (this.world.lockedAfterAbort.delete(path)) {
			this.world.removalsRefused++;
			throw domError('NoModificationAllowedError', 'No modification allowed.');
		}
		if (this.world.files.delete(path)) {
			return;
		}
		if (!this.world.dirs.has(path)) {
			throw domError('NotFoundError');
		}
		const inside = [...this.world.files.keys(), ...this.world.dirs].some(child => child.startsWith(path + '/'));
		if (inside) {
			throw domError('InvalidModificationError', 'The directory is not empty.');
		}
		this.world.dirs.delete(path);
	}

	// A folder that was moved or deleted: "not found", as in Chrome.
	mustExist() {
		if (!this.world.dirs.has(this.path)) {
			throw domError('NotFoundError', 'A requested file or directory could not be found at the time an operation was processed.');
		}
	}

	requestAccessIf(create) {
		if (create) {
			this.requestAccess();
		} else if (this.world.permission !== 'granted') {
			throw domError('NotAllowedError', 'The request is not allowed.');
		}
	}
}

// A Blob made from strings, bytes or other blobs, which keeps its content whatever happens to
// the file.
class FakeBlob {
	constructor(parts, { type = '' } = {}) {
		this.content = parts.map(part => typeof part === 'string' ? part : part instanceof FakeBlob ? part.content : new TextDecoder().decode(part)).join('');
		this.size = this.content.length;
		this.type = type;
	}

	async text() {
		return this.content;
	}

	async arrayBuffer() {
		return new TextEncoder().encode(this.content).buffer;
	}

	slice(start, end) {
		return new FakeBlob([this.content.slice(start, end)]);
	}
}

const STATUS_TEXTS = { 200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 207: 'Multi-Status', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 412: 'Precondition Failed', 500: 'Internal Server Error', 501: 'Not Implemented' };
const DATED_BACKUP = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.html$/;
const CONTENT_TYPES = { html: 'text/html', htm: 'text/html', json: 'application/json', png: 'image/png', txt: 'text/plain' };

// A response of the fake server: `body` is its text, or null. The body can be read as a stream
// of 16 kB chunks, which the page may stop reading.
function response(world, status, headers = {}, body = null) {
	const lower = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
	return {
		ok: status >= 200 && status < 300,
		redirected: false,
		status,
		statusText: STATUS_TEXTS[status] || '',
		headers: { get: name => lower[name.toLowerCase()] ?? null },
		text: async () => body ?? '',
		blob: async () => new Blob([body ?? '']),
		body: body === null ? null : {
			getReader() {
				const bytes = new TextEncoder().encode(body);
				let at = 0;
				return {
					read: async () => {
						if (at >= bytes.length) {
							return { value: undefined, done: true };
						}
						const value = bytes.slice(at, at + 16384);
						at += value.length;
						world.streamed += value.length;
						return { value, done: false };
					},
					cancel: async () => {
						world.cancelledReads++;
						at = bytes.length;
					}
				};
			}
		}
	};
}

const xmlText = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// DOMParser for XML, as Chrome's: text that is not XML gives a document with a <parsererror>.
class FakeDOMParser {
	parseFromString(text, type) {
		const parser = new XmlParser({ onError: (level, message) => {
			if (level !== 'warning') {
				throw new Error(message);
			}
		} });
		try {
			return parser.parseFromString(text, type);
		} catch (err) {
			return new XmlParser().parseFromString(`<parsererror xmlns="http://www.mozilla.org/newlayout/xml/parsererror.xml">${xmlText(err.message)}</parsererror>`, type);
		}
	}
}

// A WebDAV server (`world.putServer.webDav`), as Apache's mod_dav answered here, version 2.4.58:
// any address takes PUT and DELETE, with If-Match and If-None-Match; a file goes only into a
// folder that exists (409, or `missingFolder`: 404 as rclone, 500 as nginx), which MKCOL creates
// in a folder that exists; PROPFIND with Depth: 1 lists a folder, and a GET of its address does
// not (404, or `folderPage`: 403 as nginx, 200 for a page as rclone and WsgiDAV). No ETag comes
// with the answer to a PUT. With `gzip`, a file is sent compressed as mod_deflate does: its ETag
// ends in "-gzip", which If-Match does not take.
async function serveWebDav({ world, server, method, headers, parts, path, file, options, answer, headersOf, etagMatches }) {
	const isFolder = parts[parts.length - 1] === '';
	const dir = path.replace(/\/$/, '');
	const hasDir = name => name === '' || world.dirs.has(name);
	const parent = dir.split('/').slice(0, -1).join('/');
	const found = isFolder ? hasDir(dir) : Boolean(file);
	if (method === 'OPTIONS') {
		return answer(200, { dav: '1,2', allow: found ? 'OPTIONS,GET,HEAD,POST,DELETE,TRACE,PROPFIND,PROPPATCH,COPY,MOVE,PUT,LOCK,UNLOCK' : 'OPTIONS,MKCOL,PUT,LOCK' });
	}
	if (method === 'PROPFIND') {
		if (!found) {
			return answer(404, { 'content-type': 'text/html; charset=iso-8859-1' }, '<html><title>404 Not Found</title></html>');
		}
		if (headers.depth !== '0' && headers.depth !== '1') {
			return answer(403, { 'content-type': 'text/html; charset=iso-8859-1' }, '<html><title>403 Forbidden</title></html>');
		}
		const base = new URL(options.address).pathname;
		const item = (href, at, folder) => {
			const entry = world.files.get(at);
			return `<D:response xmlns:lp1="DAV:"><D:href>${xmlText(href)}</D:href><D:propstat><D:prop>`
				+ (folder ? '<lp1:resourcetype><D:collection/></lp1:resourcetype><lp1:getlastmodified>Thu, 01 Jan 2026 00:00:00 GMT</lp1:getlastmodified>'
					: `<lp1:resourcetype/><lp1:getcontentlength>${entry.content.length}</lp1:getcontentlength><lp1:getlastmodified>${new Date(entry.mtime).toUTCString()}</lp1:getlastmodified>`
						+ (server.etags ? `<lp1:getetag>${xmlText(world.etagOf(at))}</lp1:getetag>` : ''))
				+ '</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>';
		};
		const { dirs, files } = isFolder && headers.depth === '1' ? world.entriesOf(dir) : { dirs: [], files: [] };
		const child = (name, folder) => item(base + encodeURIComponent(name) + (folder ? '/' : ''), (dir ? dir + '/' : '') + name, folder);
		const items = [item(base, dir, isFolder), ...files.map(name => child(name, false)), ...dirs.map(name => child(name, true))];
		return answer(207, { 'content-type': 'text/xml; charset="utf-8"' }, `<?xml version="1.0" encoding="utf-8"?>\n<D:multistatus xmlns:D="DAV:">\n${items.join('\n')}\n</D:multistatus>\n`);
	}
	if (method === 'MKCOL') {
		if (found || world.files.has(dir)) {
			return answer(405, {}, 'Method Not Allowed');
		}
		if (!hasDir(parent)) {
			return answer(409, {}, 'Conflict');
		}
		world.dirs.add(dir);
		return answer(201, {});
	}
	if (isFolder) {
		const page = found ? server.folderPage || 404 : 404;
		return answer(page, { 'content-type': 'text/html' }, method === 'GET' ? `<html><title>${page === 200 ? 'Index of ' + dir : page}</title></html>` : null);
	}
	const match = headers['if-match'];
	const noneMatch = headers['if-none-match'];
	const refused = server.etags && ((match && !etagMatches(match, path)) || (noneMatch && (noneMatch.trim() === '*' ? Boolean(file) : etagMatches(noneMatch, path))));
	if (method === 'DELETE') {
		if (!file) {
			return answer(404, {}, 'Not Found');
		}
		if (refused) {
			return answer(412, {}, 'Precondition Failed');
		}
		world.files.delete(path);
		return answer(204);
	}
	if (method === 'PUT') {
		if (!hasDir(parent)) {
			return answer(server.missingFolder || 409, {}, { 404: 'Not Found', 500: 'Internal Server Error' }[server.missingFolder] || 'Conflict');
		}
		if (refused) {
			return answer(412, {}, 'Precondition Failed');
		}
		const body = typeof options.body === 'string' ? options.body : await options.body.text();
		if (world.failNextWrite || world.failWritesTo.has(path)) {
			world.failNextWrite = false;
			return answer(507, {}, 'Insufficient Storage');
		}
		world.writeFile(path, body);
		return answer(file ? 204 : 201, {});
	}
	if (method !== 'GET' && method !== 'HEAD') {
		return answer(405, {}, 'Method Not Allowed');
	}
	if (file && server.gzip) {
		const { 'content-length': size, etag, ...rest } = headersOf(file);
		return answer(200, { ...rest, 'content-encoding': 'gzip', etag: etag.replace(/"$/, '-gzip"') }, method === 'GET' ? file.content : null);
	}
	return file ? answer(200, headersOf(file), method === 'GET' ? file.content : null) : answer(404, {}, 'Not Found');
}

// What the web server that sent the page answers to fetch(): a website with a copy of its own
// (`world.served` null), a local server run in a folder, as python3 -m http.server (`served`
// names the folder, '' for the top), or one that takes PUT as the loader does (`world.putServer`),
// with the rules of loader/sw.js: the page's own address and files under files/, tiddlers/ and
// drafts/ take PUT with If-Match / If-None-Match, backups/ only creates files and deletes dated
// backups, tiddlers/ and drafts/ take DELETE with If-Match / If-None-Match, and a folder's address
// with Accept: application/json lists it.
async function serveRequest(world, location, address, options = {}) {
	const method = options.method || 'GET';
	const url = new URL(address, location.href);
	const headers = {};
	for (const [name, value] of Object.entries(options.headers || {})) {
		headers[name.toLowerCase()] = String(value);
	}
	const asked = { url: url.href, method };
	if (Object.keys(headers).length) {
		asked.headers = { ...headers };
	}
	if (method === 'PROPFIND') {
		asked.body = options.body;
	}
	world.fetches.push(asked);
	if (world.offline) {
		throw new TypeError('Failed to fetch');
	}
	if (world.silentServer) {
		// Ends only when the page gives up on the request.
		return new Promise((_, reject) => {
			options.signal?.addEventListener('abort', () => reject(options.signal.reason));
		});
	}
	if (world.answerDelayMs) {
		await sleep(world.answerDelayMs);
	}
	const answer = (status, headers, body) => response(world, status, headers, body);
	// The request's path from the page's folder, decoded: a trailing '' for a folder's address.
	const folder = location.pathname.slice(0, location.pathname.lastIndexOf('/') + 1);
	if (url.origin !== location.origin || !url.pathname.startsWith(folder)) {
		return answer(404, {}, 'Not here');
	}
	const parts = url.pathname.slice(folder.length).split('/').map(decodeURIComponent);
	const pageFile = decodeURIComponent(location.pathname.slice(folder.length));
	const isWiki = parts.length === 1 && parts[0] === pageFile;
	if (world.beforeRequest) {
		world.beforeRequest(method, parts.join('/'));
	}
	const instead = world.answerWith && world.answerWith(method, parts.join('/'));
	if (instead) {
		// `redirected`: the address the request was sent on to, whose answer this is.
		return Object.assign(answer(instead.status, instead.headers, instead.body ?? null), instead.redirected ? { redirected: true, url: instead.redirected } : {});
	}
	if (world.served === null) {
		// A website serves its own copy of the wiki, published some time ago.
		if (method === 'GET' || method === 'HEAD') {
			return answer(200, { 'content-type': 'text/html', 'content-length': '2400000', 'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT' }, method === 'GET' ? "<!doctype html>the website's copy" : null);
		}
		return answer(405, { allow: 'GET, HEAD' }, 'Method Not Allowed');
	}
	const server = world.putServer;
	if (server && server.ifMatch && method === 'PUT' && headers['if-match']) {
		if (server.ifMatch === 'refused') {
			return answer(412, {}, 'Precondition Failed');
		}
		delete headers['if-match'];
	}
	const hasTiddlers = Boolean(server && (server.tiddlers ?? server.listing));
	const pathOf = parts => (world.served ? world.served + '/' : '') + parts.join('/');
	const path = pathOf(parts);
	const file = world.files.get(path);
	const typeOf = name => CONTENT_TYPES[name.split('.').pop().toLowerCase()] || 'application/octet-stream';
	const headersOf = file => ({
		'content-type': typeOf(parts[parts.length - 1]),
		'content-length': String(file.content.length),
		'last-modified': new Date(file.mtime).toUTCString(),
		...(server && server.etags ? { etag: world.etagOf(path) } : {})
	});
	const etagMatches = (header, targetPath) => {
		if (!world.files.has(targetPath)) {
			return false;
		}
		if (header.trim() === '*') {
			return true;
		}
		const current = world.etagOf(targetPath);
		return header.split(',').some(tag => tag.trim().replace(/^W\//, '') === current);
	};
	if (!server) {
		// python3 -m http.server: files only.
		if (method !== 'GET' && method !== 'HEAD') {
			return answer(501, {}, `Unsupported method ('${method}')`);
		}
		return file ? answer(200, headersOf(file), method === 'GET' ? file.content : null) : answer(404, {}, 'File not found');
	}
	if (server.webDav) {
		return serveWebDav({ world, server, method, headers, parts, path, file, options: { ...options, address: url.href }, answer, headersOf, etagMatches });
	}
	const isFolder = parts[parts.length - 1] === '';
	const isTiddlerDir = hasTiddlers && (parts[0] === 'tiddlers' || parts[0] === 'drafts');
	const allow = isWiki ? 'GET, HEAD, PUT, OPTIONS'
		: parts.length < 2 || isFolder ? 'GET, HEAD, OPTIONS'
		: parts[0] === 'files' ? 'GET, HEAD, PUT, OPTIONS'
		: parts[0] === 'backups' || isTiddlerDir ? 'GET, HEAD, PUT, DELETE, OPTIONS'
		: 'GET, HEAD, OPTIONS';
	if (method === 'OPTIONS') {
		return answer(200, isWiki ? { allow, dav: '1' } : { allow });
	}
	if (!allow.split(', ').includes(method)) {
		return answer(405, { allow }, method === 'DELETE'
			? (hasTiddlers ? 'Only dated backups under "backups/", and files under "tiddlers/" and "drafts/", can be deleted' : 'Only dated backups under "backups/" can be deleted')
			: (hasTiddlers ? 'Only the wiki, and files under "files/", "backups/", "tiddlers/" and "drafts/", can be written' : 'Only the wiki, and files under "files/" and "backups/", can be written'));
	}
	const folderName = world.served ? world.served.split('/').pop() : 'folder';
	// As loader/sw.js, which asks Chrome for reading, or for writing, before any request.
	if (world.permission !== 'granted') {
		return answer(403, {}, `Chrome asks again for access to the folder "${folderName}". To allow it, open https://example.com/loader/ in another tab and click "Allow access".`);
	}
	if (world.served && !world.dirs.has(world.served)) {
		return answer(404, {}, `The folder "${folderName}" was moved or deleted. Add it again in the loader.`);
	}
	const wantsJSON = (headers.accept || '').split(',').some(type => type.split(';')[0].trim() === 'application/json');
	if (isFolder && wantsJSON) {
		if (!server.listing) {
			// The loader before 0.41.0: a folder's address opens the wiki.
			const wiki = world.files.get(pathOf([pageFile]));
			return wiki ? answer(200, { 'content-type': 'text/html' }, method === 'GET' ? wiki.content : null) : answer(404, {}, 'Not found');
		}
		const dir = pathOf(parts.slice(0, -1)).replace(/\/$/, '');
		if (dir && !world.dirs.has(dir)) {
			return answer(404, {}, `The folder "${folderName}" has no folder "${parts.join('/')}"`);
		}
		const { dirs, files } = world.entriesOf(dir);
		const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
		const entries = [
			...dirs.map(name => ({ kind: 'directory', name })).sort(byName),
			// As loader/sw.js, which leaves out a file Chrome cannot read.
			...files.filter(name => !world.unreadable.has(dir ? dir + '/' + name : name)).map(name => {
				const full = dir ? dir + '/' + name : name;
				const file = world.files.get(full);
				return {
					kind: 'file', name, size: file.content.length, lastModified: file.mtime,
					...(server.etags && hasTiddlers ? { etag: world.etagOf(full) } : {})
				};
			}).sort(byName)
		];
		return answer(200, { 'content-type': 'application/json', 'cache-control': 'no-cache' }, method === 'GET' ? JSON.stringify(entries) : null);
	}
	if (isFolder) {
		return answer(404, {}, `The folder "${folderName}" has no file "${parts.join('/')}"`);
	}
	if (method === 'DELETE') {
		if (isTiddlerDir) {
			if (!file) {
				return answer(404, {}, `The folder "${folderName}" has no file "${parts.join('/')}"`);
			}
			const match = headers['if-match'];
			const noneMatch = headers['if-none-match'];
			if (noneMatch && noneMatch.trim() === '*') {
				return answer(412, {}, 'The file already exists.');
			}
			if (server.etags && ((match && !etagMatches(match, path)) || (noneMatch && etagMatches(noneMatch, path)))) {
				return answer(412, {}, 'The file changed elsewhere.');
			}
			world.files.delete(path);
			return answer(204);
		}
		const dated = parts.length === 3 && parts[0] === 'backups' && parts[2].startsWith(parts[1] + '.') && DATED_BACKUP.test(parts[2].slice(parts[1].length + 1));
		if (!dated) {
			return answer(403, {}, 'Only dated backups, "backups/<name>/<name>.<time>.html", can be deleted');
		}
		return world.files.delete(path) ? answer(204) : answer(404, {}, `The folder "${folderName}" has no file "${parts.join('/')}"`);
	}
	if (method === 'PUT') {
		const noneMatch = headers['if-none-match'];
		const noneStar = Boolean(noneMatch && noneMatch.trim() === '*');
		if (isWiki) {
			const match = headers['if-match'];
			if (server.etags && match && !etagMatches(match, path)) {
				return answer(412, {}, `Another tab or program saved "${pageFile}" since this page read it. Export your changes, then reload the page to see that version. Nothing was replaced.`);
			}
		} else if (file && (parts[0] === 'backups' || noneStar)) {
			return answer(412, {}, `The folder "${folderName}" already has the file "${parts.join('/')}". Nothing was replaced.`);
		} else {
			const match = headers['if-match'];
			const checkNone = noneMatch && !noneStar ? noneMatch : null;
			if (server.etags && ((checkNone && etagMatches(checkNone, path)) || (match && !etagMatches(match, path)))) {
				return answer(412, {}, 'The file changed elsewhere.');
			}
		}
		const body = typeof options.body === 'string' ? options.body : await options.body.text();
		if (world.failNextWrite || world.failWritesTo.has(path)) {
			world.failNextWrite = false;
			return answer(500, {}, 'Disk full');
		}
		for (let depth = 1; depth < parts.length; depth++) {
			world.dirs.add(pathOf(parts.slice(0, depth)));
		}
		world.writeFile(path, body);
		// `putEtags: false`: as Apache and Tiddlyhost, whose answer to a PUT has no ETag.
		return answer(file ? 204 : 201, server.etags && server.putEtags !== false ? { etag: world.etagOf(path) } : {});
	}
	if (!file) {
		return answer(404, {}, `The folder "${folderName}" has no file "${parts.join('/')}"`);
	}
	return answer(200, headersOf(file), method === 'GET' ? file.content : null);
}

// One page load of the wiki in Chrome. Pass the same world and indexedDB to simulate a reload.
// `revision` is the revision mark in the <head> of the HTML the page was loaded from, if any, and
// `backup` whether that HTML has the mark of a backup.
export function createBrowser({ url = 'https://example.com/wiki.html', world = new World(), indexedDB = new IDBFactory(), revision = null, backup = false } = {}) {
	const backupMark = { remove: () => { backup = false; } };
	const pick = async (kind, options) => {
		world.pickerCalls.push({ kind, options });
		if (!world.activation) {
			throw domError('SecurityError', 'Must be handling a user gesture to show a file picker.');
		}
		const answer = world.nextPicks.length ? world.nextPicks.shift() : (kind === 'file' ? 'wiki.html' : 'folder');
		if (answer === 'cancel') {
			throw domError('AbortError', 'The user aborted a request.');
		}
		world.permission = 'granted';
		if (kind === 'file') {
			world.writeFile(answer, ''); // the save picker empties the chosen file
			return new FakeFileHandle(world, answer);
		}
		world.dirs.add(answer);
		return new FakeDirectoryHandle(world, answer);
	};
	const location = new URL(url);
	const tabOrigin = location.origin === 'null' ? Symbol('opaque') : location.origin;
	const channelKey = name => `${String(tabOrigin)}:${name}`;
	const windowChannels = new Set();
	const pageListeners = [];
	const openedAt = world.clock; // when this page load started (performance.timeOrigin)
	world.clock += 1000;
	const window = {
		location: {
			get href() { return location.href; },
			get protocol() { return location.protocol; },
			get origin() { return location.origin; },
			get pathname() { return location.pathname; },
			get hash() { return location.hash; }
		},
		crypto: webcrypto,
		performance: { timeOrigin: openedAt },
		indexedDB,
		isSecureContext: true,
		fetch: (address, options) => serveRequest(world, location, address, options),
		DOMParser: FakeDOMParser,
		Blob: FakeBlob,
		Response,
		get CompressionStream() { return world.compressionAvailable ? CompressionStream : undefined; },
		get DecompressionStream() { return world.compressionAvailable ? DecompressionStream : undefined; },
		get BroadcastChannel() {
			if (!world.broadcastAvailable) {
				return undefined;
			}
			return class FakeBroadcastChannel {
				constructor(name) {
					this.name = String(name);
					this.onmessage = null;
					this.closed = false;
					this.listeners = [];
					let group = world.channels.get(channelKey(this.name));
					if (!group) {
						group = new Set();
						world.channels.set(channelKey(this.name), group);
					}
					group.add(this);
					windowChannels.add(this);
				}
				addEventListener(type, listener) {
					if (type === 'message') {
						this.listeners.push(listener);
					}
				}
				removeEventListener(type, listener) {
					if (type === 'message') {
						this.listeners = this.listeners.filter(fn => fn !== listener);
					}
				}
				postMessage(message) {
					if (this.closed) {
						throw domError('InvalidStateError', 'Channel is closed');
					}
					const cloned = structuredClone(message);
					const peers = [...(world.channels.get(channelKey(this.name)) || [])].filter(peer => peer !== this && !peer.closed);
					setTimeout(() => {
						for (const peer of peers) {
							if (peer.closed) {
								continue;
							}
							const event = { data: structuredClone(cloned) };
							if (typeof peer.onmessage === 'function') {
								peer.onmessage(event);
							}
							for (const fn of [...peer.listeners]) {
								fn(event);
							}
						}
					}, 0);
				}
				close() {
					this.closed = true;
					world.channels.get(channelKey(this.name))?.delete(this);
					windowChannels.delete(this);
				}
			};
		},
		URL: {
			createObjectURL: file => {
				const address = 'blob:' + location.origin + '/' + (++world.blobCount);
				world.blobs.set(address, file);
				return address;
			},
			revokeObjectURL: address => { world.blobs.delete(address); }
		},
		// `longestWait` also caps how long the page waits on a timer. A long one, such as the
		// minute a download's copy is kept, does not keep the test running.
		setTimeout: (callback, ms) => {
			const wait = world.longestWait === null ? ms : Math.min(ms, world.longestWait);
			const timer = setTimeout(callback, wait);
			if (wait > 10000) {
				timer.unref();
			}
			return timer;
		},
		clearTimeout,
		AbortSignal: {
			get timeout() {
				return world.requestDeadlines ? ms => AbortSignal.timeout(world.longestWait === null ? ms : Math.min(ms, world.longestWait)) : undefined;
			}
		},
		navigator: {
			userActivation: { get isActive() { return world.activation; } },
			get locks() {
				return world.locksAvailable ? { request: (...args) => world.requestLock(...args) } : undefined;
			},
			get install() {
				return world.installable ? function (...args) { world.installs.push(args); return Promise.resolve(); } : undefined;
			}
		},
		matchMedia: query => ({ matches: query === '(display-mode: standalone)' && world.standalone }),
		// The page's own events, as the saver listens to them.
		addEventListener: (type, listener) => pageListeners.push({ type, listener }),
		showOpenFilePicker: async () => { throw new Error('not used'); },
		showSaveFilePicker: options => pick('file', options),
		showDirectoryPicker: options => pick('directory', options),
		alert: message => { throw new Error('alert() called: ' + message); },
		confirm: message => {
			world.confirms.push(message);
			return world.confirmAnswer;
		},
		$tw: {
			modal: { display: title => world.modals.push(title) },
			// As a TiddlyWiki widget does: a message goes to the listener for its type, if any.
			rootWidget: {
				listeners: {},
				addEventListener(type, listener) { this.listeners[type] = listener; },
				dispatchEvent(event) {
					world.events.push(event.type);
					return this.listeners[event.type] ? this.listeners[event.type](event) : true;
				}
			},
			utils: { stringifyDate: coreUtils.stringifyDate, htmlEncode: utilsModule.htmlEncode, hashString: utilsModule.hashString, getAnimationDuration: () => 400 }
		},
		// Just enough DOM to tell whether the plugin's dialog is open, and the page's revision mark.
		document: {
			get visibilityState() {
				return world.hidden ? 'hidden' : 'visible';
			},
			addEventListener: (type, listener) => pageListeners.push({ type, listener }),
			// A link that downloads what its address holds when clicked.
			createElement: () => ({
				href: '',
				download: '',
				click() {
					// A file from getFile() is read from disk, as it is then; a Blob holds its content.
					const file = world.blobs.get(this.href);
					world.downloads.push({ name: this.download, content: file instanceof FakeBlob ? file.content : world.files.get(file.path)?.content });
				}
			}),
			querySelector: selector => {
				if (selector === '.tc-nativesaver-dialog') {
					return world.modals.length > world.closedModals ? {} : null;
				}
				if (selector === 'meta[name="tw-nativesaver-revision"]') {
					return revision === null ? null : { content: revision, getAttribute: name => name === 'content' ? revision : null };
				}
				if (selector === 'meta[name="tw-nativesaver-backup"]') {
					return backup ? backupMark : null;
				}
				if (selector === 'link[rel="manifest"]') {
					return world.manifestLink ? {} : null;
				}
				return null;
			}
		}
	};
	// The tab comes back into view, as when the user switches back to it: Chrome tells the
	// document, then gives the window the focus.
	const showPage = () => {
		world.hidden = false;
		for (const type of ['visibilitychange', 'focus']) {
			pageListeners.filter(entry => entry.type === type).forEach(entry => entry.listener({ type }));
		}
	};
	const hidePage = () => {
		world.hidden = true;
		pageListeners.filter(entry => entry.type === 'visibilitychange').forEach(entry => entry.listener({ type: 'visibilitychange' }));
	};
	const pageEvent = type => pageListeners.filter(entry => entry.type === type).forEach(entry => entry.listener({ type }));
	const closePage = () => {
		pageEvent('beforeunload');
		pageEvent('pagehide');
		for (const channel of [...windowChannels]) {
			channel.close();
		}
	};
	return { window, world, indexedDB, showPage, hidePage, pageEvent, closePage };
}

const SHIPPED_SETTINGS = readTid(new URL('../src/settings-data.tid', import.meta.url)).fields;

// A minimal stand-in for $tw.wiki with the plugin's settings. Tiddlers the plugin adds
// (such as its status) are kept in `tiddlers`.
export function createWiki(settings = {}) {
	const fields = {
		'enable-logging?': 'no',
		'enable-saver?': 'yes',
		'check-consistency?': 'yes',
		'allow-indexedDB?': 'no',
		'wiki-file-name': '',
		'show-welcome-modal?': 'no',
		...settings
	};
	const tiddlers = new Map();
	const listeners = [];
	const wrap = tiddlerFields => ({ fields: tiddlerFields, getFieldString: name => String(tiddlerFields[name] ?? '') });
	return {
		settings: fields,
		tiddlers,
		siteTitle: 'My Wiki',
		addEventListener(type, listener) {
			if (type === 'change') {
				listeners.push(listener);
			}
		},
		// Changes one of the plugin's settings, as its settings page does, and sends the change
		// event TiddlyWiki sends.
		changeSetting(field, value) {
			fields[field] = value;
			for (const listener of listeners) {
				listener({ [SETTINGS]: { modified: true } });
			}
		},
		// The plugin's own tiddlers, as it ships them: here, its settings.
		getSubTiddler(plugin, title) {
			return plugin === PLUGIN && title === SETTINGS ? wrap(SHIPPED_SETTINGS) : null;
		},
		getTiddler(title) {
			if (title === SETTINGS) {
				return wrap(fields);
			}
			if (title === '$:/SiteTitle') {
				return wrap({ title, text: this.siteTitle });
			}
			return tiddlers.has(title) ? wrap(tiddlers.get(title)) : undefined;
		},
		addTiddler(tiddlerFields) {
			const plain = tiddlerFields && tiddlerFields.fields ? tiddlerFields.fields : tiddlerFields;
			if (plain.title === SETTINGS) {
				Object.assign(fields, plain);
				for (const listener of listeners) {
					listener({ [SETTINGS]: { modified: true } });
				}
				return;
			}
			tiddlers.set(plain.title, { ...plain });
		},
		deleteTiddler(title) {
			tiddlers.delete(title);
		},
		each(callback) {
			for (const [title, fields] of tiddlers) {
				callback(wrap(fields), title);
			}
		}
	};
}

const quietConsole = { log() {}, error() {}, warn() {}, debug() {} };

// The compiled modules, read once: every test starts a saver, and reads them again otherwise.
const compiled = new Map();
function compiledCode(name) {
	if (!compiled.has(name)) {
		compiled.set(name, readFileSync(new URL('../build/' + name, import.meta.url), 'utf8'));
	}
	return compiled.get(name);
}

// Evaluate a compiled plugin module (build/, from `tsc`) the way TiddlyWiki does, with `window`
// as a free variable. The modules it requires ("./name") are loaded the same way, once each.
export function loadModule(file, window, requireMap = {}) {
	return moduleLoader(window, requireMap)(file);
}

// Gives the function that loads compiled modules for one page: each module once, so that two
// calls give the same exports, as two plugins requiring a module in TiddlyWiki get.
export function moduleLoader(window, requireMap = {}) {
	const loaded = new Map();
	const load = name => {
		if (!loaded.has(name)) {
			const code = compiledCode(name);
			const module = { exports: {} };
			loaded.set(name, module);
			const require = id => {
				if (id in requireMap) {
					return requireMap[id];
				}
				if (/^\.\/[\w-]+$/.test(id)) {
					const dir = name.includes('/') ? name.slice(0, name.lastIndexOf('/') + 1) : '';
					return load(dir + id.slice(2) + '.js');
				}
				throw new Error('Unexpected require: ' + id);
			};
			new Function('module', 'exports', 'require', 'window', 'console', 'alert', 'AbortSignal', '$tw', code)(
				module, module.exports, require, window, window.console ?? quietConsole, window.alert, window.AbortSignal ?? AbortSignal, window.$tw);
		}
		return loaded.get(name).exports;
	};
	return load;
}

// Load saver.js and create the saver the way TiddlyWiki's saver handler does. `load` gives the
// plugin's other modules, as another plugin gets them with require().
export function startSaver(browser, wiki) {
	const load = moduleLoader(browser.window);
	const saverModule = load('saver.js');
	if (!saverModule.canSave({ wiki })) {
		return { saverModule, saver: null, load };
	}
	return { saverModule, saver: saverModule.create(wiki), load };
}

// Call saver.save() like TiddlyWiki does, and wait until the save is over. Resolves with:
//   handled:  what save() returned (false makes TiddlyWiki try the next saver)
//   reported: whether the callback was called. TiddlyWiki then marks the wiki as saved, or
//             shows the error in an alert. Not calling it leaves the wiki unsaved, silently.
//   error:    what the callback reported (null on success)
export function save(saver, text, method = 'save') {
	return new Promise(resolve => {
		let handled;
		let reported = false;
		let error = null;
		const finish = () => setTimeout(() => resolve({ handled, reported, error: error && String(error) }), 0);
		handled = saver.save(text, method, err => {
			reported = true;
			error = err || null;
			if (handled !== undefined && !saver.idle) {
				finish();
			}
		});
		if (!handled) {
			finish();
		} else if (saver.idle) {
			saver.idle().then(finish);
		} else if (reported) {
			finish();
		}
	});
}

export function withTimeout(promise, ms, what) {
	let timer;
	const timeout = new Promise((_, reject) => {
		timer = setTimeout(() => reject(new Error(what + ' did not finish within ' + ms + ' ms')), ms);
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function sha256Hex(text) {
	const digest = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return Buffer.from(digest).toString('hex');
}

// A small single-file wiki page, as TiddlyWiki renders it: the charset first in <head>, then
// the plugin's revision mark when `revision` is given.
export function wikiPage(body, revision = null) {
	const mark = revision === null ? '' : '<meta name="tw-nativesaver-revision" content="' + revision + '">\n';
	return '<!doctype html>\n<html lang="en">\n<head>\n<meta http-equiv="Content-Type" content="text/html;charset=utf-8" />\n' + mark + '<title>My Wiki</title>\n</head>\n<body>' + body + '</body>\n</html>\n';
}

// `page`, a wikiPage(), as the plugin keeps it as a backup: marked as one, and as another version.
export const asBackup = page => page.replace(/(<meta name="tw-nativesaver-revision" content="[^"]*)">/, '$1 backup"><meta name="tw-nativesaver-backup" content="yes">');

// The status tiddler of `wiki`, as the saver last wrote it.
export const status = wiki => wiki.tiddlers.get(STATUS) || {};

// Picks wiki.html with a click and saves `text` once, returning the parts for further steps.
export async function savedOnce(text = 'v1', { url, settings, world = new World(), indexedDB, revision = null } = {}) {
	const browser = createBrowser({ url, world, indexedDB, revision });
	const wiki = createWiki(settings);
	const { saver, load } = startSaver(browser, wiki);
	const first = await save(saver, text);
	assert.equal(first.error, null, 'first save should succeed');
	await saver.ready; // the startup check (status, welcome dialog) has finished too
	return { browser, wiki, saver, load, world: browser.world };
}

// Simulates closing the tab and opening the wiki again: same disk, same IndexedDB. `revision`
// is the mark in the page that was opened: the file's own when it was opened from that file.
export function reopen(previous, { url, settings, revision = null } = {}) {
	previous.browser.closePage?.();
	const browser = createBrowser({ url, world: previous.world, indexedDB: previous.browser.indexedDB, revision });
	const wiki = createWiki(settings ?? previous.wiki.settings);
	const { saver, load } = startSaver(browser, wiki);
	return { browser, wiki, saver, load, world: previous.world };
}
