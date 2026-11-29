import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { World, STATUS, createBrowser, createWiki, startSaver, save, withTimeout } from './harness.mjs';

// Picks wiki.html with a click and saves `text` once, returning the parts for further steps.
async function savedOnce(text = 'v1', { url, settings, world = new World(), indexedDB } = {}) {
	const browser = createBrowser({ url, world, indexedDB });
	const wiki = createWiki(settings);
	const { saver } = startSaver(browser, wiki);
	const first = await save(saver, text);
	assert.equal(first.error, null, 'first save should succeed');
	await saver.ready; // the startup check (status, welcome dialog) has finished too
	return { browser, wiki, saver, world: browser.world };
}

// Simulates closing the tab and opening the wiki again: same disk, same IndexedDB.
function reopen(previous, { url, settings } = {}) {
	const browser = createBrowser({ url, world: previous.world, indexedDB: previous.browser.indexedDB });
	const wiki = createWiki(settings ?? previous.wiki.settings);
	return { browser, wiki, saver: startSaver(browser, wiki).saver, world: previous.world };
}

describe('"Check consistency?" setting', () => {
	test('when unticked, saving never reads the file back', async () => {
		const { saver, world } = await savedOnce('v1', { settings: { 'check-consistency?': 'no' } });
		await save(saver, 'v2');
		await save(saver, 'v3');
		assert.equal(world.reads, 0);
		assert.equal(world.content('wiki.html'), 'v3');
	});

	test('when ticked, a file changed outside this tab is not overwritten', async () => {
		const { saver, world } = await savedOnce('v1');
		world.writeFile('wiki.html', 'edited in another tab');
		const result = await save(saver, 'v2');
		assert.match(result.error, /changed/);
		assert.equal(world.content('wiki.html'), 'edited in another tab');
	});

	test('when ticked, a remembered file changed after the page was opened is not overwritten by the first save', async () => {
		const first = await savedOnce('v1');
		const second = reopen(first);
		first.world.writeFile('wiki.html', 'saved later from another tab');
		const result = await save(second.saver, 'v2');
		assert.match(result.error, /changed after this page was opened/);
		assert.equal(first.world.content('wiki.html'), 'saved later from another tab');
	});

	test('a file just chosen in the picker is saved even though the picker emptied it', async () => {
		const first = await savedOnce('v1', { url: 'file:///home/me/wiki.html' });
		const second = reopen(first, { url: 'file:///home/me/wiki.html' });
		const result = await save(second.saver, 'v2');
		assert.equal(result.error, null);
		assert.equal(first.world.content('wiki.html'), 'v2');
	});

	test('the check compares file times and sizes without reading the whole file', async () => {
		const { saver, world } = await savedOnce('v1');
		await save(saver, 'v2');
		await save(saver, 'v3');
		assert.equal(world.textReads, 0);
		assert.equal(world.content('wiki.html'), 'v3');
	});
});

describe('remembering the chosen file between visits', () => {
	test('over https, the file is remembered without ticking "Allow FS to use indexedDB?"', async () => {
		const first = await savedOnce('v1');
		const second = reopen(first);
		const result = await save(second.saver, 'v2');
		assert.equal(result.error, null);
		assert.equal(first.world.pickerCalls.length, 1, 'should not ask for the file again');
		assert.equal(first.world.content('wiki.html'), 'v2');
	});

	test('a remembered file that still has permission is reused without requesting it again', async () => {
		const first = await savedOnce('v1');
		const second = reopen(first);
		first.world.permissionRequests = 0;
		const result = await save(second.saver, 'v2');
		assert.equal(result.error, null);
		assert.equal(first.world.permissionRequests, 0);
	});

	test('over file://, the file is not remembered unless allowed (all local files share one origin)', async () => {
		const first = await savedOnce('v1', { url: 'file:///home/me/wiki.html' });
		const second = reopen(first, { url: 'file:///home/me/wiki.html' });
		await save(second.saver, 'v2');
		assert.equal(first.world.pickerCalls.length, 2);
	});

	test('opening the wiki from a permalink (#SomeTiddler) still finds the remembered file', async () => {
		const settings = { 'allow-indexedDB?': 'yes' };
		const first = await savedOnce('v1', { settings });
		const second = reopen(first, { url: 'https://example.com/wiki.html#SomeTiddler' });
		const result = await save(second.saver, 'v2');
		assert.equal(result.error, null);
		assert.equal(first.world.pickerCalls.length, 1, 'should not ask for the file again');
	});
});

