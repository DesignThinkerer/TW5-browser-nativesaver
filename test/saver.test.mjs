import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { World, STATUS, DIALOG, createBrowser, createWiki, startSaver, save, withTimeout, wikiPage } from './harness.mjs';

const status = wiki => wiki.tiddlers.get(STATUS) || {};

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

// Simulates closing the tab and opening the wiki again: same disk, same IndexedDB. `revision`
// is the mark in the page that was opened: the file's own when it was opened from that file.
function reopen(previous, { url, settings, revision = null } = {}) {
	const browser = createBrowser({ url, world: previous.world, indexedDB: previous.browser.indexedDB, revision });
	const wiki = createWiki(settings ?? previous.wiki.settings);
	return { browser, wiki, saver: startSaver(browser, wiki).saver, world: previous.world };
}

describe('two tabs saving at the same moment', () => {
	// The second tab opened the file the first one saved, and has not saved yet.
	const twoTabs = async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'));
		const second = reopen(first, { revision: 'r1' });
		await second.saver.ready;
		first.world.writeDelayMs = 20;
		return { first, second, world: first.world };
	};

	test('the second waits for the first, and then finds its changes instead of replacing them', async () => {
		const { first, second, world } = await twoTabs();
		const [a, b] = await Promise.all([
			save(first.saver, wikiPage('from the first tab', 'r2')),
			save(second.saver, wikiPage('from the second tab', 'r3'))
		]);
		assert.equal(a.error, null);
		assert.equal(world.content('wiki.html'), wikiPage('from the first tab', 'r2'));
		assert.equal(b.reported, false, 'no alert, and the second tab stays unsaved');
		assert.equal(status(second.wiki).state, 'conflict');
		assert.equal(status(first.wiki).state, 'ready');
	});

	test('another wiki, with another filename, does not wait while this one saves', async () => {
		const world = new World();
		world.nextPicks = ['a.html', 'b.html'];
		const a = await savedOnce('a1', { url: 'file:///home/me/a.html', world });
		const aLock = world.lockRequests.at(-1);
		const b = await savedOnce('b1', { url: 'file:///home/me/b.html', world });
		assert.notEqual(world.lockRequests.at(-1), aLock, 'a lock for each wiki file');
		let release;
		world.requestLock(aLock, () => new Promise(resolve => { release = resolve; })); // a.html's tab is saving
		const result = await withTimeout(save(b.saver, 'b2'), 1000, 'b.html waited for a.html');
		assert.equal(result.error, null);
		assert.equal(world.content('b.html'), 'b2');
		release();
		assert.equal((await save(a.saver, 'a2')).error, null);
	});

	test('all tabs ask for the same lock, once per save, and not while Chrome asks for permission', async () => {
		const { first, second, world } = await twoTabs();
		world.lockRequests.length = 0;
		await save(first.saver, wikiPage('v2', 'r2'));
		await save(second.saver, wikiPage('v3', 'r3'));
		assert.equal(world.lockRequests.length, 2);
		assert.equal(world.lockRequests[0], world.lockRequests[1]);
		world.lockRequests.length = 0;
		world.permission = 'prompt';
		world.activation = false;
		await save(first.saver, wikiPage('v4', 'r4'), 'autosave');
		assert.equal(status(first.wiki).state, 'allow');
		assert.deepEqual(world.lockRequests, []);
	});

	test('a save gives up when another tab keeps the lock, and works again once it is free', async () => {
		const { first, world } = await twoTabs();
		const release = world.holdLocks();
		world.longestWait = 20;
		const stuck = await save(first.saver, wikiPage('v2', 'r2'));
		assert.equal(stuck.error, 'Another tab is still saving this wiki.');
		assert.equal(world.content('wiki.html'), wikiPage('v1', 'r1'));
		assert.equal(status(first.wiki).state, 'error');
		release();
		const retried = await save(first.saver, wikiPage('v2', 'r2'));
		assert.equal(retried.error, null);
		assert.equal(world.content('wiki.html'), wikiPage('v2', 'r2'));
	});

	test('a failed save frees the lock for the next one', async () => {
		const { first, second, world } = await twoTabs();
		world.failNextWrite = true;
		const failed = await save(first.saver, wikiPage('v2', 'r2'));
		assert.match(failed.error, /Disk full/);
		const next = await withTimeout(save(second.saver, wikiPage('v3', 'r3')), 2000, 'the save after a failed one');
		assert.equal(next.error, null);
		assert.equal(world.content('wiki.html'), wikiPage('v3', 'r3'));
	});

	test('where the browser has no locks, or refuses them, saving works as before', async () => {
		for (const without of ['locksAvailable', 'locksRefused']) {
			const { first, world } = await twoTabs();
			world[without] = !world[without];
			const result = await save(first.saver, wikiPage('v2', 'r2'));
			assert.equal(result.error, null, without);
			assert.equal(world.content('wiki.html'), wikiPage('v2', 'r2'), without);
		}
	});
});

describe('"Replace" keeps the file\'s version', () => {
	const backupMode = { 'save-style': 'single-file-version-backup', 'backups-to-keep': '0', 'minutes-between-backups': '0' };
	const timeInName = time => new Date(time).toISOString().replace(/:/g, '-').replace('.', '-');
	const backups = world => world.filesUnder('folder/backups/wiki/');
	// A wiki saved once, then changed elsewhere, with the save that finds the conflict.
	const inConflict = async options => {
		const tab = await savedOnce(wikiPage('v1', 'r1'), options);
		const path = options?.settings ? 'folder/wiki.html' : 'wiki.html';
		tab.world.writeFile(path, wikiPage('changed elsewhere', 'r9'));
		await save(tab.saver, wikiPage('v2', 'r2'));
		assert.equal(status(tab.wiki).state, 'conflict');
		return { ...tab, path, changedAt: tab.world.files.get(path).mtime };
	};

	test('one file: it is downloaded on the click, named after the file and the time it was changed', async () => {
		const { saver, world, changedAt } = await inConflict();
		await saver.overwrite();
		assert.deepEqual(world.downloads, [{ name: 'wiki.replaced-' + timeInName(changedAt) + '.html', content: wikiPage('changed elsewhere', 'r9') }]);
		assert.deepEqual(world.events.slice(-1), ['tm-save-wiki'], 'then the save starts');
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content('wiki.html'), wikiPage('v2', 'r2'));
		assert.equal(world.downloads.length, 1);
	});

	test('one file: the version downloaded is a copy, whole even when the save replaces the file before Chrome has read it', async () => {
		const { saver, world } = await inConflict();
		world.longestWait = 20; // the minute the copy is kept
		await saver.overwrite();
		const [address] = [...world.blobs.keys()];
		world.writeFile('wiki.html', 'replaced by the save');
		assert.equal(world.blobs.get(address).content, wikiPage('changed elsewhere', 'r9'));
		await new Promise(resolve => setTimeout(resolve, 50));
		assert.equal(world.blobs.has(address), false, 'then freed');
	});

	test('a save after "Replace" that fails before writing: the next save is checked again', async () => {
		const { saver, wiki, world, path } = await inConflict();
		await saver.overwrite();
		world.permission = 'denied';
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(world.content(path), wikiPage('changed elsewhere', 'r9'), 'not written');
		world.permission = 'granted';
		world.writeFile(path, wikiPage('changed again', 'r10'));
		await save(saver, wikiPage('v3', 'r3'));
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(world.content(path), wikiPage('changed again', 'r10'));
	});

	test('with backups, "Replace", then "Forget the file" or "Choose a different folder": the folder\'s file is checked', async () => {
		for (const next of ['reset', 'chooseFile']) {
			const { saver, wiki, world, path } = await inConflict({ settings: backupMode });
			await saver.overwrite(); // its save has not run yet
			await saver[next]();
			await saver.idle();
			world.writeFile(path, wikiPage('changed again', 'r10'));
			await save(saver, wikiPage('v3', 'r3'));
			assert.equal(status(wiki).state, 'conflict', next);
			assert.equal(world.content(path), wikiPage('changed again', 'r10'), next);
		}
	});

	test('one file: also for a conflict found when the wiki opens, before this page has saved', async () => {
		const first = await savedOnce(wikiPage('v2', 'r2'));
		const second = reopen(first, { revision: 'r1' }); // an older copy of the page
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'conflict');
		await second.saver.overwrite();
		assert.deepEqual(first.world.downloads.map(download => download.content), [wikiPage('v2', 'r2')]);
		assert.equal((await save(second.saver, wikiPage('v3', 'r3'))).error, null);
		assert.equal(first.world.content('wiki.html'), wikiPage('v3', 'r3'));
	});

	test('one file: when its version cannot be read, nothing is replaced and the status says why', async () => {
		const { saver, wiki, world } = await inConflict();
		const saves = world.events.length;
		world.failNextRead = true;
		await saver.overwrite();
		assert.deepEqual(world.downloads, []);
		assert.equal(world.events.length, saves, 'no save starts');
		assert.equal(status(wiki).state, 'error');
		assert.match(status(wiki).error, /^Not replaced: the file's version could not be downloaded first \(.*could not be read.*\)\.$/);
		// A plain save still asks.
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(world.content('wiki.html'), wikiPage('changed elsewhere', 'r9'));
	});

	test('one file: when Chrome took its permission back, the click asks for it first', async () => {
		const { saver, wiki, world } = await inConflict();
		world.permission = 'prompt';
		world.answerToPrompt = 'denied';
		await saver.overwrite();
		assert.deepEqual(world.downloads, []);
		assert.equal(status(wiki).state, 'allow');
		world.permission = 'prompt';
		world.answerToPrompt = 'granted';
		await saver.overwrite();
		assert.equal(world.downloads.length, 1);
	});

	test('one file: nothing to download when the file is gone or empty', async () => {
		for (const change of [world => world.files.delete('wiki.html'), world => world.writeFile('wiki.html', '')]) {
			const { saver, world } = await inConflict();
			change(world);
			await saver.overwrite();
			assert.deepEqual(world.downloads, []);
			assert.deepEqual(world.events.slice(-1), ['tm-save-wiki']);
		}
	});

	test('with backups: it becomes a backup dated when the file was changed, before the file is replaced', async () => {
		const { saver, wiki, world, changedAt } = await inConflict({ settings: backupMode });
		assert.equal(backups(world).length, 1, 'the backup of the first save');
		await saver.overwrite();
		assert.deepEqual(world.downloads, []);
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content('folder/wiki.html'), wikiPage('v2', 'r2'));
		const kept = 'folder/backups/wiki/wiki.' + timeInName(changedAt) + '.html';
		assert.equal(world.content(kept), wikiPage('changed elsewhere', 'r9'));
		assert.equal(backups(world).length, 3, 'the first save, the replaced version, this save');
		const listed = [...wiki.tiddlers.keys()].filter(title => title.endsWith('/' + kept.split('/').pop()));
		assert.equal(listed.length, 1, 'and the settings list it');
	});

	test('with backups, less than 10 minutes after the last backup: the version replaced is still kept', async () => {
		const { saver, world, changedAt } = await inConflict({ settings: { 'save-style': 'single-file-version-backup' } });
		await saver.overwrite();
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content('folder/backups/wiki/wiki.' + timeInName(changedAt) + '.html'), wikiPage('changed elsewhere', 'r9'));
		assert.equal(world.content('folder/wiki.html'), wikiPage('v2', 'r2'));
	});

	test('with backups and "Backups to keep" at 1: the version kept is not deleted by the same save', async () => {
		const { saver, world } = await inConflict({ settings: { ...backupMode, 'backups-to-keep': '1' } });
		await saver.overwrite();
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.deepEqual(backups(world).map(path => world.content(path)).sort(), [wikiPage('changed elsewhere', 'r9'), wikiPage('v2', 'r2')].sort());
		assert.equal((await save(saver, wikiPage('v3', 'r3'))).error, null);
		assert.deepEqual(backups(world).map(path => world.content(path)), [wikiPage('v3', 'r3')], 'the next save prunes as usual');
	});

	test('with backups: a backup already dated that moment is left as it is', async () => {
		const { saver, world, changedAt } = await inConflict({ settings: backupMode });
		const taken = 'folder/backups/wiki/wiki.' + timeInName(changedAt) + '.html';
		world.files.set(taken, { content: 'an earlier backup', mtime: changedAt });
		await saver.overwrite();
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(world.content(taken), 'an earlier backup');
		assert.equal(world.content('folder/backups/wiki/wiki.' + timeInName(changedAt + 1) + '.html'), wikiPage('changed elsewhere', 'r9'));
	});

	test('with backups: nothing more is kept when the file is as this page last saved it', async () => {
		const { saver, world } = await savedOnce(wikiPage('v1', 'r1'), { settings: backupMode });
		await saver.overwrite();
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(backups(world).length, 2, 'one backup for each save');
	});

	test('with backups: when its version cannot be kept, the file is not replaced', async () => {
		const { saver, world } = await inConflict({ settings: backupMode });
		await saver.overwrite();
		world.failNextWrite = true;
		const result = await save(saver, wikiPage('v2', 'r2'));
		assert.match(result.error, /Disk full/);
		assert.equal(world.content('folder/wiki.html'), wikiPage('changed elsewhere', 'r9'));
	});
});

