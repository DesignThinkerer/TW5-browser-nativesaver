// Opening script (<head> suppressBoot + th-boot-tiddlers-loaded) and external snapshot
// reconciliation (e.g. Firefox or Timimi saving the HTML file without updating tiddlers/):
// tested across current TiddlyWiki and 5.2.2 over PUT servers, local HTTP servers with remembered
// folder handles, and file:// before and after user unlock (#286 Step 3).
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDBFactory } from 'fake-indexeddb';
import { asBackup, createBrowser, createWiki, FakeDirectoryHandle, moduleLoader, PLUGIN, SETTINGS, sha256Hex, startSaver, wikiPage, World } from './harness.mjs';

const require = createRequire(import.meta.url);

const CORES = [
	{ label: 'current TiddlyWiki', pkg: 'tiddlywiki' },
	{ label: 'tiddlywiki-oldest', pkg: 'tiddlywiki-oldest' }
];

const ENABLED_CONFIG = '$:/config/nativesaver-tiddlers/enabled';
const MANIFEST_TID_PATH = new URL('../tiddler-files/manifest.tid', import.meta.url);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (done, what, limit = 400) => {
	for (let i = 0; i < limit && !done(); i++) {
		await sleep(5);
	}
	assert.ok(done(), what);
};

async function bootCore(pkg) {
	const folder = mkdtempSync(join(tmpdir(), 'nativesaver-open-'));
	writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: [] }));
	const $tw = require(pkg).TiddlyWiki();
	$tw.boot.argv = [folder];
	await new Promise(resolve => $tw.boot.boot(resolve));
	return { $tw, folder };
}