describe('recovering from a failed save', () => {
	test('after cancelling the file picker, the next save asks again and works', async () => {
		const world = new World();
		world.nextPicks = ['cancel'];
		const browser = createBrowser({ world });
		const { saver } = startSaver(browser, createWiki());
		const cancelled = await save(saver, 'v1');
		assert.notEqual(cancelled.error, null);
		const retried = await save(saver, 'v2');
		assert.equal(retried.error, null);
		assert.equal(world.pickerCalls.length, 2);
		assert.equal(world.content('wiki.html'), 'v2');
	});

	test('a failed save is reported once, without also falling back to another saver', async () => {
		const world = new World();
		world.nextPicks = ['cancel', 'cancel'];
		const { saver } = startSaver(createBrowser({ world }), createWiki());
		for (const text of ['v1', 'v2']) {
			const result = await save(saver, text);
			assert.notEqual(result.error, null);
			assert.equal(result.handled, true, 'returning false after reporting an error makes TiddlyWiki also download the wiki');
		}
	});

	test('a save with no recent click fails, and the next save after a click works', async () => {
		const world = new World();
		world.activation = false;
		const { saver } = startSaver(createBrowser({ world }), createWiki());
		const blocked = await save(saver, 'v1', 'autosave');
		assert.notEqual(blocked.error, null);
		world.activation = true;
		const retried = await save(saver, 'v2');
		assert.equal(retried.error, null);
		assert.equal(world.content('wiki.html'), 'v2');
		assert.match(blocked.error, /click/i, 'the message should tell the user what to do');
	});

	test('after a failed write, the previous version stays on disk and the next save works', async () => {
		const { saver, world } = await savedOnce('v1');
		world.failNextWrite = true;
		const failed = await save(saver, 'v2');
		assert.notEqual(failed.error, null);
		assert.equal(world.content('wiki.html'), 'v1');
		const next = await save(saver, 'v3');
		assert.equal(next.error, null);
		assert.equal(world.content('wiki.html'), 'v3');
	});

	test('two saves started together both succeed and the last one wins', async () => {
		const { saver, world } = await savedOnce('v1');
		world.writeDelayMs = 20;
		const [a, b] = await Promise.all([save(saver, 'v2'), save(saver, 'v3')]);
		assert.equal(a.error, null);
		assert.equal(b.error, null);
		assert.equal(world.content('wiki.html'), 'v3');
	});
});

describe('permission lost while the tab was in the background', () => {
	test('the next save after a click asks for permission again and works', async () => {
		const { saver, world } = await savedOnce('v1');
		await save(saver, 'v2');
		world.permission = 'prompt'; // Chrome revoked access
		const result = await save(saver, 'v3');
		assert.equal(result.error, null);
		assert.equal(world.content('wiki.html'), 'v3');
		assert.equal(world.pickerCalls.length, 1, 'the same file should be reused');
	});
});

describe('"Reset file save location"', () => {
	test('the next save asks for a file again and does not hang', { timeout: 5000 }, async () => {
		const { saver, world } = await savedOnce('v1', { settings: { 'allow-indexedDB?': 'yes' } });
		saver.reset();
		world.nextPicks = ['other.html'];
		const result = await withTimeout(save(saver, 'v2'), 1000, 'save after reset');
		assert.equal(result.error, null);
		assert.equal(world.content('other.html'), 'v2');
	});
});