describe('"Check consistency?" setting', () => {
	test('when unticked, saving never reads the file back', async () => {
		const { saver, world } = await savedOnce('v1', { settings: { 'check-consistency?': 'no' } });
		await save(saver, 'v2');
		await save(saver, 'v3');
		assert.equal(world.reads, 0);
		assert.equal(world.content('wiki.html'), 'v3');
	});

	test('when ticked, a file changed outside this tab is not overwritten, and the dialog explains', async () => {
		const { saver, wiki, world } = await savedOnce('v1');
		world.writeFile('wiki.html', 'edited in another tab');
		const result = await save(saver, 'v2');
		assert.equal(world.content('wiki.html'), 'edited in another tab');
		assert.equal(result.reported, false, 'no alert, and the wiki stays unsaved');
		assert.equal(status(wiki).state, 'conflict');
		assert.match(status(wiki).error, /changed/);
		assert.deepEqual(world.modals, [DIALOG]);
	});

	test('when ticked, a remembered file changed after the page was opened is not overwritten by the first save', async () => {
		const first = await savedOnce('v1');
		const second = reopen(first);
		first.world.writeFile('wiki.html', 'saved later from another tab');
		await save(second.saver, 'v2');
		assert.equal(status(second.wiki).state, 'conflict');
		assert.match(status(second.wiki).error, /changed after this page was opened/);
		assert.equal(first.world.content('wiki.html'), 'saved later from another tab');
	});

	test('a file just chosen in the picker is saved even though the picker emptied it', async () => {
		const first = await savedOnce('v1', { url: 'file:///home/me/wiki.html' });
		const second = reopen(first, { url: 'file:///home/me/wiki.html' });
		const result = await save(second.saver, 'v2');
		assert.equal(result.error, null);
		assert.equal(first.world.content('wiki.html'), 'v2');
	});

	test('a file rewritten with the same content, by a sync tool for example, is not changed elsewhere', async () => {
		const { saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'));
		world.writeFile('wiki.html', world.content('wiki.html')); // same content, new time
		const result = await save(saver, wikiPage('v2', 'r2'));
		assert.equal(result.reported, true);
		assert.equal(result.error, null);
		assert.equal(world.content('wiki.html'), wikiPage('v2', 'r2'));
		world.writeFile('wiki.html', wikiPage('v3', 'r3')); // saved from another tab
		await save(saver, wikiPage('v4', 'r4'));
		assert.equal(status(wiki).state, 'conflict', 'a save with another mark still counts');
	});

	test('a file edited outside TiddlyWiki keeps its mark: another size is a change elsewhere', async () => {
		const { saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'));
		const edited = wikiPage('v1, with a line added in a text editor', 'r1'); // the mark is left as it was
		world.writeFile('wiki.html', edited);
		const result = await save(saver, wikiPage('v2', 'r2'));
		assert.equal(result.reported, false);
		assert.equal(status(wiki).state, 'conflict');
		assert.match(status(wiki).error, /"wiki\.html" was changed elsewhere since this tab last saved it/);
		assert.equal(world.content('wiki.html'), edited, 'not replaced without asking');
		await saver.overwrite(); // "Replace"
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content('wiki.html'), wikiPage('v2', 'r2'));
	});

	test('...and a file cut short, with its mark still at the top', async () => {
		const { saver, wiki, world } = await savedOnce(wikiPage('v1 '.repeat(50), 'r1'));
		const cut = world.content('wiki.html').slice(0, 200);
		world.writeFile('wiki.html', cut);
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(world.content('wiki.html'), cut);
	});

	test('...also when it is rewritten after the page was opened', async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'));
		const second = reopen(first, { revision: 'r1' }); // opened from that save
		first.world.writeFile('wiki.html', first.world.content('wiki.html'));
		const result = await save(second.saver, wikiPage('v2', 'r2'));
		assert.equal(result.reported, true);
		assert.equal(result.error, null);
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

	test('over file://, ticking the option in the dialog, then choosing the file, remembers it', async () => {
		const url = 'file:///home/me/wiki.html';
		const browser = createBrowser({ url });
		const wiki = createWiki();
		const { saver } = startSaver(browser, wiki);
		await saver.ready;
		wiki.settings['allow-indexedDB?'] = 'yes'; // the checkbox in the dialog, ticked before the click
		await saver.chooseFile();
		assert.equal((await save(saver, 'v1')).error, null);
		assert.equal(status(wiki).remembered, 'yes');
		const second = reopen({ browser, wiki, world: browser.world }, { url });
		assert.equal((await save(second.saver, 'v2')).error, null);
		assert.equal(browser.world.pickerCalls.length, 1, 'the next visit does not ask for the file');
		assert.equal(browser.world.content('wiki.html'), 'v2');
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
	test('cancelling the file picker is not an error, and the next save asks again and works', async () => {
		const world = new World();
		world.nextPicks = ['cancel'];
		const browser = createBrowser({ world });
		const wiki = createWiki();
		const { saver } = startSaver(browser, wiki);
		const cancelled = await save(saver, 'v1');
		assert.equal(cancelled.reported, false, 'no alert, and the wiki stays unsaved');
		assert.deepEqual(world.modals, [], 'no dialog either: the user chose to cancel');
		assert.equal(status(wiki).state, 'choose');
		assert.match(status(wiki).error, /no file was chosen/i);
		const retried = await save(saver, 'v2');
		assert.equal(retried.error, null);
		assert.equal(world.pickerCalls.length, 2);
		assert.equal(world.content('wiki.html'), 'v2');
	});

	test('a failed save is reported once, without also falling back to another saver', async () => {
		const { saver, world } = await savedOnce('v1');
		for (const text of ['v2', 'v3']) {
			world.failNextWrite = true;
			const result = await save(saver, text);
			assert.equal(result.reported, true);
			assert.notEqual(result.error, null);
			assert.equal(result.handled, true, 'returning false after reporting an error makes TiddlyWiki also download the wiki');
		}
	});

	test('a save with no recent click opens the dialog instead of an alert, and the next save after a click works', async () => {
		const world = new World();
		world.activation = false;
		const wiki = createWiki({ 'show-welcome-modal?': 'no' });
		const { saver } = startSaver(createBrowser({ world }), wiki);
		const blocked = await save(saver, 'v1', 'autosave');
		assert.equal(blocked.reported, false, 'no alert, and the wiki stays unsaved');
		assert.equal(status(wiki).state, 'choose');
		assert.deepEqual(world.modals, [DIALOG], 'shown even with the startup dialog turned off');
		world.activation = true;
		const retried = await save(saver, 'v2');
		assert.equal(retried.error, null);
		assert.equal(world.content('wiki.html'), 'v2');
	});

	test('after a failed write, the previous version stays on disk and the next save works', async () => {
		const { saver, world } = await savedOnce('v1');
		world.failNextWrite = true;
		const failed = await save(saver, 'v2');
		assert.equal(failed.error, 'Disk full', "the browser's message: TiddlyWiki already says the save failed");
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

describe('"Forget the file"', () => {
	test('the next save asks for a file again and does not hang', { timeout: 5000 }, async () => {
		const { saver, world } = await savedOnce('v1', { settings: { 'allow-indexedDB?': 'yes' } });
		saver.reset();
		world.nextPicks = ['other.html'];
		const result = await withTimeout(save(saver, 'v2'), 1000, 'save after reset');
		assert.equal(result.error, null);
		assert.equal(world.content('other.html'), 'v2');
	});

	test('during a save: the status stays at choosing a file when the save ends', async () => {
		const { saver, wiki, world } = await savedOnce('v1');
		world.writeDelayMs = 30;
		const saving = save(saver, 'v2');
		await new Promise(resolve => setTimeout(resolve, 10)); // the write has started
		saver.reset();
		assert.equal((await saving).error, null, 'the save still ends, in the file it started with');
		assert.equal(status(wiki).state, 'choose');
		assert.equal(status(wiki).file, '');
	});

	test('forgets only this wiki: another wiki on the same site keeps its file', async () => {
		const settings = { 'allow-indexedDB?': 'yes' };
		const world = new World();
		world.nextPicks = ['a.html', 'b.html'];
		const a = await savedOnce('a1', { url: 'https://example.com/a.html', settings, world });
		const b = await savedOnce('b1', { url: 'https://example.com/b.html', settings, world, indexedDB: a.browser.indexedDB });
		assert.equal(a.world.content('b.html'), 'b1');
		a.saver.reset();
		await a.saver.idle();
		const later = reopen(b, { url: 'https://example.com/b.html' });
		const result = await save(later.saver, 'b2');
		assert.equal(result.error, null);
		assert.equal(a.world.pickerCalls.length, 2, 'b.html is still remembered');
		assert.equal(a.world.content('b.html'), 'b2');
		const after = reopen(a, { url: 'https://example.com/a.html' });
		await save(after.saver, 'a2');
		assert.equal(a.world.pickerCalls.length, 3, 'a.html is forgotten');
	});
});

describe('versioned backups', () => {
	// A backup at each save, as the tests below count them. `spaced`: as by default.
	const settings = { 'save-style': 'single-file-version-backup', 'minutes-between-backups': '0' };
	const spaced = { 'save-style': 'single-file-version-backup' };
	const keepAll = { ...settings, 'backups-to-keep': '0' };

	const backups = (world, folder = 'folder/backups/wiki/') => world.filesUnder(folder).map(path => path.split('/').pop()).sort();
	const DATED = /^wiki\.\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.html$/;
	const TIME_ONLY = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.html$/;
	const MINUTE = 60 * 1000;
	const DAY = 24 * 60 * MINUTE;
	// The time of a backup made `age` ms ago, as the plugin writes it in names.
	const stamp = age => new Date(Date.now() - age).toISOString().replace(/:/g, '-').replace('.', '-');
	// The name of a backup made `age` ms ago, as the plugin names them now...
	const backupAt = age => 'wiki.' + stamp(age) + '.html';
	// ...and as 0.9 to 0.12 named them, with the time only.
	const timeOnlyAt = age => stamp(age) + '.html';
	// A folder with the wiki file and backups made at these ages.
	const withBackups = (ages, folder = 'folder/backups/wiki', nameAt = backupAt) => {
		const world = new World();
		world.dirs.add('folder').add('folder/backups').add(folder);
		world.writeFile('folder/wiki.html', 'before');
		const names = Object.fromEntries(ages.map(age => [age, nameAt(age)]));
		for (const [age, name] of Object.entries(names)) {
			world.writeFile(folder + '/' + name, 'age ' + age);
		}
		return { world, names };
	};

	test('backups go into backups/<wiki file name without .html>/', async () => {
		const { world } = await savedOnce('v1', { settings });
		assert.deepEqual(world.filesUnder('folder/backups/').map(path => path.split('/').slice(0, -1).join('/')), ['folder/backups/wiki']);
	});

	test('the folder keeps the extension when another wiki in the folder has the same name', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.writeFile('folder/wiki.htm', 'another wiki');
		await savedOnce('v1', { world, settings });
		const names = backups(world, 'folder/backups/wiki.html/');
		assert.equal(names.length, 1);
		assert.match(names[0], /^wiki\.html\.\d{4}-/, 'named after the folder, extension included');
		assert.equal(world.dirs.has('folder/backups/wiki'), false);
	});

	test('each backup is named after its wiki and the UTC date and time of the save, in order', async () => {
		const before = 'wiki.' + stamp(0);
		const { saver, world } = await savedOnce('v1', { settings: keepAll });
		await save(saver, 'v2');
		await save(saver, 'v3');
		const names = backups(world);
		assert.equal(names.length, 3);
		for (const name of names) {
			assert.match(name, DATED);
			assert.ok(name >= before, name + ' is not the time of the save');
		}
		const contents = names.map(name => world.content('folder/backups/wiki/' + name));
		assert.deepEqual(contents, ['v1', 'v2', 'v3'], 'sorting by name sorts by save time');
	});

	// The backups the saver lists for the settings, newest first.
	const LISTED = '$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/';
	const listed = wiki => [...wiki.tiddlers.values()].filter(tiddler => tiddler.title.startsWith(LISTED))
		.sort((a, b) => (a.saved < b.saved ? 1 : -1));

	test('the backups are listed for the settings: time of the save, size, and an address to open them by', async () => {
		const { saver, wiki, world } = await savedOnce('first', { settings: keepAll });
		await save(saver, 'x'.repeat(51200));
		await save(saver, 'y'.repeat(2400000));
		const list = listed(wiki);
		assert.deepEqual(list.map(backup => backup.name).sort(), backups(world));
		for (const backup of list) {
			assert.equal(backup.title, LISTED + 'folder/backups/wiki/' + backup.name, 'titled by its path from the chosen folder, for the tree');
			const time = backup.saved.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d{3})$/, '$1-$2-$3T$4-$5-$6-$7Z');
			assert.equal(backup.name, 'wiki.' + time + '.html', 'the time in the name, as a TiddlyWiki date: ' + backup.saved);
		}
		assert.deepEqual(list.map(backup => backup.size), ['2.4 MB', '51 kB', '5 bytes']);
		const opened = await Promise.all(list.map(backup => world.blobs.get(backup.url).text()));
		assert.deepEqual(opened.map(text => text.slice(0, 5)), ['yyyyy', 'xxxxx', 'first'], 'each address opens its backup');
		assert.equal(status(wiki)['backup-folder'], 'folder/backups/wiki');
		assert.equal(status(wiki)['backups-more'], '');
	});

	test('for a wiki opened from disk, a backup is linked by its place next to the wiki, so it opens as the file itself', async () => {
		const { saver, wiki, world } = await savedOnce('v1', { url: 'file:///home/me/my%20notes/my%20wiki.html', settings });
		await save(saver, 'v2');
		const list = listed(wiki);
		assert.equal(list.length, 2);
		for (const backup of list) {
			assert.equal(backup.url, 'backups/my%20wiki/' + backup.name.replace(/ /g, '%20'), 'relative to the page, with spaces encoded');
			assert.match(backup.name, /^my wiki\./);
		}
		assert.equal(world.blobs.size, 0, 'no address made from the file');
	});

	test('...unless the chosen folder does not hold the file the page was opened from: then where the backups are is not known', async () => {
		// The wiki is saved under another name, so nothing says that the folder is the page's own.
		const { wiki, world } = await savedOnce('v1', { url: 'file:///home/me/notes/wiki.html', settings: { ...settings, 'wiki-file-name': 'other.html' } });
		const list = listed(wiki);
		assert.equal(list.length, 1);
		assert.match(list[0].url, /^blob:/);
		assert.equal(await world.blobs.get(list[0].url).text(), 'v1');
	});

	test('for a wiki that a web server serves from the chosen folder, a backup is linked by its place too', async () => {
		const world = new World();
		world.served = 'folder'; // such as python3 -m http.server in the wiki's folder
		const { saver, wiki } = await savedOnce('v1', { url: 'http://localhost:8000/wiki.html', world, settings });
		// The backups are listed once the wiki file is written: the first save already compares it.
		// The server answers for this page with the size and time of the file in the folder: it serves that folder.
		assert.deepEqual(world.fetches, [{ url: 'http://localhost:8000/wiki.html', method: 'HEAD' }]);
		assert.equal(listed(wiki)[0].url, 'backups/wiki/' + listed(wiki)[0].name);
		await save(saver, 'v2');
		const list = listed(wiki);
		assert.equal(list.length, 2);
		for (const backup of list) {
			assert.equal(backup.url, 'backups/wiki/' + backup.name);
		}
		assert.equal(world.blobs.size, 0);
		await save(saver, 'v3');
		assert.equal(world.fetches.length, 1, 'asked once');
		assert.ok(listed(wiki).every(backup => backup.url === 'backups/wiki/' + backup.name));
	});

	test('...and right away when the wiki opens with the folder remembered', async () => {
		const world = new World();
		world.served = 'folder';
		const first = await savedOnce('v1', { url: 'http://localhost:8000/wiki.html#Some%20tiddler', world, settings });
		world.fetches.length = 0;
		const second = reopen(first, { url: 'http://localhost:8000/wiki.html#Some%20tiddler' });
		await second.saver.ready;
		assert.deepEqual(world.fetches, [{ url: 'http://localhost:8000/wiki.html', method: 'HEAD' }], 'without the #fragment');
		assert.deepEqual(listed(second.wiki).map(backup => backup.url), listed(second.wiki).map(backup => 'backups/wiki/' + backup.name));
		assert.equal(listed(second.wiki).length, 1);
	});

	test('a website that has its own copy of the wiki is asked twice at most, and backups are read from the folder', async () => {
		const world = new World();
		const { saver, wiki } = await savedOnce('v1', { url: 'https://example.com/wiki.html', world, settings });
		for (const text of ['v2', 'v3', 'v4', 'v5']) {
			await save(saver, text);
		}
		assert.equal(world.fetches.length, 2);
		assert.ok(world.fetches.every(request => request.method === 'HEAD' && request.url === 'https://example.com/wiki.html'), 'only this page, and only its headers');
		assert.ok(listed(wiki).every(backup => backup.url.startsWith('blob:')));
		assert.equal(world.blobs.size, 5);
	});

	test('the server\'s answer serves both questions: a conflict does not ask again what the backups\' addresses asked', async () => {
		const world = new World();
		world.served = 'folder';
		const { saver, wiki } = await savedOnce(wikiPage('v1', 'r1'), { url: 'http://localhost:8000/wiki.html', world, settings });
		assert.equal(world.fetches.length, 1, 'asked for the backups\' addresses');
		world.writeFile('folder/wiki.html', wikiPage('changed elsewhere', 'r9'));
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(status(wiki)['can-reload'], 'yes', 'the server serves the file: reloading opens it');
		assert.equal(world.fetches.length, 1, 'not asked again');
	});

	test('...and the two questions count together: a website with its own copy, asked twice, is not asked about a conflict', async () => {
		const world = new World();
		const { saver, wiki } = await savedOnce(wikiPage('v1', 'r1'), { url: 'https://example.com/wiki.html', world, settings });
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(world.fetches.length, 2);
		world.writeFile('folder/wiki.html', wikiPage('changed elsewhere', 'r9'));
		await save(saver, wikiPage('v3', 'r3'));
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(status(wiki)['can-reload'], 'no');
		assert.equal(world.fetches.length, 2, 'not asked again');
	});

	test('a server that cannot be reached does not fail the save or the list', async () => {
		const world = new World();
		world.offline = true;
		const { saver, wiki } = await savedOnce('v1', { url: 'http://localhost:8000/wiki.html', world, settings });
		assert.equal((await save(saver, 'v2')).error, null);
		assert.equal(listed(wiki).length, 2);
		assert.ok(listed(wiki).every(backup => backup.url.startsWith('blob:')));
	});

	test('in the tree, the folders down to the backups start open, and one the user closed stays closed', async () => {
		// TiddlyWiki's tree keeps each folder's state in $:/state/tree/<path>: "show" is open.
		const STATE = '$:/state/tree/' + LISTED;
		const { saver, wiki } = await savedOnce('v1', { settings });
		for (const folder of ['folder/', 'folder/backups/', 'folder/backups/wiki/']) {
			assert.equal(wiki.tiddlers.get(STATE + folder)?.text, 'show', folder);
		}
		wiki.addTiddler({ title: STATE + 'folder/backups/', text: 'hide' });
		await save(saver, 'v2');
		assert.equal(wiki.tiddlers.get(STATE + 'folder/backups/').text, 'hide');
	});

	test('a backup removed to keep the number leaves the list, and its address is released', async () => {
		const { saver, wiki, world } = await savedOnce('v1', { settings: { ...settings, 'backups-to-keep': '2' } });
		await save(saver, 'v2');
		await save(saver, 'v3');
		assert.deepEqual(listed(wiki).map(backup => backup.name).sort(), backups(world));
		assert.equal(listed(wiki).length, 2);
		assert.equal(world.blobs.size, 2);
	});

	test('they are listed when the wiki opens, once Chrome allows access, and the first save keeps the list', async () => {
		const first = await savedOnce('v1', { settings });
		await save(first.saver, 'v2');
		const second = reopen(first);
		await second.saver.ready;
		const onOpening = listed(second.wiki);
		assert.equal(onOpening.length, 2);
		assert.equal(status(second.wiki)['backup-folder'], 'folder/backups/wiki');
		await save(second.saver, 'v3');
		const after = listed(second.wiki);
		assert.equal(after.length, 3);
		assert.deepEqual(after.slice(1).map(backup => backup.url), onOpening.map(backup => backup.url), 'not read again');
		// Without access yet, nothing can be listed.
		first.world.permission = 'prompt';
		const third = reopen(first);
		await third.saver.ready;
		assert.deepEqual(listed(third.wiki), []);
	});

	test('at most the 100 newest are listed, and the status says how many more there are', async () => {
		const ages = Array.from({ length: 130 }, (_, i) => (i + 1) * 60 * MINUTE);
		const { world, names } = withBackups(ages);
		const { wiki } = await savedOnce('v1', { world, settings: keepAll });
		const list = listed(wiki);
		assert.equal(list.length, 100);
		assert.equal(await world.blobs.get(list[0].url).text(), 'v1', 'the newest first');
		assert.equal(list[99].name, names[99 * 60 * MINUTE]);
		assert.equal(status(wiki)['backups-more'], '31');
	});

	test('"Forget the file" and choosing another folder clear the list; the next save lists the new folder', async () => {
		const { saver, wiki, world } = await savedOnce('v1', { settings });
		world.nextPicks = ['other'];
		await saver.chooseFile();
		assert.deepEqual(listed(wiki), []);
		assert.equal(world.blobs.size, 0);
		await save(saver, 'v2');
		assert.equal(listed(wiki).length, 1);
		assert.ok(listed(wiki)[0].title.startsWith(LISTED + 'other/backups/wiki/wiki.'), listed(wiki)[0].title);
		assert.equal(status(wiki)['backup-folder'], 'other/backups/wiki');
		saver.reset();
		assert.deepEqual(listed(wiki), []);
		assert.equal(status(wiki)['backup-folder'], '');
	});

	test('a list that cannot be made does not fail the save', async () => {
		const { saver, wiki, world, browser } = await savedOnce('v1', { settings });
		browser.window.URL.createObjectURL = () => { throw new Error('no addresses today'); };
		const result = await save(saver, 'v2');
		assert.equal(result.error, null);
		assert.equal(world.content('folder/wiki.html'), 'v2');
		assert.equal(status(wiki).state, 'ready');
	});

	test('a save whose write of the wiki file fails deletes no backup', async () => {
		const { saver, world } = await savedOnce('v1', { settings: { ...settings, 'backups-to-keep': '1' } });
		const before = world.filesUnder('folder/backups/wiki/');
		world.failWritesTo.add('folder/wiki.html');
		assert.notEqual((await save(saver, 'v2')).error, null);
		assert.equal(world.content('folder/wiki.html'), 'v1');
		for (const path of before) {
			assert.equal(world.content(path), 'v1', 'the backup of the last save that happened is kept');
		}
		world.failWritesTo.clear();
		assert.equal((await save(saver, 'v3')).error, null);
		assert.deepEqual(world.filesUnder('folder/backups/wiki/').map(path => world.content(path)), ['v3'], 'then pruned as usual');
	});

	// How many times the page listed the folder of the wiki's backups.
	const listings = world => world.listings.filter(path => path === 'folder/backups/wiki').length;

	test('the page keeps the list of backups: only its first save lists their folder, once', async () => {
		const { saver, wiki, world } = await savedOnce('v1', { settings: { ...settings, 'backups-to-keep': '2' } });
		assert.equal(listings(world), 1, 'to prune and to list them for the settings');
		await save(saver, 'v2');
		await save(saver, 'v3');
		assert.equal(listings(world), 1);
		assert.deepEqual(backups(world).map(name => world.content('folder/backups/wiki/' + name)), ['v1', 'v3'], 'pruned as before');
		assert.deepEqual(listed(wiki).map(backup => backup.name).sort(), backups(world));
	});

	test('a backup deleted elsewhere: the save that cannot delete it lists the folder again', async () => {
		const { saver, wiki, world } = await savedOnce('v1', { settings: { ...settings, 'backups-to-keep': '2' } });
		await save(saver, 'v2');
		world.files.delete('folder/backups/wiki/' + backups(world)[1]);
		assert.equal((await save(saver, 'v3')).error, null);
		assert.equal(listings(world), 2);
		assert.deepEqual(listed(wiki).map(backup => backup.name).sort(), backups(world), 'the list shows the folder as it is');
		await save(saver, 'v4');
		assert.equal(listings(world), 2, 'then the page keeps the list again');
		assert.deepEqual(backups(world).map(name => world.content('folder/backups/wiki/' + name)), ['v1', 'v4']);
	});

	test('a wiki file written elsewhere since this page saved it: the next save lists the folder again', async () => {
		const { saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'), { settings });
		// A backup from another device, which a sync tool brings with the wiki file, unchanged.
		const elsewhere = backupAt(MINUTE);
		world.writeFile('folder/backups/wiki/' + elsewhere, 'from another device');
		world.writeFile('folder/wiki.html', wikiPage('v1', 'r1'));
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(listings(world), 2);
		assert.ok(listed(wiki).some(backup => backup.name === elsewhere), 'its backup is listed');
	});

	test('with the check before saving disabled, each save lists the folder, once', async () => {
		const { saver, world } = await savedOnce('v1', { settings: { ...settings, 'check-consistency?': 'no' } });
		await save(saver, 'v2');
		assert.equal(listings(world), 2);
	});

	test('by default, a backup at most every 10 minutes: the saves between write only the wiki file', async () => {
		await withClock(async advance => {
			const { saver, world } = await savedOnce('v1', { settings: spaced });
			const opened = world.lookups.length;
			advance(9 * MINUTE);
			assert.equal((await save(saver, 'v2')).error, null);
			assert.equal(world.content('folder/wiki.html'), 'v2');
			assert.deepEqual(backupContents(world), ['v1']);
			assert.deepEqual(world.lookups.slice(opened).filter(path => path.startsWith('folder/backups')), [], 'nothing opened in backups/');
			advance(MINUTE);
			assert.equal((await save(saver, 'v3')).error, null);
			assert.deepEqual(backupContents(world), ['v1', 'v3'], '10 minutes after the last backup');
		});
	});

	test('"Minutes between backups" at 0 makes a backup at each save', async () => {
		const { saver, world } = await savedOnce('v1', { settings: { ...spaced, 'minutes-between-backups': '0' } });
		await save(saver, 'v2');
		assert.deepEqual(backupContents(world), ['v1', 'v2']);
	});

	test('"Minutes between backups" that is not a whole number is 10', async () => {
		for (const minutes of ['2.5', '-1', 'ten', '']) {
			await withClock(async advance => {
				const { saver, world } = await savedOnce('v1', { settings: { ...spaced, 'minutes-between-backups': minutes } });
				advance(9 * MINUTE);
				await save(saver, 'v2');
				assert.deepEqual(backupContents(world), ['v1'], minutes);
				advance(MINUTE);
				await save(saver, 'v3');
				assert.deepEqual(backupContents(world), ['v1', 'v3'], minutes);
			});
		}
	});

	test('the first save of a visit counts the backups already in the folder', async () => {
		const recent = withBackups([2 * MINUTE]);
		await savedOnce('v1', { world: recent.world, settings: spaced });
		assert.equal(recent.world.content('folder/wiki.html'), 'v1');
		assert.deepEqual(backupContents(recent.world), ['age ' + 2 * MINUTE], 'one from 2 minutes before: none made');
		const older = withBackups([10 * MINUTE]);
		await savedOnce('v1', { world: older.world, settings: spaced });
		assert.deepEqual(backupContents(older.world), ['age ' + 10 * MINUTE, 'v1']);
	});

	test('a backup dated later than now, e.g. from a device whose clock is ahead, does not stop backups', async () => {
		const { world } = withBackups([-5 * MINUTE]);
		await savedOnce('v1', { world, settings: spaced });
		assert.equal(backupContents(world).length, 2);
	});

	test('with one file, nothing is listed', async () => {
		const { wiki, world } = await savedOnce('v1');
		assert.deepEqual(listed(wiki), []);
		assert.equal(world.blobs.size, 0);
	});

	// Runs `steps` with Date.now() under the test's control: `advance(ms)` moves it forward.
	async function withClock(steps) {
		const realNow = Date.now;
		let time = realNow();
		Date.now = () => time;
		try {
			await steps(ms => { time += ms; });
		} finally {
			Date.now = realNow;
		}
	}

	// The contents of the backups, oldest first.
	const backupContents = world => backups(world).map(name => world.content('folder/backups/wiki/' + name));

	test('after a break, the last save before it stays', async () => {
		for (const keep of ['20', '3']) {
			await withClock(async advance => {
				// Yesterday: 21 saves, 3 minutes apart. Today: one save.
				const { saver, world } = await savedOnce('yesterday 1', { settings: { ...settings, 'backups-to-keep': keep } });
				for (let i = 2; i <= 21; i++) {
					advance(3 * MINUTE);
					assert.equal((await save(saver, 'yesterday ' + i)).error, null);
				}
				advance(DAY);
				assert.equal((await save(saver, 'today')).error, null);
				const contents = backupContents(world);
				assert.ok(contents.includes('yesterday 21'), `keeping ${keep}: ${contents.join(', ')}`);
				assert.ok(contents.length <= Number(keep), `keeping ${keep}: ${contents.length} kept`);
			});
		}
	});

	test('during a long session, backups from about half an hour, an hour and two hours before stay', async () => {
		await withClock(async advance => {
			// Three hours, saving every minute.
			const { saver, world } = await savedOnce('minute 0', { settings });
			for (let i = 1; i <= 180; i++) {
				advance(MINUTE);
				assert.equal((await save(saver, 'minute ' + i)).error, null);
			}
			const minutesAgo = backupContents(world).map(text => 180 - Number(text.split(' ')[1]));
			assert.ok(minutesAgo.length <= 20, minutesAgo.length + ' kept');
			for (const target of [30, 60, 120]) {
				assert.ok(minutesAgo.some(ago => ago >= target / 1.25 && ago <= target * 1.25),
					`nothing from about ${target} minutes before: ${minutesAgo.join(', ')}`);
			}
		});
	});

	test('a small number to keep is still spread over time', async () => {
		// A backup every hour for 10 days, keeping 5.
		const ages = Array.from({ length: 240 }, (_, i) => (i + 1) * 60 * MINUTE);
		const { world, names } = withBackups(ages);
		await savedOnce('v1', { world, settings: { ...settings, 'backups-to-keep': '5' } });
		const kept = backups(world);
		assert.equal(kept.length, 5);
		assert.ok(kept.includes(names[60 * MINUTE]), 'the one before the new one');
		assert.ok(kept.includes(names[240 * 60 * MINUTE]), 'the oldest');
		assert.ok(ages.some(age => age > DAY && age < 9 * DAY && kept.includes(names[age])), 'one from days before');
	});

	test('the number to keep caps the total, and the oldest backup always stays', async () => {
		const ages = [0.5 * MINUTE, 3 * MINUTE, 7 * MINUTE, 300 * DAY];
		const { world, names } = withBackups(ages);
		await savedOnce('v1', { world, settings: { ...settings, 'backups-to-keep': '3' } });
		const kept = backups(world);
		assert.equal(kept.length, 3);
		assert.ok(kept.includes(names[300 * DAY]));
		assert.equal(world.content('folder/backups/wiki/' + kept.at(-1)), 'v1', 'the newest is always kept');
	});

	test('keeping 1 keeps only the newest', async () => {
		const { world } = withBackups([MINUTE, DAY]);
		await savedOnce('v1', { world, settings: { ...settings, 'backups-to-keep': '1' } });
		assert.deepEqual(backupContents(world), ['v1']);
	});

	test('20 by default reach back months, and 0 keeps all', async () => {
		// A backup every 6 hours for 120 days: 480 of them.
		const ages = Array.from({ length: 480 }, (_, i) => (i + 1) * 6 * 60 * MINUTE);
		const byDefault = withBackups(ages);
		await savedOnce('v1', { world: byDefault.world, settings });
		const kept = backups(byDefault.world);
		assert.ok(kept.length <= 20, kept.length + ' kept');
		assert.ok(kept.includes(byDefault.names[ages.at(-1)]), 'the oldest, 120 days ago, is kept');
		const days = kept.map(name => (Date.now() - Date.parse(name.replace(/^wiki\./, '').replace(/T(\d\d)-(\d\d)-(\d\d)-(\d\d\d)Z\.html$/, 'T$1:$2:$3.$4Z'))) / DAY);
		assert.ok(days.some(age => age > 7 && age < 60), 'something from weeks ago: ' + days.map(Math.round));
		const all = withBackups(ages);
		await savedOnce('v1', { world: all.world, settings: keepAll });
		assert.equal(backups(all.world).length, 481);
	});

	test('backups that 0.9 to 0.12 named after the time only are other files: left where they are', async () => {
		const old = withBackups([MINUTE, 2 * DAY], 'folder/backups/wiki.html', timeOnlyAt); // up to 0.11
		const { world } = old;
		world.dirs.add('folder/backups/wiki');
		const inNewFolder = timeOnlyAt(3 * DAY); // 0.12
		world.writeFile('folder/backups/wiki/' + inNewFolder, 'age ' + 3 * DAY);
		const { saver, wiki } = await savedOnce('v1', { world, settings: { ...settings, 'backups-to-keep': '1' } });
		await save(saver, 'v2');
		assert.deepEqual(backups(world, 'folder/backups/wiki.html/'), [old.names[MINUTE], old.names[2 * DAY]].sort());
		assert.equal(world.content('folder/backups/wiki.html/' + old.names[2 * DAY]), 'age ' + 2 * DAY);
		assert.equal(world.content('folder/backups/wiki/' + inNewFolder), 'age ' + 3 * DAY);
		assert.equal(backups(world).filter(name => DATED.test(name)).length, 1, 'only its own backups are thinned');
		const listed = [...wiki.tiddlers.keys()].filter(title => title.startsWith('$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/'));
		assert.equal(listed.length, 1, 'and listed');
	});

	test('other files in a backup folder, backups of another wiki included, are never deleted, moved or renamed', async () => {
		const { world } = withBackups([MINUTE], 'folder/backups/wiki.html', timeOnlyAt);
		world.writeFile('folder/backups/wiki.html/0f3a9c.html', 'a 0.8.0 backup');
		world.writeFile('folder/backups/wiki.html/notes.txt', 'my notes');
		world.dirs.add('folder/backups/wiki');
		const otherWiki = 'notes.' + stamp(DAY) + '.html';
		world.writeFile('folder/backups/wiki/' + otherWiki, 'a backup of notes.html');
		const { saver } = await savedOnce('v1', { world, settings: { ...settings, 'backups-to-keep': '1' } });
		await save(saver, 'v2');
		assert.equal(world.content('folder/backups/wiki.html/0f3a9c.html'), 'a 0.8.0 backup');
		assert.equal(world.content('folder/backups/wiki.html/notes.txt'), 'my notes');
		assert.equal(world.content('folder/backups/wiki/' + otherWiki), 'a backup of notes.html');
		assert.deepEqual(backups(world).filter(name => DATED.test(name)).length, 1);
		assert.equal(backups(world, 'folder/backups/wiki.html/').filter(name => TIME_ONLY.test(name)).length, 1, 'a backup named after the time only stays too');
	});

	test('a new "Wiki file name" takes effect at the next save, without reloading', async () => {
		const { saver, wiki, world } = await savedOnce('v1', { settings });
		wiki.settings['wiki-file-name'] = 'updated.html';
		const result = await save(saver, 'v2');
		assert.equal(result.error, null);
		assert.equal(world.content('folder/updated.html'), 'v2');
		assert.equal(world.content('folder/wiki.html'), 'v1', 'the previous file is left as it was');
		assert.equal(status(wiki).file, 'folder/updated.html');
		assert.deepEqual(world.confirms, [], 'a new file, named by the user: nothing to ask');
		assert.deepEqual(backups(world, 'folder/backups/updated/').map(name => name.split('.')[0]), ['updated']);
	});

	test('a "Wiki file name" that is another existing file asks before replacing it', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.writeFile('folder/notes.html', 'another wiki');
		const { saver, wiki } = await savedOnce('v1', { world, settings });
		wiki.settings['wiki-file-name'] = 'notes.html';
		world.confirmAnswer = false;
		const declined = await save(saver, 'v2');
		assert.equal(declined.reported, false, 'no alert: the user chose not to');
		assert.equal(world.confirms[0], '"folder" already has "notes.html".\n\nDo you wish to replace it with this wiki?');
		assert.equal(world.content('folder/notes.html'), 'another wiki');
		assert.equal(status(wiki).state, 'error');
		assert.equal(status(wiki).error, '"folder" already has "notes.html".');
		assert.deepEqual(world.modals, [], 'no dialog either: the settings show what to change');
		world.confirmAnswer = true;
		assert.equal((await save(saver, 'v3')).error, null);
		assert.equal(world.content('folder/notes.html'), 'v3');
	});

	test('a remembered folder without the file: once the user agrees to create it, the save goes through', async () => {
		for (const revision of ['r1', null]) {
			const first = await savedOnce(wikiPage('v1', revision), { settings, world: new World() });
			const second = reopen(first, { revision, settings: { ...settings, 'wiki-file-name': 'updated.html' } });
			await second.saver.ready;
			const result = await save(second.saver, wikiPage('v2', 'r2'));
			assert.deepEqual([result.reported, result.error], [true, null], 'revision ' + revision + ': ' + status(second.wiki).error);
			assert.equal(first.world.confirms.length, 1, 'asked before creating it');
			assert.match(first.world.content('folder/updated.html'), /v2/);
			assert.equal(status(second.wiki).state, 'ready');
		}
	});

	test('an empty wiki file is never changed elsewhere: it has nothing to lose', async () => {
		// Left empty, for example by a save that stopped after creating it.
		const first = await savedOnce(wikiPage('v1', 'r1'), { settings });
		first.world.writeFile('folder/wiki.html', '');
		const second = reopen(first, { revision: 'r1' });
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'ready', 'not a conflict on opening');
		const savedOk = async text => {
			const result = await save(second.saver, text);
			return result.reported && result.error === null;
		};
		assert.ok(await savedOk(wikiPage('v2', 'r2')), 'nor on the first save: ' + status(second.wiki).error);
		first.world.writeFile('folder/wiki.html', '');
		assert.ok(await savedOk(wikiPage('v3', 'r3')), 'nor later: ' + status(second.wiki).error);
		assert.match(first.world.content('folder/wiki.html'), /v3/);
	});

	test('switching back to a file this page saved to does not ask', async () => {
		const { saver, wiki, world } = await savedOnce('v1', { settings });
		wiki.settings['wiki-file-name'] = 'updated.html';
		await save(saver, 'v2');
		wiki.settings['wiki-file-name'] = '';
		assert.equal((await save(saver, 'v3')).error, null);
		assert.equal(world.content('folder/wiki.html'), 'v3');
		assert.deepEqual(world.confirms, []);
	});

	test('saves into the file the page was opened from, not one named after the wiki title', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.writeFile('folder/demo2.html', 'before');
		const { wiki } = await savedOnce('v1', { world, url: 'file:///home/me/notes/demo2.html', settings });
		assert.equal(world.content('folder/demo2.html'), 'v1');
		assert.equal(world.content('folder/My Wiki.html'), undefined);
		assert.equal(status(wiki).file, 'folder/demo2.html');
		assert.deepEqual(world.filesUnder('folder/backups/demo2/').map(path => path.split('/').pop().split('.')[0]), ['demo2']);
		assert.deepEqual(world.confirms, [], 'the folder has the file: nothing to ask');
	});

	test('"Wiki file name" still decides the file', async () => {
		const { world } = await savedOnce('v1', { settings: { ...settings, 'wiki-file-name': 'custom.html' } });
		assert.equal(world.content('folder/custom.html'), 'v1');
	});

	test('a "Wiki filename" with / or \\ is not used: the default name is', async () => {
		for (const name of ['sub/custom.html', 'sub\\custom.html']) {
			const { world } = await savedOnce('v1', { settings: { ...settings, 'wiki-file-name': name } });
			assert.equal(world.content('folder/wiki.html'), 'v1', name);
		}
	});

	test('a "Wiki filename" that does not end with .html or .htm is not used: the default name is', async () => {
		for (const name of ['mywiki', 'my.wiki', 'notes.txt', 'wiki.html.bak']) {
			const { world } = await savedOnce('v1', { settings: { ...settings, 'wiki-file-name': name } });
			assert.equal(world.content('folder/wiki.html'), 'v1', name);
			assert.equal(world.content('folder/' + name), undefined, name);
		}
		for (const name of ['Custom.HTML', 'custom.htm']) {
			const { world } = await savedOnce('v1', { settings: { ...settings, 'wiki-file-name': name } });
			assert.equal(world.content('folder/' + name), 'v1', name);
		}
	});

	test('"Backups to keep" that is not a whole number keeps 20', async () => {
		for (const keep of ['2.5', '-1', '1e1', 'two']) {
			const { saver, world } = await savedOnce('v0', { settings: { ...settings, 'backups-to-keep': keep } });
			for (let i = 1; i <= 25; i++) {
				assert.equal((await save(saver, 'v' + i)).error, null);
			}
			assert.equal(backupContents(world).length, 20, keep);
		}
	});

	test('without a file name in the address, the file is named after the wiki\'s title', async () => {
		const { world } = await savedOnce('v1', { url: 'https://example.com/', settings });
		assert.equal(world.content('folder/My Wiki.html'), 'v1');
	});

	test('...with what a file name cannot have replaced, and a name when nothing is left', async () => {
		for (const [title, file] of [['Notes: work/home?', 'Notes_ work_home_.html'], [' a\\b <c>|"d"*  ', 'a_b _c___d__.html'], ['...', 'tiddlywiki.html'], ['', 'tiddlywiki.html']]) {
			const world = new World();
			const wiki = createWiki(settings);
			wiki.siteTitle = title;
			const { saver } = startSaver(createBrowser({ url: 'https://example.com/', world }), wiki);
			const result = await save(saver, 'v1');
			assert.equal(result.error, null, JSON.stringify(title));
			assert.deepEqual(world.filesUnder('folder/').filter(path => !path.includes('/backups/')), ['folder/' + file]);
		}
	});

	test('over http(s), a folder without the file is used without asking', async () => {
		const { world } = await savedOnce('v1', { settings });
		assert.deepEqual(world.confirms, []);
		assert.equal(world.content('folder/wiki.html'), 'v1');
	});

	test('a wiki opened from disk asks before creating its file in a folder without it', async () => {
		const world = new World();
		world.confirmAnswer = false;
		const wiki = createWiki(settings);
		const { saver } = startSaver(createBrowser({ world, url: 'file:///home/me/notes/demo2.html' }), wiki);
		const declined = await save(saver, 'v1');
		assert.equal(declined.reported, false, 'no alert: the user chose not to save');
		assert.equal(world.confirms.length, 1);
		assert.equal(world.confirms[0], '"folder" has no "demo2.html".\n\nDo you wish to save the wiki there as a new file?');
		assert.deepEqual(world.filesUnder('folder/'), [], 'nothing created');
		assert.equal(status(wiki).state, 'choose');
		assert.equal(status(wiki).error, '"folder" has no "demo2.html".');
		world.confirmAnswer = true;
		assert.equal((await save(saver, 'v2')).error, null);
		assert.equal(world.pickerCalls.length, 2, 'the declined folder was not kept');
		assert.equal(world.content('folder/demo2.html'), 'v2');
	});

	test('a remembered folder that no longer has the file asks before creating it', async () => {
		const first = await savedOnce('v1', { settings });
		first.world.files.delete('folder/wiki.html');
		first.world.confirmAnswer = false;
		const second = reopen(first);
		const result = await save(second.saver, 'v2');
		assert.equal(result.reported, false);
		assert.equal(first.world.confirms.length, 1);
		assert.equal(first.world.content('folder/wiki.html'), undefined);
	});

	test('the folder picker opens in the folder of the file chosen before', async () => {
		const { saver, wiki, world } = await savedOnce('v1'); // one file: wiki.html
		wiki.settings['save-style'] = 'single-file-version-backup';
		await save(saver, 'v2');
		const folderPick = world.pickerCalls.find(call => call.kind === 'directory');
		assert.equal(folderPick.options.startIn?.name, 'wiki.html');
	});

	test('...also after reopening the wiki, from the file remembered before', async () => {
		const first = await savedOnce('v1');
		const second = reopen(first, { settings: { ...first.wiki.settings, ...settings } });
		await save(second.saver, 'v2');
		const folderPick = first.world.pickerCalls.find(call => call.kind === 'directory');
		assert.equal(folderPick.options.startIn?.name, 'wiki.html');
	});

	test('...and from the dialog\'s button, which opens the picker itself', async () => {
		const first = await savedOnce('v1');
		const second = reopen(first, { settings: { ...first.wiki.settings, ...settings } });
		await second.saver.ready;
		await second.saver.chooseFile();
		const folderPick = first.world.pickerCalls.find(call => call.kind === 'directory');
		assert.equal(folderPick.options.startIn?.name, 'wiki.html');
	});

	test('the status gives the folder of a wiki opened from disk', async () => {
		for (const [url, folder] of [
			['file:///home/me/notes/demo2.html', '/home/me/notes'],
			['file:///C:/Users/me/My%20Wiki/wiki.html', 'C:/Users/me/My Wiki'],
			['https://example.com/wiki.html', '']
		]) {
			const wiki = createWiki();
			await startSaver(createBrowser({ url }), wiki).saver.ready;
			assert.equal(status(wiki)['page-folder'], folder, url);
			assert.equal(status(wiki)['page-file'], url.endsWith('.html') ? decodeURIComponent(url.split('/').pop()) : '', url);
		}
	});

	test('switching to versioned backups without reloading saves into the chosen folder', async () => {
		const { saver, wiki, world } = await savedOnce('v1');
		wiki.settings['save-style'] = 'single-file-version-backup';
		const result = await save(saver, 'v2');
		assert.equal(result.error, null);
		assert.equal(world.content('folder/wiki.html'), 'v2');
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

	test('a backup opened from its file, in backups/<wiki>/, is a copy to look at too', () => {
		for (const url of [
			'file:///home/me/my%20notes/backups/my%20wiki/my%20wiki.2026-11-29T08-18-18-664Z.html',
			'http://localhost:8000/backups/wiki/wiki.2026-11-29T08-18-18-664Z.html#Some%20tiddler'
		]) {
			const wiki = createWiki({ 'show-welcome-modal?': 'yes' });
			assert.equal(startSaver(createBrowser({ url }), wiki).saver, null, url);
			assert.equal(status(wiki).state, 'copy', url);
		}
		// A file with such a name elsewhere, or another file among the backups, is a wiki like any other.
		for (const url of [
			'file:///home/me/notes/wiki.2026-11-29T08-18-18-664Z.html',
			'file:///home/me/notes/backups/wiki/notes.html',
			'file:///home/me/notes/backups/other/wiki.2026-11-29T08-18-18-664Z.html'
		]) {
			assert.notEqual(startSaver(createBrowser({ url }), createWiki()).saver, null, url);
		}
	});

	test('a backup opened in a tab is a copy to look at: the saver stands down, and the status says so', () => {
		const world = new World();
		const wiki = createWiki({ 'show-welcome-modal?': 'yes' });
		const browser = createBrowser({ url: 'blob:https://example.com/0b2d3c1e-7a51-4c62-9a3e-5d1f0c9b8a77', world });
		assert.equal(startSaver(browser, wiki).saver, null, 'TiddlyWiki uses its other savers');
		assert.equal(status(wiki).state, 'copy');
		assert.deepEqual(world.modals, []);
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

	test('choosing a file with another name saves there without asking: the picker has already emptied it', async () => {
		const world = new World();
		world.writeFile('other.html', 'another wiki');
		world.nextPicks = ['other.html'];
		const browser = createBrowser({ world, url: 'https://example.com/wiki.html' });
		const result = await save(startSaver(browser, createWiki()).saver, 'v1');
		assert.equal(result.error, null);
		assert.deepEqual(world.confirms, [], 'declining could only leave the file empty');
		assert.equal(world.content('other.html'), 'v1');
	});

});

describe('a wiki opened from a file on Android, at a content:// address', () => {
	// Android's file apps give the page an address that ends with the file's whole path, encoded
	// as one part.
	const DOCUMENT = 'content://com.android.externalstorage.documents/document/primary%3A%5BDocuments%5D%20%2FTW%2FTiddlyWiki%20Empty%20Native%20Saver_.html';
	const NAME = 'TiddlyWiki Empty Native Saver_.html';

	test('with backups, the save goes to the file the page was opened from', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.writeFile('folder/' + NAME, 'as opened');
		const wiki = createWiki({ 'save-style': 'single-file-version-backup' });
		const { saver } = startSaver(createBrowser({ world, url: DOCUMENT }), wiki);
		assert.equal((await save(saver, 'v1')).error, null);
		assert.equal(world.content('folder/' + NAME), 'v1');
		assert.equal(status(wiki).file, 'folder/' + NAME);
		assert.equal(status(wiki)['page-file'], NAME);
	});

	test('the file\'s name is read from each kind of address', async () => {
		const suggested = async url => {
			const world = new World();
			const { saver } = startSaver(createBrowser({ world, url }), createWiki());
			await save(saver, 'v1');
			return world.pickerCalls[0].options.suggestedName;
		};
		assert.equal(await suggested(DOCUMENT), NAME);
		assert.equal(await suggested('content://com.android.externalstorage.documents/document/primary%3Anotes.html'), 'notes.html', 'a file at the top of the storage');
		assert.equal(await suggested('content://com.google.android.apps.nbu.files.provider/1/file%3A%2F%2F%2Fstorage%2Femulated%2F0%2FDownload%2Fnotes.html'), 'notes.html');
		assert.equal(await suggested('content://media/external/downloads/1000224190'), 'My Wiki.html', 'no name in the address: the wiki\'s title');
	});

	const MEDIA = 'content://media/external/downloads/1000224190'; // no name in this address

	test('a page that is not from a web server counts as opened from disk', async () => {
		const opened = async url => {
			const wiki = createWiki();
			await startSaver(createBrowser({ url }), wiki).saver.ready;
			return status(wiki);
		};
		for (const url of [DOCUMENT, MEDIA, 'app://wiki/notes.html']) {
			const page = await opened(url);
			assert.equal(page['opened-from'], 'disk', url);
			assert.equal(page['page-folder'], '', url + ': only a file:// address is a path');
		}
		for (const url of ['https://example.com/wiki.html', 'http://localhost:8080/wiki.html']) {
			assert.equal((await opened(url))['opened-from'], 'web', url);
		}
		assert.equal((await opened('file:///home/me/notes/wiki.html'))['page-folder'], '/home/me/notes');
	});

	test('with backups, a folder without the wiki file asks before the file is created', async () => {
		const world = new World();
		world.confirmAnswer = false;
		const wiki = createWiki({ 'save-style': 'single-file-version-backup' });
		const { saver } = startSaver(createBrowser({ world, url: MEDIA }), wiki);
		await save(saver, 'v1');
		assert.deepEqual(world.confirms, ['"folder" has no "My Wiki.html".\n\nDo you wish to save the wiki there as a new file?']);
		assert.deepEqual(world.filesUnder('folder/'), [], 'nothing created');
	});

	test('the file is remembered between visits only when the user allows it, as for file://', async () => {
		const first = await savedOnce('v1', { url: DOCUMENT });
		await save(reopen(first, { url: DOCUMENT }).saver, 'v2');
		assert.equal(first.world.pickerCalls.length, 2, 'asked for the file again');
		const allowed = await savedOnce('v1', { url: DOCUMENT, settings: { 'allow-indexedDB?': 'yes' } });
		assert.equal((await save(reopen(allowed, { url: DOCUMENT }).saver, 'v2')).error, null);
		assert.equal(allowed.world.pickerCalls.length, 1, 'not asked again');
	});

	test('a conflict offers "Reload" when the file has the name in the page\'s address', async () => {
		const url = 'content://com.android.externalstorage.documents/document/primary%3ATW%2Fwiki.html';
		const { saver, wiki, world } = await savedOnce('v1', { url }); // the picker gives wiki.html
		world.writeFile('wiki.html', 'saved elsewhere');
		await save(saver, 'v2');
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(status(wiki)['can-reload'], 'yes');
	});
});

describe('with backups, which file in the chosen folder is the wiki', () => {
	const backups = { 'save-style': 'single-file-version-backup' };
	const remembering = { ...backups, 'allow-indexedDB?': 'yes' };
	const MEDIA = 'content://media/external/downloads/1000224190'; // opened from disk, no name in the address
	const topLevel = world => world.filesUnder('folder/').filter(path => !path.includes('/backups/')).sort();
	// A folder with `files`, and the wiki opened at `url` from a file with the mark `revision`.
	const open = (files, { url = MEDIA, revision = null, settings = backups } = {}) => {
		const world = new World();
		world.dirs.add('folder');
		for (const [name, content] of Object.entries(files)) {
			world.writeFile('folder/' + name, content);
		}
		const browser = createBrowser({ world, url, revision });
		const wiki = createWiki(settings);
		return { world, browser, wiki, saver: startSaver(browser, wiki).saver };
	};

	test('a page opened from disk: the file with the page\'s revision mark, whatever its name', async () => {
		const { world, wiki, saver } = open({ 'notes.html': wikiPage('v1', 'r1'), 'My Wiki.html': wikiPage('another', 'r0'), 'other.html': 'no mark' }, { revision: 'r1' });
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content('folder/notes.html'), wikiPage('v2', 'r2'));
		assert.equal(world.content('folder/My Wiki.html'), wikiPage('another', 'r0'), 'the file named after the title is left alone');
		assert.equal(status(wiki).file, 'folder/notes.html');
		assert.deepEqual(world.confirms, []);
	});

	test('...and a new title does not move the saves to another file', async () => {
		const { world, wiki, saver } = open({ 'notes.html': wikiPage('v1', 'r1') }, { revision: 'r1' });
		await save(saver, wikiPage('v2', 'r2'));
		wiki.siteTitle = 'New Name';
		assert.equal((await save(saver, wikiPage('v3', 'r3'))).error, null);
		assert.deepEqual(topLevel(world), ['folder/notes.html']);
		assert.equal(world.content('folder/notes.html'), wikiPage('v3', 'r3'));
	});

	test('files in the folders below, and files that are not HTML, do not count', async () => {
		const { world, saver } = open({ 'notes.html': wikiPage('v1', 'r1'), 'sub/copy.html': wikiPage('v1', 'r1'), 'notes.txt': 'text' }, { revision: 'r1' });
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content('folder/notes.html'), wikiPage('v2', 'r2'));
		assert.deepEqual(world.confirms, []);
	});

	test('one HTML file that cannot be told to be the page\'s: a question before saving to it', async () => {
		const { world, wiki, saver } = open({ 'notes.html': 'as opened' });
		assert.equal((await save(saver, 'v1')).error, null);
		assert.deepEqual(world.confirms, ['"notes.html" in "folder" may not be the file you opened.\n\nDo you wish to save the wiki to it?']);
		assert.deepEqual(topLevel(world), ['folder/notes.html']);
		assert.equal(world.content('folder/notes.html'), 'v1');
		assert.equal(status(wiki).file, 'folder/notes.html');
	});

	test('...declined: nothing is written, and the folder is not remembered', async () => {
		const { world, browser, wiki, saver } = open({ 'notes.html': 'as opened' }, { settings: remembering });
		world.confirmAnswer = false;
		const declined = await save(saver, 'v1');
		assert.equal(declined.reported, false, 'no alert: the user chose not to save');
		assert.equal(world.content('folder/notes.html'), 'as opened');
		assert.equal(status(wiki).state, 'choose');
		assert.equal(status(wiki).error, 'Not saved: no file was chosen.');
		const second = reopen({ world, browser, wiki }, { url: MEDIA });
		await second.saver.ready;
		assert.equal(status(second.wiki).file, '', 'no folder on the next visit');
	});

	test('several HTML files, none with the page\'s mark: "Wiki filename" is asked for', async () => {
		const { world, wiki, saver } = open({ 'a.html': 'one', 'b.html': 'two' });
		const stopped = await save(saver, 'v1');
		assert.equal(stopped.reported, false, 'no alert');
		assert.equal(status(wiki).state, 'choose');
		assert.equal(status(wiki).error, '"folder" has several HTML files. Set "Wiki filename" to the one you opened.');
		assert.deepEqual(world.confirms, []);
		assert.deepEqual(topLevel(world).map(path => world.content(path)), ['one', 'two'], 'nothing written, nothing created');
		wiki.settings['wiki-file-name'] = 'b.html';
		assert.equal((await save(saver, 'v1')).error, null);
		assert.equal(world.content('folder/b.html'), 'v1');
		assert.equal(world.content('folder/a.html'), 'one');
	});

	test('two files with the page\'s mark, such as a copy: "Wiki filename" is asked for', async () => {
		const { world, wiki, saver } = open({ 'notes.html': wikiPage('v1', 'r1'), 'notes (1).html': wikiPage('v1', 'r1') }, { revision: 'r1' });
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(status(wiki).error, '"folder" has several HTML files. Set "Wiki filename" to the one you opened.');
		assert.deepEqual(topLevel(world).map(path => world.content(path)), [wikiPage('v1', 'r1'), wikiPage('v1', 'r1')]);
	});

	test('an autosave does not ask: it stops, and the next save asks', async () => {
		const first = open({ 'notes.html': 'as opened' }, { settings: remembering });
		assert.equal((await save(first.saver, 'v1')).error, null);
		const second = reopen(first, { url: MEDIA }); // the file still has no mark
		await second.saver.ready;
		await save(second.saver, 'v2', 'autosave');
		assert.equal(status(second.wiki).state, 'error');
		assert.equal(status(second.wiki).error, '"notes.html" in "folder" may not be the file you opened.');
		assert.equal(first.world.confirms.length, 1, 'the autosave did not ask');
		assert.equal(first.world.content('folder/notes.html'), 'v1');
		assert.equal((await save(second.saver, 'v2')).error, null);
		assert.equal(first.world.confirms.length, 2);
		assert.equal(first.world.content('folder/notes.html'), 'v2');
	});

	test('on opening, the remembered folder shows the file it found', async () => {
		const first = open({ 'notes.html': wikiPage('v1', 'r1'), 'other.html': 'no mark' }, { revision: 'r1', settings: remembering });
		assert.equal((await save(first.saver, wikiPage('v2', 'r2'))).error, null);
		const second = reopen(first, { url: MEDIA, revision: 'r2' });
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'ready');
		assert.equal(status(second.wiki).file, 'folder/notes.html');
		assert.ok([...second.wiki.tiddlers.keys()].some(title => /notes\.[^/]*\.html$/.test(title)), 'and lists its backups');
	});

	test('...and only the folder when the file cannot be told yet', async () => {
		const first = open({ 'notes.html': 'as opened' }, { settings: remembering });
		assert.equal((await save(first.saver, 'v1')).error, null);
		const second = reopen(first, { url: MEDIA });
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'ready');
		assert.equal(status(second.wiki).file, 'folder');
	});

	test('a page from a website: named after the title when the folder is chosen, and not renamed by a new title', async () => {
		const { world, wiki, saver } = open({}, { url: 'https://example.com/' });
		await save(saver, 'v1');
		wiki.siteTitle = 'New Name';
		assert.equal((await save(saver, 'v2')).error, null);
		assert.deepEqual(topLevel(world), ['folder/My Wiki.html']);
		assert.equal(world.content('folder/My Wiki.html'), 'v2');
	});

	test('a page from a website does not look for its file in the folder', async () => {
		const { world, saver } = open({ 'copy.html': wikiPage('v1', 'r1') }, { url: 'https://example.com/', revision: 'r1' });
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content('folder/My Wiki.html'), wikiPage('v2', 'r2'));
		assert.equal(world.content('folder/copy.html'), wikiPage('v1', 'r1'));
	});
});

describe('with backups, the wiki file in a folder just chosen is checked before the first save', () => {
	const backups = { 'save-style': 'single-file-version-backup' };
	const backupsIn = world => world.filesUnder('folder/backups/').map(path => world.content(path));
	// The page opened at `url` with the mark `revision`; the folder to be chosen holds `files`,
	// written before the page was opened, unless `later`.
	const open = (files, { url = 'file:///b/wiki.html', revision = 'rB', later = false } = {}) => {
		const world = new World();
		world.dirs.add('folder');
		const write = () => Object.entries(files).forEach(([name, content]) => world.writeFile('folder/' + name, content));
		if (!later) write();
		const browser = createBrowser({ world, url, revision });
		if (later) write();
		const wiki = createWiki(backups);
		return { world, wiki, saver: startSaver(browser, wiki).saver };
	};

	test('another wiki with the same filename is not replaced: a conflict, and "Replace" keeps it as a backup', async () => {
		const { world, wiki, saver } = open({ 'wiki.html': wikiPage('wiki A', 'rA') });
		const result = await save(saver, wikiPage('wiki B', 'rB2'));
		assert.equal(result.reported, false, 'no alert');
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(world.content('folder/wiki.html'), wikiPage('wiki A', 'rA'));
		assert.deepEqual(backupsIn(world), [], 'no backup of the wiki that was not saved');
		assert.deepEqual(world.modals, [DIALOG]);
		await saver.overwrite(); // "Replace"
		assert.equal((await save(saver, wikiPage('wiki B', 'rB2'))).error, null);
		assert.equal(world.content('folder/wiki.html'), wikiPage('wiki B', 'rB2'));
		assert.deepEqual(backupsIn(world).sort(), [wikiPage('wiki A', 'rA'), wikiPage('wiki B', 'rB2')].sort());
	});

	test('a page from a website does not replace a newer file saved from it', async () => {
		const { world, wiki, saver } = open({ 'demo.html': wikiPage('demo + my notes', 'r1') }, { url: 'https://example.com/demo.html', revision: 'demo' });
		await save(saver, wikiPage('demo + other notes', 'r2'));
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(world.content('folder/demo.html'), wikiPage('demo + my notes', 'r1'));
	});

	test('a file with this page\'s mark is saved without a question', async () => {
		const { world, saver } = open({ 'wiki.html': wikiPage('v1', 'rB') });
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content('folder/wiki.html'), wikiPage('v2', 'r2'));
		assert.deepEqual(world.confirms, []);
	});

	test('a missing or empty file is saved, as before', async () => {
		for (const files of [{}, { 'wiki.html': '' }]) {
			const { world, saver } = open(files, { url: 'https://example.com/wiki.html' });
			assert.equal((await save(saver, wikiPage('v1', 'r1'))).error, null, JSON.stringify(files));
			assert.equal(world.content('folder/wiki.html'), wikiPage('v1', 'r1'));
		}
	});

	test('a page with a mark: a file without one is a conflict, as for a remembered file', async () => {
		const { world, wiki, saver } = open({ 'wiki.html': wikiPage('saved by another saver') });
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(world.content('folder/wiki.html'), wikiPage('saved by another saver'));
	});

	test('no mark on either side: saved when the file is older than the page, a conflict when newer', async () => {
		const older = open({ 'wiki.html': wikiPage('v1') }, { revision: null });
		assert.equal((await save(older.saver, wikiPage('v2'))).error, null);
		assert.equal(status(older.wiki).state, 'ready');
		assert.equal(older.world.content('folder/wiki.html'), wikiPage('v2'));
		const newer = open({ 'wiki.html': wikiPage('saved later') }, { revision: null, later: true });
		await save(newer.saver, wikiPage('v2'));
		assert.equal(status(newer.wiki).state, 'conflict');
		assert.match(status(newer.wiki).error, /changed after this page was opened/);
		assert.equal(newer.world.content('folder/wiki.html'), wikiPage('saved later'));
	});
});

