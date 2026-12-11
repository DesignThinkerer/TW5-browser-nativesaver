// Tiddler-files sync adaptor, per-tiddler conflicts, and <head> manifest macro (#286 Step 3):
// tested with real $tw.Syncer and Native Saver across both current TiddlyWiki and 5.2.2, over
// both folder handles and PUT servers (with and without tiddlers/ write support).
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrowser, createWiki, moduleLoader, SETTINGS, startSaver, wikiPage, World } from './harness.mjs';

const require = createRequire(import.meta.url);

const CORES = [
	{ label: 'current TiddlyWiki', pkg: 'tiddlywiki' },
	{ label: 'tiddlywiki-oldest', pkg: 'tiddlywiki-oldest' }
];

const ENABLED_CONFIG = '$:/config/nativesaver-tiddlers/enabled';
const MANIFEST_TID_PATH = new URL('../tiddler-files/manifest.tid', import.meta.url);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (done, what, limit = 300) => {
	for (let i = 0; i < limit && !done(); i++) {
		await sleep(5);
	}
	assert.ok(done(), what);
};

async function bootCore(pkg) {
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

const BACKENDS = [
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

for (const core of CORES) describe('tiddler-files sync adaptor and conflicts, on ' + core.label, () => {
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

	function openAdaptorTab({
		world = new World(),
		url = 'file:///home/me/folder/wiki.html',
		revision = 'r1',
		indexedDB,
		settings = { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes', 'sync-tabs?': 'yes' },
		tiddlers = [],
		manifestHtml = null,
		encrypted = false,
		enabled = true,
		browserFlag = true,
		attachSyncer = true,
		autoPick = false
	} = {}) {
		const browser = createBrowser({ world, url, revision, indexedDB });
		const win = browser.window;
		const origQuery = win.document.querySelector.bind(win.document);
		win.document.querySelector = sel => {
			if (sel === 'script#nativesaver-tiddlers-manifest' || sel === '#nativesaver-tiddlers-manifest') {
				const m = manifestHtml && /<script\b[^>]*\bid=["']nativesaver-tiddlers-manifest["'][^>]*>([\s\S]*?)<\/script>/i.exec(manifestHtml);
				return m ? { textContent: m[1] } : null;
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
		wiki.addTiddler({ title: SETTINGS, ...createWiki(settings).settings });
		wiki.addTiddler(readManifestTid());
		wiki.addTiddler({ title: '$:/plugins/slaymaker1907/browser-nativesaver/revision-mark', tags: '$:/tags/RawMarkupWikified/TopHead', 'list-before': '', text: '\\rules only macrocallinline\n<meta name="tw-nativesaver-revision" content="r-test">' });
		if (!enabled) {
			wiki.addTiddler({ title: ENABLED_CONFIG, text: 'no' });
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
		const fakeTw = {
			...win.$tw,
			browser: browserFlag,
			Tiddler: $tw.Tiddler,
			Wiki: $tw.Wiki,
			wiki,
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
		win.$tw = fakeTw;

		const renderHtml = () => {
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
			return `<!doctype html>\n<html><head>\n<meta name="tw-nativesaver-revision" content="rev-snap">\n${manifestScript}\n</head><body>\n${storeScript}\n</body></html>`;
		};

		let saverRef = null;
		const autosaves = [];
		const saverHandler = {
			numChanges: 0,
			updateDirtyStatus() {},
			saveWiki(options = {}) {
				const method = options.method || 'save';
				if (method === 'autosave' && (fakeTw.config.disableAutoSave || wiki.getTiddlerText('$:/config/AutoSave', 'yes') !== 'yes')) {
					return false;
				}
				const text = renderHtml();
				if (method === 'autosave') {
					autosaves.push(text);
				}
				const handled = saverRef.save(text, method, err => {
					if (!err) {
						saverHandler.numChanges = 0;
					}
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
		fakeTw.syncer = syncer;

		saverRef = saverMod.create(wiki);

		if (autoPick) {
			saverRef.ready = saverRef.ready.then(async () => {
				if (url.startsWith('file://') || !world.putServer) {
					await folderMod.askForWikiFolder();
					await saverRef.idle();
				}
			});
		}

		const flushAndWait = async () => {
			await saverRef.ready;
			await saverRef.idle();
			await sleep(25);
			if (syncer) {
				await until(() => syncer.numTasksInProgress === 0 && !syncer.isDirty(), 'syncer idle');
			}
			await saverRef.idle();
		};

		const alerts = () => wiki.allTitles()
			.filter(t => t.startsWith('$:/temp/alerts/'))
			.map(t => wiki.getTiddler(t));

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
			folderMod,
			mergeMod,
			formatMod,
			conflictsMod,
			storeMod,
			macroMod,
			world,
			autosaves,
			alerts,
			renderHtml,
			flushAndWait,
			close
		};
	}

	test('adaptor.js sets adaptorClass only when $tw.browser is true and enabled is not no', () => {
		const off = openAdaptorTab({ enabled: false, attachSyncer: false });
		assert.equal(off.adaptorMod.adaptorClass, undefined);
		off.close();

		const node = openAdaptorTab({ browserFlag: false, attachSyncer: false });
		assert.equal(node.adaptorMod.adaptorClass, undefined);
		node.close();

		const on = openAdaptorTab({ attachSyncer: false });
		assert.equal(typeof on.adaptorMod.adaptorClass, 'function');
		on.close();
	});

	for (const backend of BACKENDS) describe('over ' + backend.name, () => {
		test('routes content to tiddlers/, drafts to drafts/, code to snapshot, and ignores ephemeral tiddlers', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk });
			try {
				await tab.flushAndWait();

				// Content (.tid and .json), colliding filenames, ephemeral state, and draft.
				tab.wiki.addTiddler({ title: 'Hello Note', text: 'body text', tags: 'Journal' });
				tab.wiki.addTiddler({ title: 'data.json', type: 'application/json', text: '{"k":1}' });
				tab.wiki.addTiddler({ title: 'A/B', text: 'slash' });
				tab.wiki.addTiddler({ title: 'A_B', text: 'underscore' });
				tab.wiki.addTiddler({ title: '$:/StoryList', list: '[[Hello Note]]' });
				tab.wiki.addTiddler({ title: '$:/state/sidebar', text: 'yes' });
				tab.wiki.addTiddler({ title: '$:/temp/volatile', text: 'tmp' });
				tab.wiki.addTiddler({ title: '$:/HistoryList', text: '[]' });
				tab.wiki.addTiddler({ title: "Draft of 'Hello Note'", text: 'editing', 'draft.of': 'Hello Note', 'draft.title': 'Hello Note' });

				await tab.flushAndWait();

				assert.ok(world.files.has('folder/tiddlers/Hello Note.tid'));
				assert.ok(world.files.has('folder/tiddlers/data.json'));
				const allTiddlerFiles = world.filesUnder('folder/tiddlers/');
				assert.ok(allTiddlerFiles.includes('folder/tiddlers/A_B.tid'));
				assert.ok(allTiddlerFiles.includes('folder/tiddlers/A_B_1.tid'));
				assert.equal(world.filesUnder('folder/drafts/').length, 1);

				for (const path of [...allTiddlerFiles, ...world.filesUnder('folder/drafts/')]) {
					const parsed = tab.formatMod.deserializeTiddlerFile(path, world.content(path));
					assert.ok(!parsed.fields.title.startsWith('$:/StoryList'));
					assert.ok(!parsed.fields.title.startsWith('$:/state/'));
					assert.ok(!parsed.fields.title.startsWith('$:/temp/'));
					assert.ok(!parsed.fields.title.startsWith('$:/HistoryList'));
				}

				// Switching a content tiddler from .tid to .json moves it and removes the old file.
				tab.wiki.addTiddler({ title: 'Hello Note', type: 'application/json', text: '{"hello":true}' });
				await tab.flushAndWait();
				assert.equal(world.files.has('folder/tiddlers/Hello Note.tid'), false);
				assert.ok(world.files.has('folder/tiddlers/Hello Note.json'));

				// Deleting draft and content removes their files.
				tab.wiki.deleteTiddler("Draft of 'Hello Note'");
				tab.wiki.deleteTiddler('Hello Note');
				await tab.flushAndWait();
				assert.equal(world.filesUnder('folder/drafts/').length, 0);
				assert.equal(world.files.has('folder/tiddlers/Hello Note.json'), false);

				// Code and snapshot-only edits never write to tiddlers/ or drafts/ and trigger a silent snapshot.
				const snapshotsBefore = tab.autosaves.length;
				tab.wiki.addTiddler({ title: '$:/custom/macro.js', type: 'application/javascript', 'module-type': 'macro', text: 'exports.name = "x";' });
				tab.wiki.addTiddler({ title: '$:/custom/raw', tags: '$:/tags/RawMarkup', text: '<!-- raw -->' });
				tab.wiki.addTiddler({ title: '$:/config/SyncCustom', text: 'val' });
				await tab.flushAndWait();

				assert.ok(tab.autosaves.length > snapshotsBefore, 'code edit triggered immediate snapshot');
				const remaining = world.filesUnder('folder/tiddlers/');
				assert.equal(remaining.some(p => p.includes('macro') || p.includes('raw') || p.includes('SyncCustom')), false);

				// Deleting a code tiddler also triggers a snapshot.
				const snapshotsBeforeDelete = tab.autosaves.length;
				tab.wiki.deleteTiddler('$:/custom/macro.js');
				await tab.flushAndWait();
				assert.ok(tab.autosaves.length > snapshotsBeforeDelete, 'deleting code tiddler triggered immediate snapshot');
			} finally {
				tab.close();
			}
		});

		test('renders <head> manifest via $:/core/save/all after revision-mark, matching stored files', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk });
			try {
				await tab.flushAndWait();
				tab.wiki.addTiddler({ title: 'Alpha', text: 'first note' });
				tab.wiki.addTiddler({ title: "Draft of 'Beta'", text: 'draft note', 'draft.of': 'Beta', 'draft.title': 'Beta' });
				await tab.flushAndWait();

				const fullHtml = tab.wiki.renderTiddler('text/plain', '$:/core/save/all');
				const revIdx = fullHtml.indexOf('name="tw-nativesaver-revision"');
				const manIdx = fullHtml.indexOf('id="nativesaver-tiddlers-manifest"');
				const headEnd = fullHtml.indexOf('</head>');
				assert.ok(revIdx > 0 && manIdx > revIdx && manIdx < headEnd, 'manifest sits inside <head> after revision mark');

				const manifest = tab.formatMod.extractManifest(fullHtml);
				assert.ok(manifest && manifest.version === 1);
				assert.ok(manifest.tiddlers['Alpha.tid']);
				assert.equal(manifest.tiddlers['Alpha.tid'][0], 'Alpha');
				assert.match(manifest.tiddlers['Alpha.tid'][3], /^[0-9a-f]{32}$/);
				const draftEntries = Object.entries(manifest.drafts);
				assert.equal(draftEntries.length, 1);
				assert.equal(draftEntries[0][1][0], "Draft of 'Beta'");
			} finally {
				tab.close();
			}
		});

		test('detects per-tiddler edit conflict, neutralizes conflict copy, and adopts sameContent edits cleanly', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk });
			try {
				await tab.flushAndWait();
				tab.wiki.addTiddler({ title: 'Shared', text: 'v1' });
				await tab.flushAndWait();

				// Simulate another device editing folder/tiddlers/Shared.tid while this tab kept v1.
				world.writeFile('folder/tiddlers/Shared.tid', 'title: Shared\n\nfrom disk v2');

				tab.wiki.addTiddler({ title: 'Shared', text: 'local v2', tags: '$:/tags/PageTemplate PlainTag' });
				await tab.flushAndWait();

				const diskNow = tab.formatMod.deserializeTiddlerFile('Shared.tid', world.content('folder/tiddlers/Shared.tid'));
				assert.equal(diskNow.fields.text, 'from disk v2', 'disk copy is preserved');
				assert.equal(tab.wiki.getTiddlerText('Shared'), 'from disk v2', 'wiki loads disk copy');

				const conflictTitle = tab.wiki.allTitles().find(t => t.startsWith('Shared (conflict '));
				assert.ok(conflictTitle, 'conflict copy created in wiki');
				const copy = tab.wiki.getTiddler(conflictTitle);
				assert.equal(copy.fields['conflict-of'], 'Shared');
				assert.equal(copy.fields.text, 'local v2');
				assert.equal(copy.fields['conflict-tags'], '$:/tags/PageTemplate');
				assert.deepEqual(copy.fields.tags, ['PlainTag']);
				assert.ok(tab.alerts().length >= 1, 'alert displayed for conflict');

				// Also test makeConflictCopy neutralization for module-type / plugin-type directly.
				const codeCopy = tab.conflictsMod.makeConflictCopy(
					new $tw.Tiddler({ title: '$:/my/mod', 'module-type': 'macro', 'plugin-type': 'theme', tags: '$:/tags/StartupAction UserTag', text: 'x' }),
					() => false,
					new Date('2026-12-11T15:02:31Z')
				);
				assert.equal(codeCopy.fields['module-type'], undefined);
				assert.equal(codeCopy.fields['plugin-type'], undefined);
				assert.equal(codeCopy.fields['conflict-module-type'], 'macro');
				assert.equal(codeCopy.fields['conflict-plugin-type'], 'theme');
				assert.equal(codeCopy.fields['conflict-tags'], '$:/tags/StartupAction');
				assert.deepEqual(codeCopy.fields.tags, ['UserTag']);

				// Bookkeeping-only difference (modified/revision changed on disk) produces no conflict copy.
				const beforeCount = tab.wiki.allTitles().filter(t => t.includes('(conflict ')).length;
				world.writeFile('folder/tiddlers/Shared.tid', 'title: Shared\nmodified: 20261211000000000\nrevision: external-rev\n\nfrom disk v2');
				tab.wiki.addTiddler({ title: 'Shared', modified: '20261211120000000', text: 'from disk v2' });
				await tab.flushAndWait();
				const afterCount = tab.wiki.allTitles().filter(t => t.includes('(conflict ')).length;
				assert.equal(afterCount, beforeCount, 'no new conflict copy for sameContent');
			} finally {
				tab.close();
			}
		});

		test('tracks draft base revisions across commits, cancels, and renames, and detects external deletes', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk });
			try {
				await tab.flushAndWait();
				tab.wiki.addTiddler({ title: 'Doc', text: 'base v1' });
				await tab.flushAndWait();

				// 1. Open draft at base v1, external change to base v2 on disk, commit draft -> conflict against v1!
				tab.wiki.addTiddler({ title: "Draft of 'Doc'", text: 'draft edit', 'draft.of': 'Doc', 'draft.title': 'Doc' });
				await tab.flushAndWait();
				world.writeFile('folder/tiddlers/Doc.tid', 'title: Doc\n\ndisk v2 while drafting');

				tab.wiki.addTiddler({ title: 'Doc', text: 'draft edit' });
				tab.wiki.deleteTiddler("Draft of 'Doc'");
				await tab.flushAndWait();

				assert.equal(tab.wiki.getTiddlerText('Doc'), 'disk v2 while drafting');
				assert.ok(tab.wiki.allTitles().some(t => t.startsWith('Doc (conflict ')), 'draft commit detected stale base hash');

				// 2. Cancelling a draft discards its base revision; clean edit afterward succeeds without conflict.
				tab.wiki.addTiddler({ title: "Draft of 'Doc'", text: 'abandoned', 'draft.of': 'Doc', 'draft.title': 'Doc' });
				await tab.flushAndWait();
				tab.wiki.deleteTiddler("Draft of 'Doc'");
				await tab.flushAndWait();
				assert.equal(world.filesUnder('folder/drafts/').length, 0);

				tab.wiki.addTiddler({ title: 'Doc', text: 'clean v3' });
				await tab.flushAndWait();
				assert.ok(world.content('folder/tiddlers/Doc.tid').includes('clean v3'));

				// 3. Renaming Old -> New via draft when Old.tid changed externally refuses to delete Old.tid and restores disk Old.
				tab.wiki.addTiddler({ title: 'Old', text: 'old v1' });
				await tab.flushAndWait();
				tab.wiki.addTiddler({ title: "Draft of 'Old'", text: 'renamed body', 'draft.of': 'Old', 'draft.title': 'New' });
				await tab.flushAndWait();
				world.writeFile('folder/tiddlers/Old.tid', 'title: Old\n\nexternal update on Old');

				tab.wiki.addTiddler({ title: 'New', text: 'renamed body' });
				tab.wiki.deleteTiddler("Draft of 'Old'");
				tab.wiki.deleteTiddler('Old');
				await tab.flushAndWait();

				assert.ok(world.files.has('folder/tiddlers/Old.tid'), 'Old.tid preserved when externally changed');
				assert.equal(tab.wiki.getTiddlerText('Old'), 'external update on Old');
				assert.ok(world.files.has('folder/tiddlers/New.tid'), 'New.tid written');
				assert.ok(tab.alerts().length >= 2);

				// 4. Local edit when file was deleted externally: saves conflict copy, removes deleted title from wiki.
				tab.wiki.addTiddler({ title: 'EphemeralDisk', text: 'v1' });
				await tab.flushAndWait();
				world.files.delete('folder/tiddlers/EphemeralDisk.tid');
				tab.wiki.addTiddler({ title: 'EphemeralDisk', text: 'edited after external delete' });
				await tab.flushAndWait();

				assert.equal(tab.wiki.tiddlerExists('EphemeralDisk'), false, 'deleted title removed from wiki');
				assert.equal(world.files.has('folder/tiddlers/EphemeralDisk.tid'), false, 'no resurrected original file');
				const delCopy = tab.wiki.allTitles().find(t => t.startsWith('EphemeralDisk (conflict '));
				assert.ok(delCopy, 'user edit preserved as conflict copy');
				assert.equal(tab.wiki.getTiddlerText(delCopy), 'edited after external delete');

				// 5. Local delete when file changed on disk: refuses to delete disk file and restores disk content.
				tab.wiki.addTiddler({ title: 'ToDelete', text: 'v1' });
				await tab.flushAndWait();
				world.writeFile('folder/tiddlers/ToDelete.tid', 'title: ToDelete\n\nkept from other device');
				tab.wiki.deleteTiddler('ToDelete');
				await tab.flushAndWait();

				assert.ok(world.files.has('folder/tiddlers/ToDelete.tid'));
				assert.equal(tab.wiki.getTiddlerText('ToDelete'), 'kept from other device');
			} finally {
				tab.close();
			}
		});

		test('reconciles sync-tool conflicted copies and cleans up duplicate identical files', async () => {
			const { world, url, onDisk } = backend.makeWorld(w => {
				w.dirs.add('folder/tiddlers');
				w.writeFile('folder/tiddlers/Note.tid', 'title: Note\n\ncanonical text');
				w.writeFile("folder/tiddlers/Note (Laptop's conflicted copy 2026-12-11).tid", 'title: Note\n\ndropbox conflict');
				w.writeFile('folder/tiddlers/Other.tid', 'title: Other\n\nother text');
				w.writeFile('folder/tiddlers/Other.sync-conflict-20261211-150231-DEV1.tid', 'title: Other\n\nsyncthing conflict');
				w.writeFile('folder/tiddlers/Same.tid', 'title: Same\n\nsame body');
				w.writeFile('folder/tiddlers/Same (SFConflict user@example 2026-12-11).tid', 'title: Same\nmodified: 20261211120000000\n\nsame body');
				// Arbitrary second filename deserializing to an already-claimed title.
				w.writeFile('folder/tiddlers/Extra-copy.tid', 'title: Note\n\narbitrary duplicate');
			});

			const tab = openAdaptorTab({
				world,
				url,
				autoPick: onDisk,
				tiddlers: [
					{ title: 'Note', text: 'canonical text' },
					{ title: 'Other', text: 'other text' },
					{ title: 'Same', text: 'same body' }
				]
			});
			try {
				await tab.flushAndWait();

				const filesNow = world.filesUnder('folder/tiddlers/');
				assert.equal(filesNow.some(p => p.includes('conflicted copy') || p.includes('sync-conflict') || p.includes('SFConflict') || p.endsWith('Extra-copy.tid')), false, 'raw sync conflict files removed after conversion');
				assert.equal(tab.wiki.getTiddlerText('Note'), 'canonical text');
				assert.equal(tab.wiki.getTiddlerText('Other'), 'other text');

				const noteConflicts = tab.wiki.allTitles().filter(t => t.startsWith('Note (conflict '));
				assert.equal(noteConflicts.length, 2, 'both Note conflict files preserved as separate conflict tiddlers');
				const otherConflicts = tab.wiki.allTitles().filter(t => t.startsWith('Other (conflict '));
				assert.equal(otherConflicts.length, 1);
				const sameConflicts = tab.wiki.allTitles().filter(t => t.startsWith('Same (conflict '));
				assert.equal(sameConflicts.length, 0, 'identical sameContent duplicate removed silently');
				assert.ok(tab.alerts().length >= 1);
			} finally {
				tab.close();
			}
		});
	});

	test('on disk before user click: queues edits while !isReady() and flushes when askForWikiFolder() grants access', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.nextPicks = ['folder'];
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		const tab = openAdaptorTab({ world, url: 'file:///home/me/folder/wiki.html', autoPick: false });
		try {
			await tab.saver.ready;
			assert.equal(tab.adaptor.isActive(), true);
			assert.equal(tab.adaptor.isReady(), false);

			tab.wiki.addTiddler({ title: 'QueuedBeforeClick', text: 'waiting for folder' });
			await sleep(30);
			assert.equal(world.files.has('folder/tiddlers/QueuedBeforeClick.tid'), false, 'cannot write before folder click');
			assert.equal(tab.syncer.isDirty(), true, 'syncer keeps edit queued');

			world.activation = true;
			const ok = await tab.folderMod.askForWikiFolder();
			assert.equal(ok, true);
			await tab.flushAndWait();

			assert.equal(tab.adaptor.isReady(), true);
			assert.ok(world.files.has('folder/tiddlers/QueuedBeforeClick.tid'));
			assert.equal(tab.syncer.isDirty(), false);
		} finally {
			tab.close();
		}
	});

	test('encrypted wiki writes no plaintext tiddler/draft files, omits <head> manifest, and falls back to single-file save', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.nextPicks = ['folder'];
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		const tab = openAdaptorTab({ world, url: 'file:///home/me/folder/wiki.html', autoPick: true });
		try {
			await tab.flushAndWait();
			tab.wiki.addTiddler({ title: 'PlainBefore', text: 'ok' });
			await tab.flushAndWait();
			assert.ok(world.files.has('folder/tiddlers/PlainBefore.tid'));

			// Turn on encryption.
			tab.tw.crypto.setPassword('secret');
			tab.wiki.addTiddler({ title: 'SecretNote', text: 'private' });
			await tab.flushAndWait();

			assert.equal(world.files.has('folder/tiddlers/SecretNote.tid'), false);
			assert.equal(tab.adaptor.isActive(), false);
			const html = tab.renderHtml();
			assert.equal(tab.formatMod.extractManifest(html), null, 'no manifest script in encrypted wiki');
			const fullEncryptedHtml = tab.wiki.renderTiddler('text/plain', '$:/core/save/all');
			assert.equal(tab.formatMod.extractManifest(fullEncryptedHtml), null, '$:/core/save/all omits <head> manifest when encrypted');
			assert.equal(fullEncryptedHtml.includes('nativesaver-tiddlers-manifest'), false);
			assert.ok(fullEncryptedHtml.includes('encryptedStoreArea'), '$:/core/save/all renders encrypted store area');
			assert.ok(tab.autosaves.length > 0 || world.content('folder/wiki.html').includes('SecretNote'), 'falls back to wiki file save');
		} finally {
			tab.close();
		}
	});

	test('single-file-only PUT server (like TiddlyStow v2): adaptor turns inactive and falls back to single wiki PUT', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.served = 'folder';
		world.putServer = { tiddlers: false, etags: true, listing: true };
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		const tab = openAdaptorTab({ world, url: 'https://example.com/folder/wiki.html', autoPick: false });
		try {
			await tab.flushAndWait();
			assert.equal(tab.adaptor.isActive(), false);
			assert.equal(tab.adaptor.isReady(), true);

			tab.wiki.addTiddler({ title: 'SingleFileNote', text: 'saved in html' });
			await tab.flushAndWait();

			assert.equal(world.filesUnder('folder/tiddlers/').length, 0);
			assert.ok(world.content('folder/wiki.html').includes('SingleFileNote'));
		} finally {
			tab.close();
		}
	});

	test('TabSync over http(s): follower skips duplicate writes and adopts peer file revision so next edit saves without conflict', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.served = 'folder';
		world.putServer = { tiddlers: true, etags: true, listing: true };
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));

		const tabA = openAdaptorTab({ world, url: 'https://me.github.io/loader/w/folder/wiki.html', autoPick: false });
		const tabB = openAdaptorTab({ world, url: 'https://me.github.io/loader/w/folder/wiki.html', autoPick: false });
		try {
			await tabA.flushAndWait();
			await tabB.flushAndWait();

			tabA.wiki.addTiddler({ title: 'SyncedNote', text: 'from A' });
			await tabA.flushAndWait();
			await until(() => tabB.wiki.getTiddlerText('SyncedNote') === 'from A', 'Tab B receives SyncedNote');
			await tabB.flushAndWait();
			assert.equal(tabB.alerts().length, 0);

			// Now Tab B edits the same note: should overwrite cleanly using adopted hash/etag with no conflict copy.
			tabB.wiki.addTiddler({ title: 'SyncedNote', text: 'edited by B' });
			await tabB.flushAndWait();

			assert.equal(tabB.alerts().length, 0);
			assert.equal(tabB.wiki.allTitles().filter(t => t.includes('(conflict ')).length, 0);
			assert.ok(world.content('folder/tiddlers/SyncedNote.tid').includes('edited by B'));
		} finally {
			tabA.close();
			tabB.close();
		}
	});
});