describe('versioned backups', () => {
	const settings = { 'save-style': 'single-file-version-backup' };

	const backups = world => world.filesUnder('folder/backups/My Wiki.html/').map(path => path.split('/').pop()).sort();
	const DATED = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.html$/;

	test('each backup is named after the UTC date and time of the save, in order', async () => {
		const before = new Date().toISOString().replace(/:/g, '-').replace('.', '-');
		const { saver, world } = await savedOnce('v1', { settings });
		await save(saver, 'v2');
		await save(saver, 'v3');
		const names = backups(world);
		assert.equal(names.length, 3);
		for (const name of names) {
			assert.match(name, DATED);
			assert.ok(name >= before, name + ' is not the time of the save');
		}
		const contents = names.map(name => world.content('folder/backups/My Wiki.html/' + name));
		assert.deepEqual(contents, ['v1', 'v2', 'v3'], 'sorting by name sorts by save time');
	});

	test('only the most recent backups are kept', async () => {
		const { saver, world } = await savedOnce('v1', { settings: { ...settings, 'backups-to-keep': '3' } });
		for (const text of ['v2', 'v3', 'v4', 'v5']) {
			await save(saver, text);
		}
		const kept = backups(world).map(name => world.content('folder/backups/My Wiki.html/' + name));
		assert.deepEqual(kept, ['v3', 'v4', 'v5']);
	});

	test('20 backups are kept by default, and 0 keeps all', async () => {
		const byDefault = await savedOnce('v0', { settings });
		const keepAll = await savedOnce('v0', { settings: { ...settings, 'backups-to-keep': '0' } });
		for (let i = 1; i <= 21; i++) {
			await save(byDefault.saver, 'v' + i);
			await save(keepAll.saver, 'v' + i);
		}
		assert.equal(backups(byDefault.world).length, 20);
		assert.equal(backups(keepAll.world).length, 22);
	});

	test('other files in the backup folder are never deleted', async () => {
		const world = new World();
		world.dirs.add('folder').add('folder/backups').add('folder/backups/My Wiki.html');
		world.writeFile('folder/backups/My Wiki.html/0f3a9c.html', 'a 0.8.0 backup');
		world.writeFile('folder/backups/My Wiki.html/notes.txt', 'my notes');
		const { saver } = await savedOnce('v1', { world, settings: { ...settings, 'backups-to-keep': '1' } });
		await save(saver, 'v2');
		assert.equal(world.content('folder/backups/My Wiki.html/0f3a9c.html'), 'a 0.8.0 backup');
		assert.equal(world.content('folder/backups/My Wiki.html/notes.txt'), 'my notes');
		assert.deepEqual(backups(world).filter(name => DATED.test(name)).length, 1);
	});

	test('switching to versioned backups without reloading saves into the chosen folder', async () => {
		const { saver, wiki, world } = await savedOnce('v1');
		wiki.settings['save-style'] = 'single-file-version-backup';
		const result = await save(saver, 'v2');
		assert.equal(result.error, null);
		assert.equal(world.content('folder/My Wiki.html'), 'v2');
		assert.equal(world.filesUnder('folder/backups/').length, 1);
	});
});

describe('browser support', () => {
	test('the saver is offered when the browser has the save file picker', () => {
		const browser = createBrowser();
		delete browser.window.showOpenFilePicker;
		assert.notEqual(startSaver(browser, createWiki()).saver, null);
	});

	test('the saver is not offered without the save file picker', () => {
		const browser = createBrowser();
		delete browser.window.showSaveFilePicker;
		assert.equal(startSaver(browser, createWiki()).saver, null);
	});
});