describe('wikiFolder(), for other plugins: the folder the wiki is saved in', () => {
	const backups = { 'save-style': 'single-file-version-backup' };
	const remembering = { ...backups, 'allow-indexedDB?': 'yes' };
	const DISK = 'file:///home/me/folder/wiki.html';
	// Opens the wiki, in a world whose folder "folder" has the wiki file. `wikiFolder` is the
	// function as another plugin gets it.
	const open = ({ url = DISK, settings = backups, world = new World(), indexedDB, revision = null, file = 'wiki.html' } = {}) => {
		world.dirs.add('folder');
		if (!world.files.has('folder/' + file)) {
			world.writeFile('folder/' + file, 'as opened');
		}
		const browser = createBrowser({ url, world, indexedDB, revision });
		const wiki = createWiki(settings);
		const { saver, load } = startSaver(browser, wiki);
		return { browser, wiki, saver, world, wikiFolder: () => load('folder.js').wikiFolder() };
	};
	const saved = async options => {
		const page = open(options);
		assert.equal((await save(page.saver, 'v1')).error, null);
		return page;
	};

	test('is the folder once the wiki is saved there with backups: a file can be written beside the wiki', async () => {
		const page = open();
		assert.equal(await page.wikiFolder(), null, 'no folder chosen yet');
		assert.equal((await save(page.saver, 'v1')).error, null);
		const folder = await page.wikiFolder();
		assert.equal(folder && folder.kind, 'directory');
		assert.equal(folder.name, 'folder');
		const files = await folder.getDirectoryHandle('files', { create: true });
		const writable = await (await files.getFileHandle('photo.png', { create: true })).createWritable();
		await writable.write('image');
		await writable.close();
		assert.equal(page.world.content('folder/files/photo.png'), 'image');
	});

	test('is the remembered folder on a later visit, before any save', async () => {
		const first = await saved({ settings: remembering });
		const second = open({ settings: remembering, world: first.world, indexedDB: first.browser.indexedDB });
		await second.saver.ready;
		const folder = await second.wikiFolder();
		assert.equal(folder && folder.name, 'folder');
	});

	test('is null while Chrome has yet to allow writing there, and nothing is asked', async () => {
		const first = await saved({ settings: remembering });
		first.world.permission = 'prompt'; // a new visit: Chrome asks again
		const second = open({ settings: remembering, world: first.world, indexedDB: first.browser.indexedDB });
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'allow');
		const before = [first.world.permissionRequests, first.world.pickerCalls.length];
		assert.equal(await second.wikiFolder(), null);
		assert.deepEqual([first.world.permissionRequests, first.world.pickerCalls.length], before, 'no prompt, no picker');
	});

	test('is null without backups, and when the plugin does not save', async () => {
		const oneFile = await saved({ settings: {} });
		assert.equal(await oneFile.wikiFolder(), null, 'one file: the plugin has no folder');
		const first = await saved({ settings: remembering });
		const disabled = open({ settings: { ...remembering, 'enable-saver?': 'no' }, world: first.world, indexedDB: first.browser.indexedDB });
		await disabled.saver.ready;
		assert.equal(await disabled.wikiFolder(), null, 'disabled');
		const browser = createBrowser({ url: DISK });
		delete browser.window.showSaveFilePicker;
		delete browser.window.showOpenFilePicker;
		delete browser.window.showDirectoryPicker;
		const { saver, load } = startSaver(browser, createWiki(backups));
		assert.equal(saver, null);
		assert.equal(await load('folder.js').wikiFolder(), null, 'a browser without the file pickers');
	});

	test('is null when the page\'s address does not reach the folder: a link beside the wiki would not open', async () => {
		const name = 'TiddlyWiki Empty Native Saver_.html';
		const android = await saved({ url: 'content://com.android.externalstorage.documents/document/primary%3ATW%2FTiddlyWiki%20Empty%20Native%20Saver_.html', file: name });
		assert.equal(android.world.content('folder/' + name), 'v1');
		assert.equal(await android.wikiFolder(), null, 'Android: the address is not a path');
		const website = await saved({ url: 'https://example.com/wiki.html' });
		await save(website.saver, 'v2');
		assert.equal(await website.wikiFolder(), null, 'a website: the page is not in the folder');
	});

	test('is the folder for a wiki that a web server serves from it', async () => {
		const world = new World();
		world.served = 'folder'; // such as python3 -m http.server in the wiki's folder
		const page = await saved({ url: 'http://localhost:8000/wiki.html', world });
		await save(page.saver, 'v2');
		const folder = await page.wikiFolder();
		assert.equal(folder && folder.name, 'folder');
	});
});

