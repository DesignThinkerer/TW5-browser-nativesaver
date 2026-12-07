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
import { webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { readTid } from '../scripts/plugin-files.mjs';
import tiddlywiki from 'tiddlywiki';

// TiddlyWiki's own helpers, as the plugin calls them. Nothing is booted.
const coreUtils = tiddlywiki.TiddlyWiki().utils;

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
		this.confirmAnswer = true; // what the user answers to confirm() dialogs
		this.confirms = [];
		this.modals = []; // tiddlers shown with $tw.modal.display()
		this.closedModals = 0; // how many of them the user has closed
		this.events = []; // messages sent to $tw.rootWidget, e.g. tm-save-wiki
		this.blobs = new Map(); // addresses made with URL.createObjectURL() -> the file, until revoked
		this.downloads = []; // files the page downloaded: { name, content }
		this.failNextRead = false;
		this.blobCount = 0;
		// The web server that sent the page: the folder it serves files from ('' for the top), as
		// a local web server run in the wiki's folder does, or null for a website with a copy of
		// its own.
		this.served = null;
		this.fetches = []; // requests the page made to its server
		this.offline = false;
		this.silentServer = false; // the server never answers
		this.longestWait = null; // a cap in ms on how long the page waits for it, so that tests need not
		this.requestDeadlines = true; // AbortSignal.timeout(), which Chrome has from version 103
		this.failNextWrite = false;
		this.failWritesTo = new Set(); // paths whose writes fail, e.g. the wiki file and not its backups
		this.openWritables = 0; // created and neither closed nor aborted: Chrome keeps a swap file for each
		this.writeDelayMs = 0;
		// Web Locks, shared by the tabs of a site: for each name, the tabs holding or waiting for it.
		this.locksAvailable = true; // navigator.locks, which Chrome has from version 69
		this.locksRefused = false; // Chrome refuses every request, as on a page without an origin
		this.lockQueues = new Map();
		this.lockRequests = [];
		// The site's service worker: null for none, or what it answers to the plugin's handoff, as
		// the loader does: { wiki: true, name, file, folder } with the folder's path, or
		// { wiki: false }, after `delayMs` if given. 'silent' never answers, as any other site's.
		this.serviceWorker = null;
		this.serviceWorkerChecks = 0; // calls to navigator.serviceWorker.getRegistration()
		this.loaderMessages = []; // what the page sent to the service worker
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
		if (!file) {
			throw domError('NotFoundError');
		}
		if (world.failNextRead) {
			world.failNextRead = false;
			throw domError('NotReadableError', 'The file could not be read.');
		}
		return {
			path: this.path,
			name: this.name,
			size: file.content.length,
			lastModified: file.mtime,
			text: async () => {
				world.textReads++;
				return file.content;
			},
			arrayBuffer: async () => new TextEncoder().encode(file.content).buffer,
			slice: (start = 0, end = file.content.length) => ({
				text: async () => {
					world.headReads++;
					return file.content.slice(start, end);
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
	// without { recursive: true }).
	async removeEntry(name) {
		this.requestAccess();
		this.mustExist();
		const path = this.path + '/' + name;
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

// A Blob made from strings or bytes, which keeps its content whatever happens to the file.
class FakeBlob {
	constructor(parts) {
		this.content = parts.map(part => typeof part === 'string' ? part : new TextDecoder().decode(part)).join('');
		this.size = this.content.length;
	}
}

// A MessageChannel whose ports pass anything, file handles included, as Chrome's do.
class FakeMessageChannel {
	constructor() {
		const port = () => ({
			onmessage: null,
			closed: false,
			postMessage(data) {
				setTimeout(() => this.other.onmessage && !this.other.closed && this.other.onmessage({ data }), 0);
			},
			close() { this.closed = true; }
		});
		this.port1 = port();
		this.port2 = port();
		this.port1.other = this.port2;
		this.port2.other = this.port1;
	}
}

// navigator.serviceWorker, for the service worker described by `world.serviceWorker`.
function serviceWorkerContainer(world) {
	const worker = world.serviceWorker;
	const active = {
		postMessage(message, [port]) {
			world.loaderMessages.push(message);
			if (worker === 'silent') {
				return;
			}
			const reply = worker.wiki
				? { type: 'nativesaver-loader', protocol: 1, wiki: true, name: worker.name, file: worker.file, folder: new FakeDirectoryHandle(world, worker.folder) }
				: { type: 'nativesaver-loader', protocol: 1, wiki: false };
			setTimeout(() => port.postMessage(reply), worker.delayMs || 0);
		}
	};
	return {
		getRegistration: async () => {
			world.serviceWorkerChecks++;
			return worker ? { active } : undefined;
		},
		// Never settles without a service worker, as in Chrome.
		ready: worker ? Promise.resolve({ active }) : new Promise(() => {})
	};
}

// One page load of the wiki in Chrome. Pass the same world and indexedDB to simulate a reload.
// `revision` is the revision mark in the <head> of the HTML the page was loaded from, if any.
export function createBrowser({ url = 'https://example.com/wiki.html', world = new World(), indexedDB = new IDBFactory(), revision = null } = {}) {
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
		// Answers with the headers only, as a web server does for HEAD.
		fetch: async (address, options = {}) => {
			world.fetches.push({ url: String(address), method: options.method || 'GET' });
			if (world.offline) {
				throw new TypeError('Failed to fetch');
			}
			if (world.silentServer) {
				// Ends only when the page gives up on the request.
				return new Promise((_, reject) => {
					options.signal?.addEventListener('abort', () => reject(options.signal.reason));
				});
			}
			const name = decodeURIComponent(new URL(address).pathname.split('/').pop());
			const file = world.served === null ? null : world.files.get(world.served ? world.served + '/' + name : name);
			// A website serves its own copy of the wiki, published some time ago.
			const headers = world.served === null
				? { 'content-length': '2400000', 'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT' }
				: file ? { 'content-length': String(file.content.length), 'last-modified': new Date(file.mtime).toUTCString() } : {};
			const found = world.served === null || !!file;
			return { ok: found, status: found ? 200 : 404, headers: { get: header => headers[header.toLowerCase()] ?? null } };
		},
		Blob: FakeBlob,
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
		MessageChannel: FakeMessageChannel,
		navigator: {
			userActivation: { get isActive() { return world.activation; } },
			// Over http(s) only, as in Chrome.
			get serviceWorker() {
				return /^https?:$/.test(location.protocol) ? serviceWorkerContainer(world) : undefined;
			},
			get locks() {
				return world.locksAvailable ? { request: (...args) => world.requestLock(...args) } : undefined;
			}
		},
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
			utils: { stringifyDate: coreUtils.stringifyDate, getAnimationDuration: () => 400 }
		},
		// Just enough DOM to tell whether the plugin's dialog is open, and the page's revision mark.
		document: {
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
				return null;
			}
		}
	};
	return { window, world, indexedDB };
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
			tiddlers.set(tiddlerFields.title, { ...tiddlerFields });
		},
		deleteTiddler(title) {
			tiddlers.delete(title);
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
					return load(id.slice(2) + '.js');
				}
				throw new Error('Unexpected require: ' + id);
			};
			new Function('module', 'exports', 'require', 'window', 'console', 'alert', 'AbortSignal', '$tw', code)(
				module, module.exports, require, window, quietConsole, window.alert, window.AbortSignal ?? AbortSignal, window.$tw);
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

// The status tiddler of `wiki`, as the saver last wrote it.
export const status = wiki => wiki.tiddlers.get(STATUS) || {};

// Picks wiki.html with a click and saves `text` once, returning the parts for further steps.
export async function savedOnce(text = 'v1', { url, settings, world = new World(), indexedDB } = {}) {
	const browser = createBrowser({ url, world, indexedDB });
	const wiki = createWiki(settings);
	const { saver } = startSaver(browser, wiki);
	const first = await save(saver, text);
	assert.equal(first.error, null, 'first save should succeed');
	await saver.ready; // the startup check (status, welcome dialog) has finished too
	return { browser, wiki, saver, world: browser.world };
}

// Simulates closing the tab and opening the wiki again: same disk, same IndexedDB. `revision`
// is the mark in the page that was opened: the file's own when it was opened from that file.
export function reopen(previous, { url, settings, revision = null } = {}) {
	const browser = createBrowser({ url, world: previous.world, indexedDB: previous.browser.indexedDB, revision });
	const wiki = createWiki(settings ?? previous.wiki.settings);
	return { browser, wiki, saver: startSaver(browser, wiki).saver, world: previous.world };
}