describe('choosing the wiki file', () => {
	test('the picker suggests the file name the wiki was opened from', async () => {
		const world = new World();
		world.nextPicks = ['my wiki.html'];
		const browser = createBrowser({ url: 'file:///home/me/notes/my%20wiki.html', world });
		await save(startSaver(browser, createWiki()).saver, 'v1');
		assert.equal(world.pickerCalls[0].options.suggestedName, 'my wiki.html');
	});

	test('without a file name in the address, the picker suggests one from the site title', async () => {
		const world = new World();
		const browser = createBrowser({ url: 'https://example.com/', world });
		await save(startSaver(browser, createWiki()).saver, 'v1');
		assert.equal(world.pickerCalls[0].options.suggestedName, 'My Wiki.html');
	});

	test('choosing a file with another name asks first; cancelling saves and remembers nothing', async () => {
		const world = new World();
		world.nextPicks = ['other.html'];
		world.confirmAnswer = false;
		const browser = createBrowser({ world, url: 'https://example.com/wiki.html' });
		const { saver } = startSaver(browser, createWiki({ 'allow-indexedDB?': 'yes' }));
		const cancelled = await save(saver, 'v1');
		assert.equal(world.confirms.length, 1);
		assert.match(world.confirms[0], /wiki\.html[\s\S]*other\.html/);
		assert.match(cancelled.error, /not saved/i);
		assert.equal(world.content('other.html'), '', 'nothing written beyond what the picker did');
		world.confirmAnswer = true;
		const retried = await save(saver, 'v2');
		assert.equal(retried.error, null);
		assert.equal(world.pickerCalls.length, 2, 'the cancelled choice was not remembered');
	});

	test('choosing the same name with different letter case does not ask', async () => {
		const world = new World();
		world.nextPicks = ['Wiki.HTML'];
		const browser = createBrowser({ world, url: 'https://example.com/wiki.html' });
		const result = await save(startSaver(browser, createWiki()).saver, 'v1');
		assert.equal(result.error, null);
		assert.deepEqual(world.confirms, []);
	});
});

describe('status shown in the settings', () => {
	const status = wiki => wiki.tiddlers.get(STATUS) || {};

	test('after a save: the file, that it is remembered, the permission and the time', async () => {
		const { wiki } = await savedOnce('v1');
		assert.equal(status(wiki).file, 'wiki.html');
		assert.equal(status(wiki).remembered, 'yes');
		assert.equal(status(wiki).permission, 'granted');
		assert.match(status(wiki)['last-saved'], /^\d{17}$/, 'a TiddlyWiki date');
		assert.equal(status(wiki).error, '');
	});

	test('over file:// without the IndexedDB option, the file is shown as not remembered', async () => {
		const { wiki } = await savedOnce('v1', { url: 'file:///home/me/wiki.html' });
		assert.equal(status(wiki).remembered, 'no');
	});

	test('a failed save shows its error', async () => {
		const world = new World();
		world.nextPicks = ['cancel'];
		const wiki = createWiki();
		const { saver } = startSaver(createBrowser({ world }), wiki);
		const result = await save(saver, 'v1');
		assert.equal(status(wiki).error, result.error);
	});

	test('on opening the wiki, a remembered file and its permission are shown', async () => {
		const first = await savedOnce('v1');
		first.world.permission = 'prompt';
		const second = reopen(first);
		await second.saver.ready;
		assert.equal(status(second.wiki).file, 'wiki.html');
		assert.equal(status(second.wiki).remembered, 'yes');
		assert.equal(status(second.wiki).permission, 'prompt');
	});

	test('"Reset file save location" clears it', async () => {
		const { saver, wiki } = await savedOnce('v1');
		saver.reset();
		assert.equal(status(wiki).file, '');
		assert.equal(status(wiki).remembered, 'no');
	});
});

describe('welcome dialog', () => {
	const WELCOME = '$:/plugins/slaymaker1907/browser-nativesaver/welcome';
	const on = { 'show-welcome-modal?': 'yes' };

	test('is shown when no file is remembered yet', async () => {
		const world = new World();
		const { saver } = startSaver(createBrowser({ world }), createWiki(on));
		await saver.ready;
		assert.deepEqual(world.modals, [WELCOME]);
	});

	test('is not shown when the remembered file can be written without asking', async () => {
		const first = await savedOnce('v1', { settings: on });
		first.world.modals.length = 0;
		const second = reopen(first);
		await second.saver.ready;
		assert.deepEqual(first.world.modals, []);
	});

	test('is shown when Chrome will ask for permission first', async () => {
		const first = await savedOnce('v1', { settings: on });
		first.world.modals.length = 0;
		first.world.permission = 'prompt';
		const second = reopen(first);
		await second.saver.ready;
		assert.deepEqual(first.world.modals, [WELCOME]);
	});

	test('is never shown when turned off', async () => {
		const world = new World();
		const { saver } = startSaver(createBrowser({ world }), createWiki({ 'show-welcome-modal?': 'no' }));
		await saver.ready;
		assert.deepEqual(world.modals, []);
	});
});