describe('status shown in the settings', () => {

	test('after a save: the file, that it is remembered, the permission and the time', async () => {
		const { wiki } = await savedOnce('v1');
		assert.equal(status(wiki).file, 'wiki.html');
		assert.equal(status(wiki).remembered, 'yes');
		assert.equal(status(wiki).permission, 'granted');
		assert.match(status(wiki)['last-saved'], /^\d{17}$/, 'a TiddlyWiki date');
		assert.equal(status(wiki).error, '');
	});

	test('a change of "Keep backups" shows at once: nothing chosen for the new mode, then the file again', async () => {
		const { saver, wiki } = await savedOnce('v1');
		wiki.changeSetting('save-style', 'single-file-version-backup');
		assert.equal(status(wiki).state, 'choose', 'the next save asks for a folder');
		assert.equal(status(wiki).file, '');
		wiki.changeSetting('save-style', 'single-file');
		assert.equal(status(wiki).state, 'ready', 'back to the file in use');
		assert.equal(status(wiki).file, 'wiki.html');
		assert.equal((await save(saver, 'v2')).error, null);
	});

	test('over file:// without the IndexedDB option, the file is shown as not remembered', async () => {
		const { wiki } = await savedOnce('v1', { url: 'file:///home/me/wiki.html' });
		assert.equal(status(wiki).remembered, 'no');
	});

	test('a failed save shows its error', async () => {
		const { saver, wiki, world } = await savedOnce('v1');
		world.failNextWrite = true;
		const result = await save(saver, 'v2');
		assert.equal(status(wiki).error, result.error);
		assert.equal(status(wiki).state, 'error');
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

	test('"Forget the file" clears it', async () => {
		const { saver, wiki } = await savedOnce('v1');
		saver.reset();
		assert.equal(status(wiki).file, '');
		assert.equal(status(wiki).remembered, 'no');
	});
});

describe('dialog at startup', () => {
	const WELCOME = DIALOG;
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

describe('state shown in the status', () => {
	test('is "ready" after a save, and says whether the wiki was opened from disk', async () => {
		const web = await savedOnce('v1');
		assert.equal(status(web.wiki).state, 'ready');
		assert.equal(status(web.wiki)['opened-from'], 'web');
		const disk = await savedOnce('v1', { url: 'file:///home/me/wiki.html' });
		assert.equal(status(disk.wiki)['opened-from'], 'disk');
	});

	test('on opening the wiki with a remembered file: "ready", or "allow" when Chrome will ask', async () => {
		const first = await savedOnce('v1');
		const granted = reopen(first);
		await granted.saver.ready;
		assert.equal(status(granted.wiki).state, 'ready');
		first.world.permission = 'prompt';
		const prompt = reopen(first);
		await prompt.saver.ready;
		assert.equal(status(prompt.wiki).state, 'allow');
	});

	test('a wiki opened with nothing remembered shows "choose"', async () => {
		const wiki = createWiki();
		const { saver } = startSaver(createBrowser(), wiki);
		await saver.ready;
		assert.equal(status(wiki).state, 'choose');
		assert.equal(status(wiki)['suggested-name'], 'wiki.html');
	});

	test('is "unsupported" in a browser without the file pickers', () => {
		const browser = createBrowser();
		delete browser.window.showSaveFilePicker;
		const wiki = createWiki();
		startSaver(browser, wiki);
		assert.equal(status(wiki).state, 'unsupported');
	});

});

describe('revision mark: a page older than the remembered file', () => {
	// TiddlyWiki renders the mark into every save (see tiddlywiki.test.mjs); here the pages
	// carry made-up revisions such as 'r1'.
	test('the saver writes the text exactly as TiddlyWiki rendered it', async () => {
		const { world } = await savedOnce(wikiPage('v1', 'r1'));
		assert.equal(world.content('wiki.html'), wikiPage('v1', 'r1'));
	});

	test('opening the demo again from the website does not overwrite the copy saved from it; "Replace" does', async () => {
		for (const demoRevision of ['demo', null]) { // the demo page with its own mark, or none
			// First visit: the user saves a copy of the demo.
			const first = await savedOnce(wikiPage('demo + my notes', 'r1'), { world: new World() });
			const copy = first.world.content('wiki.html');
			// Later visit: the website serves the original demo again.
			const second = reopen(first, { revision: demoRevision });
			await second.saver.ready;
			const result = await save(second.saver, wikiPage('demo + other notes', 'r2'));
			assert.equal(result.reported, false, 'no alert, and the wiki stays unsaved');
			assert.equal(first.world.content('wiki.html'), copy);
			assert.equal(status(second.wiki).state, 'conflict');
			assert.match(status(second.wiki).error, /^"wiki\.html" has changes that this page does not have\.$/);
			assert.equal(first.world.modals.at(-1), DIALOG);
			assert.equal(first.world.textReads, 0, 'only the start of the file is read');
			await second.saver.overwrite();
			assert.equal((await save(second.saver, wikiPage('demo + other notes', 'r3'))).error, null);
			assert.match(first.world.content('wiki.html'), /other notes/);
		}
	});

	test('a page opened from the saved file saves normally, visit after visit', async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'));
		const second = reopen(first, { revision: 'r1' });
		assert.equal((await save(second.saver, wikiPage('v2', 'r2'))).error, null);
		const third = reopen(second, { revision: 'r2' });
		assert.equal((await save(third.saver, wikiPage('v3', 'r3'))).error, null);
		assert.match(first.world.content('wiki.html'), /v3/);
	});

	test('a page opened from an older save does not overwrite a later one', async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'));
		await save(first.saver, wikiPage('v2', 'r2')); // saved again, for example in another tab
		const second = reopen(first, { revision: 'r1' });
		await save(second.saver, wikiPage('v1 + edits', 'r3'));
		assert.equal(status(second.wiki).state, 'conflict');
		assert.match(first.world.content('wiki.html'), /v2/);
	});

	test('a file saved since by another saver is not overwritten, with or without a mark', async () => {
		for (const other of ['by-download-saver', null]) {
			const first = await savedOnce(wikiPage('v1', 'r1'), { world: new World() });
			first.world.writeFile('wiki.html', wikiPage('saved by another saver', other));
			const second = reopen(first, { revision: 'r1' });
			await save(second.saver, wikiPage('v1 + edits', 'r2'));
			assert.equal(status(second.wiki).state, 'conflict', String(other));
			assert.match(first.world.content('wiki.html'), /another saver/);
		}
	});

	test('without a mark on either side, the time-based check decides as before', async () => {
		const first = await savedOnce(wikiPage('v1'));
		const second = reopen(first);
		assert.equal((await save(second.saver, wikiPage('v2'))).error, null);
	});

	test('with "Ask before replacing" unticked, the mark is not checked', async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'), { settings: { 'check-consistency?': 'no' } });
		const second = reopen(first);
		assert.equal((await save(second.saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(first.world.headReads, 0);
	});
});

describe('the text of a save', () => {
	test('is written as TiddlyWiki rendered it, also when it has no revision mark', async () => {
		const world = new World();
		const { saver } = startSaver(createBrowser({ world }), createWiki());
		await save(saver, wikiPage('v1'));
		assert.equal(world.content('wiki.html'), wikiPage('v1'));
	});
});

describe('on opening the wiki, a remembered file with changes this page does not have', () => {
	const dialogOn = { 'show-welcome-modal?': 'yes' };

	test('shows the conflict at once, before anything is saved', async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'), { settings: dialogOn });
		first.world.modals.length = 0;
		const second = reopen(first); // the original page again, without a mark
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'conflict');
		assert.match(status(second.wiki).error, /^"wiki\.html" has changes that this page does not have\.$/);
		assert.deepEqual(first.world.modals, [DIALOG]);
		assert.equal(first.world.content('wiki.html'), wikiPage('v1', 'r1'));
		assert.equal(first.world.textReads, 0, 'only the start of the file is read');
	});

	test('is not reported when the page was opened from that file', async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'), { settings: dialogOn });
		first.world.modals.length = 0;
		const second = reopen(first, { revision: 'r1' });
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'ready');
		assert.deepEqual(first.world.modals, []);
	});

	test('shows in the status only, when the dialog on opening is turned off', async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'));
		const second = reopen(first);
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'conflict');
		assert.deepEqual(first.world.modals, []);
	});

	test('is not checked with "Ask before replacing" unticked', async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'), { settings: { ...dialogOn, 'check-consistency?': 'no' } });
		first.world.modals.length = 0;
		const second = reopen(first);
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'ready');
		assert.equal(first.world.headReads, 0);
	});
});