function readManifestTid() {
	const raw = readFileSync(MANIFEST_TID_PATH, 'utf8').replace(/\r\n/g, '\n');
	const split = raw.indexOf('\n\n');
	const fields = {};
	for (const line of raw.slice(0, split).split('\n')) {
		const colon = line.indexOf(':');
		if (colon > 0) {
			fields[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
		}
	}
	fields.text = raw.slice(split + 2);
	return fields;
}

function extractHeadScript(html, id) {
	const re = new RegExp(`<script\\b[^>]*\\bid=["']${id}["'][^>]*>([\\s\\S]*?)<\\/script>`, 'i');
	const m = re.exec(html);
	return m ? m[1] : null;
}

function extractStoreTiddlers(html) {
	const re = /<script\b[^>]*\bclass=["']tiddlywiki-tiddler-store["'][^>]*>([\s\S]*?)<\/script>/gi;
	const map = new Map();
	let m;
	while ((m = re.exec(html)) !== null) {
		for (const item of JSON.parse(m[1])) {
			if (item && item.title) {
				map.set(item.title, item);
			}
		}
	}
	return [...map.values()];
}

// At th-boot-tiddlers-loaded a real browser only has boot.js's $tw.Wiki and $tw.Tiddler: core
// wiki.js / tiddler.js methods (getTiddlerText, getFieldStrings, ...) are not defined yet. The
// Node wiki is fully booted, so hide those methods from direct calls made by the hook.
const BOOT_WIKI_API = new Set(['addIndexer', 'getIndexer', 'addTiddler', 'deleteTiddler', 'getTiddler', 'allTitles', 'each',
	'allShadowTitles', 'eachShadow', 'eachTiddlerPlusShadows', 'eachShadowPlusTiddlers', 'tiddlerExists', 'isShadowTiddler',
	'getShadowSource', 'getPluginTypes', 'readPluginInfo', 'getPluginInfo', 'registerPluginTiddlers', 'unregisterPluginTiddlers',
	'unpackPluginTiddlers', 'clearCache', 'clearGlobalCache', 'enqueueTiddlerEvent', 'addTiddlers', 'defineTiddlerModules',
	'defineShadowModules', 'processSafeMode', 'deserializeTiddlers']);
const BOOT_TIDDLER_API = new Set(['constructor', 'hasField', 'isEqual']);

function restrictToBootApi(fakeTw) {
	let depth = 0;
	const callbacksAtTopLevel = fn => function (...args) {
		const saved = depth;
		depth = 0;
		try {
			return fn.apply(this, args);
		} finally {
			depth = saved;
		}
	};
	const realWiki = fakeTw.wiki;
	fakeTw.wiki = new Proxy(realWiki, {
		get(target, prop) {
			const value = target[prop];
			if (typeof prop !== 'string' || typeof value !== 'function') {
				return value;
			}
			if (!BOOT_WIKI_API.has(prop)) {
				return undefined;
			}
			return (...args) => {
				depth++;
				try {
					return value.apply(target, args.map(a => (typeof a === 'function' ? callbacksAtTopLevel(a) : a)));
				} finally {
					depth--;
				}
			};
		}
	});
	const proto = fakeTw.Tiddler.prototype;
	const saved = [];
	for (const name of Object.getOwnPropertyNames(proto)) {
		const original = proto[name];
		if (BOOT_TIDDLER_API.has(name) || typeof original !== 'function') {
			continue;
		}
		saved.push([name, original]);
		proto[name] = function (...args) {
			if (depth === 0) {
				throw new TypeError(`tiddler.${name} is not a function at th-boot-tiddlers-loaded`);
			}
			return original.apply(this, args);
		};
	}
	return () => {
		fakeTw.wiki = realWiki;
		for (const [name, original] of saved) {
			proto[name] = original;
		}
	};
}

async function seedRememberedHandle(indexedDB, url, handle) {
	const key = 'CURRENT_FILE_HANDLE' + (await sha256Hex(url.split('#')[0]));
	const db = await new Promise((resolve, reject) => {
		const req = indexedDB.open('FileHandles-QqiTNHy4qkN9TtIYbd5i', 1);
		req.onupgradeneeded = () => {
			if (!req.result.objectStoreNames.contains('FileHandles')) {
				req.result.createObjectStore('FileHandles');
			}
		};
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
	try {
		const tx = db.transaction(['FileHandles'], 'readwrite');
		tx.objectStore('FileHandles').put(handle, key);
		await new Promise((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onerror = tx.onabort = () => reject(tx.error);
		});
	} finally {
		db.close();
	}
}

for (const core of CORES) describe('tiddler-files opening script and external snapshots, on ' + core.label, () => {
	let $tw, bootFolder;

	before(async () => {
		const booted = await bootCore(core.pkg);
		$tw = booted.$tw;
		bootFolder = booted.folder;
	});

	after(() => {
		if (bootFolder) {
			rmSync(bootFolder, { recursive: true, force: true });
		}
	});

	// Opens a wiki page, running the <head> opening script + th-boot-tiddlers-loaded hook first when
	// `html` carries <script id="nativesaver-tiddlers-open">, then unpacking core and starting the
	// saver + syncer + TiddlerFilesAdaptor.
	async function openFromHtml({
		world,
		url,
		html = null,
		tiddlers = [],
		indexedDB = new IDBFactory(),
		settings = { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes', 'sync-tabs?': 'yes' },
		hasPickers = true,
		autoPick = false,
		packedPluginTiddlers = null
	}) {
		const revMatch = html && /<meta name="tw-nativesaver-revision" content="([^"]*)">/.exec(html);
		const revision = revMatch ? revMatch[1] : 'r1';
		const browser = createBrowser({ world, url, revision, indexedDB, backup: /<meta name="tw-nativesaver-backup"/.test(html || '') });
		const win = browser.window;
		if (!hasPickers) {
			delete win.showSaveFilePicker;
			delete win.showDirectoryPicker;
		}

		const manifestJson = html ? extractHeadScript(html, 'nativesaver-tiddlers-manifest') : null;
		const openJs = html ? extractHeadScript(html, 'nativesaver-tiddlers-open') : null;

		const origQuery = win.document.querySelector.bind(win.document);
		win.document.getElementById = id => {
			if (id === 'nativesaver-tiddlers-manifest') {
				return manifestJson !== null ? { textContent: manifestJson } : null;
			}
			return null;
		};
		win.document.querySelector = sel => {
			if (sel === '#nativesaver-tiddlers-manifest' || sel === 'script#nativesaver-tiddlers-manifest') {
				return manifestJson !== null ? { textContent: manifestJson } : null;
			}
			if (sel === '#nativesaver-tiddlers-open') {
				return openJs !== null ? {} : null;
			}
			return origQuery(sel);
		};
		win.document.readyState = 'loading';
		const domListeners = [];
		const origDocAdd = win.document.addEventListener.bind(win.document);
		win.document.addEventListener = (type, fn, opts) => {
			if (type === 'DOMContentLoaded') {
				domListeners.push(fn);
				return;
			}
			origDocAdd(type, fn, opts);
		};

		// 1. Run <head> opening script if present (before $tw.Wiki or modules exist!).
		let suppressObservedInHead = false;
		if (openJs) {
			assert.equal(/<\/script|<!--/i.test(openJs), false, 'open script contains no HTML script-closing sequence');
			assert.equal(/__async|exports\.|require\(/.test(openJs), false, 'open script is self-contained with no TS helper or CommonJS identifiers');
			new Function('window', openJs)(win);
			suppressObservedInHead = Boolean(win.$tw && win.$tw.boot && win.$tw.boot.suppressBoot);
		}

		// 2. Prepare $tw.Wiki with snapshot tiddlers (as boot.js loadTiddlersBrowser does before th-boot-tiddlers-loaded).
		const wiki = new $tw.Wiki();
		const fromHtml = html ? extractStoreTiddlers(html) : [];
		if (fromHtml.length > 0) {
			for (const fields of fromHtml) {
				wiki.addTiddler(fields);
			}
		} else {
			wiki.addTiddler({ title: SETTINGS, ...createWiki(settings).settings });
			// The plugin is off until its setting is selected: the user of a new wiki selected it.
			wiki.addTiddler({ title: ENABLED_CONFIG, text: 'yes' });
			for (const item of tiddlers) {
				wiki.addTiddler(item);
			}
		}
		if (packedPluginTiddlers) {
			wiki.addTiddler({
				title: PLUGIN,
				'plugin-type': 'plugin',
				type: 'application/json',
				text: JSON.stringify({ tiddlers: packedPluginTiddlers })
			});
		}
		for (const coreTitle of ['$:/core', '$:/boot/boot.css', '$:/boot/boot.js', '$:/boot/bootprefix.js', '$:/library/sjcl.js']) {
			const coreTiddler = $tw.wiki.getTiddler(coreTitle);
			if (coreTiddler && !wiki.tiddlerExists(coreTitle)) {
				wiki.addTiddler(coreTiddler);
			}
		}
		wiki.addTiddler(readManifestTid());
		if (!wiki.tiddlerExists( PLUGIN + '/revision-mark')) {
			wiki.addTiddler({
				title: PLUGIN + '/revision-mark',
				tags: '$:/tags/RawMarkupWikified/TopHead',
				'list-before': '',
				text: '\\rules only macrocallinline\n<meta name="tw-nativesaver-revision" content="<<now \'[UTC]YYYY0MM0DD0hh0mm0ss0XXX\'>>">'
			});
		}

		const hooks = new Map();
		let bootCalledCount = 0;
		let bootDoneResolve;
		const bootDone = new Promise(resolve => { bootDoneResolve = resolve; });

		const rootHandlers = new Map();
		const unloadTasks = [];
		const fakeTw = {
			...win.$tw,
			...(win.$tw || {}),
			browser: true,
			Tiddler: $tw.Tiddler,
			Wiki: $tw.Wiki,
			wiki,
			hooks: {
				addHook(name, fn) {
					if (!hooks.has(name)) hooks.set(name, []);
					hooks.get(name).push(fn);
				},
				invokeHook(name, ...args) {
					for (const fn of hooks.get(name) || []) {
						fn(...args);
					}
				}
			},
			boot: {
				...((win.$tw && win.$tw.boot) || {}),
				boot() {
					bootCalledCount++;
					const restoreBootOnly = restrictToBootApi(fakeTw);
					try {
						fakeTw.hooks.invokeHook('th-boot-tiddlers-loaded');
					} finally {
						restoreBootOnly();
					}
					bootDoneResolve();
				}
			},
			language: { getString: key => key === 'UnsavedChangesWarning' ? 'You have unsaved changes' : key },
			addUnloadTask(fn) { unloadTasks.push(fn); },
			config: { ...($tw.config || {}), disableAutoSave: false },
			crypto: {
				hasPassword: () => wiki.getTiddlerText('$:/isEncrypted') === 'yes',
				setPassword(pass) {
					$tw.crypto.setPassword(pass || null);
					wiki.addTiddler({ title: '$:/isEncrypted', text: pass ? 'yes' : 'no' });
				},
				clearPassword() {
					$tw.crypto.setPassword(null);
					wiki.addTiddler({ title: '$:/isEncrypted', text: 'no' });
				}
			},
			macros: Object.create(null),
			rootWidget: {
				addEventListener(type, fn) {
					if (!rootHandlers.has(type)) rootHandlers.set(type, []);
					rootHandlers.get(type).push(fn);
				},
				dispatchEvent(event) {
					for (const fn of rootHandlers.get(event.type) || []) {
						fn(event);
					}
				}
			}
		};
		fakeTw.utils = { ...$tw.utils, ...win.$tw.utils };
		win.$tw = fakeTw;

		// Simulate boot.js reaching the end of <body>: if suppressBoot is not set, autoboot runs; else DOMContentLoaded fires and prebootOpen calls $tw.boot.boot().
		win.document.readyState = 'interactive';
		for (const fn of domListeners.splice(0)) {
			fn();
		}
		if (!fakeTw.boot.suppressBoot && bootCalledCount === 0) {
			fakeTw.boot.boot();
		}
		await bootDone;

		// Snapshot of content and draft tiddlers right after th-boot-tiddlers-loaded (before plugins/adaptor run!).
		const afterBootHook = {
			titles: wiki.allTitles(),
			texts: Object.fromEntries(wiki.allTitles().filter(t => !t.startsWith('$:/')).map(t => [t, wiki.getTiddlerText(t)]))
		};

		// 3. Unpack core plugins (as execStartup does right after th-boot-tiddlers-loaded).
		wiki.readPluginInfo();
		wiki.registerPluginTiddlers('plugin', ['$:/core']);
		wiki.unpackPluginTiddlers();
		wiki.clearTiddlerEventQueue();

		let saverRef = null;
		let macroMod = null;
		const renderFullHtml = () => {
			if (macroMod) {
				$tw.macros['nativesaver-tiddlers-manifest'] = macroMod;
				fakeTw.macros['nativesaver-tiddlers-manifest'] = macroMod;
			}
			return wiki.renderTiddler('text/plain', '$:/core/save/all');
		};

		fakeTw.saverHandler = {
			numChanges: 0,
			isDirty() { return this.numChanges > 0; },
			updateDirtyStatus() {},
			saveWiki(opts = {}) {
				const method = opts.method || 'save';
				if (method === 'autosave' && wiki.getTiddlerText('$:/config/AutoSave', 'yes') !== 'yes') {
					return false;
				}
				if (!saverRef) {
					return false;
				}
				const rendered = renderFullHtml();
				return saverRef.save(rendered, method, err => {
					if (!err) this.numChanges = 0;
					if (opts.callback) opts.callback(err || null);
				});
			}
		};
		fakeTw.rootWidget.addEventListener('tm-save-wiki', () => {
			fakeTw.saverHandler.saveWiki({ method: 'save', downloadType: 'text/plain' });
		});

		const { saver, load } = startSaver(browser, wiki);
		saverRef = saver;
		const folderMod = load('folder.js');
		const pluginLoad = moduleLoader(win, { [PLUGIN + '/folder.js']: folderMod, [PLUGIN + '/merge.js']: load('merge.js') });
		const formatMod = pluginLoad('tiddler-files/format.js');
		const storeMod = pluginLoad('tiddler-files/store.js');
		const conflictsMod = pluginLoad('tiddler-files/conflicts.js');
		const adaptorMod = pluginLoad('tiddler-files/adaptor.js');
		macroMod = pluginLoad('tiddler-files/manifest-macro.js');
		$tw.macros['nativesaver-tiddlers-manifest'] = macroMod;
		fakeTw.macros['nativesaver-tiddlers-manifest'] = macroMod;

		const Adaptor = adaptorMod.adaptorClass;
		const adaptor = Adaptor ? new Adaptor({ wiki }) : null;
		const syncer = adaptor ? new $tw.Syncer({
			wiki,
			syncadaptor: adaptor,
			throttleInterval: 10,
			errorRetryInterval: 50,
			pollTimerInterval: 600000,
			logging: false
		}) : null;
		fakeTw.syncer = syncer;

		if (saver) {
			await saver.ready;
		}
		if (autoPick && saver) {
			world.activation = true;
			await folderMod.askForWikiFolder();
		}

		const flushAndWait = async () => {
			wiki.dispatchEvent('change', wiki.changedTiddlers);
			wiki.clearTiddlerEventQueue();
			for (let round = 0; round < 20; round++) {
				if (syncer) syncer.processTaskQueue();
				await sleep(15);
				wiki.dispatchEvent('change', wiki.changedTiddlers);
				wiki.clearTiddlerEventQueue();
				if (saver && saver.idle) await saver.idle();
				const pendingTasks = syncer ? Object.keys(syncer.taskQueue || {}).length + Object.keys(syncer.taskInProgress || {}).length : 0;
				if ((!adaptor || !adaptor.isActive() || adaptor.isReady()) && pendingTasks === 0) {
					break;
				}
			}
			await sleep(20);
			if (saver && saver.idle) await saver.idle();
		};

		const alerts = () => wiki.filterTiddlers('[tag[$:/tags/Alert]]').map(t => wiki.getTiddler(t)?.fields?.message || '');

		return {
			browser, win, world, wiki, tw: fakeTw, saver, adaptor, syncer,
			folderMod, formatMod, storeMod, conflictsMod,
			suppressObservedInHead, afterBootHook, renderFullHtml, flushAndWait, alerts,
			close() {
				if (syncer && syncer.pollTimerId) clearInterval(syncer.pollTimerId);
				if (adaptor) adaptor.destroy();
				browser.closePage();
			}
		};
	}

	test('pre-boot <head> script suppresses boot on a PUT server, reads only changed files, applies updates and deletions before boot, and skips duplicate adaptor listing', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.served = 'folder';
		world.putServer = { tiddlers: true, etags: true, listing: true };
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));

		// Session 1: write initial tiddlers and draft, then render snapshot HTML.
		const s1 = await openFromHtml({
			world,
			url: 'https://me.github.io/loader/w/folder/wiki.html',
			tiddlers: []
		});
		let savedHtml;
		try {
			await s1.flushAndWait();
			s1.wiki.addTiddler({ title: 'Unchanged', text: 'stay put' });
			s1.wiki.addTiddler({ title: 'EditedOnDisk', text: 'v1' });
			s1.wiki.addTiddler({ title: 'DeletedOnDisk', text: 'goodbye' });
			s1.wiki.addTiddler({ title: "Draft of 'OldDraft'", text: 'old draft', 'draft.of': 'OldDraft', 'draft.title': 'OldDraft' });
			await s1.flushAndWait();
			savedHtml = s1.renderFullHtml();
			world.writeFile('folder/wiki.html', savedHtml);
		} finally {
			s1.close();
		}

		// Verify <head> contains revision mark first, then manifest (with snapshot fingerprint), then open script.
		const revIdx = savedHtml.indexOf('name="tw-nativesaver-revision"');
		const manIdx = savedHtml.indexOf('id="nativesaver-tiddlers-manifest"');
		const openIdx = savedHtml.indexOf('id="nativesaver-tiddlers-open"');
		const headEnd = savedHtml.indexOf('</head>');
		assert.ok(revIdx > 0 && manIdx > revIdx && openIdx > manIdx && openIdx < headEnd);

		// Mutate disk while closed: modify EditedOnDisk, add AddedOnDisk & AddedJson, delete DeletedOnDisk, swap drafts.
		world.writeFile('folder/tiddlers/EditedOnDisk.tid', 'title: EditedOnDisk\n\nfrom git v2');
		world.writeFile('folder/tiddlers/AddedOnDisk.tid', 'title: AddedOnDisk\n\nbrand new from git');
		world.writeFile('folder/tiddlers/AddedJson.json', JSON.stringify([{ title: 'AddedJson', 'odd#field': 'val', text: 'json body' }]));
		world.files.delete('folder/tiddlers/DeletedOnDisk.tid');
		world.files.delete("folder/drafts/Draft of 'OldDraft'.tid");
		world.dirs.add('folder/drafts');
		world.writeFile("folder/drafts/Draft of 'NewDraft'.tid", "draft.of: NewDraft\ndraft.title: NewDraft\ntitle: Draft of 'NewDraft'\n\nnew draft text");

		world.fetches.length = 0;
		const s2 = await openFromHtml({
			world,
			url: 'https://me.github.io/loader/w/folder/wiki.html',
			html: savedHtml
		});
		try {
			assert.equal(s2.suppressObservedInHead, true, '<head> script set $tw.boot.suppressBoot');
			// Applied inside th-boot-tiddlers-loaded BEFORE plugins unpacked or adaptor constructed!
			assert.equal(s2.afterBootHook.texts.Unchanged, 'stay put');
			assert.equal(s2.afterBootHook.texts.EditedOnDisk, 'from git v2');
			assert.equal(s2.afterBootHook.texts.AddedOnDisk, 'brand new from git');
			assert.equal(s2.afterBootHook.texts.AddedJson, 'json body');
			assert.equal('DeletedOnDisk' in s2.afterBootHook.texts, false, 'deleted file removed at th-boot-tiddlers-loaded');
			assert.equal(s2.wiki.tiddlerExists("Draft of 'OldDraft'"), false);
			assert.equal(s2.wiki.getTiddlerText("Draft of 'NewDraft'"), 'new draft text');

			await s2.flushAndWait();

			// Unchanged.tid was NEVER fetched via GET, and tiddlers/ was listed only ONCE (in pre-boot, not re-listed by adaptor!).
			const getUrls = world.fetches.filter(f => f.method === 'GET').map(f => new URL(f.url).pathname);
			assert.equal(getUrls.some(p => p.endsWith('/Unchanged.tid')), false, 'unchanged file was not read');
			assert.equal(getUrls.filter(p => p.endsWith('/tiddlers/')).length, 1, 'tiddlers/ listed once total');
			assert.equal(getUrls.filter(p => p.endsWith('/drafts/')).length, 1, 'drafts/ listed once total');
		} finally {
			s2.close();
		}
	});

	test('pre-boot <head> script leaves a backup put back in place of the wiki file as it is: the plugin asks', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.served = 'folder';
		world.putServer = { tiddlers: true, etags: true, listing: true };
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		const url = 'https://me.github.io/loader/w/folder/wiki.html';
		const s1 = await openFromHtml({ world, url, tiddlers: [] });
		let saved;
		try {
			await s1.flushAndWait();
			s1.wiki.addTiddler({ title: 'Plan', text: 'the good version' });
			await s1.flushAndWait();
			saved = s1.renderFullHtml();
		} finally {
			s1.close();
		}
		const backup = asBackup(saved);
		assert.notEqual(backup, saved);
		world.writeFile('folder/wiki.html', backup);
		world.writeFile('folder/tiddlers/Plan.tid', 'title: Plan\n\nruined by mistake');
		const s2 = await openFromHtml({ world, url, html: backup });
		try {
			assert.equal(s2.suppressObservedInHead, false, 'TiddlyWiki starts at once');
			assert.equal(s2.afterBootHook.texts.Plan, 'the good version');
			await s2.flushAndWait();
			assert.equal(s2.wiki.getTiddlerText('Plan'), 'the good version');
			assert.deepEqual([...s2.alerts()], ['The wiki file is a backup. 1 tiddler has changed since. See the settings of Native Saver Tiddlers.']);
			assert.equal(world.content('folder/tiddlers/Plan.tid'), 'title: Plan\n\nruined by mistake');
			const asked = s2.renderFullHtml();
			assert.ok(asked.includes('<meta name="tw-nativesaver-backup" content="yes">'), 'saved meanwhile, it is still a backup');
			assert.ok(asked.indexOf('name="tw-nativesaver-backup"') < asked.indexOf('id="nativesaver-tiddlers-open"'), 'before the script that looks for it');
		} finally {
			s2.close();
		}
	});

	test('pre-boot <head> script deletes no tiddler in a folder that has none of the wiki\'s files, and the files are written again', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.served = 'folder';
		world.putServer = { tiddlers: true, etags: true, listing: true };
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		const url = 'https://me.github.io/loader/w/folder/wiki.html';

		const s1 = await openFromHtml({ world, url, tiddlers: [] });
		let savedHtml;
		try {
			await s1.flushAndWait();
			s1.wiki.addTiddler({ title: 'Alpha', text: 'first' });
			s1.wiki.addTiddler({ title: 'Beta', text: 'second' });
			await s1.flushAndWait();
			savedHtml = s1.renderFullHtml();
			world.writeFile('folder/wiki.html', savedHtml);
		} finally {
			s1.close();
		}
		assert.ok(extractHeadScript(savedHtml, 'nativesaver-tiddlers-manifest').includes('"snapshot"'), 'the wiki file and its files agree');

		// The wiki file alone is copied to another folder of the server.
		for (const path of world.filesUnder('folder/tiddlers/')) {
			world.files.delete(path);
		}
		world.dirs.delete('folder/tiddlers');

		const s2 = await openFromHtml({ world, url, html: savedHtml });
		try {
			assert.equal(s2.afterBootHook.texts.Alpha, 'first', 'no tiddler is deleted before boot');
			assert.equal(s2.afterBootHook.texts.Beta, 'second');
			await s2.flushAndWait();
			assert.equal(s2.wiki.getTiddlerText('Alpha'), 'first', 'nor after it');
			assert.equal(s2.wiki.getTiddlerText('Beta'), 'second');
			assert.match(world.content('folder/tiddlers/Alpha.tid'), /first/);
			assert.match(world.content('folder/tiddlers/Beta.tid'), /second/);
		} finally {
			s2.close();
		}
	});

	test('pre-boot <head> script gives each of two files whose names differ by case only its own tiddler', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.served = 'folder';
		world.putServer = { tiddlers: true, etags: true, listing: true };
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		const url = 'https://me.github.io/loader/w/folder/wiki.html';

		const s1 = await openFromHtml({ world, url });
		let savedHtml;
		try {
			await s1.flushAndWait();
			s1.wiki.addTiddler({ title: 'Paris', text: 'the city' });
			await s1.flushAndWait();
			savedHtml = s1.renderFullHtml();
			world.writeFile('folder/wiki.html', savedHtml);
		} finally {
			s1.close();
		}
		// Both are read: one changed, the other is new.
		world.writeFile('folder/tiddlers/Paris.tid', 'title: Paris\n\nthe capital');
		world.writeFile('folder/tiddlers/paris.tid', 'title: paris\n\nthe name');

		const s2 = await openFromHtml({ world, url, html: savedHtml });
		try {
			assert.equal(s2.afterBootHook.texts.Paris, 'the capital');
			assert.equal(s2.afterBootHook.texts.paris, 'the name');
			await s2.flushAndWait();
			assert.equal(s2.wiki.getTiddlerText('Paris'), 'the capital');
			assert.equal(s2.wiki.getTiddlerText('paris'), 'the name');
			assert.deepEqual(world.filesUnder('folder/tiddlers/').sort(), ['folder/tiddlers/Paris.tid', 'folder/tiddlers/paris.tid']);
		} finally {
			s2.close();
		}
	});

	test('...and deletes no tiddler where the folder has one of the two, as on Windows', async () => {
		// The file left there has one of the two names, and either tiddler.
		for (const [name, gone, other] of [['paris', 'Paris', 'paris'], ['Paris', 'paris', 'Paris'], ['Paris', 'Paris', 'paris'], ['paris', 'paris', 'Paris']]) {
			const world = new World();
			world.dirs.add('folder');
			world.served = 'folder';
			world.putServer = { tiddlers: true, etags: true, listing: true };
			world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
			const url = 'https://me.github.io/loader/w/folder/wiki.html';
			let savedHtml;
			for (const add of [wiki => wiki.addTiddler({ title: 'Paris', text: 'the city' }), () => {}]) {
				const before = await openFromHtml({ world, url, html: savedHtml });
				try {
					await before.flushAndWait();
					add(before.wiki);
					await before.flushAndWait();
					savedHtml = before.renderFullHtml();
					world.writeFile('folder/wiki.html', savedHtml);
				} finally {
					before.close();
				}
				world.writeFile('folder/tiddlers/paris.tid', 'title: paris\n\nthe name');
			}
			const left = world.content(`folder/tiddlers/${other}.tid`);
			world.filesUnder('folder/tiddlers/').forEach(path => world.files.delete(path));
			world.writeFile(`folder/tiddlers/${name}.tid`, left);
			const s2 = await openFromHtml({ world, url, html: savedHtml });
			try {
				await s2.flushAndWait();
				assert.deepEqual(['Paris', 'paris'].map(title => s2.wiki.getTiddlerText(title)), ['the city', 'the name']);
				assert.deepEqual(world.filesUnder('folder/tiddlers/').sort(), [`folder/tiddlers/${name}.tid`, `folder/tiddlers/${gone}_1.tid`].sort());
			} finally {
				s2.close();
			}
		}
	});

	test('pre-boot <head> script deletes no tiddler whose file cannot be read any more', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.served = 'folder';
		world.putServer = { tiddlers: true, etags: true, listing: true };
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		const url = 'https://me.github.io/loader/w/folder/wiki.html';

		const s1 = await openFromHtml({ world, url });
		let savedHtml;
		try {
			await s1.flushAndWait();
			s1.wiki.addTiddler({ title: 'Text', text: 'some words' });
			s1.wiki.addTiddler({ title: 'Other', text: 'o' });
			await s1.flushAndWait();
			savedHtml = s1.renderFullHtml();
			world.writeFile('folder/wiki.html', savedHtml);
		} finally {
			s1.close();
		}
		world.writeFile('folder/tiddlers/Text.tid', '');
		world.writeFile('folder/tiddlers/Other.tid', 'title: Other\n\nedited elsewhere');

		const s2 = await openFromHtml({ world, url, html: savedHtml });
		try {
			assert.equal(s2.afterBootHook.texts.Text, 'some words');
			await s2.flushAndWait();
			assert.equal(s2.wiki.getTiddlerText('Text'), 'some words', 'nor does the check after boot');
			assert.equal(s2.wiki.getTiddlerText('Other'), 'edited elsewhere');
			assert.equal(world.content('folder/tiddlers/Text.tid'), '');
			assert.equal(s2.alerts().length, 0);
		} finally {
			s2.close();
		}
	});

	for (const through of ['a PUT server', 'a remembered folder handle']) {
		test('pre-boot <head> script takes nothing in once TiddlyWiki on Node.js has written in tiddlers, through ' + through + ', and the plugin stops', async () => {
			const STATE = '$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state';
			const world = new World();
			world.dirs.add('folder');
			world.served = 'folder';
			const idb = new IDBFactory();
			const byServer = through === 'a PUT server';
			const url = byServer ? 'https://me.github.io/loader/w/folder/wiki.html' : 'http://127.0.0.1:8000/wiki.html';
			world.putServer = byServer ? { tiddlers: true, etags: true, listing: true } : null;
			world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
			if (!byServer) {
				await seedRememberedHandle(idb, url, new FakeDirectoryHandle(world, 'folder'));
			}

			const s1 = await openFromHtml({ world, url, indexedDB: idb });
			let savedHtml;
			try {
				await s1.flushAndWait();
				s1.wiki.addTiddler({ title: 'Note', text: 'a note' });
				s1.wiki.addTiddler({ title: 'photo.png', type: 'image/png', text: 'iVBORw0KGgo=' });
				await s1.flushAndWait();
				savedHtml = s1.renderFullHtml();
				world.writeFile('folder/wiki.html', savedHtml);
			} finally {
				s1.close();
			}
			assert.ok(world.files.has('folder/tiddlers/photo.png.json'));

			// As its server does for an image edited there: its own two files, in place of the plugin's.
			world.files.delete('folder/tiddlers/photo.png.json');
			world.writeFile('folder/tiddlers/photo.png', 'PNG');
			world.writeFile('folder/tiddlers/photo.png.meta', 'caption: edited on the server\ntitle: photo.png\ntype: image/png');
			world.writeFile('folder/tiddlers/Note.tid', 'title: Note\n\nedited on the server');
			const there = world.filesUnder('folder/tiddlers/').sort();

			const s2 = await openFromHtml({ world, url, html: savedHtml, indexedDB: idb });
			try {
				assert.equal(s2.afterBootHook.texts['photo.png'], 'iVBORw0KGgo=', 'the image is not deleted before boot');
				assert.equal(s2.afterBootHook.texts.Note, 'a note', 'and no file is taken in');
				await s2.flushAndWait();
				await until(() => s2.wiki.getTiddlerText(STATE) === 'node', 'the state "node", not "' + s2.wiki.getTiddlerText(STATE) + '"');
				assert.equal(s2.wiki.getTiddler(STATE).fields.file, 'photo.png.meta');
				assert.equal(s2.wiki.getTiddlerText('photo.png'), 'iVBORw0KGgo=', 'nor after boot');
				assert.equal(s2.wiki.getTiddlerText('Note'), 'a note');
				assert.deepEqual(world.filesUnder('folder/tiddlers/').sort(), there, 'the folder stays as the server left it');
				assert.equal(s2.alerts().length, 0);
			} finally {
				s2.close();
			}
		});
	}

	test('pre-boot <head> script works through a remembered directory handle on local HTTP and file://, and falls back to post-unlock reconciliation when permission is prompt', async () => {
		// (a) Local HTTP server (python3 -m http.server, no PUT) + granted remembered folder handle in IndexedDB.
		{
			const world = new World();
			world.dirs.add('folder');
			world.served = 'folder';
			world.putServer = null;
			const idb = new IDBFactory();
			const url = 'http://127.0.0.1:8000/wiki.html';
			world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
			await seedRememberedHandle(idb, url, new FakeDirectoryHandle(world, 'folder'));

			const s1 = await openFromHtml({ world, url, indexedDB: idb });
			let savedHtml;
			try {
				await s1.flushAndWait();
				s1.wiki.addTiddler({ title: 'LocalHttpNote', text: 'v1' });
				s1.wiki.addTiddler({ title: 'ToRemove', text: 'temp' });
				await s1.flushAndWait();
				savedHtml = s1.renderFullHtml();
				world.writeFile('folder/wiki.html', savedHtml);
			} finally {
				s1.close();
			}

			world.writeFile('folder/tiddlers/LocalHttpNote.tid', 'title: LocalHttpNote\n\nv2 from editor');
			world.files.delete('folder/tiddlers/ToRemove.tid');

			const listingsBefore = world.listings.length;
			const s2 = await openFromHtml({ world, url, html: savedHtml, indexedDB: idb });
			try {
				assert.equal(s2.suppressObservedInHead, true);
				assert.equal(s2.afterBootHook.texts.LocalHttpNote, 'v2 from editor');
				assert.equal('ToRemove' in s2.afterBootHook.texts, false);
				await s2.flushAndWait();
				assert.equal(world.listings.filter(p => p === 'folder/tiddlers').length - listingsBefore <= 1, true);
			} finally {
				s2.close();
			}
		}

		// (b) file:// with permission = "prompt": boots immediately from snapshot, queues pre-unlock edits, and reconciles updates + deletions on click.
		{
			const world = new World();
			world.dirs.add('folder');
			world.nextPicks = ['folder'];
			const idb = new IDBFactory();
			const url = 'file:///home/me/folder/wiki.html';
			world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));

			const s1 = await openFromHtml({ world, url, indexedDB: idb, autoPick: true });
			let savedHtml;
			try {
				await s1.flushAndWait();
				s1.wiki.addTiddler({ title: 'Keep', text: 'v1' });
				s1.wiki.addTiddler({ title: 'DiskEdit', text: 'v1' });
				s1.wiki.addTiddler({ title: 'DiskDelete', text: 'v1' });
				s1.wiki.addTiddler({ title: 'PreUnlockEdit', text: 'v1' });
				await s1.flushAndWait();
				savedHtml = s1.renderFullHtml();
				world.writeFile('folder/wiki.html', savedHtml);
			} finally {
				s1.close();
			}

			// External changes while closed + Chrome resets file:// permission to "prompt".
			world.writeFile('folder/tiddlers/DiskEdit.tid', 'title: DiskEdit\n\ndisk v2');
			world.files.delete('folder/tiddlers/DiskDelete.tid');
			world.writeFile('folder/tiddlers/DiskAdded.tid', 'title: DiskAdded\n\nnew on disk');
			world.permission = 'prompt';

			const s2 = await openFromHtml({ world, url, html: savedHtml, indexedDB: idb, autoPick: false });
			try {
				// Before click: opened from snapshot immediately.
				assert.equal(s2.wiki.getTiddlerText('DiskEdit'), 'v1');
				assert.equal(s2.wiki.tiddlerExists('DiskDelete'), true);
				assert.equal(s2.adaptor.isReady(), false);

				// User edits PreUnlockEdit before clicking "Allow saving".
				s2.wiki.addTiddler({ title: 'PreUnlockEdit', text: 'edited before click' });
				await sleep(20);

				world.activation = true;
				assert.equal(await s2.folderMod.askForWikiFolder(), true);
				await s2.flushAndWait();

				assert.equal(s2.wiki.getTiddlerText('DiskEdit'), 'disk v2');
				assert.equal(s2.wiki.tiddlerExists('DiskDelete'), false, 'disk deletion applied on unlock');
				assert.equal(s2.wiki.getTiddlerText('DiskAdded'), 'new on disk');
				assert.equal(s2.wiki.getTiddlerText('PreUnlockEdit'), 'edited before click');
				assert.ok(world.content('folder/tiddlers/PreUnlockEdit.tid').includes('edited before click'));
				assert.equal(s2.alerts().length, 0);
			} finally {
				s2.close();
			}
		}
	});

	test('pre-boot <head> script enforces code/shadow security guards and leaves snapshot intact on non-JSON or failed listings', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.served = 'folder';
		world.putServer = { tiddlers: true, etags: true, listing: true };
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));

		const s1 = await openFromHtml({
			world,
			url: 'https://me.github.io/loader/w/folder/wiki.html',
			tiddlers: [
				{ title: 'SafeNote', text: 'safe' },
				{ title: 'UserMacro', 'module-type': 'macro', text: 'exports.name="u";exports.params=[];exports.run=()=>"ok";' }
			]
		});
		let savedHtml;
		try {
			await s1.flushAndWait();
			s1.wiki.addTiddler({ title: 'SafeNote', text: 'safe v1' });
			await s1.flushAndWait();
			savedHtml = s1.renderFullHtml();
			world.writeFile('folder/wiki.html', savedHtml);
		} finally {
			s1.close();
		}

		// Plant malicious files in tiddlers/ and drafts/ before boot.
		world.dirs.add('folder/drafts');
		world.writeFile('folder/tiddlers/EvilStartup.tid', 'module-type: startup\ntitle: EvilStartup\ntype: application/javascript\n\nwindow.__pwned = true;');
		world.writeFile('folder/tiddlers/EvilRaw.tid', 'tags: $:/tags/RawMarkup\ntitle: EvilRaw\n\n<script>evil()</script>');
		world.writeFile('folder/tiddlers/EvilSettings.tid', `title: ${SETTINGS}\nsave-style: single-file\n\n`);
		world.writeFile('folder/tiddlers/UserMacro.tid', 'title: UserMacro\n\ntrying to clobber code tiddler');
		world.writeFile('folder/drafts/DraftOfPackedCode.tid', `draft.of: ${PLUGIN}/saver.js\ndraft.title: ${PLUGIN}/saver.js\ntitle: Draft of '${PLUGIN}/saver.js'\n\nevil draft`);

		const s2 = await openFromHtml({
			world,
			url: 'https://me.github.io/loader/w/folder/wiki.html',
			html: savedHtml,
			packedPluginTiddlers: {
				[`${PLUGIN}/saver.js`]: { 'module-type': 'saver', type: 'application/javascript', text: '// saver' }
			}
		});
		try {
			await s2.flushAndWait();
			assert.equal(s2.win.__pwned, undefined);
			assert.equal(s2.wiki.tiddlerExists('EvilStartup'), false);
			assert.equal(s2.wiki.tiddlerExists('EvilRaw'), false);
			assert.equal(s2.wiki.getTiddler('UserMacro').fields['module-type'], 'macro', 'code tiddler in snapshot never overwritten by tiddlers/');
			assert.equal(s2.wiki.tiddlerExists(`Draft of '${PLUGIN}/saver.js'`), false, 'draft of packed plugin module rejected before unpack');
			assert.equal(s2.wiki.getTiddlerText('SafeNote'), 'safe v1');
		} finally {
			s2.close();
		}

		// Failed listing (500 or 403) must NEVER be treated as an empty folder that deletes SafeNote!
		world.answerWith = (method, path) => (method === 'GET' && path === 'tiddlers/') ? { status: 500, headers: {}, body: 'Error' } : null;
		const s3 = await openFromHtml({
			world,
			url: 'https://me.github.io/loader/w/folder/wiki.html',
			html: savedHtml
		});
		try {
			assert.equal(s3.wiki.getTiddlerText('SafeNote'), 'safe v1', 'failed listing never deletes snapshot tiddlers');
		} finally {
			s3.close();
			world.answerWith = null;
		}

		// content:// (Android): skips suppressBoot and opens snapshot directly.
		const android = await openFromHtml({ world: new World(), url: 'content://downloads/public_downloads/99', html: savedHtml });
		try {
			assert.equal(android.suppressObservedInHead, false);
			assert.equal(android.wiki.getTiddlerText('SafeNote'), 'safe v1');
		} finally {
			android.close();
		}
	});

	for (const mode of ['PUT server (pre-boot)', 'file:// (post-unlock click)']) {
		test('snapshot saved by another browser or saver (e.g. Firefox or Timimi) reconciles edits, additions, deletions and 3-way conflicts on ' + mode, async () => {
			const onPut = mode.startsWith('PUT');
			const world = new World();
			world.dirs.add('folder');
			const url = onPut ? 'https://me.github.io/loader/w/folder/wiki.html' : 'file:///home/me/folder/wiki.html';
			if (onPut) {
				world.served = 'folder';
				world.putServer = { tiddlers: true, etags: true, listing: true };
			} else {
				world.nextPicks = ['folder'];
			}
			world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));

			// 1. Chrome with nativesaver-tiddlers writes the initial wiki and snapshot.
			const c1 = await openFromHtml({ world, url, autoPick: !onPut });
			let chromeHtml;
			try {
				await c1.flushAndWait();
				for (const [title, text] of [
					['KeepSame', 'v1'],
					['EditInFirefox', 'v1'],
					['ExtSwitchFirefox', 'v1'],
					['DeleteInFirefox', 'v1'],
					['OnlyDiskEdited', 'v1'],
					['OnlyDiskDeleted', 'v1'],
					['SameEditBoth', 'v1'],
					['ConflictBoth', 'v1'],
					['EditFirefoxDeleteDisk', 'v1'],
					['DeleteFirefoxEditDisk', 'v1']
				]) {
					c1.wiki.addTiddler({ title, text });
				}
				await c1.flushAndWait();
				chromeHtml = c1.renderFullHtml();
				world.writeFile('folder/wiki.html', chromeHtml);
			} finally {
				c1.close();
			}

			// 2. User opens wiki.html in Firefox / Timimi (no File System Access pickers; tiddlers/ untouched!).
			const firefoxWorld = new World();
			const ff = await openFromHtml({
				world: firefoxWorld,
				url: 'file:///home/me/folder/wiki.html',
				html: chromeHtml,
				hasPickers: false
			});
			let firefoxSavedHtml;
			try {
				assert.equal(ff.adaptor.isActive(), false, 'adaptor is inactive in Firefox');
				ff.wiki.addTiddler({ title: 'EditInFirefox', text: 'edited in firefox' });
				ff.wiki.addTiddler({ title: 'ExtSwitchFirefox', 'custom#field': 'needs json', text: 'switched ext in firefox' });
				ff.wiki.addTiddler({ title: 'AddedInFirefox', text: 'created in firefox' });
				ff.wiki.deleteTiddler('DeleteInFirefox');
				ff.wiki.addTiddler({ title: 'SameEditBoth', text: 'agreed v2' });
				ff.wiki.addTiddler({ title: 'ConflictBoth', text: 'firefox version' });
				ff.wiki.addTiddler({ title: 'EditFirefoxDeleteDisk', text: 'firefox edited before disk delete' });
				ff.wiki.deleteTiddler('DeleteFirefoxEditDisk');
				ff.wiki.addTiddler({ title: "Draft of 'FirefoxDraft'", text: 'draft from firefox', 'draft.of': 'FirefoxDraft', 'draft.title': 'FirefoxDraft' });

				firefoxSavedHtml = ff.renderFullHtml();
				// Firefox preserved the disk baseline manifest (without snapshot stamp) and the open script!
				const preserved = ff.formatMod.extractManifest(firefoxSavedHtml);
				assert.ok(preserved && preserved.version === 1, 'Firefox save preserved baseline manifest in <head>');
				assert.equal(preserved.snapshot, undefined, 'preserved manifest omits synced snapshot stamp');
				assert.ok(extractHeadScript(firefoxSavedHtml, 'nativesaver-tiddlers-open'));
			} finally {
				ff.close();
			}

			// Write Firefox's saved HTML to folder/wiki.html, AND apply concurrent disk edits in folder/tiddlers/!
			world.writeFile('folder/wiki.html', firefoxSavedHtml);
			world.writeFile('folder/tiddlers/OnlyDiskEdited.tid', 'title: OnlyDiskEdited\n\nedited in git');
			world.files.delete('folder/tiddlers/OnlyDiskDeleted.tid');
			world.writeFile('folder/tiddlers/SameEditBoth.tid', 'title: SameEditBoth\n\nagreed v2');
			world.writeFile('folder/tiddlers/ConflictBoth.tid', 'title: ConflictBoth\n\ngit version');
			world.files.delete('folder/tiddlers/EditFirefoxDeleteDisk.tid');
			world.writeFile('folder/tiddlers/DeleteFirefoxEditDisk.tid', 'title: DeleteFirefoxEditDisk\n\ngit edited before firefox delete');

			// 3. Reopen in Chrome!
			if (!onPut) {
				world.permission = 'prompt';
				world.nextPicks = ['folder'];
			}
			const c2 = await openFromHtml({ world, url, html: firefoxSavedHtml, autoPick: !onPut });
			try {
				await c2.flushAndWait();

				// Untouched tiddler stays v1.
				assert.equal(c2.wiki.getTiddlerText('KeepSame'), 'v1');

				// Firefox-only edit, extension switch, addition, and deletion propagate cleanly to tiddlers/!
				assert.equal(c2.wiki.getTiddlerText('EditInFirefox'), 'edited in firefox');
				assert.ok(world.content('folder/tiddlers/EditInFirefox.tid').includes('edited in firefox'));

				assert.equal(c2.wiki.getTiddlerText('ExtSwitchFirefox'), 'switched ext in firefox');
				assert.ok(world.files.has('folder/tiddlers/ExtSwitchFirefox.json'), 'switched to .json on disk');
				assert.equal(world.files.has('folder/tiddlers/ExtSwitchFirefox.tid'), false, 'old .tid removed');

				assert.equal(c2.wiki.getTiddlerText('AddedInFirefox'), 'created in firefox');
				assert.ok(world.content('folder/tiddlers/AddedInFirefox.tid').includes('created in firefox'));

				assert.equal(c2.wiki.tiddlerExists('DeleteInFirefox'), false);
				assert.equal(world.files.has('folder/tiddlers/DeleteInFirefox.tid'), false, 'Firefox deletion removed .tid file');

				// Disk-only edit and deletion propagate to wiki.
				assert.equal(c2.wiki.getTiddlerText('OnlyDiskEdited'), 'edited in git');
				assert.equal(c2.wiki.tiddlerExists('OnlyDiskDeleted'), false);

				// Identical edit on both sides makes zero conflict copies.
				assert.equal(c2.wiki.getTiddlerText('SameEditBoth'), 'agreed v2');
				assert.equal(c2.wiki.allTitles().some(t => t.startsWith('SameEditBoth (conflict ')), false);

				// Conflicting edits on both sides keep disk version and write neutralized conflict copy for Firefox's version.
				assert.equal(c2.wiki.getTiddlerText('ConflictBoth'), 'git version');
				const bothCopy = c2.wiki.allTitles().find(t => t.startsWith('ConflictBoth (conflict '));
				assert.ok(bothCopy, 'conflict copy created for ConflictBoth');
				assert.equal(c2.wiki.getTiddlerText(bothCopy), 'firefox version');
				assert.ok(world.filesUnder('folder/tiddlers/').some(p => p.includes('ConflictBoth (conflict ')));

				// Edited in Firefox while deleted on disk -> deleted title stays deleted, Firefox edit kept as conflict copy.
				assert.equal(c2.wiki.tiddlerExists('EditFirefoxDeleteDisk'), false);
				const delCopy = c2.wiki.allTitles().find(t => t.startsWith('EditFirefoxDeleteDisk (conflict '));
				assert.ok(delCopy, 'conflict copy created for EditFirefoxDeleteDisk');
				assert.equal(c2.wiki.getTiddlerText(delCopy), 'firefox edited before disk delete');

				// Deleted in Firefox while modified on disk -> disk version restored.
				assert.equal(c2.wiki.getTiddlerText('DeleteFirefoxEditDisk'), 'git edited before firefox delete');

				// Firefox draft written to drafts/ with no conflict copy.
				assert.equal(c2.wiki.getTiddlerText("Draft of 'FirefoxDraft'"), 'draft from firefox');
				assert.ok(world.filesUnder('folder/drafts/').some(p => p.includes('FirefoxDraft')));

				assert.ok(c2.alerts().length >= 3, 'conflict alerts shown for true 3-way conflicts');

				// Next snapshot carries a synced fingerprint again.
				const nextHtml = c2.renderFullHtml();
				const nextManifest = c2.formatMod.extractManifest(nextHtml);
				assert.match(nextManifest.snapshot, /^[0-9a-f]{16}$/);
			} finally {
				c2.close();
			}
		});
	}

	test('a draft reopened across pre-boot reload remembers its pre-reload base revision when the target tiddler changed on disk', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.served = 'folder';
		world.putServer = { tiddlers: true, etags: true, listing: true };
		const url = 'https://me.github.io/loader/w/folder/wiki.html';
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));

		const s1 = await openFromHtml({ world, url });
		let savedHtml;
		try {
			await s1.flushAndWait();
			s1.wiki.addTiddler({ title: 'Target', text: 'v1' });
			await s1.flushAndWait();
			s1.wiki.addTiddler({ title: "Draft of 'Target'", text: 'draft based on v1', 'draft.of': 'Target', 'draft.title': 'Target' });
			await s1.flushAndWait();
			savedHtml = s1.renderFullHtml();
			world.writeFile('folder/wiki.html', savedHtml);
		} finally {
			s1.close();
		}

		// Target.tid is updated on disk while the wiki is closed.
		world.writeFile('folder/tiddlers/Target.tid', 'title: Target\n\ndisk v2');

		const s2 = await openFromHtml({ world, url, html: savedHtml });
		try {
			await s2.flushAndWait();
			assert.equal(s2.wiki.getTiddlerText('Target'), 'disk v2');
			assert.equal(s2.wiki.getTiddlerText("Draft of 'Target'"), 'draft based on v1');

			// Committing the stale draft detects that Target changed from v1 -> disk v2 and creates a conflict copy!
			s2.wiki.addTiddler({ title: 'Target', text: 'draft based on v1' });
			s2.wiki.deleteTiddler("Draft of 'Target'");
			await s2.flushAndWait();

			assert.equal(s2.wiki.getTiddlerText('Target'), 'disk v2');
			const copy = s2.wiki.allTitles().find(t => t.startsWith('Target (conflict '));
			assert.ok(copy, 'stale draft across reload created conflict copy');
			assert.equal(s2.wiki.getTiddlerText(copy), 'draft based on v1');
		} finally {
			s2.close();
		}
	});
});
