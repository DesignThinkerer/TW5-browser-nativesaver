// The fake browser page behind the tiddler-files tests: a real $tw.Wiki and $tw.Syncer of the
// given TiddlyWiki, Native Saver, and the tiddler-files modules, over a folder handle or a PUT
// server. `rigFor($tw)` gives `openAdaptorTab` for one booted TiddlyWiki, and `reopenFor($tw)` the
// page of a wiki file as last saved.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrowser, createWiki, moduleLoader, SETTINGS, wikiPage, World } from './harness.mjs';

const require = createRequire(import.meta.url);

export const CORES = [
	{ label: 'current TiddlyWiki', pkg: 'tiddlywiki' },
	{ label: 'tiddlywiki-oldest', pkg: 'tiddlywiki-oldest' }
];

export const ENABLED_CONFIG = '$:/config/nativesaver-tiddlers/enabled';
export const LOAD_FILES_STATE = '$:/temp/plugins/theophile.dev/nativesaver-tiddlers/load-files';
const MANIFEST_TID_PATH = new URL('../tiddler-files/manifest.tid', import.meta.url);

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export const until = async (done, what, limit = 300) => {
	for (let i = 0; i < limit && !done(); i++) {
		await sleep(5);
	}
	assert.ok(done(), what);
};

export async function bootCore(pkg) {
	const folder = mkdtempSync(join(tmpdir(), 'nativesaver-adaptor-'));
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

export const BACKENDS = [
	{
		name: 'folder handle',
		makeWorld(seed) {
			const world = new World();
			world.dirs.add('folder');
			world.nextPicks = ['folder'];
			world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
			if (seed) {
				seed(world);
			}
			return { world, url: 'file:///home/me/folder/wiki.html', onDisk: true };
		}
	},
	{
		name: 'PUT server with tiddlers/',
		makeWorld(seed) {
			const world = new World();
			world.dirs.add('folder');
			world.served = 'folder';
			world.putServer = { tiddlers: true, etags: true, listing: true };
			world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
			if (seed) {
				seed(world);
			}
			return { world, url: 'https://me.github.io/loader/w/folder/wiki.html', onDisk: false };
		}
	}
];

// `ownRevisions`: each save has a revision mark of its own, as in a browser.
let revisions = 0;

export const rigFor = $tw => function openAdaptorTab({
	world = new World(),
	url = 'file:///home/me/folder/wiki.html',
	revision = 'r1',
	indexedDB,
	settings = { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes', 'sync-tabs?': 'yes' },
	rawSettings = null,
	shippedSettings = null,
	tiddlers = [],
	manifestHtml = null,
	encrypted = false,
	enabled = true,
	browserFlag = true,
	attachSyncer = true,
	autoPick = false,
	pickers = true,
	otherAdaptors = null,
	ownRevisions = false
} = {}) {
	const browser = createBrowser({ world, url, revision, indexedDB, backup: /<meta name="tw-nativesaver-backup"/.test(manifestHtml || '') });
	const win = browser.window;
	if (!pickers) {
		// As in Firefox: no file or folder picker.
		delete win.showDirectoryPicker;
		delete win.showSaveFilePicker;
		delete win.showOpenFilePicker;
	}
	// What the modules log as errors.
	const logged = [];
	win.console = { log() {}, debug() {}, warn() {}, error: (...parts) => logged.push(parts.join(' ')) };
	const bodyClasses = new Set();
	const syncBodyClassAttr = () => [...bodyClasses].join(' ');
	win.document.body = {
		classList: {
			contains: c => bodyClasses.has(c),
			add: (...cs) => cs.forEach(c => bodyClasses.add(c)),
			remove: (...cs) => cs.forEach(c => bodyClasses.delete(c)),
			toggle: (c, force) => {
				const on = force === undefined ? !bodyClasses.has(c) : Boolean(force);
				if (on) bodyClasses.add(c);
				else bodyClasses.delete(c);
				return on;
			}
		},
		hasAttribute: name => name === 'class' && bodyClasses.size > 0,
		getAttribute: name => name === 'class' ? syncBodyClassAttr() : null,
		setAttribute: (name, value) => {
			if (name === 'class') {
				bodyClasses.clear();
				for (const part of String(value || '').split(/\s+/).filter(Boolean)) {
					bodyClasses.add(part);
				}
			}
		}
	};
	const origQuery = win.document.querySelector.bind(win.document);
	win.document.querySelector = sel => {
		if (sel === 'script#nativesaver-tiddlers-manifest' || sel === '#nativesaver-tiddlers-manifest') {
			const m = manifestHtml && /<script\b[^>]*\bid=["']nativesaver-tiddlers-manifest["'][^>]*>([\s\S]*?)<\/script>/i.exec(manifestHtml);
			return m ? { textContent: m[1] } : null;
		}
		if (sel === '#nativesaver-tiddlers-open') {
			return /<script id="nativesaver-tiddlers-open"/.test(manifestHtml || '') ? {} : null;
		}
		return origQuery(sel);
	};

	const wiki = new $tw.Wiki();
	for (const coreTitle of ['$:/core', '$:/boot/boot.css', '$:/boot/boot.js', '$:/boot/bootprefix.js', '$:/library/sjcl.js']) {
		const coreTiddler = $tw.wiki.getTiddler(coreTitle);
		if (coreTiddler) {
			wiki.addTiddler(coreTiddler);
		}
	}
	wiki.readPluginInfo();
	wiki.registerPluginTiddlers('plugin', ['$:/core']);
	wiki.unpackPluginTiddlers();
	if (shippedSettings) {
		const origGetSub = wiki.getSubTiddler.bind(wiki);
		wiki.getSubTiddler = (plugin, title) => {
			if (plugin === '$:/plugins/slaymaker1907/browser-nativesaver' && title === SETTINGS) {
				return new $tw.Tiddler({ title: SETTINGS, type: 'application/json', ...shippedSettings });
			}
			return origGetSub(plugin, title);
		};
	}
	wiki.addTiddler(rawSettings ? { title: SETTINGS, ...rawSettings } : { title: SETTINGS, ...createWiki(settings).settings });
	wiki.addTiddler(readManifestTid());
	wiki.addTiddler({ title: '$:/plugins/slaymaker1907/browser-nativesaver/revision-mark', tags: '$:/tags/RawMarkupWikified/TopHead', 'list-before': '', text: '\\rules only macrocallinline\n<meta name="tw-nativesaver-revision" content="r-test">' });
	// `enabled`: the setting as the user left it, or null for a wiki without a setting of its own.
	if (enabled !== null) {
		wiki.addTiddler({ title: ENABLED_CONFIG, text: enabled ? 'yes' : 'no' });
	}
	if (encrypted) {
		$tw.crypto.setPassword('init-secret');
		wiki.addTiddler({ title: '$:/isEncrypted', text: 'yes' });
	}
	for (const item of tiddlers) {
		wiki.addTiddler(item);
	}
	wiki.clearTiddlerEventQueue();

	let passwordActive = encrypted;
	const rootHandlers = new Map();
	const unloadTasks = [];
	const fakeTw = {
		...win.$tw,
		browser: browserFlag,
		Tiddler: $tw.Tiddler,
		Wiki: $tw.Wiki,
		wiki,
		language: { getString: key => key === 'UnsavedChangesWarning' ? 'You have unsaved changes' : key },
		addUnloadTask(fn) {
			unloadTasks.push(fn);
		},
		config: { ...($tw.config || {}), disableAutoSave: false },
		crypto: {
			hasPassword: () => passwordActive,
			setPassword(pass) {
				passwordActive = Boolean(pass);
				$tw.crypto.setPassword(pass || null);
				wiki.addTiddler({ title: '$:/isEncrypted', text: passwordActive ? 'yes' : 'no' });
			},
			clearPassword() {
				passwordActive = false;
				$tw.crypto.setPassword(null);
				wiki.addTiddler({ title: '$:/isEncrypted', text: 'no' });
			}
		},
		macros: Object.create(null),
		rootWidget: {
			addEventListener(type, fn) {
				if (!rootHandlers.has(type)) {
					rootHandlers.set(type, []);
				}
				rootHandlers.get(type).push(fn);
			},
			dispatchEvent(event) {
				for (const fn of rootHandlers.get(event.type) || []) {
					fn(event);
				}
			}
		}
	};
	fakeTw.utils = {
		...$tw.utils,
		...win.$tw.utils
	};
	// `otherAdaptors`: the other modules of type syncadaptor in the wiki, by title, with what each
	// exports, as TiddlyWiki gives them. This plugin's own is being loaded: it exports nothing yet.
	if (otherAdaptors) {
		fakeTw.modules = {
			forEachModuleOfType(type, callback) {
				if (type === 'syncadaptor') {
					callback('$:/plugins/theophile.dev/nativesaver-tiddlers/adaptor.js', {});
					for (const [title, exports] of Object.entries(otherAdaptors)) {
						callback(title, exports);
					}
				}
			}
		};
	}
	win.$tw = fakeTw;

	let renderCount = 0;
	const renderHtml = () => {
		renderCount++;
		if (!fakeTw.macros['nativesaver-tiddlers-manifest'] && macroMod) {
			fakeTw.macros['nativesaver-tiddlers-manifest'] = macroMod;
		}
		const macroRun = fakeTw.macros['nativesaver-tiddlers-manifest'];
		const macroCtx = { wiki };
		const manifestScript = macroRun ? macroRun.run.call(macroCtx) : '';
		const tiddlersList = [];
		wiki.each((tiddler, title) => {
			if (!title.startsWith('$:/temp/') && !title.startsWith('$:/state/') && title !== '$:/StoryList' && !title.startsWith('$:/HistoryList')) {
				tiddlersList.push(tiddler.getFieldStrings());
			}
		});
		const storeScript = '<script class="tiddlywiki-tiddler-store" type="application/json">' + JSON.stringify(tiddlersList).replace(/</g, '\\u003C') + '</script>';
		return `<!doctype html>\n<html><head>\n<meta name="tw-nativesaver-revision" content="${ownRevisions ? 'rev-' + ++revisions : 'rev-snap'}">\n${manifestScript}\n</head><body>\n${storeScript}\n</body></html>`;
	};

	let saverRef = null;
	const autosaves = [];
	const saveWikiCalls = [];
	const saverHandler = {
		numChanges: 0,
		isDirty() {
			return this.numChanges > 0;
		},
		updateDirtyStatus() {
			if (win.document.body && fakeTw.utils && typeof fakeTw.utils.toggleClass === 'function') {
				fakeTw.utils.toggleClass(win.document.body, 'tc-dirty', this.isDirty());
			}
		},
		saveWiki(options = {}) {
			const method = options.method || 'save';
			if (!saverRef || (method === 'autosave' && (fakeTw.config.disableAutoSave || wiki.getTiddlerText('$:/config/AutoSave', 'yes') !== 'yes'))) {
				return false;
			}
			saveWikiCalls.push({ method });
			const text = renderHtml();
			if (method === 'autosave') {
				autosaves.push(text);
			}
			const handled = saverRef.save(text, method, err => {
				if (!err) {
					saverHandler.numChanges = 0;
				}
				saverHandler.updateDirtyStatus();
				if (options.callback) {
					options.callback(err);
				}
			});
			return handled;
		}
	};
	fakeTw.saverHandler = saverHandler;
	fakeTw.rootWidget.addEventListener('tm-save-wiki', () => {
		saverHandler.saveWiki({ method: 'save' });
	});

	const load = moduleLoader(win);
	const saverMod = load('saver.js');
	const folderMod = load('folder.js');
	const mergeMod = load('merge.js');
	const storageMod = load('storage.js');

	const pluginLoad = moduleLoader(win, {
		'$:/plugins/slaymaker1907/browser-nativesaver/folder.js': folderMod,
		'$:/plugins/slaymaker1907/browser-nativesaver/merge.js': mergeMod,
		'$:/plugins/slaymaker1907/browser-nativesaver/storage.js': storageMod
	});
	const formatMod = pluginLoad('tiddler-files/format.js');
	const conflictsMod = pluginLoad('tiddler-files/conflicts.js');
	const storeMod = pluginLoad('tiddler-files/store.js');
	const adaptorMod = pluginLoad('tiddler-files/adaptor.js');
	const macroMod = pluginLoad('tiddler-files/manifest-macro.js');
	fakeTw.macros[macroMod.name] = macroMod;
	const prevMacro = $tw.macros[macroMod.name];
	$tw.macros[macroMod.name] = macroMod;

	const adaptor = adaptorMod.adaptorClass ? new adaptorMod.adaptorClass({ wiki }) : null;
	fakeTw.syncadaptor = adaptor;
	const syncer = (adaptor && attachSyncer)
		? new $tw.Syncer({ wiki, syncadaptor: adaptor, disableUI: true, logging: false, throttleInterval: 10, taskTimerInterval: 10, errorRetryInterval: 40 })
		: null;
	if (syncer) {
		syncer.updateDirtyStatus = () => {
			if (fakeTw.browser && win.document.body && fakeTw.utils && typeof fakeTw.utils.toggleClass === 'function') {
				fakeTw.utils.toggleClass(win.document.body, 'tc-dirty', syncer.isDirty());
			}
		};
	}
	fakeTw.syncer = syncer;
	// TiddlyWiki runs this module once it has started, in a browser only.
	const passwordMod = pluginLoad('tiddler-files/password.js');
	if (browserFlag) {
		passwordMod.startup();
	}

	saverRef = saverMod.canSave({ wiki }) ? saverMod.create(wiki) : null;

	if (autoPick && saverRef) {
		saverRef.ready = saverRef.ready.then(async () => {
			if (url.startsWith('file://') || !world.putServer) {
				await folderMod.askForWikiFolder();
				await saverRef.idle();
			}
		});
	}

	const flushAndWait = async () => {
		if (saverRef) {
			await saverRef.ready;
			await saverRef.idle();
		}
		await sleep(25);
		if (syncer) {
			await until(() => syncer.numTasksInProgress === 0 && !syncer.isDirty(), 'syncer idle');
		}
		if (saverRef) {
			await saverRef.idle();
		}
	};

	const alerts = () => wiki.allTitles()
		.filter(t => t.startsWith('$:/temp/alerts/'))
		.map(t => wiki.getTiddler(t));

	const runUnloadTasks = () => {
		const messages = [];
		for (const fn of unloadTasks) {
			const event = {};
			const res = fn(event);
			const msg = res || event.returnValue;
			if (msg) {
				messages.push(msg);
			}
		}
		return { messages };
	};

	const close = () => {
		$tw.crypto.setPassword(null);
		if (prevMacro) {
			$tw.macros[macroMod.name] = prevMacro;
		} else {
			delete $tw.macros[macroMod.name];
		}
		browser.closePage?.();
		adaptor?.destroy?.();
	};

	return {
		browser,
		wiki,
		tw: fakeTw,
		saver: saverRef,
		syncer,
		adaptor,
		adaptorMod,
		saverMod,
		folderMod,
		mergeMod,
		formatMod,
		conflictsMod,
		storeMod,
		macroMod,
		world,
		Blob: win.Blob,
		body: win.document.body,
		autosaves,
		saveWikiCalls,
		getRenderCount: () => renderCount,
		runUnloadTasks,
		alerts,
		logged,
		renderHtml,
		flushAndWait,
		close
	};
};

// The tiddlers of a saved page, from its store.
export function storeOf(html) {
	const match = /<script class="tiddlywiki-tiddler-store" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
	return JSON.parse(match[1]);
}

// Opens the wiki as its file was last saved: its tiddlers, its revision mark, and its manifest in
// <head>. `file`: the wiki file's path.
export const reopenFor = $tw => function reopen(world, url, { file = 'folder/wiki.html', ...options } = {}) {
	const html = world.content(file);
	const skip = new Set([SETTINGS, ENABLED_CONFIG]);
	return rigFor($tw)({
		world, url, manifestHtml: html, autoPick: url.startsWith('file:'),
		revision: /<meta name="tw-nativesaver-revision" content="([^"]*)">/.exec(html)[1],
		tiddlers: storeOf(html).filter(t => !skip.has(t.title)),
		...options
	});
};