describe('a page from a website, when the version the user saved is in the file on disk', () => {
	const dialogOn = { 'show-welcome-modal?': 'yes' };

	test('on opening, after a refresh: the status says the page is the website\'s version', async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'), { settings: dialogOn });
		first.world.modals.length = 0;
		first.world.fetches.length = 0;
		const second = reopen(first); // the website's page again
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'conflict');
		assert.equal(status(second.wiki)['website-version'], 'yes');
		assert.equal(status(second.wiki)['can-reload'], 'no');
		assert.deepEqual(first.world.modals, [DIALOG]);
		assert.deepEqual(first.world.fetches, [{ url: 'https://example.com/wiki.html', method: 'HEAD' }], 'only the headers of this page are asked for');
		assert.equal(first.world.content('wiki.html'), wikiPage('v1', 'r1'));
	});

	test('found by the first save, when Chrome had to allow access first; the server is not asked at every edit', async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'));
		first.world.permission = 'prompt';
		const second = reopen(first);
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'allow');
		assert.equal(status(second.wiki)['website-version'], '');
		first.world.fetches.length = 0;
		const result = await save(second.saver, wikiPage('v2')); // a click: Chrome allows
		assert.equal(result.reported, false);
		assert.equal(status(second.wiki).state, 'conflict');
		assert.equal(status(second.wiki)['website-version'], 'yes');
		assert.equal(first.world.content('wiki.html'), wikiPage('v1', 'r1'));
		await save(second.saver, wikiPage('v3'), 'autosave');
		await save(second.saver, wikiPage('v4'), 'autosave');
		assert.equal(first.world.fetches.length, 1);
		assert.equal(status(second.wiki)['website-version'], 'yes');
	});

	test('a page that a web server serves from that file is not the website\'s version: reloading it shows the file', async () => {
		const world = new World();
		world.served = ''; // such as python3 -m http.server in the wiki's folder
		const url = 'http://localhost:8000/wiki.html';
		const first = await savedOnce(wikiPage('v1', 'r1'), { url, world });
		const second = reopen(first, { url, revision: 'r1' }); // loaded from the file
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'ready');
		world.writeFile('wiki.html', wikiPage('saved from another tab', 'r2'));
		const result = await save(second.saver, wikiPage('v2'));
		assert.equal(result.reported, false);
		assert.equal(status(second.wiki).state, 'conflict');
		assert.equal(status(second.wiki)['website-version'], '');
		assert.equal(status(second.wiki)['can-reload'], 'yes');
	});

	test('a file changed elsewhere after this tab saved to it keeps the usual message', async () => {
		const { saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'));
		world.writeFile('wiki.html', wikiPage('saved from another tab', 'r9'));
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(status(wiki).state, 'conflict');
		assert.match(status(wiki).error, /changed elsewhere since this tab last saved it/);
		assert.equal(status(wiki)['website-version'], '', 'this page has changes of its own');
		assert.equal(status(wiki)['can-reload'], 'no');
	});

	test('a wiki opened from disk is never the website\'s version', async () => {
		const disk = 'file:///home/me/wiki.html';
		const first = await savedOnce(wikiPage('v1', 'r2'), { url: disk, settings: { 'allow-indexedDB?': 'yes' } });
		const second = reopen(first, { url: disk, revision: 'r1' });
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'conflict');
		assert.equal(status(second.wiki)['website-version'], '');
		assert.equal(status(second.wiki)['can-reload'], 'yes');
		assert.deepEqual(first.world.fetches, []);
	});

	test('when the server cannot be reached, the page still counts as the website\'s version', async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'));
		first.world.offline = true;
		const second = reopen(first);
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'conflict');
		assert.equal(status(second.wiki)['website-version'], 'yes');
	});

	test('a server that does not answer does not hold up the page', async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'));
		first.world.silentServer = true;
		first.world.longestWait = 20; // the page gives the server a few seconds
		const second = reopen(first);
		await withTimeout(second.saver.ready, 2000, 'opening the wiki');
		assert.equal(status(second.wiki).state, 'conflict');
		assert.equal(status(second.wiki)['website-version'], 'yes');
	});

	test('a browser without request deadlines (before Chrome 103) still asks the server', async () => {
		const world = new World();
		world.served = '';
		world.requestDeadlines = false;
		const url = 'http://localhost:8000/wiki.html';
		const first = await savedOnce(wikiPage('v1', 'r1'), { url, world });
		const second = reopen(first, { url, revision: 'r1' });
		await second.saver.ready;
		world.writeFile('wiki.html', wikiPage('saved from another tab', 'r2'));
		await save(second.saver, wikiPage('v2'));
		assert.equal(status(second.wiki).state, 'conflict');
		assert.equal(status(second.wiki)['can-reload'], 'yes');
	});

	test('is cleared once the user replaces the file', async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'));
		const second = reopen(first);
		await second.saver.ready;
		assert.equal(status(second.wiki)['website-version'], 'yes');
		await second.saver.overwrite();
		assert.equal((await save(second.saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(status(second.wiki).state, 'ready');
		assert.equal(status(second.wiki)['website-version'], '');
	});
});

