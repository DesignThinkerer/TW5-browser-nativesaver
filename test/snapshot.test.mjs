// Native Saver plumbing for tiddler files (#286 Step 3, batch 2):
// - asking for the folder on a click (askForWikiFolder, onFolderReady);
// - silent background snapshots every few minutes and when the tab is hidden;
// - snapshot conflicts counting only when code/snapshot-only tiddlers differ.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrowser, createWiki, DIALOG, moduleLoader, reopen, save, savedOnce, SETTINGS, startSaver, status, STATUS, wikiPage, World } from './harness.mjs';

const require = createRequire(import.meta.url);

const CORES = [
	{ label: 'current TiddlyWiki', pkg: 'tiddlywiki' },
	{ label: 'tiddlywiki-oldest', pkg: 'tiddlywiki-oldest' }
];

const store = tiddlers => '<script class="tiddlywiki-tiddler-store" type="application/json">'
	+ JSON.stringify(tiddlers).replace(/</g, '\\u003C') + '</script>';
const savedFields = tiddler => tiddler.getFieldStrings();

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (done, what) => {
	for (let i = 0; i < 200 && !done(); i++) {
		await sleep(5);
	}
	assert.ok(done(), what);
};

async function bootCore(pkg) {
	const folder = mkdtempSync(join(tmpdir(), 'nativesaver-snapshot-'));
	writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: [] }));
	const $tw = require(pkg).TiddlyWiki();
	$tw.boot.argv = [folder];
	await new Promise(resolve => $tw.boot.boot(resolve));
	return { $tw, folder };
}

