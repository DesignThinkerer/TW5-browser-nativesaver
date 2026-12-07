// The plugin in the loader, which serves the wiki from a folder and gives the plugin that folder.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { World, DIALOG, createBrowser, createWiki, startSaver, save, withTimeout, wikiPage, status, savedOnce, reopen } from './harness.mjs';

describe('in the loader, which serves the wiki from a folder and gives the plugin that folder', () => {
	const ADDRESS = 'https://me.github.io/loader/w/notes/notes.html';
	const LOADER = { wiki: true, name: 'notes', file: 'notes.html', folder: 'notes' };
	const LISTED = '$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/';
	// The wiki notes.html, opened at its address in the loader: the page has the file's mark.
	const open = ({ world = new World(), settings, answer = LOADER, url = ADDRESS, indexedDB, revision = 'r1' } = {}) => {
		world.dirs.add('notes');
		if (!world.files.has('notes/notes.html')) {
			world.writeFile('notes/notes.html', wikiPage('as opened', 'r1'));
		}
		world.serviceWorker = answer;
		const browser = createBrowser({ url, world, indexedDB, revision });
		const wiki = createWiki(settings);
		const { saver, load } = startSaver(browser, wiki);
		return { browser, wiki, saver, world, load };
	};

	test('the wiki saves to the loader\'s file, through its folder, without a picker or the dialog, whatever "Save to" says', async () => {
		const { saver, wiki, world } = open({ settings: { 'save-style': 'single-file', 'show-welcome-modal?': 'yes' } });
		await saver.ready;
		assert.equal(status(wiki).state, 'ready');
		assert.equal(status(wiki).file, 'notes/notes.html');
		assert.equal(status(wiki).loader, 'notes');
		assert.deepEqual(world.modals, []);
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		assert.deepEqual(world.pickerCalls, []);
		assert.deepEqual(world.loaderMessages, [{ type: 'nativesaver-loader', protocol: 1 }]);
		assert.deepEqual(world.fetches, [], 'the server is not asked whether it serves the file');
	});

	test('the file remembered for the page is neither used nor kept', async () => {
		// Before the loader: the same address chose another file, which is remembered.
		const world = new World();
		world.nextPicks = ['other.html'];
		const before = await savedOnce(wikiPage('elsewhere', 'r0'), { url: ADDRESS, world });
		const { saver, wiki } = open({ world, indexedDB: before.browser.indexedDB });
		await saver.ready;
		assert.equal(status(wiki).file, 'notes/notes.html');
		assert.equal(status(wiki).remembered, 'no');
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		assert.equal(world.content('other.html'), wikiPage('elsewhere', 'r0'));
		// Without the loader, the page still has its own.
		world.serviceWorker = null;
		const after = reopen({ ...before, world }, { url: ADDRESS, revision: 'r0' });
		await after.saver.ready;
		assert.equal(status(after.wiki).file, 'other.html');
	});

	test('a save started before the loader answers waits for it', async () => {
		const { saver, world } = open({ answer: { ...LOADER, delayMs: 50 } });
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		assert.deepEqual(world.pickerCalls, []);
	});

	test('a site whose service worker does not answer is any website: the first save asks for the file', async () => {
		const world = new World();
		world.longestWait = 20;
		const { saver, wiki } = open({ world, answer: 'silent' });
		assert.equal((await save(saver, 'saved')).error, null);
		assert.equal(world.pickerCalls.length, 1);
		assert.equal(world.content('wiki.html'), 'saved');
		assert.equal(status(wiki).loader, '');
	});

	test('a page the loader serves, which is not the wiki\'s own address, saves as on any website', async () => {
		const { saver, world } = open({ answer: { wiki: false }, url: 'https://me.github.io/loader/w/notes/index.html' });
		assert.equal((await save(saver, 'saved')).error, null);
		assert.equal(world.pickerCalls.length, 1);
		assert.equal(world.content('notes/notes.html'), wikiPage('as opened', 'r1'));
	});

	test('a site without a service worker, or a page opened from disk, is not asked', async () => {
		const web = open({ answer: null });
		await web.saver.ready;
		assert.equal(web.world.serviceWorkerChecks, 1);
		assert.deepEqual(web.world.loaderMessages, []);
		const disk = open({ url: 'file:///home/me/notes/notes.html' });
		await disk.saver.ready;
		assert.equal(disk.world.serviceWorkerChecks, 0);
		assert.equal(status(disk.wiki).loader, '');
	});

	test('with "Keep backups", the backups are in the folder, and each is linked at its address in the loader', async () => {
		const { saver, wiki, world } = open({ settings: { 'save-style': 'single-file-version-backup', 'backups-to-keep': '0', 'minutes-between-backups': '0' } });
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal((await save(saver, wikiPage('v3', 'r3'))).error, null);
		const names = world.filesUnder('notes/backups/notes/');
		assert.equal(names.length, 2);
		const listed = [...wiki.tiddlers.values()].filter(tiddler => tiddler.title.startsWith(LISTED));
		assert.equal(listed.length, 2);
		for (const backup of listed) {
			assert.equal(backup.url, 'backups/notes/' + backup.name);
		}
		assert.equal(status(wiki)['backup-folder'], 'notes/backups/notes');
		assert.equal(world.blobs.size, 0);
	});

	test('tabs of the wiki take turns under a lock named after the wiki in the loader', async () => {
		const { saver, world } = open();
		await save(saver, wikiPage('saved', 'r2'));
		assert.match(world.lockRequests.at(-1), /-notes\/notes\.html$/);
	});

	test('wikiFolder() gives the loader\'s folder, for the plugins that write files beside the wiki', async () => {
		const { saver, load, world } = open({ settings: { 'save-style': 'single-file' } });
		await saver.ready;
		const folder = await load('folder.js').wikiFolder();
		assert.equal(folder && folder.path, 'notes');
		world.permission = 'prompt';
		assert.equal(await load('folder.js').wikiFolder(), null, 'not while Chrome asks again');
	});

	test('a file changed elsewhere stops the save, and "Reload" opens its version', async () => {
		const { saver, wiki, world } = open();
		await saver.ready;
		world.writeFile('notes/notes.html', wikiPage('from another tab', 'r9'));
		const result = await save(saver, wikiPage('saved', 'r2'));
		assert.equal(result.reported, false);
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(status(wiki)['can-reload'], 'yes');
		assert.equal(status(wiki)['website-version'], '');
		assert.equal(world.content('notes/notes.html'), wikiPage('from another tab', 'r9'));
	});

	test('when Chrome asks again, "Allow saving" asks for the loader\'s folder, then saves', async () => {
		const world = new World();
		world.permission = 'prompt';
		const { saver, wiki, browser } = open({ world });
		await saver.ready;
		assert.equal(status(wiki).state, 'allow');
		assert.equal(status(wiki).file, 'notes/notes.html');
		browser.window.$tw.rootWidget.dispatchEvent({ type: 'ns-allow-access' });
		await withTimeout((async () => { while (!world.events.includes('tm-save-wiki')) await new Promise(resolve => setTimeout(resolve, 5)); })(), 1000, 'the save after allowing');
		assert.equal(world.permissionRequests, 1);
		assert.equal(world.permission, 'granted');
		assert.deepEqual(world.pickerCalls, []);
	});

	test('"Replace", after a conflict found on opening, keeps the version of the loader\'s file', async () => {
		const world = new World();
		world.dirs.add('notes');
		world.writeFile('notes/notes.html', wikiPage('from another tab', 'r9'));
		const { saver, wiki } = open({ world, settings: { 'save-style': 'single-file' } });
		await saver.ready;
		assert.equal(status(wiki).state, 'conflict');
		await saver.overwrite();
		assert.deepEqual(world.downloads.map(download => download.content), [wikiPage('from another tab', 'r9')]);
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
	});

	test('"Keep backups" applies to the loader\'s folder, whatever "Save to" says', async () => {
		const { saver, wiki, world } = open({ settings: { 'save-style': 'single-file' } });
		await saver.ready;
		wiki.changeSetting('save-style', 'single-file-version-backup');
		assert.equal(status(wiki).state, 'ready');
		assert.equal(status(wiki).file, 'notes/notes.html');
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.filesUnder('notes/backups/notes/').length, 1);
		wiki.changeSetting('save-style', 'single-file');
		assert.equal(status(wiki).state, 'ready');
		assert.equal((await save(saver, wikiPage('saved again', 'r3'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved again', 'r3'));
	});

	test('a wiki file deleted while the wiki is open is created again by the next save', async () => {
		const { saver, wiki, world } = open();
		await saver.ready;
		// Before the first save of the visit, and after it.
		world.files.delete('notes/notes.html');
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		world.files.delete('notes/notes.html');
		assert.equal((await save(saver, wikiPage('saved again', 'r3'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved again', 'r3'));
		assert.equal(status(wiki).state, 'ready');
		assert.deepEqual([world.modals, world.pickerCalls], [[], []]);
	});

	test('with its folder moved or deleted, saves stop without an alert, and the dialog shows once', async () => {
		const gone = 'The folder "notes" was moved or deleted. Add it again in the loader.';
		for (const savedFirst of [true, false]) {
			const { saver, wiki, world } = open();
			await saver.ready;
			if (savedFirst) {
				assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
			}
			world.files.delete('notes/notes.html');
			world.dirs.delete('notes');
			for (const text of ['v3', 'v4']) {
				const result = await save(saver, wikiPage(text, 'r9'));
				assert.equal(result.reported, false, 'no alert');
				assert.deepEqual([status(wiki).state, status(wiki).error], ['error', gone]);
			}
			assert.deepEqual(world.modals, [DIALOG], 'once');
			assert.deepEqual(world.pickerCalls, []);
			assert.equal(world.files.has('notes/notes.html'), false);
		}
	});
});