describe('reloading to keep the changes in the file', () => {
	const disk = 'file:///home/me/wiki.html';

	test('is offered when the page was opened from that file on disk', async () => {
		const { saver, wiki, world } = await savedOnce('v1', { url: disk });
		world.writeFile('wiki.html', 'saved from another tab');
		await save(saver, 'v2');
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(status(wiki)['can-reload'], 'yes');
	});

	test('is not offered for a page from a website, or opened from a file with another name', async () => {
		for (const url of ['https://example.com/wiki.html', 'file:///home/me/copy.html']) {
			const { saver, wiki, world } = await savedOnce('v1', { url }); // the picker gives wiki.html
			world.writeFile('wiki.html', 'saved elsewhere');
			await save(saver, 'v2');
			assert.equal(status(wiki).state, 'conflict', url);
			assert.equal(status(wiki)['can-reload'], 'no', url);
		}
	});

	test('is offered when the conflict shows on opening, too', async () => {
		const first = await savedOnce(wikiPage('v1', 'r2'), { url: disk, settings: { 'allow-indexedDB?': 'yes' } });
		const second = reopen(first, { url: disk, revision: 'r1' }); // an older version of that file
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'conflict');
		assert.equal(status(second.wiki)['can-reload'], 'yes');
	});

	describe('with backups: only when the folder has the name of the page\'s folder', () => {
		const backups = { 'save-style': 'single-file-version-backup' };
		const conflictIn = async url => {
			const { saver, wiki, world } = await savedOnce('v1', { url, settings: backups }); // the picker gives "folder"
			world.writeFile('folder/wiki.html', 'saved from another tab');
			await save(saver, 'v2');
			assert.equal(status(wiki).state, 'conflict', url);
			return status(wiki)['can-reload'];
		};

		test('a page opened from disk, from that folder or another', async () => {
			assert.equal(await conflictIn('file:///home/me/folder/wiki.html'), 'yes');
			assert.equal(await conflictIn('file:///home/me/FOLDER/wiki.html'), 'yes', 'whatever the case');
			assert.equal(await conflictIn('file:///home/me/wiki.html'), 'no', 'the folder "me"');
			assert.equal(await conflictIn('file:///wiki.html'), 'no', 'no folder in the address');
		});

		test('a page on Android: the folder is in the encoded path, when there is one', async () => {
			const android = 'content://com.android.externalstorage.documents/document/primary%3A';
			assert.equal(await conflictIn(android + 'folder%2Fwiki.html'), 'yes');
			assert.equal(await conflictIn(android + 'Documents%2Ffolder%2Fwiki.html'), 'yes');
			assert.equal(await conflictIn(android + 'TW%2Fwiki.html'), 'no');
		});

		// A folder chosen for a page opened from disk at `url`, holding a wiki file with another
		// mark, changed `age` ms before the page was opened (negative: after).
		const otherWikiIn = async (url, age) => {
			const world = new World();
			world.dirs.add('folder');
			if (age >= 0) {
				world.writeFile('folder/wiki.html', wikiPage('another wiki', 'rA'));
				world.clock += age;
			}
			const wiki = createWiki(backups);
			const { saver } = startSaver(createBrowser({ world, url, revision: 'rB' }), wiki);
			if (age < 0) {
				world.writeFile('folder/wiki.html', wikiPage('another wiki', 'rA'));
			}
			await save(saver, wikiPage('this wiki', 'rB2'));
			assert.equal(status(wiki).state, 'conflict');
			return status(wiki)['can-reload'];
		};

		test('a folder named alike elsewhere: not offered when the file is older than the page, with another mark', async () => {
			const url = 'file:///home/me/y/folder/wiki.html'; // the chosen folder is x/folder
			assert.equal(await otherWikiIn(url, 10000), 'no', 'the page would hold that file\'s mark');
			assert.equal(await otherWikiIn(url, 1000), 'yes', 'within the leeway for file times');
			assert.equal(await otherWikiIn(url, -1), 'yes', 'changed after: it may be this page\'s file, changed in another tab');
		});

		test('on opening, a remembered folder in another folder', async () => {
			const settings = { ...backups, 'allow-indexedDB?': 'yes' };
			for (const [url, reload] of [['file:///home/me/folder/wiki.html', 'yes'], ['file:///home/me/wiki.html', 'no']]) {
				const first = await savedOnce(wikiPage('v1', 'r2'), { url, settings });
				const second = reopen(first, { url, revision: 'r1' });
				await second.saver.ready;
				assert.equal(status(second.wiki).state, 'conflict', url);
				assert.equal(status(second.wiki)['can-reload'], reload, url);
			}
		});
	});

	test('on opening, not offered for a remembered file older than the page, with another mark', async () => {
		// The page is a copy of another version, opened from elsewhere: a reload opens that copy.
		const first = await savedOnce(wikiPage('v1', 'r2'), { url: disk, settings: { 'allow-indexedDB?': 'yes' } });
		first.world.clock += 10000;
		const second = reopen(first, { url: disk, revision: 'r1' });
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'conflict');
		assert.equal(status(second.wiki)['can-reload'], 'no');
	});

	test('is cleared once the conflict is resolved', async () => {
		const { saver, wiki, world } = await savedOnce('v1', { url: disk });
		world.writeFile('wiki.html', 'saved from another tab');
		await save(saver, 'v2');
		await saver.overwrite();
		await save(saver, 'v3');
		assert.equal(status(wiki).state, 'ready');
		assert.equal(status(wiki)['can-reload'], '');
	});
});