for (const core of CORES) describe('tiddler-files saver plumbing, on ' + core.label, () => {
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

	// Opens a real $tw.Wiki wired to a realistic SaverHandler (rendering a JSON store page with a
	// fresh revision mark at each save, and calling alert() if the saver reports an error).
	function openRealTab({
		world = new World(),
		url = 'file:///home/me/folder/wiki.html',
		revision = 'r1',
		indexedDB,
		settings = { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes' },
		tiddlers = [{ title: 'Note A', text: 'initial A' }]
	} = {}) {
		const browser = createBrowser({ world, url, revision, indexedDB });
		Object.assign(browser.window.$tw, { Tiddler: $tw.Tiddler, wiki: $tw.wiki });
		browser.window.$tw.utils.stringifyList = $tw.utils.stringifyList;

		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: SETTINGS, ...createWiki(settings).settings });
		for (const item of tiddlers) {
			wiki.addTiddler(item);
		}

		let revCounter = 10;
		const renderSnapshot = (mark = 'r' + (++revCounter)) => {
			const list = [];
			wiki.each((tiddler, title) => {
				if (!title.startsWith('$:/temp/') && !title.startsWith('$:/state/') && title !== '$:/StoryList' && title !== '$:/HistoryList') {
					list.push(savedFields(tiddler));
				}
			});
			return wikiPage(store(list), mark);
		};

		let saverRef = null;
		const autosaves = [];
		const notifications = [];
		const saverHandler = {
			numChanges: 0,
			updateDirtyStatus() {},
			saveWiki(options = {}) {
				const method = options.method || 'save';
				if (method === 'autosave' && wiki.getTiddlerText('$:/config/AutoSave', 'yes') !== 'yes') {
					return false;
				}
				const text = renderSnapshot();
				if (method === 'autosave') {
					autosaves.push(text);
				}
				return saverRef.save(text, method, err => {
					if (err) {
						browser.window.alert('Error while saving:\n\n' + err);
					} else {
						saverHandler.numChanges = 0;
						notifications.push('saved');
					}
				});
			}
		};
		browser.window.$tw.saverHandler = saverHandler;
		browser.window.$tw.rootWidget.addEventListener('tm-save-wiki', () => {
			saverHandler.saveWiki({ method: 'save' });
			return false;
		});

		const { saverModule, saver, load } = startSaver(browser, wiki);
		saverRef = saver;
		const folderMod = load('folder.js');
		const mergeMod = load('merge.js');
		const shown = () => (wiki.getTiddler(STATUS) || { fields: {} }).fields;

		const htmlWith = (extraTiddlers, mark, removedTitles = []) => {
			const removed = new Set(removedTitles);
			const byTitle = new Map();
			wiki.each((tiddler, title) => {
				if (!removed.has(title) && !title.startsWith('$:/temp/') && !title.startsWith('$:/state/')) {
					byTitle.set(title, savedFields(tiddler));
				}
			});
			for (const item of extraTiddlers) {
				byTitle.set(item.title, savedFields(new $tw.Tiddler(item)));
			}
			return wikiPage(store([...byTitle.values()]), mark);
		};

		return { world, browser, wiki, saverModule, saver, load, folderMod, mergeMod, saverHandler, autosaves, notifications, renderSnapshot, htmlWith, shown };
	}

	describe('asking for the wiki folder on a click', () => {
		test('askForWikiFolder() switches from one-file mode to the folder, runs onFolderReady before saving, and saves the reconciled tiddlers', async () => {
			const world = new World();
			world.dirs.add('folder');
			world.nextPicks = ['folder'];
			const initial = wikiPage(store([
				{ title: SETTINGS, ...createWiki({ 'save-style': 'single-file' }).settings },
				{ title: 'Note A', text: 'in snapshot' }
			]), 'r1');
			world.writeFile('folder/wiki.html', initial);

			const tab = openRealTab({
				world, revision: 'r1',
				settings: { 'save-style': 'single-file' },
				tiddlers: [{ title: 'Note A', text: 'in snapshot' }]
			});
			await tab.saver.ready;

			const events = [];
			tab.folderMod.registerTiddlerFiles({
				isActive: () => true,
				async onFolderReady({ picked }) {
					events.push({ picked, hasStorage: Boolean(await tab.folderMod.wikiStorage()) });
					tab.wiki.addTiddler({ title: 'From Folder', text: 'loaded before snapshot' });
				}
			});

			const ready = await tab.folderMod.askForWikiFolder();
			await tab.saver.idle();
			assert.equal(ready, true);
			assert.equal(tab.wiki.getTiddler(SETTINGS).fields['save-style'], 'single-file-folder');
			assert.deepEqual(events, [{ picked: true, hasStorage: true }]);
			assert.equal(tab.shown().state, 'ready');
			const savedTiddlers = tab.mergeMod.fileTiddlers(world.content('folder/wiki.html'));
			assert.equal(savedTiddlers.get('From Folder')?.fields.text, 'loaded before snapshot');
		});

		test('on a remembered folder needing permission, askForWikiFolder() prompts for permission (no picker) and skips rewriting the snapshot when onFolderReady returns false', async () => {
			const world = new World();
			world.dirs.add('folder');
			world.nextPicks = ['folder'];
			const first = openRealTab({ world, settings: { 'save-style': 'single-file-version-backup', 'allow-indexedDB?': 'yes' } });
			await first.saver.ready;
			first.saverHandler.saveWiki({ method: 'save' });
			await first.saver.idle();
			const onDisk = world.content('folder/wiki.html');
			const diskRev = first.load('conflict.js').textRevision(onDisk);

			world.permission = 'prompt';
			const second = openRealTab({
				world, indexedDB: first.browser.indexedDB, revision: diskRev,
				settings: { 'save-style': 'single-file-version-backup', 'allow-indexedDB?': 'yes' }
			});
			await second.saver.ready;
			assert.equal(second.shown().state, 'allow');

			let readyCalls = 0;
			second.folderMod.registerTiddlerFiles({
				isActive: () => true,
				async onFolderReady({ picked }) {
					assert.equal(picked, false);
					assert.ok(await second.folderMod.wikiStorage());
					readyCalls++;
					return false;
				}
			});

			world.events.length = 0;
			const ok = await second.folderMod.askForWikiFolder();
			await second.saver.idle();
			assert.equal(ok, true);
			assert.equal(readyCalls, 1);
			assert.equal(world.pickerCalls.length, 1, 'no directory picker opened');
			assert.equal(world.permissionRequests, 1);
			assert.equal(second.wiki.getTiddler(SETTINGS).fields['save-style'], 'single-file-version-backup', 'kept backup style');
			assert.equal(second.shown().state, 'ready');
			assert.deepEqual(world.events, [], 'skipped redundant 20 MB rewrite when nothing changed');
			assert.equal(world.content('folder/wiki.html'), onDisk);
		});

		test('declining Chrome permission in askForWikiFolder() opens no modal and calls no onFolderReady; picking the right folder replaces a wrong folder', async () => {
			const world = new World();
			world.dirs.add('folder');
			world.dirs.add('wrong');
			world.nextPicks = ['folder'];
			const first = openRealTab({ world });
			await first.saver.ready;
			first.saverHandler.saveWiki({ method: 'save' });
			await first.saver.idle();
			const diskRev = first.load('conflict.js').textRevision(world.content('folder/wiki.html'));

			world.permission = 'prompt';
			world.answerToPrompt = 'denied';
			const second = openRealTab({ world, indexedDB: first.browser.indexedDB, revision: diskRev });
			await second.saver.ready;
			let called = 0;
			second.folderMod.registerTiddlerFiles({ isActive: () => true, async onFolderReady() { called++; } });
			assert.equal(await second.folderMod.askForWikiFolder(), false);
			assert.equal(called, 0);
			assert.equal(second.shown().state, 'allow');
			assert.deepEqual(world.modals, []);

			// If the user previously picked `wrong` (which has no wiki.html for this page, so wikiStorage() is null),
			// askForWikiFolder() opens the folder picker so they can select `folder`.
			world.permission = 'granted';
			world.answerToPrompt = 'granted';
			world.writeFile('wrong/other.html', wikiPage('other', 'r0'));
			const third = openRealTab({ world, revision: diskRev });
			await third.saver.ready;
			world.nextPicks = ['wrong', 'folder'];
			world.confirmAnswer = true;
			await third.saver.chooseFile();
			await third.saver.idle();
			// In `wrong`, file:///home/me/folder/wiki.html exists only if created: delete wrong/wiki.html so pageIsIn is false.
			world.files.delete('wrong/wiki.html');
			assert.equal(await third.folderMod.wikiStorage(), null);
			assert.equal(await third.folderMod.askForWikiFolder(), true);
			assert.ok(await third.folderMod.wikiStorage());
		});

		test('on a code conflict in the folder, clicking "Allow saving" or askForWikiFolder() stops in conflict without running onFolderReady or overwriting', async () => {
			const world = new World();
			world.dirs.add('folder');
			world.nextPicks = ['folder'];
			const first = openRealTab({ world });
			await first.saver.ready;
			first.saverHandler.saveWiki({ method: 'save' });
			await first.saver.idle();
			const diskRev = first.load('conflict.js').textRevision(world.content('folder/wiki.html'));

			const withPlugin = first.htmlWith([
				{ title: '$:/plugins/example/extra', 'plugin-type': 'plugin', type: 'application/json', text: '{"tiddlers":{}}' }
			], 'r99');
			world.writeFile('folder/wiki.html', withPlugin);
			world.permission = 'prompt';

			const second = openRealTab({ world, indexedDB: first.browser.indexedDB, revision: diskRev });
			await second.saver.ready;
			let readyCalled = 0;
			second.folderMod.registerTiddlerFiles({ isActive: () => true, async onFolderReady() { readyCalled++; } });

			assert.equal(await second.folderMod.askForWikiFolder(), false);
			await second.saver.idle();
			assert.equal(readyCalled, 0);
			assert.equal(second.shown().state, 'conflict');
			assert.equal(world.content('folder/wiki.html'), withPlugin);
		});

		test('cancelling askForWikiFolder() in one-file mode keeps "Save to" and the current file status untouched', async () => {
			// 1. Before any file is chosen:
			const freshWorld = new World();
			freshWorld.nextPicks = ['cancel'];
			const fresh = openRealTab({
				world: freshWorld,
				url: 'file:///home/me/wiki.html',
				settings: { 'save-style': 'single-file' }
			});
			await fresh.saver.ready;
			assert.equal(await fresh.folderMod.askForWikiFolder(), false);
			assert.equal(fresh.wiki.getTiddler(SETTINGS).fields['save-style'], 'single-file');
			assert.equal(fresh.shown().state, 'choose');

			// 2. While saving to a single file already:
			const fileWorld = new World();
			fileWorld.nextPicks = ['wiki.html', 'cancel'];
			const inFile = openRealTab({
				world: fileWorld,
				url: 'file:///home/me/wiki.html',
				settings: { 'save-style': 'single-file' }
			});
			await inFile.saver.ready;
			inFile.saverHandler.saveWiki({ method: 'save' });
			await inFile.saver.idle();
			assert.equal(inFile.shown().state, 'ready');
			assert.equal(inFile.shown().file, 'wiki.html');
			assert.equal(await inFile.folderMod.askForWikiFolder(), false);
			assert.equal(inFile.wiki.getTiddler(SETTINGS).fields['save-style'], 'single-file');
			assert.equal(inFile.shown().state, 'ready');
			assert.equal(inFile.shown().file, 'wiki.html');

			// 3. Even when an old deleted folder handle sits in IndexedDB:
			const seedWorld = new World();
			seedWorld.dirs.add('gone');
			seedWorld.nextPicks = ['gone'];
			const seeded = openRealTab({ world: seedWorld, settings: { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes' } });
			await seeded.saver.ready;
			seeded.saverHandler.saveWiki({ method: 'save' });
			await seeded.saver.idle();
			seedWorld.dirs.delete('gone');
			seedWorld.files.delete('gone/wiki.html');
			seedWorld.nextPicks = ['cancel'];
			const reopened = openRealTab({
				world: seedWorld,
				indexedDB: seeded.browser.indexedDB,
				url: 'file:///home/me/wiki.html',
				settings: { 'save-style': 'single-file', 'allow-indexedDB?': 'yes' }
			});
			await reopened.saver.ready;
			assert.equal(await reopened.folderMod.askForWikiFolder(), false);
			assert.equal(reopened.wiki.getTiddler(SETTINGS).fields['save-style'], 'single-file');
			assert.equal(reopened.shown().state, 'choose');
		});

		test('a snapshot cannot run while onFolderReady is still reconciling the folder', async () => {
			const world = new World();
			world.dirs.add('folder');
			world.nextPicks = ['folder'];
			const initial = wikiPage(store([
				{ title: SETTINGS, ...createWiki({ 'save-style': 'single-file' }).settings },
				{ title: 'Note A', text: 'in snapshot' }
			]), 'r1');
			world.writeFile('folder/wiki.html', initial);

			const tab = openRealTab({
				world, revision: 'r1',
				settings: { 'save-style': 'single-file' },
				tiddlers: [{ title: 'Note A', text: 'in snapshot' }]
			});
			await tab.saver.ready;

			let enteredReady, releaseReady;
			const inHook = new Promise(resolve => { enteredReady = resolve; });
			const waitHook = new Promise(resolve => { releaseReady = resolve; });
			tab.folderMod.registerTiddlerFiles({
				isActive: () => true,
				async onFolderReady() {
					enteredReady();
					await waitHook;
					tab.wiki.addTiddler({ title: 'From Folder', text: 'reconciled' });
				}
			});

			const asking = tab.folderMod.askForWikiFolder();
			await inHook;
			assert.notEqual(tab.shown().state, 'ready', 'not ready until onFolderReady completes');
			tab.browser.hidePage();
			assert.equal(await tab.folderMod.saveSnapshot(), false, 'background snapshot blocked during onFolderReady');
			assert.equal(tab.autosaves.length, 0);
			assert.equal(world.content('folder/wiki.html'), initial);

			releaseReady();
			assert.equal(await asking, true);
			await tab.saver.idle();
			assert.equal(tab.shown().state, 'ready');
			assert.equal(tab.mergeMod.fileTiddlers(world.content('folder/wiki.html')).get('From Folder')?.fields.text, 'reconciled');
		});
	});

	describe('silent background snapshots on timer and hidden tab', () => {
		test('writes a snapshot after the interval (not postponed by continuous edits) and when the tab is hidden, ignoring ephemeral changes', async () => {
			const world = new World();
			world.dirs.add('folder');
			world.nextPicks = ['folder'];
			const tab = openRealTab({ world });
			await tab.saver.ready;
			tab.saverHandler.saveWiki({ method: 'save' });
			await tab.saver.idle();
			tab.autosaves.length = 0;

			let intervalMs = 60;
			const unregister = tab.folderMod.registerTiddlerFiles({
				isActive: () => true,
				snapshotIntervalMs: () => intervalMs
			});
			try {
				// Ephemeral edits never trigger a snapshot.
				tab.wiki.addTiddler({ title: '$:/StoryList', list: '[[Note A]]' });
				tab.wiki.addTiddler({ title: '$:/state/tab', text: '1' });
				tab.wiki.addTiddler({ title: '$:/temp/foo', text: 'bar' });
				tab.wiki.addTiddler({ title: '$:/HistoryList', text: '[]' });
				// Nor does a shadow tiddler of a plugin, e.g. $:/info/ at each resize of the window: TiddlyWiki
				// has such events since 5.4 only.
				if (core.pkg === 'tiddlywiki') {
					tab.wiki.enqueueTiddlerEvent('$:/info/browser/window/system/main/inner/width', false, true);
				}
				await sleep(90);
				assert.equal(tab.autosaves.length, 0);
				tab.browser.hidePage();
				await tab.saver.idle();
				assert.equal(tab.autosaves.length, 0, 'hiding clean tab writes nothing');
				tab.browser.showPage();

				// Content edit schedules the periodic snapshot; further edits before the deadline do not push it out.
				tab.wiki.addTiddler({ title: 'Note A', text: 'edit 1' });
				await sleep(25);
				tab.wiki.addTiddler({ title: 'Note A', text: 'edit 2' });
				await until(() => tab.autosaves.length === 1, 'periodic snapshot fired');
				await tab.saver.idle();
				assert.equal(tab.mergeMod.fileTiddlers(world.content('folder/wiki.html')).get('Note A').fields.text, 'edit 2');

				// Hiding the tab writes immediately when dirty (even for a same-tick edit before TiddlyWiki's nextTick change event), and clears the timer.
				intervalMs = 5000;
				tab.wiki.addTiddler({ title: 'Note B', text: 'written before switching tabs' });
				tab.browser.hidePage();
				await tab.saver.idle();
				assert.equal(tab.autosaves.length, 2);
				assert.equal(tab.mergeMod.fileTiddlers(world.content('folder/wiki.html')).get('Note B').fields.text, 'written before switching tabs');

				// Hiding again without new changes does not write a second time.
				tab.browser.showPage();
				tab.browser.hidePage();
				await tab.saver.idle();
				assert.equal(tab.autosaves.length, 2);
			} finally {
				unregister();
			}
		});

		test('a snapshot never opens a picker, permission prompt, confirm, modal dialog or browser alert when not ready or when a write fails', async () => {
			// 1. Before a folder is chosen ("choose"): does not render or open a picker/modal.
			const unchosenWorld = new World();
			const unchosen = openRealTab({ world: unchosenWorld });
			await unchosen.saver.ready;
			const stopUnchosen = unchosen.folderMod.registerTiddlerFiles({ isActive: () => true, snapshotIntervalMs: () => 20 });
			unchosen.wiki.addTiddler({ title: 'Note A', text: 'dirty while unchosen' });
			await sleep(50);
			unchosen.browser.hidePage();
			assert.equal(await unchosen.folderMod.saveSnapshot(), false);
			assert.equal(unchosen.autosaves.length, 0, 'did not render 20 MB while unchosen');
			assert.equal(unchosenWorld.pickerCalls.length, 0);
			assert.deepEqual(unchosenWorld.modals, []);
			stopUnchosen();

			// 2. Ready before render, then permission revoked or disk error during the write: no prompt, no modal, no alert().
			const world = new World();
			world.dirs.add('folder');
			world.nextPicks = ['folder'];
			const tab = openRealTab({ world });
			await tab.saver.ready;
			tab.saverHandler.saveWiki({ method: 'save' });
			await tab.saver.idle();
			const stop = tab.folderMod.registerTiddlerFiles({ isActive: () => true, snapshotIntervalMs: () => 600000 });
			try {
				world.permission = 'prompt';
				world.activation = false;
				world.modals.length = 0;
				assert.equal(await tab.folderMod.saveSnapshot(), false);
				assert.equal(world.permissionRequests, 0);
				assert.deepEqual(world.modals, [], 'no modal dialog on revoked permission');
				assert.equal(tab.shown().state, 'allow');

				// Restore ready state, then trigger a disk write failure (which normally calls callback(err) -> alert()).
				world.permission = 'granted';
				tab.saverHandler.saveWiki({ method: 'save' });
				await tab.saver.idle();
				assert.equal(tab.shown().state, 'ready');
				world.failNextWrite = true;
				world.modals.length = 0;
				assert.equal(await tab.folderMod.saveSnapshot(), false, 'no alert() thrown on disk failure');
				assert.equal(tab.shown().state, 'error');
				assert.deepEqual(world.modals, []);
			} finally {
				stop();
			}
		});

		test('respects $:/config/AutoSave: disables background snapshots while off, keeps manual saves working, and resumes when turned back on', async () => {
			const world = new World();
			world.dirs.add('folder');
			world.nextPicks = ['folder'];
			const tab = openRealTab({ world });
			await tab.saver.ready;
			tab.saverHandler.saveWiki({ method: 'save' });
			await tab.saver.idle();
			tab.autosaves.length = 0;

			const stop = tab.folderMod.registerTiddlerFiles({ isActive: () => true, snapshotIntervalMs: () => 25 });
			try {
				tab.wiki.addTiddler({ title: '$:/config/AutoSave', text: 'no' });
				tab.wiki.addTiddler({ title: 'Note A', text: 'edited while autosave off' });
				await sleep(60);
				assert.equal(tab.autosaves.length, 0);
				tab.browser.hidePage();
				assert.equal(await tab.folderMod.saveSnapshot(), false);
				await tab.saver.idle();
				assert.equal(tab.autosaves.length, 0);

				// Manual save still writes the snapshot.
				tab.browser.window.$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
				await tab.saver.idle();
				assert.equal(tab.autosaves.length, 0);
				assert.equal(tab.mergeMod.fileTiddlers(world.content('folder/wiki.html')).get('Note A')?.fields.text, 'edited while autosave off');

				// Re-enabling $:/config/AutoSave resumes background snapshots on new edits.
				tab.browser.showPage();
				tab.wiki.addTiddler({ title: '$:/config/AutoSave', text: 'yes' });
				tab.wiki.addTiddler({ title: 'Note B', text: 'edited after autosave on' });
				await until(() => tab.autosaves.length === 1, 'snapshot resumes once AutoSave is re-enabled');
				await tab.saver.idle();
				assert.equal(tab.mergeMod.fileTiddlers(world.content('folder/wiki.html')).get('Note B')?.fields.text, 'edited after autosave on');
			} finally {
				stop();
			}
		});

		test('recreating the saver on the same wiki detaches the previous folder change listener', async () => {
			const world = new World();
			world.dirs.add('folder');
			world.nextPicks = ['folder'];
			const tab = openRealTab({ world });
			await tab.saver.ready;

			const removed = [];
			const origRemove = tab.wiki.removeEventListener.bind(tab.wiki);
			tab.wiki.removeEventListener = (type, listener) => {
				if (type === 'change') {
					removed.push(listener);
				}
				return origRemove(type, listener);
			};

			const beforeListeners = [...tab.wiki.eventListeners.change];
			const recreated = tab.saverModule.create(tab.wiki);
			await recreated.ready;
			assert.equal(removed.length, 1, 'previous folder.js change listener was removed');
			assert.equal(beforeListeners.includes(removed[0]), true, 'removed listener was registered on wiki');
			assert.equal(tab.wiki.eventListeners.change.includes(removed[0]), false, 'stale listener is gone from wiki');

			// Also without removeEventListener: stale listeners ignore events once replaced by another wiki.
			const oldListeners = [];
			const oldWiki = {
				...createWiki({ 'save-style': 'single-file-folder' }),
				addEventListener(type, fn) {
					if (type === 'change') {
						oldListeners.push(fn);
					}
				}
			};
			const newWiki = createWiki({ 'save-style': 'single-file-folder' });
			const stubSource = w => ({
				wiki: w,
				location: () => null,
				isThisPage: async () => false,
				server: async () => null,
				canTakeSnapshot: () => true,
				armSnapshot: done => done(true),
				clearArmedSnapshot: () => {}
			});
			const stopBridge = tab.folderMod.registerTiddlerFiles({ isActive: () => true, snapshotIntervalMs: () => 20 });
			try {
				tab.folderMod.provideWikiFolder(stubSource(oldWiki));
				tab.folderMod.provideWikiFolder(stubSource(newWiki));
				oldWiki.addTiddler({ title: 'Stale Note', text: 'ignored' });
				let snapshotRuns = 0;
				tab.browser.window.$tw.saverHandler = {
					saveWiki() {
						snapshotRuns++;
						return true;
					}
				};
				for (const fn of oldListeners) {
					fn({ 'Stale Note': { modified: true } });
				}
				await sleep(50);
				assert.equal(snapshotRuns, 0);
			} finally {
				stopBridge();
			}
		});
	});

	describe('a conflict on the snapshot counts only when code differs', () => {
		test('in a folder: content-only changes in the HTML file do not block startup, tab focus or saving, while code or setting changes do', async () => {
			const world = new World();
			world.dirs.add('folder');
			world.nextPicks = ['folder'];
			const tab = openRealTab({
				world,
				settings: { 'save-style': 'single-file-version-backup', 'minutes-between-backups': '0', 'allow-indexedDB?': 'yes' }
			});
			await tab.saver.ready;
			const stop = tab.folderMod.registerTiddlerFiles({ isActive: () => true });
			try {
				tab.saverHandler.saveWiki({ method: 'save' });
				await tab.saver.idle();
				assert.equal(tab.shown().state, 'ready');

				// Another tab or sync tool updates wiki.html on disk with content-only changes (and adds a backup).
				const contentElsewhere = tab.htmlWith([
					{ title: 'Note A', text: 'edited elsewhere' },
					{ title: 'Added Note', text: 'from other tab' }
				], 'r50');
				world.writeFile('folder/wiki.html', contentElsewhere);
				const readsBeforeFocus = world.textReads;

				// 1. Tab comes back into view: no conflict, and a second focus does not re-read the whole file.
				tab.browser.showPage();
				await tab.saver.idle();
				assert.equal(tab.shown().state, 'ready');
				const readsAfterFirstFocus = world.textReads;
				assert.equal(readsAfterFirstFocus, readsBeforeFocus + 1);
				tab.browser.showPage();
				await tab.saver.idle();
				assert.equal(world.textReads, readsAfterFirstFocus, 'cached verified stamp avoids re-reading 20 MB');

				// 2. Saving a snapshot succeeds over the content-only external snapshot.
				tab.wiki.addTiddler({ title: 'Note Local', text: 'mine' });
				tab.saverHandler.saveWiki({ method: 'save' });
				await tab.saver.idle();
				assert.equal(tab.shown().state, 'ready');
				assert.equal(tab.mergeMod.fileTiddlers(world.content('folder/wiki.html')).get('Note Local')?.fields.text, 'mine');

				// 3. Reopening against a newer content-only snapshot on disk also starts ready (no opening conflict).
				const contentOnOpen = tab.htmlWith([{ title: 'After Close', text: 'content' }], 'r77');
				world.writeFile('folder/wiki.html', contentOnOpen);
				const reopened = openRealTab({
					world, indexedDB: tab.browser.indexedDB, revision: 'r11',
					settings: { 'save-style': 'single-file-version-backup', 'minutes-between-backups': '0', 'allow-indexedDB?': 'yes' }
				});
				const stopReopened = reopened.folderMod.registerTiddlerFiles({ isActive: () => true });
				await reopened.saver.ready;
				assert.equal(reopened.shown().state, 'ready');
				stopReopened();

				// 4. Every kind of snapshot-only / code change in the HTML file on disk MUST still trigger a conflict!
				for (const codeChange of [
					{ title: '$:/plugins/foo/bar', 'plugin-type': 'plugin', type: 'application/json', text: '{"tiddlers":{}}' },
					{ title: '$:/custom/module.js', 'module-type': 'macro', type: 'application/javascript', text: 'exports.name="x";' },
					{ title: 'Head tag', tags: '$:/tags/RawMarkup', text: '<meta name="x">' },
					{ title: 'Legacy head', tags: '$:/core/wiki/rawmarkup', text: '<meta name="y">' },
					{ title: 'Boot action', tags: '$:/tags/StartupAction/Browser', text: '<$action-setfield/>' },
					{ title: '$:/config/Plugins/Disabled/$:/plugins/a/b', text: 'yes' },
					{ title: '$:/config/SyncFilter', text: '[is[tiddler]]' },
					{ title: SETTINGS, ...createWiki({ 'save-style': 'single-file-folder', 'backups-to-keep': '5' }).settings },
					{ title: "Draft of '$:/custom/module.js'", 'draft.of': '$:/custom/module.js', 'draft.title': '$:/custom/module.js', 'module-type': 'macro', type: 'application/javascript', text: 'draft code' },
					{ title: "Draft of '$:/core/ui/SideBar'", 'draft.of': '$:/core/ui/SideBar', 'draft.title': '$:/core/ui/SideBar', text: 'draft of core' }
				]) {
					const freshWorld = new World();
					freshWorld.dirs.add('folder');
					freshWorld.nextPicks = ['folder'];
					const page = openRealTab({ world: freshWorld });
					const unregisterPage = page.folderMod.registerTiddlerFiles({ isActive: () => true });
					await page.saver.ready;
					page.saverHandler.saveWiki({ method: 'save' });
					await page.saver.idle();

					const diskWithCode = page.htmlWith([codeChange], 'r88');
					freshWorld.writeFile('folder/wiki.html', diskWithCode);
					page.saverHandler.saveWiki({ method: 'save' });
					await page.saver.idle();
					assert.equal(page.shown().state, 'conflict', 'must conflict on ' + codeChange.title);
					assert.equal(freshWorld.content('folder/wiki.html'), diskWithCode, 'must not overwrite ' + codeChange.title);
					unregisterPage();
				}

				// 5. An unreadable / non-wiki HTML file on disk is still a conflict.
				world.writeFile('folder/wiki.html', '<html>not a TiddlyWiki</html>');
				tab.saverHandler.saveWiki({ method: 'save' });
				await tab.saver.idle();
				assert.equal(tab.shown().state, 'conflict');
				assert.equal(world.content('folder/wiki.html'), '<html>not a TiddlyWiki</html>');
			} finally {
				stop();
			}
		});

		test('when tiddler-files is inactive, in one-file mode, or on a remote website copy, content changes still conflict', async () => {
			// Inactive (e.g. turned off or encrypted):
			const world = new World();
			world.dirs.add('folder');
			world.nextPicks = ['folder'];
			const tab = openRealTab({ world });
			const stop = tab.folderMod.registerTiddlerFiles({ isActive: () => false });
			await tab.saver.ready;
			tab.saverHandler.saveWiki({ method: 'save' });
			await tab.saver.idle();
			const elsewhere = tab.htmlWith([{ title: 'Note A', text: 'edited elsewhere' }], 'r90');
			world.writeFile('folder/wiki.html', elsewhere);
			tab.saverHandler.saveWiki({ method: 'save' });
			await tab.saver.idle();
			assert.equal(tab.shown().state, 'conflict', 'inactive bridge still checks content');
			stop();

			// One-file mode (even if bridge reports isActive: true): no folder beside the wiki, so content still conflicts!
			const singleWorld = new World();
			singleWorld.nextPicks = ['wiki.html'];
			const single = openRealTab({
				world: singleWorld, url: 'file:///home/me/wiki.html',
				settings: { 'save-style': 'single-file' }
			});
			const stopSingle = single.folderMod.registerTiddlerFiles({ isActive: () => true });
			await single.saver.ready;
			single.saverHandler.saveWiki({ method: 'save' });
			await single.saver.idle();
			singleWorld.writeFile('wiki.html', single.htmlWith([{ title: 'Note A', text: 'edited elsewhere' }], 'r91'));
			single.saverHandler.saveWiki({ method: 'save' });
			await single.saver.idle();
			assert.equal(single.shown().state, 'conflict', 'single-file mode never ignores content conflicts');
			stopSingle();
		});

		test('on a PUT server (as the loader): content-only snapshot changes adopt the new ETag and save with If-Match, while code changes conflict', async () => {
			const url = 'https://me.github.io/loader/w/notes/wiki.html';
			const world = new World();
			world.dirs.add('notes');
			world.served = 'notes';
			world.putServer = { etags: true, listing: true };
			const seed = openRealTab({ world, url });
			const stopSeed = seed.folderMod.registerTiddlerFiles({ isActive: () => true });
			world.writeFile('notes/wiki.html', seed.htmlWith([], 'r1'));
			stopSeed();

			// 1. Opening when the server file already has a newer content-only revision starts ready and adopts its ETag.
			world.writeFile('notes/wiki.html', seed.htmlWith([{ title: 'Server Note', text: 'new content' }], 'r2'));
			const tab = openRealTab({ world, url, revision: 'r1' });
			const stop = tab.folderMod.registerTiddlerFiles({ isActive: () => true });
			try {
				await tab.saver.ready;
				assert.equal(tab.shown().state, 'ready');

				// 2. External content-only update before PUT: adopts new ETag and PUT with If-Match succeeds.
				world.writeFile('notes/wiki.html', tab.htmlWith([{ title: 'Another Note', text: 'v2' }], 'r3'));
				tab.wiki.addTiddler({ title: 'Local On Loader', text: 'saved' });
				tab.saverHandler.saveWiki({ method: 'save' });
				await tab.saver.idle();
				assert.equal(tab.shown().state, 'ready');
				assert.equal(tab.mergeMod.fileTiddlers(world.content('notes/wiki.html')).get('Local On Loader')?.fields.text, 'saved');

				// 3. Race between HEAD check and PUT (412) with a content-only update retries and succeeds.
				let injectedRace = false;
				world.beforeRequest = (method, path) => {
					if (!injectedRace && method === 'PUT' && path === 'wiki.html') {
						injectedRace = true;
						world.writeFile('notes/wiki.html', tab.htmlWith([{ title: 'Raced Content', text: 'ok' }], 'r4'));
					}
				};
				tab.wiki.addTiddler({ title: 'After Race', text: 'won' });
				tab.saverHandler.saveWiki({ method: 'save' });
				await tab.saver.idle();
				world.beforeRequest = null;
				assert.equal(injectedRace, true);
				assert.equal(tab.shown().state, 'ready');
				assert.equal(tab.mergeMod.fileTiddlers(world.content('notes/wiki.html')).get('After Race')?.fields.text, 'won');

				// 4. External code update on the PUT server still triggers conflict!
				const codeOnServer = tab.htmlWith([
					{ title: '$:/plugins/server/code', 'plugin-type': 'plugin', type: 'application/json', text: '{"tiddlers":{}}' }
				], 'r5');
				world.writeFile('notes/wiki.html', codeOnServer);
				tab.saverHandler.saveWiki({ method: 'save' });
				await tab.saver.idle();
				assert.equal(tab.shown().state, 'conflict');
				assert.equal(world.content('notes/wiki.html'), codeOnServer);
			} finally {
				stop();
			}
		});

		test('works on full $:/core/save/all HTML (with $:/core, $:/boot/* and $:/library/sjcl.js), compressed backups, and ETag-less PUT servers', async () => {
			// Full $:/core/save/all render from the booted TiddlyWiki instance:
			const merge = moduleLoader({ $tw })('merge.js');
			const baseline = new merge.Baseline();
			$tw.wiki.addTiddler({ title: 'Full Note', text: 'v1' });
			baseline.take($tw.wiki);

			$tw.wiki.addTiddler({ title: 'Full Note', text: 'v2' });
			const contentRendered = $tw.wiki.renderTiddler('text/plain', '$:/core/save/all');
			assert.equal(merge.snapshotCodeDiffers(baseline.tiddlers, merge.fileTiddlers(contentRendered)), false);

			$tw.wiki.addTiddler({ title: '$:/plugins/test/sample', 'plugin-type': 'plugin', type: 'application/json', text: '{"tiddlers":{}}' });
			const codeRendered = $tw.wiki.renderTiddler('text/plain', '$:/core/save/all');
			assert.equal(merge.snapshotCodeDiffers(baseline.tiddlers, merge.fileTiddlers(codeRendered)), true);
			$tw.wiki.deleteTiddler('$:/plugins/test/sample');
			$tw.wiki.deleteTiddler('Full Note');

			// Compressed backup and ETag-less PUT server:
			const url = 'https://localhost:9000/notes/wiki.html';
			const world = new World();
			world.dirs.add('notes');
			world.served = 'notes';
			world.putServer = { etags: false, listing: false };
			const seed = openRealTab({ world, url });
			world.writeFile('notes/wiki.html', seed.htmlWith([], 'r1'));

			const tab = openRealTab({ world, url, revision: 'r1' });
			const stop = tab.folderMod.registerTiddlerFiles({ isActive: () => true });
			try {
				await tab.saver.ready;
				const compressedMod = tab.load('compressed.js');
				const paddedContent = tab.htmlWith([{ title: 'Compressed Note', text: 'c'.repeat(5000) }], 'r2');
				const compressedHtml = await compressedMod.compressedPage(paddedContent, 'wiki.backup.html');
				assert.match(compressedHtml, /id="nativesaver-backup"/);
				world.writeFile('notes/wiki.html', compressedHtml);

				tab.wiki.addTiddler({ title: 'Over Compressed', text: 'ok' });
				tab.saverHandler.saveWiki({ method: 'save' });
				await tab.saver.idle();
				assert.equal(tab.shown().state, 'ready');
			} finally {
				stop();
			}
		});

		test('other plugins declare their own snapshot-only titles via registerTiddlerFiles({ isSnapshotOnly }) instead of Native Saver hardcoding them', async () => {
			const otherPluginTitles = [
				{ title: '$:/plugins/theophile.dev/nativesaver-tiddlers/settings-data', text: 'x' },
				{ title: '$:/config/nativesaver-files/enabled', text: 'no' },
				{ title: '$:/config/fileUploader', text: 'nativesaver' }
			];

			// Without custom isSnapshotOnly, Native Saver treats other plugins' config tiddlers as content.
			const plainWorld = new World();
			plainWorld.dirs.add('folder');
			plainWorld.nextPicks = ['folder'];
			const plainTab = openRealTab({ world: plainWorld });
			const stopPlain = plainTab.folderMod.registerTiddlerFiles({ isActive: () => true });
			try {
				await plainTab.saver.ready;
				plainTab.saverHandler.saveWiki({ method: 'save' });
				await plainTab.saver.idle();
				plainWorld.writeFile('folder/wiki.html', plainTab.htmlWith([otherPluginTitles[1]], 'r50'));
				plainTab.saverHandler.saveWiki({ method: 'save' });
				await plainTab.saver.idle();
				assert.equal(plainTab.shown().state, 'ready', 'Native Saver does not hardcode nativesaver-files titles');
			} finally {
				stopPlain();
			}

			// With tiddler-files/format.js providing isSnapshotOnly, those titles trigger snapshot conflicts.
			for (const item of otherPluginTitles) {
				const world = new World();
				world.dirs.add('folder');
				world.nextPicks = ['folder'];
				const tab = openRealTab({ world });
				const format = moduleLoader({ $tw }, { '$:/plugins/slaymaker1907/browser-nativesaver/merge.js': tab.mergeMod })('tiddler-files/format.js');
				const stop = tab.folderMod.registerTiddlerFiles({
					isActive: () => true,
					isSnapshotOnly: (tiddler, lookup) => ['code', 'draft-of-code'].includes(format.tiddlerGroup(tiddler, lookup))
				});
				try {
					await tab.saver.ready;
					tab.saverHandler.saveWiki({ method: 'save' });
					await tab.saver.idle();
					const diskHtml = tab.htmlWith([item], 'r88');
					world.writeFile('folder/wiki.html', diskHtml);
					tab.saverHandler.saveWiki({ method: 'save' });
					await tab.saver.idle();
					assert.equal(tab.shown().state, 'conflict', 'format.js flags conflict on ' + item.title);
					assert.equal(world.content('folder/wiki.html'), diskHtml);
				} finally {
					stop();
				}
			}
		});
	});
});