describe('a file or folder that is no longer there', () => {
	const gone = name => new RegExp('"' + name.replace('.', '\\.') + '" was moved or deleted');
	const removeFolder = (world, folder) => {
		for (const path of [...world.files.keys()].filter(path => path.startsWith(folder + '/'))) {
			world.files.delete(path);
		}
		for (const dir of [...world.dirs].filter(dir => dir === folder || dir.startsWith(folder + '/'))) {
			world.dirs.delete(dir);
		}
	};

	test('on opening: the status says so, the dialog offers to choose a file, and the first save asks for one', async () => {
		const first = await savedOnce('v1', { settings: { 'show-welcome-modal?': 'yes' } });
		first.world.files.delete('wiki.html');
		first.world.modals.length = 0;
		const second = reopen(first);
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'choose');
		assert.match(status(second.wiki).error, gone('wiki.html'));
		assert.equal(status(second.wiki).file, '');
		assert.deepEqual(first.world.modals, [DIALOG]);
		const result = await save(second.saver, 'v2');
		assert.equal(result.error, null);
		assert.equal(first.world.pickerCalls.length, 2, 'asked for a file');
		assert.equal(first.world.content('wiki.html'), 'v2');
	});

	test('deleted while the wiki is open: the save opens the dialog instead of an alert, then asks for a file', async () => {
		for (const settings of [{}, { 'check-consistency?': 'no' }]) {
			const { saver, wiki, world } = await savedOnce('v1', { settings, world: new World() });
			world.files.delete('wiki.html');
			const result = await save(saver, 'v2');
			assert.equal(result.reported, false, 'no alert');
			assert.equal(status(wiki).state, 'choose');
			assert.match(status(wiki).error, gone('wiki.html'));
			assert.equal(world.modals.at(-1), DIALOG);
			// Cancelling the picker keeps asking, instead of trying the missing file again.
			world.nextPicks = ['cancel'];
			await save(saver, 'v3');
			assert.equal(world.pickerCalls.length, 2);
			assert.equal((await save(saver, 'v4')).error, null);
			assert.equal(world.pickerCalls.length, 3);
			assert.equal(world.content('wiki.html'), 'v4');
		}
	});

	test('a remembered folder that is no longer there, in versioned-backup mode', async () => {
		const first = await savedOnce('v1', { settings: { 'save-style': 'single-file-version-backup', 'show-welcome-modal?': 'yes' } });
		removeFolder(first.world, 'folder');
		first.world.modals.length = 0;
		const second = reopen(first);
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'choose');
		assert.match(status(second.wiki).error, gone('folder'));
		assert.deepEqual(first.world.modals, [DIALOG]);
		assert.equal((await save(second.saver, 'v2')).error, null);
		assert.equal(first.world.content('folder/wiki.html'), 'v2'); // the picker gives a new "folder"
	});

	test('a remembered file found gone is forgotten: the next visit does not say it again', async () => {
		// Found on opening...
		const first = await savedOnce('v1');
		first.world.files.delete('wiki.html');
		const second = reopen(first);
		await second.saver.ready;
		assert.match(status(second.wiki).error, gone('wiki.html'));
		const third = reopen(first);
		await third.saver.ready;
		assert.equal(status(third.wiki).state, 'choose');
		assert.equal(status(third.wiki).error, '');
		assert.equal(status(third.wiki).remembered, 'no');
		// ...or by a save.
		const saved = await savedOnce('v1', { world: new World() });
		saved.world.files.delete('wiki.html');
		await save(saved.saver, 'v2');
		assert.match(status(saved.wiki).error, gone('wiki.html'));
		const next = reopen(saved);
		await next.saver.ready;
		assert.equal(status(next.wiki).error, '');
	});

	test('a remembered folder found gone is forgotten too', async () => {
		const first = await savedOnce('v1', { settings: { 'save-style': 'single-file-version-backup' } });
		removeFolder(first.world, 'folder');
		await reopen(first).saver.ready;
		const third = reopen(first);
		await third.saver.ready;
		assert.equal(status(third.wiki).state, 'choose');
		assert.equal(status(third.wiki).error, '');
	});

	test('a folder deleted while the wiki is open: the dialog instead of an alert', async () => {
		const { saver, wiki, world } = await savedOnce('v1', { settings: { 'save-style': 'single-file-version-backup' } });
		removeFolder(world, 'folder');
		const result = await save(saver, 'v2');
		assert.equal(result.reported, false, 'no alert');
		assert.equal(status(wiki).state, 'choose');
		assert.match(status(wiki).error, /was moved or deleted/);
	});
});

describe('turning the plugin off and on', () => {
	test('takes effect without reloading: while off, saves go to the other savers', async () => {
		const world = new World();
		const wiki = createWiki({ 'enable-saver?': 'no', 'show-welcome-modal?': 'yes' });
		const { saver } = startSaver(createBrowser({ world }), wiki);
		assert.ok(saver, 'the saver exists, so turning it on works without reloading');
		await saver.ready;
		assert.deepEqual(world.modals, [], 'no dialog while off');
		const off = await save(saver, 'v1');
		assert.equal(off.handled, false);
		assert.equal(world.files.size, 0);
		wiki.settings['enable-saver?'] = 'yes';
		const on = await save(saver, 'v2');
		assert.equal(on.handled, true);
		assert.equal(on.error, null);
	});
});

describe('a settings tiddler that leaves out some settings, as a wiki may have', () => {
	test('those take the plugin\'s value, as the settings page shows them: the saver saves, and the dialog shows', async () => {
		const world = new World();
		const wiki = createWiki();
		delete wiki.settings['enable-saver?'];
		delete wiki.settings['show-welcome-modal?'];
		const { saver } = startSaver(createBrowser({ world }), wiki);
		await saver.ready;
		assert.deepEqual(world.modals, [DIALOG], 'shipped: show the dialog when the wiki opens');
		const saved = await save(saver, 'v1');
		assert.equal(saved.handled, true, 'shipped: save with this plugin');
		assert.equal(saved.error, null);
	});

	test('one it holds, even empty, is its own', async () => {
		const world = new World();
		const { saver } = startSaver(createBrowser({ world }), createWiki({ 'enable-saver?': '' }));
		await saver.ready;
		assert.equal((await save(saver, 'v1')).handled, false);
	});
});

describe('needing permission again', () => {
	test('without a click, the save opens the dialog to allow saving, and the wiki stays unsaved', async () => {
		const { saver, wiki, world } = await savedOnce('v1');
		world.permission = 'prompt';
		world.activation = false;
		const result = await save(saver, 'v2', 'autosave');
		assert.equal(result.reported, false);
		assert.equal(status(wiki).state, 'allow');
		assert.deepEqual(world.modals, [DIALOG]);
		assert.equal(world.content('wiki.html'), 'v1');
	});

	test('a remembered file that needs permission asks for permission, not for another file', async () => {
		const first = await savedOnce('v1');
		first.world.permission = 'prompt';
		first.world.activation = false;
		const second = reopen(first);
		await second.saver.ready;
		await save(second.saver, 'v2', 'autosave');
		assert.equal(status(second.wiki).state, 'allow');
		assert.equal(first.world.pickerCalls.length, 1, 'the picker was not tried');
	});
});

describe('autosaves, made by TiddlyWiki after each edit', () => {
	// The user closes each dialog ("Not now") before the next edit.
	const closeDialogs = world => { world.closedModals = world.modals.length; };
	const autosaves = async (saver, world, count = 3) => {
		for (let i = 1; i <= count; i++) {
			closeDialogs(world);
			const result = await save(saver, 'edit ' + i, 'autosave');
			assert.equal(result.reported, false, 'no alert');
		}
		closeDialogs(world);
	};

	test('never open the file picker: the dialog asks once, and the save button opens the picker', async () => {
		for (const dialog of ['no', 'yes']) {
			const world = new World();
			const wiki = createWiki({ 'show-welcome-modal?': dialog });
			const { saver } = startSaver(createBrowser({ world }), wiki);
			await saver.ready;
			await autosaves(saver, world);
			assert.equal(world.pickerCalls.length, 0, 'startup dialog: ' + dialog);
			assert.deepEqual(world.modals, [DIALOG], 'once, at startup or on the first edit');
			assert.equal(status(wiki).state, 'choose');
			assert.equal((await save(saver, 'saved')).error, null);
			assert.equal(world.pickerCalls.length, 1);
			assert.equal(world.content('wiki.html'), 'saved');
		}
	});

	test('never ask Chrome for permission: the dialog offers it once', async () => {
		// Needed on opening the wiki...
		const first = await savedOnce('v1', { settings: { 'show-welcome-modal?': 'yes' } });
		first.world.permission = 'prompt';
		first.world.modals.length = 0;
		const second = reopen(first);
		await second.saver.ready;
		const shown = first.world.modals.length;
		assert.equal(shown, 1, 'shown on opening');
		first.world.permissionRequests = 0;
		await autosaves(second.saver, first.world);
		assert.equal(first.world.permissionRequests, 0);
		assert.equal(first.world.modals.length, shown, 'the startup dialog already offered it');
		assert.equal(status(second.wiki).state, 'allow');
		// ...or lost while the wiki is open.
		const { saver, world } = await savedOnce('v1', { world: new World() });
		world.permission = 'prompt';
		world.permissionRequests = 0;
		await autosaves(saver, world);
		assert.equal(world.permissionRequests, 0);
		assert.equal(world.modals.length, 1);
		assert.equal((await save(saver, 'saved')).error, null, 'the save button asks');
		assert.equal(world.permissionRequests, 1);
	});

	test('never ask a question: the dialog says what is needed once, and the save button asks', async () => {
		const settings = { 'save-style': 'single-file-version-backup' };
		// A new "Wiki file name" that is another existing file...
		const { saver, wiki, world } = await savedOnce('v1', { settings });
		world.writeFile('folder/other.html', 'another wiki');
		wiki.settings['wiki-file-name'] = 'other.html';
		await autosaves(saver, world);
		assert.deepEqual(world.confirms, []);
		assert.equal(world.content('folder/other.html'), 'another wiki');
		assert.equal(world.modals.length, 1);
		assert.equal(status(wiki).state, 'error');
		assert.equal((await save(saver, 'saved')).error, null);
		assert.equal(world.confirms.length, 1);
		assert.equal(world.content('folder/other.html'), 'saved');
		// ...or a remembered folder without the wiki file, for a wiki opened from disk.
		const disk = 'file:///home/me/wiki.html';
		const first = await savedOnce('v1', { url: disk, settings: { ...settings, 'allow-indexedDB?': 'yes' }, world: new World() });
		first.world.files.delete('folder/wiki.html');
		first.world.confirms.length = 0; // choosing the folder asked about creating the file
		const second = reopen(first, { url: disk });
		await second.saver.ready;
		await autosaves(second.saver, first.world);
		assert.deepEqual(first.world.confirms, []);
		assert.equal(first.world.content('folder/wiki.html'), undefined);
	});

	test('show the dialog about a file changed elsewhere once; the save button shows it again', async () => {
		const { saver, wiki, world } = await savedOnce('v1');
		world.writeFile('wiki.html', 'edited elsewhere');
		await autosaves(saver, world);
		assert.equal(world.modals.length, 1);
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(world.content('wiki.html'), 'edited elsewhere');
		await save(saver, 'saved');
		assert.equal(world.modals.length, 2);
	});

	test('after a successful save, a new problem shows the dialog again', async () => {
		const { saver, world } = await savedOnce('v1');
		world.writeFile('wiki.html', 'edited elsewhere');
		await autosaves(saver, world, 1);
		await saver.overwrite();
		assert.equal((await save(saver, 'replaced')).error, null);
		world.writeFile('wiki.html', 'edited elsewhere again');
		await autosaves(saver, world, 1);
		assert.equal(world.modals.length, 2);
	});

	test('an edit before the folder is chosen keeps the file remembered so far', async () => {
		const first = await savedOnce('v1');
		first.wiki.settings['save-style'] = 'single-file-version-backup';
		await autosaves(first.saver, first.world, 1); // no folder chosen yet
		assert.equal(status(first.wiki).state, 'choose');
		// The folder picker still opens next to that file...
		assert.equal((await save(first.saver, 'v2')).error, null);
		assert.equal(first.world.pickerCalls.at(-1).options.startIn.name, 'wiki.html');
		// ...and going back to one file instead still finds it.
		const other = await savedOnce(wikiPage('v1', 'r1'), { world: new World() });
		other.wiki.settings['save-style'] = 'single-file-version-backup';
		await autosaves(other.saver, other.world, 1);
		other.wiki.settings['save-style'] = 'single-file';
		const back = await save(other.saver, wikiPage('v2', 'r2'));
		assert.equal(back.reported, true);
		assert.equal(back.error, null);
		assert.equal(other.world.pickerCalls.length, 1, 'the remembered file was not forgotten');
		assert.equal(other.world.content('wiki.html'), wikiPage('v2', 'r2'));
	});

	test('after "Forget the file", an edit does not use up the request: the next save asks, even if forgetting failed', async () => {
		const { saver, world, browser } = await savedOnce('v1');
		const indexedDB = browser.window.indexedDB;
		browser.window.indexedDB = undefined; // forgetting fails: the file stays remembered
		saver.reset();
		await saver.idle();
		browser.window.indexedDB = indexedDB;
		assert.equal((await save(saver, 'edit', 'autosave')).reported, false);
		assert.equal(world.content('wiki.html'), 'v1');
		world.nextPicks = ['notes.html'];
		assert.equal((await save(saver, 'v2')).error, null);
		assert.equal(world.content('notes.html'), 'v2');
	});

	test('...and cancelling the picker does not use it up either', async () => {
		const { saver, world, browser } = await savedOnce('v1');
		const indexedDB = browser.window.indexedDB;
		browser.window.indexedDB = undefined; // forgetting fails: the file stays remembered
		saver.reset();
		await saver.idle();
		browser.window.indexedDB = indexedDB;
		world.nextPicks = ['cancel', 'notes.html'];
		assert.equal((await save(saver, 'v2')).reported, false);
		assert.equal((await save(saver, 'v3')).error, null);
		assert.equal(world.content('notes.html'), 'v3', 'asked again, instead of going back to the forgotten file');
		assert.equal(world.content('wiki.html'), 'v1');
	});
});

describe('actions from the dialog and the settings', () => {
	// Chrome opens a picker or its permission prompt only within a few seconds of a click. A big
	// or password-protected wiki takes longer than that to render, so the buttons ask on the click
	// itself, before the save.
	const slowRender = world => { world.activation = false; };

	test('"Choose the wiki file" asks on the click, so a wiki that is slow to render can choose its file', async () => {
		const world = new World();
		const wiki = createWiki();
		const { saver } = startSaver(createBrowser({ world }), wiki);
		await saver.ready;
		await saver.chooseFile();
		assert.equal(world.pickerCalls.length, 1, 'asked before TiddlyWiki renders the wiki');
		assert.equal(status(wiki).file, 'wiki.html');
		assert.deepEqual(world.events, ['tm-save-wiki'], 'then the save starts');
		slowRender(world);
		const result = await save(saver, 'v1'); // the save TiddlyWiki starts
		assert.equal(result.reported, true);
		assert.equal(result.error, null);
		assert.equal(world.content('wiki.html'), 'v1');
		assert.equal(world.pickerCalls.length, 1);
	});

	test('...and the folder, with backups', async () => {
		const world = new World();
		const wiki = createWiki({ 'save-style': 'single-file-version-backup' });
		const { saver } = startSaver(createBrowser({ world }), wiki);
		await saver.ready;
		await saver.chooseFile();
		assert.equal(world.pickerCalls[0].kind, 'directory');
		slowRender(world);
		const result = await save(saver, 'v1');
		assert.equal(result.error, null);
		assert.equal(world.content('folder/wiki.html'), 'v1');
	});

	test('"Allow saving" asks Chrome on the click, so a wiki that is slow to render can be saved', async () => {
		const first = await savedOnce('v1');
		first.world.permission = 'prompt';
		const second = reopen(first);
		await second.saver.ready;
		first.world.events.length = 0;
		await second.saver.allowAccess();
		assert.equal(first.world.permission, 'granted');
		assert.deepEqual(first.world.events, ['tm-save-wiki']);
		slowRender(first.world);
		const result = await save(second.saver, 'v2');
		assert.equal(result.reported, true);
		assert.equal(result.error, null);
		assert.equal(first.world.content('wiki.html'), 'v2');
		assert.equal(first.world.pickerCalls.length, 1);
	});

	test('"Allow saving" refused in Chrome: nothing is saved, no picker opens, and the status says so', async () => {
		const { saver, wiki, world } = await savedOnce('v1');
		world.permission = 'prompt';
		world.answerToPrompt = 'denied';
		await saver.allowAccess();
		assert.deepEqual(world.events, [], 'no save');
		assert.equal(world.pickerCalls.length, 1);
		assert.equal(status(wiki).state, 'allow');
		assert.match(status(wiki).error, /Your browser did not allow saving to "wiki\.html"/);
		assert.deepEqual(world.modals, [], 'they just answered Chrome: no dialog on top');
	});

	test('refusing Chrome\'s prompt during a save does not open the file picker', async () => {
		const first = await savedOnce('v1');
		first.world.permission = 'prompt';
		first.world.answerToPrompt = 'denied';
		const second = reopen(first);
		await second.saver.ready;
		const result = await save(second.saver, 'v2');
		assert.equal(result.reported, false);
		assert.equal(first.world.pickerCalls.length, 1, 'no picker');
		assert.equal(status(second.wiki).state, 'allow');
		assert.match(status(second.wiki).error, /Your browser did not allow saving to "wiki\.html"/);
		assert.deepEqual(first.world.modals, [DIALOG], 'the dialog offers to allow, or to choose another file');
		assert.equal(first.world.content('wiki.html'), 'v1');
	});

	test('"Choose a different file" asks for a new file even though one is remembered, and remembers it', async () => {
		const first = await savedOnce('v1');
		first.world.nextPicks = ['notes.html'];
		await first.saver.chooseFile();
		assert.equal(first.world.pickerCalls.length, 2);
		assert.deepEqual(first.world.events, ['tm-save-wiki']);
		const result = await save(first.saver, 'v2'); // the save TiddlyWiki starts
		assert.equal(result.error, null);
		assert.equal(first.world.pickerCalls.length, 2);
		assert.equal(first.world.content('notes.html'), 'v2');
		assert.equal(first.world.content('wiki.html'), 'v1');
		assert.deepEqual(first.world.confirms, []);
		const second = reopen(first);
		await save(second.saver, 'v3');
		assert.equal(first.world.content('notes.html'), 'v3');
		assert.equal(first.world.pickerCalls.length, 2);
	});

	test('cancelling "Choose a different file" changes nothing: no save, same file, same status', async () => {
		const { saver, wiki, world } = await savedOnce('v1');
		world.nextPicks = ['cancel'];
		await saver.chooseFile();
		assert.deepEqual(world.events, [], 'no save');
		assert.equal(status(wiki).state, 'ready');
		assert.equal(status(wiki).file, 'wiki.html');
		assert.equal(status(wiki).error, '');
		const next = await save(saver, 'v2');
		assert.equal(next.reported, true);
		assert.equal(next.error, null);
		assert.equal(world.content('wiki.html'), 'v2');
		assert.deepEqual(world.modals, []);
	});

	test('cancelling "Choose the wiki file" with no file yet: the status still asks for one', async () => {
		const world = new World();
		const wiki = createWiki();
		const { saver } = startSaver(createBrowser({ world }), wiki);
		await saver.ready;
		world.nextPicks = ['cancel'];
		await saver.chooseFile();
		assert.deepEqual(world.events, []);
		assert.equal(status(wiki).state, 'choose');
		assert.deepEqual(world.modals, [], 'no dialog: the user chose to cancel');
	});

	test('"Choose a different file" during a save: that save ends in the old file, the next goes to the new one', async () => {
		const { saver, world } = await savedOnce('v1');
		world.writeDelayMs = 20;
		const running = save(saver, 'v2');
		world.nextPicks = ['notes.html'];
		await saver.chooseFile();
		assert.equal((await running).error, null);
		assert.equal(world.content('wiki.html'), 'v2');
		assert.equal((await save(saver, 'v3')).error, null);
		assert.equal(world.content('notes.html'), 'v3');
		assert.equal(world.content('wiki.html'), 'v2');
	});

	test('"Replace" saves over a file changed elsewhere, once', async () => {
		const { saver, wiki, world } = await savedOnce('v1');
		world.writeFile('wiki.html', 'edited elsewhere');
		await save(saver, 'v2');
		assert.equal(status(wiki).state, 'conflict');
		await saver.overwrite();
		assert.deepEqual(world.events, ['tm-save-wiki']);
		const replaced = await save(saver, 'v3');
		assert.equal(replaced.error, null);
		assert.equal(world.content('wiki.html'), 'v3');
		assert.equal(status(wiki).state, 'ready');
		world.writeFile('wiki.html', 'edited elsewhere again');
		await save(saver, 'v4');
		assert.equal(status(wiki).state, 'conflict', 'the check is back on after one replace');
		assert.equal(world.content('wiki.html'), 'edited elsewhere again');
	});

	test('a dialog still closing after a click does not stop the next one from opening', async () => {
		const { saver, world } = await savedOnce('v1');
		world.writeFile('wiki.html', 'edited elsewhere');
		await save(saver, 'v2'); // the dialog opens
		await save(saver, 'v3'); // fails again while that dialog is still on screen, closing
		assert.equal(world.modals.length, 1);
		world.closedModals = 1; // it has gone
		await new Promise(resolve => setTimeout(resolve, 600));
		assert.equal(world.modals.length, 2, 'opened again once the closing one had gone');
	});

	test('the dialog is not opened again while it is still open', async () => {
		const { saver, world } = await savedOnce('v1');
		world.writeFile('wiki.html', 'edited elsewhere');
		await save(saver, 'v2');
		await save(saver, 'v3');
		assert.equal(world.modals.length, 1);
		world.closedModals = 1;
		await save(saver, 'v4');
		assert.equal(world.modals.length, 2);
	});
});

describe("the buttons' messages, heard at TiddlyWiki's root widget", () => {
	const send = (browser, type) => browser.window.$tw.rootWidget.dispatchEvent({ type });
	const until = async (done, what) => {
		for (let i = 0; i < 200 && !done(); i++) {
			await new Promise(resolve => setTimeout(resolve, 5));
		}
		assert.ok(done(), what);
	};

	test('the saver listens for its four messages once TiddlyWiki has started', async () => {
		const browser = createBrowser();
		const { saver } = startSaver(browser, createWiki());
		await saver.ready;
		assert.deepEqual(Object.keys(browser.window.$tw.rootWidget.listeners).sort(),
			['ns-allow-access', 'ns-choose-file', 'ns-forget-file', 'ns-overwrite']);
	});

	test('"ns-choose-file" opens the picker on the click, then saves; the message stops there', async () => {
		const browser = createBrowser();
		const wiki = createWiki();
		const { saver } = startSaver(browser, wiki);
		await saver.ready;
		assert.equal(send(browser, 'ns-choose-file'), false);
		await until(() => browser.world.events.includes('tm-save-wiki'), 'the save to start');
		assert.equal(browser.world.pickerCalls.length, 1);
		assert.equal(status(wiki).file, 'wiki.html');
	});

	test('"ns-forget-file" forgets the file', async () => {
		const { browser, wiki } = await savedOnce('v1');
		assert.equal(send(browser, 'ns-forget-file'), false);
		assert.equal(status(wiki).state, 'choose');
		assert.equal(status(wiki).file, '');
	});

	test('"ns-overwrite" replaces a file changed elsewhere', async () => {
		const { browser, saver, wiki, world } = await savedOnce('v1');
		world.writeFile('wiki.html', 'edited elsewhere');
		await save(saver, 'v2');
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(send(browser, 'ns-overwrite'), false);
		// The file's version is downloaded first, then the save starts.
		for (let tries = 0; tries < 200 && !world.events.includes('tm-save-wiki'); tries++) {
			await new Promise(resolve => setTimeout(resolve, 5));
		}
		assert.ok(world.events.includes('tm-save-wiki'));
		assert.deepEqual(world.downloads.map(download => download.content), ['edited elsewhere']);
		assert.equal((await save(saver, 'v2')).error, null);
		assert.equal(world.content('wiki.html'), 'v2');
	});

	test('"ns-allow-access" asks Chrome for permission, then saves', async () => {
		const first = await savedOnce('v1');
		first.world.permission = 'prompt';
		const second = reopen(first);
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'allow');
		assert.equal(send(second.browser, 'ns-allow-access'), false);
		await until(() => first.world.events.includes('tm-save-wiki'), 'the save to start');
		assert.equal(first.world.permissionRequests, 1);
	});

	test('an action that fails later, once the picker has closed, does not leave an unhandled rejection', async () => {
		const unhandled = [];
		const onUnhandled = reason => unhandled.push(reason);
		process.on('unhandledRejection', onUnhandled);
		try {
			const browser = createBrowser();
			const { saver } = startSaver(browser, createWiki());
			await saver.ready;
			saver.chooseFile = async () => { throw new Error('render failed'); };
			assert.equal(send(browser, 'ns-choose-file'), false);
			await new Promise(resolve => setTimeout(resolve, 20));
		} finally {
			process.off('unhandledRejection', onUnhandled);
		}
		assert.deepEqual(unhandled, []);
	});
});

describe('"Remember the wiki file between visits" turned off, for a wiki opened from disk', () => {
	const DISK = 'file:///home/me/notes/wiki.html';
	const remembering = { 'allow-indexedDB?': 'yes' };

	// The keys in the plugin's IndexedDB database, read as any other page opened from disk can:
	// they all share it.
	const storedKeys = indexedDB => new Promise((resolve, reject) => {
		const request = indexedDB.open('FileHandles-QqiTNHy4qkN9TtIYbd5i');
		request.onupgradeneeded = () => request.result.createObjectStore('FileHandles');
		request.onerror = () => reject(request.error);
		request.onsuccess = () => {
			const db = request.result;
			const keys = db.transaction('FileHandles').objectStore('FileHandles').getAllKeys();
			keys.onsuccess = () => { db.close(); resolve(keys.result); };
			keys.onerror = () => { db.close(); reject(keys.error); };
		};
	});

	test('turned off while the wiki is open: the file is forgotten at once, and this visit still saves to it', async () => {
		const { browser, wiki, saver, world } = await savedOnce('v1', { url: DISK, settings: remembering });
		assert.equal((await storedKeys(browser.indexedDB)).length, 1, 'remembered while allowed');
		wiki.changeSetting('allow-indexedDB?', 'no');
		await saver.idle(); // forgetting goes through the save queue, as "Forget the file" does
		assert.deepEqual(await storedKeys(browser.indexedDB), [], 'nothing left for other pages to read');
		assert.equal(status(wiki).remembered, 'no');
		assert.equal((await save(saver, 'v2')).error, null);
		assert.equal(world.pickerCalls.length, 1, 'no picker: this visit keeps the file');
		assert.equal(world.content('wiki.html'), 'v2');
	});

	test('turned off before the wiki opens: the file is forgotten when it opens', async () => {
		const first = await savedOnce('v1', { url: DISK, settings: remembering });
		const second = reopen(first, { url: DISK, settings: { 'allow-indexedDB?': 'no' } });
		await second.saver.ready;
		assert.deepEqual(await storedKeys(first.browser.indexedDB), []);
	});

	test('another wiki opened from disk, still remembering, keeps its file', async () => {
		const world = new World();
		world.nextPicks = ['a.html', 'b.html'];
		const a = await savedOnce('a1', { url: 'file:///home/me/a.html', settings: remembering, world });
		await savedOnce('b1', { url: 'file:///home/me/b.html', settings: remembering, world, indexedDB: a.browser.indexedDB });
		a.wiki.changeSetting('allow-indexedDB?', 'no');
		await a.saver.idle();
		assert.equal((await storedKeys(a.browser.indexedDB)).length, 1, "b.html's handle stays");
	});

	test('over http(s), where the file is always remembered, the setting forgets nothing', async () => {
		const { browser, wiki, saver } = await savedOnce('v1', { settings: remembering });
		wiki.changeSetting('allow-indexedDB?', 'no');
		await saver.idle();
		assert.equal((await storedKeys(browser.indexedDB)).length, 1);
	});
});

describe('the pickers\' id, by which Chrome opens them in the folder chosen last', () => {
	// The id of each picker opened by a first save of the wiki at `url`.
	const pickerIds = async (url, settings) => {
		const { world } = await savedOnce('v1', { url, settings });
		return world.pickerCalls.map(call => call.options.id);
	};

	test('each wiki has its own, from its address, valid for Chrome', async () => {
		const [a] = await pickerIds('file:///home/me/a.html');
		const [b] = await pickerIds('file:///home/me/b.html');
		assert.notEqual(a, b, 'all pages opened from disk are one site: one id would open B where A was saved');
		for (const id of [a, b]) {
			assert.match(id, /^[A-Za-z0-9_-]{1,32}$/);
		}
	});

	test('the folder picker asks for write access at once, so that saving does not ask again', async () => {
		const { world } = await savedOnce('v1', { settings: { 'save-style': 'single-file-version-backup' } });
		assert.deepEqual(world.pickerCalls.map(call => [call.kind, call.options.mode]), [['directory', 'readwrite']]);
	});

	test('the same wiki has the same id on every visit, and for both pickers', async () => {
		const url = 'file:///home/me/a.html';
		const [file] = await pickerIds(url);
		assert.deepEqual(await pickerIds(url), [file]);
		assert.deepEqual(await pickerIds(url, { 'save-style': 'single-file-version-backup' }), [file]);
		assert.deepEqual(await pickerIds(url + '#Some%20tiddler'), [file], 'whatever tiddler the address opens');
	});
});

describe('the wiki\'s folder without backups', () => {
	const FOLDER = { 'save-style': 'single-file-folder' };
	const DISK = 'file:///home/me/folder/wiki.html';
	// The wiki opened from "folder/wiki.html". `wikiFolder` is the function as another plugin gets it.
	const open = ({ settings = FOLDER, world = new World(), indexedDB, revision = null } = {}) => {
		world.dirs.add('folder');
		if (!world.files.has('folder/wiki.html')) {
			world.writeFile('folder/wiki.html', 'as opened');
		}
		const browser = createBrowser({ url: DISK, world, indexedDB, revision });
		const wiki = createWiki(settings);
		const { saver, load } = startSaver(browser, wiki);
		return { browser, wiki, saver, world, wikiFolder: () => load('folder.js').wikiFolder() };
	};

	test('saves to the wiki file in the chosen folder, and writes no backup', async () => {
		const { saver, wiki, world } = open();
		assert.equal((await save(saver, 'v1')).error, null);
		assert.equal(world.content('folder/wiki.html'), 'v1');
		assert.deepEqual(world.filesUnder('folder/backups/'), []);
		assert.equal(status(wiki).file, 'folder/wiki.html');
		assert.equal(status(wiki)['backup-folder'], '');
	});

	test('gives other plugins the folder', async () => {
		const page = open();
		assert.equal(await page.wikiFolder(), null, 'no folder chosen yet');
		await save(page.saver, 'v1');
		const folder = await page.wikiFolder();
		assert.equal(folder && folder.name, 'folder');
	});

	test('enabling or disabling "Keep backups" keeps the folder, without a picker', async () => {
		const { saver, wiki, world } = open();
		await save(saver, 'v1');
		const picks = world.pickerCalls.length;
		wiki.changeSetting('save-style', 'single-file-version-backup');
		assert.equal(status(wiki).state, 'ready');
		assert.equal(status(wiki).file, 'folder/wiki.html');
		assert.equal((await save(saver, 'v2')).error, null);
		assert.equal(world.filesUnder('folder/backups/wiki/').length, 1);
		assert.notEqual(status(wiki)['backup-folder'], '');
		wiki.changeSetting('save-style', 'single-file-folder');
		assert.equal(status(wiki).state, 'ready');
		assert.equal(status(wiki)['backup-folder'], '', 'the backups are no longer listed');
		assert.equal((await save(saver, 'v3')).error, null);
		assert.equal(world.filesUnder('folder/backups/wiki/').length, 1, 'no backup without backups');
		assert.equal(world.content('folder/wiki.html'), 'v3');
		assert.equal(world.pickerCalls.length, picks);
	});

	test('"Wiki filename" applies, as with backups', async () => {
		const { saver, wiki, world } = open();
		await save(saver, 'v1');
		wiki.changeSetting('wiki-file-name', 'notes.html');
		assert.equal((await save(saver, 'v2')).error, null);
		assert.equal(world.content('folder/notes.html'), 'v2');
	});

	test('"Replace" downloads the file\'s version first, as with one file', async () => {
		const { saver, wiki, world } = open();
		await save(saver, wikiPage('v1', 'r1'));
		world.writeFile('folder/wiki.html', wikiPage('changed elsewhere', 'r9'));
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(status(wiki).state, 'conflict');
		await saver.overwrite();
		assert.deepEqual(world.downloads.map(download => download.content), [wikiPage('changed elsewhere', 'r9')]);
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content('folder/wiki.html'), wikiPage('v2', 'r2'));
		assert.deepEqual(world.filesUnder('folder/backups/'), []);
	});

	test('..., also for a conflict found when the wiki opens', async () => {
		const settings = { ...FOLDER, 'allow-indexedDB?': 'yes' };
		const first = open({ settings });
		await save(first.saver, wikiPage('v1', 'r1'));
		first.world.writeFile('folder/wiki.html', wikiPage('changed elsewhere', 'r9'));
		const second = open({ settings, world: first.world, indexedDB: first.browser.indexedDB, revision: 'r1' });
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'conflict');
		await second.saver.overwrite();
		assert.deepEqual(first.world.downloads.map(download => download.content), [wikiPage('changed elsewhere', 'r9')]);
		assert.equal((await save(second.saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(first.world.content('folder/wiki.html'), wikiPage('v2', 'r2'));
	});
});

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
