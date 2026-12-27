// The check before a save: the revision mark, a file changed elsewhere, the website's version, two tabs.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { World, DIALOG, createBrowser, createWiki, startSaver, save, withTimeout, wikiPage, asBackup, status, savedOnce, reopen } from './harness.mjs';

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

// Runs `then` right after the next write of a file whose path starts with `prefix`.
function onceWritten(world, prefix, then) {
	const { writeFile } = world;
	world.writeFile = function(path, content) {
		writeFile.call(this, path, content);
		if (path.startsWith(prefix)) {
			world.writeFile = writeFile;
			then();
		}
	};
}

describe('a file changed elsewhere while this page saves', () => {
	const BACKUPS = { 'save-style': 'single-file-version-backup', 'backups-to-keep': '0', 'minutes-between-backups': '0' };
	const OTHER = wikiPage('from another device', 'r9');

	test('while the backup is written: a conflict, for a save and for "Combine and save"', async () => {
		for (const combine of [false, true]) {
			const { saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'), { settings: BACKUPS });
			if (combine) {
				// As "Combine and save" leaves it, once the file's changes are in the page.
				world.writeFile('folder/wiki.html', wikiPage('taken in', 'r8'));
				await saver.conflicts.adopt(await saver.location.fileHandle.getFile(), null, saver.location);
				saver.overwriteNext = 'combine';
			}
			onceWritten(world, 'folder/backups/', () => world.writeFile('folder/wiki.html', OTHER));
			const result = await save(saver, wikiPage('v2', 'r2'));
			assert.equal(result.reported, false);
			assert.equal(world.content('folder/wiki.html'), OTHER);
			assert.equal(status(wiki).state, 'conflict');
		}
	});

	test('right after the write, before this page has read the file back: the next save is a conflict', async () => {
		for (const [settings, path] of [[undefined, 'wiki.html'], [BACKUPS, 'folder/wiki.html']]) {
			const { saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'), { settings });
			onceWritten(world, path, () => world.writeFile(path, OTHER));
			assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
			const result = await save(saver, wikiPage('v3', 'r3'), 'autosave');
			assert.equal(result.reported, false);
			assert.equal(world.content(path), OTHER);
			assert.equal(status(wiki).state, 'conflict');
			assert.equal(status(wiki)['website-version'], '', 'the page has saved: not the website\'s version');
		}
	});

	test('while "Ask before replacing a file changed elsewhere" was disabled: a conflict once it is enabled again', async () => {
		const { saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'), { settings: { 'check-consistency?': 'no' } });
		wiki.changeSetting('check-consistency?', 'yes');
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null, 'as this page left it');
		wiki.changeSetting('check-consistency?', 'no');
		assert.equal((await save(saver, wikiPage('v3', 'r3'))).error, null);
		wiki.changeSetting('check-consistency?', 'yes');
		world.writeFile('wiki.html', OTHER);
		await save(saver, wikiPage('v4', 'r4'), 'autosave');
		assert.equal(world.content('wiki.html'), OTHER);
		assert.equal(status(wiki).state, 'conflict');
	});
});

describe('"Replace" keeps the file\'s version', () => {
	const backupMode = { 'save-style': 'single-file-version-backup', 'backups-to-keep': '0', 'minutes-between-backups': '0' };
	const timeInName = time => new Date(time).toISOString().replace(/:/g, '-').replace('.', '-');
	const backups = world => world.filesUnder('folder/backups/wiki/');
	// A wiki saved once, then changed elsewhere, with the save that finds the conflict.
	// `elsewhere`: the file's version.
	const inConflict = async (options, elsewhere = wikiPage('changed elsewhere', 'r9')) => {
		const tab = await savedOnce(wikiPage('v1', 'r1'), options);
		const path = options?.settings ? 'folder/wiki.html' : 'wiki.html';
		tab.world.writeFile(path, elsewhere);
		await save(tab.saver, wikiPage('v2', 'r2'));
		assert.equal(status(tab.wiki).state, 'conflict');
		return { ...tab, path, changedAt: tab.world.files.get(path).mtime };
	};

	test('one file: it is downloaded on the click, named after the file and the time it was changed', async () => {
		const { saver, world, changedAt } = await inConflict();
		await saver.overwrite();
		assert.deepEqual(world.downloads, [{ name: 'wiki.replaced-' + timeInName(changedAt) + '.html', content: asBackup(wikiPage('changed elsewhere', 'r9')) }]);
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
		assert.equal(world.blobs.get(address).content, asBackup(wikiPage('changed elsewhere', 'r9')));
		await new Promise(resolve => setTimeout(resolve, 50));
		assert.equal(world.blobs.has(address), false, 'then freed');
	});

	test('a backup of this very version, put back while the page is open, is not replaced without asking', async () => {
		for (const [url, settings, path] of [
			['file:///home/me/wiki.html', { 'save-style': 'single-file' }, 'wiki.html'],
			['file:///home/me/folder/wiki.html', backupMode, 'folder/wiki.html']
		]) {
			const first = await savedOnce(wikiPage('v1', 'r1'), { url, settings: { ...settings, 'allow-indexedDB?': 'yes' } });
			// Opened from its file, and not saved since.
			const tab = reopen(first, { url, revision: 'r1' });
			await tab.saver.ready;
			assert.equal(status(tab.wiki).state, 'ready');
			const backup = asBackup(wikiPage('v1', 'r1'));
			first.world.writeFile(path, backup);
			await save(tab.saver, wikiPage('edited since', 'r2'));
			assert.equal(status(tab.wiki).state, 'conflict', path);
			assert.equal(first.world.content(path), backup);
		}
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
		assert.deepEqual(first.world.downloads.map(download => download.content), [asBackup(wikiPage('v2', 'r2'))]);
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

	// The file changes once more, after "Replace" has kept its version. Each gives the page as it is then.
	const AGAIN = {
		'changed again': wikiPage('changed again!', 'r10'),
		'changed again, with as many bytes': wikiPage('CHANGED ELSEWHERE', 'r8')
	};

	for (const [how, again] of Object.entries(AGAIN)) {
		test(`one file ${how} after the click: not replaced, and the conflict shows again; the next "Replace" downloads that version`, async () => {
			const { saver, wiki, world } = await inConflict();
			world.closedModals = world.modals.length; // the click closes the dialog
			const shown = world.modals.length;
			await saver.overwrite();
			world.writeFile('wiki.html', again);
			const result = await save(saver, wikiPage('v2', 'r2'));
			assert.equal(result.reported, false, 'no alert, and the wiki stays unsaved');
			assert.equal(world.content('wiki.html'), again);
			assert.equal(status(wiki).state, 'conflict');
			assert.match(status(wiki).error, /^"wiki\.html" was changed elsewhere since this tab last saved it\.$/);
			assert.equal(world.modals.length, shown + 1, 'the dialog');
			// Nor by the next save.
			await save(saver, wikiPage('v2', 'r2'), 'autosave');
			assert.equal(world.content('wiki.html'), again);
			await saver.overwrite();
			assert.deepEqual(world.downloads.map(download => download.content), [wikiPage('changed elsewhere', 'r9'), again].map(asBackup));
			assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
			assert.equal(world.content('wiki.html'), wikiPage('v2', 'r2'));
			assert.equal(status(wiki).state, 'ready');
		});
	}

	test('a file rewritten as it was, e.g. by a sync tool, after "Replace" has kept its version: replaced, and kept once', async () => {
		for (const settings of [undefined, backupMode]) {
			const { saver, wiki, world, path } = await inConflict({ settings });
			await saver.overwrite();
			if (settings) {
				onceWritten(world, 'folder/backups/', () => world.touch(path));
			} else {
				world.touch(path);
			}
			assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null, path);
			assert.equal(world.content(path), wikiPage('v2', 'r2'), path);
			assert.equal(status(wiki).state, 'ready', path);
			assert.equal(settings ? backups(world).length : world.downloads.length, settings ? 3 : 1);
		}
	});

	test('in the folder, a conflict found when the wiki opened, and the wiki file deleted since: "Replace" saves', async () => {
		const settings = { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes' };
		const url = 'file:///home/me/folder/wiki.html';
		const first = await savedOnce(wikiPage('v2', 'r2'), { url, settings });
		const second = reopen(first, { url, revision: 'r1' });
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'conflict');
		first.world.files.delete('folder/wiki.html');
		await second.saver.overwrite();
		assert.deepEqual(first.world.events.slice(-1), ['tm-save-wiki'], 'the save starts');
		assert.equal((await save(second.saver, wikiPage('v3', 'r3'))).error, null);
		assert.equal(first.world.content('folder/wiki.html'), wikiPage('v3', 'r3'));
	});

	test('one file changed again after the click, where the conflict was found when the wiki opened: not replaced', async () => {
		const first = await savedOnce(wikiPage('v2', 'r2'));
		const second = reopen(first, { revision: 'r1' });
		await second.saver.ready;
		await second.saver.overwrite();
		first.world.writeFile('wiki.html', wikiPage('changed again', 'r10'));
		await save(second.saver, wikiPage('v3', 'r3'));
		assert.equal(first.world.content('wiki.html'), wikiPage('changed again', 'r10'));
		assert.equal(status(second.wiki).state, 'conflict');
	});

	test('one file created after the click, where it was gone or empty: not replaced', async () => {
		const { saver, wiki, world } = await inConflict();
		world.writeFile('wiki.html', '');
		await saver.overwrite();
		world.writeFile('wiki.html', wikiPage('changed again', 'r10'));
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(world.content('wiki.html'), wikiPage('changed again', 'r10'));
		assert.equal(status(wiki).state, 'conflict');
	});

	test('one file emptied after the click, or put back as this page saved it: saved, since nothing is lost', async () => {
		for (const content of ['', wikiPage('v1', 'r1')]) {
			const { saver, wiki, world } = await inConflict();
			await saver.overwrite();
			world.writeFile('wiki.html', content);
			assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
			assert.equal(world.content('wiki.html'), wikiPage('v2', 'r2'));
			assert.equal(status(wiki).state, 'ready');
		}
	});

	test('one file changed again after the click, with "Ask before replacing a file changed elsewhere" disabled meanwhile: saved, as any save then', async () => {
		const { saver, wiki, world } = await inConflict();
		await saver.overwrite();
		wiki.changeSetting('check-consistency?', 'no');
		world.writeFile('wiki.html', wikiPage('changed again', 'r10'));
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content('wiki.html'), wikiPage('v2', 'r2'));
	});

	test('with backups: a file changed again while its version is copied is not replaced; the next "Replace" keeps that version too', async () => {
		const { saver, wiki, world, path, changedAt } = await inConflict({ settings: backupMode });
		const again = wikiPage('changed again', 'r10');
		await saver.overwrite();
		onceWritten(world, 'folder/backups/', () => world.writeFile(path, again));
		const result = await save(saver, wikiPage('v2', 'r2'));
		assert.equal(result.reported, false);
		assert.equal(world.content(path), again);
		assert.equal(status(wiki).state, 'conflict');
		const kept = time => world.content('folder/backups/wiki/wiki.' + timeInName(time) + '.html');
		assert.equal(kept(changedAt), asBackup(wikiPage('changed elsewhere', 'r9')));
		const changedAgainAt = world.files.get(path).mtime;
		await saver.overwrite();
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content(path), wikiPage('v2', 'r2'));
		assert.equal(kept(changedAgainAt), asBackup(again));
	});

	test('with backups: it becomes a backup dated when the file was changed, before the file is replaced', async () => {
		const { saver, wiki, world, changedAt } = await inConflict({ settings: backupMode });
		assert.equal(backups(world).length, 1, 'the backup of the first save');
		await saver.overwrite();
		assert.deepEqual(world.downloads, []);
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content('folder/wiki.html'), wikiPage('v2', 'r2'));
		const kept = 'folder/backups/wiki/wiki.' + timeInName(changedAt) + '.html';
		assert.equal(world.content(kept), asBackup(wikiPage('changed elsewhere', 'r9')));
		assert.equal(backups(world).length, 3, 'the first save, the replaced version, this save');
		const listed = [...wiki.tiddlers.keys()].filter(title => title.endsWith('/' + kept.split('/').pop()));
		assert.equal(listed.length, 1, 'and the settings list it');
	});

	test('...compressed, as every backup, when that makes it smaller', async () => {
		const elsewhere = wikiPage(Array.from({ length: 3000 }, (_, i) => `<div title="Note ${i}">changed elsewhere, note ${i}</div>`).join('\n'), 'r9');
		const { saver, world, changedAt } = await inConflict({ settings: backupMode }, elsewhere);
		await saver.overwrite();
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		const kept = world.content('folder/backups/wiki/wiki.' + timeInName(changedAt) + '.html');
		assert.ok(kept.length < elsewhere.length / 3, `${kept.length} bytes for a file of ${elsewhere.length}`);
		const data = kept.match(/<script id="nativesaver-backup" type="application\/octet-stream">([^<]*)<\/script>/)[1];
		assert.equal(gunzipSync(Buffer.from(data, 'base64')).toString('utf8'), asBackup(elsewhere));
		assert.equal(world.content('folder/wiki.html'), wikiPage('v2', 'r2'));
	});

	test('...and with "Compress backups" disabled, as it was', async () => {
		const elsewhere = wikiPage(Array.from({ length: 3000 }, (_, i) => `<div title="Note ${i}">changed elsewhere, note ${i}</div>`).join('\n'), 'r9');
		const { saver, world, changedAt } = await inConflict({ settings: { ...backupMode, 'compress-backups?': 'no' } }, elsewhere);
		await saver.overwrite();
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content('folder/backups/wiki/wiki.' + timeInName(changedAt) + '.html'), asBackup(elsewhere));
	});

	test('with backups, less than 10 minutes after the last backup: the version replaced is still kept', async () => {
		const { saver, world, changedAt } = await inConflict({ settings: { 'save-style': 'single-file-version-backup' } });
		await saver.overwrite();
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content('folder/backups/wiki/wiki.' + timeInName(changedAt) + '.html'), asBackup(wikiPage('changed elsewhere', 'r9')));
		assert.equal(world.content('folder/wiki.html'), wikiPage('v2', 'r2'));
	});

	test('with backups and "Backups to keep" at 1: the version kept is not deleted by the same save', async () => {
		const { saver, world } = await inConflict({ settings: { ...backupMode, 'backups-to-keep': '1' } });
		await saver.overwrite();
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.deepEqual(backups(world).map(path => world.content(path)).sort(), [wikiPage('changed elsewhere', 'r9'), wikiPage('v2', 'r2')].map(asBackup).sort());
		assert.equal((await save(saver, wikiPage('v3', 'r3'))).error, null);
		assert.deepEqual(backups(world).map(path => world.content(path)), [asBackup(wikiPage('v3', 'r3'))], 'the next save prunes as usual');
	});

	test('with backups: a backup already dated that moment is left as it is', async () => {
		const { saver, world, changedAt } = await inConflict({ settings: backupMode });
		const taken = 'folder/backups/wiki/wiki.' + timeInName(changedAt) + '.html';
		world.files.set(taken, { content: 'an earlier backup', mtime: changedAt });
		await saver.overwrite();
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(world.content(taken), 'an earlier backup');
		assert.equal(world.content('folder/backups/wiki/wiki.' + timeInName(changedAt + 1) + '.html'), asBackup(wikiPage('changed elsewhere', 'r9')));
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
			await new Promise(resolve => setTimeout(resolve, 10));
			assert.equal(first.world.textReads, 2, 'the check reads the start of the file; what changed, the whole file on opening, and again at the save');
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

describe('when the tab comes back into view, a file changed elsewhere meanwhile', () => {
	// Until a button's save has started: TiddlyWiki is told to save.
	const saveStarted = async world => {
		for (let tries = 0; tries < 200 && !world.events.includes('tm-save-wiki'); tries++) {
			await new Promise(resolve => setTimeout(resolve, 5));
		}
		assert.ok(world.events.includes('tm-save-wiki'), 'the save starts');
	};

	test('is told at once, as an autosave tells it: the dialog once, and nothing written or asked', async () => {
		const { browser, saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'));
		world.hidden = true;
		world.writeFile('wiki.html', wikiPage('saved in another tab', 'r2'));
		browser.showPage();
		await saver.idle();
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(status(wiki).error, '"wiki.html" was changed elsewhere since this tab last saved it.');
		assert.deepEqual(world.modals, [DIALOG]);
		browser.showPage();
		await saver.idle();
		assert.deepEqual(world.modals, [DIALOG], 'once');
		assert.equal(world.content('wiki.html'), wikiPage('saved in another tab', 'r2'));
		assert.equal(world.pickerCalls.length, 1, 'the first save\'s only');
	});

	test('says it was found while the tab was in the background; a save that meets it again says so no more', async () => {
		const { browser, saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'));
		assert.equal(status(wiki)['on-return'], '');
		world.writeFile('wiki.html', wikiPage('saved in another tab', 'r2'));
		browser.showPage();
		await saver.idle();
		assert.equal(status(wiki)['on-return'], 'yes');
		await save(saver, wikiPage('v2', 'r3'), 'autosave');
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(status(wiki)['on-return'], '');
	});

	test('...also for a remembered file this visit has not saved to yet', async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'));
		const second = reopen(first, { revision: 'r1' });
		await second.saver.ready;
		assert.equal(status(second.wiki).state, 'ready');
		first.world.writeFile('wiki.html', wikiPage('saved in another tab', 'r2'));
		second.browser.showPage();
		await second.saver.idle();
		assert.equal(status(second.wiki).state, 'conflict');
		assert.equal(status(second.wiki).error, '"wiki.html" has changes that this page does not have.');
	});

	test('nothing is told while the file is as this tab left it, nor asked while Chrome asks again for access', async () => {
		const { browser, saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'));
		browser.showPage();
		await saver.idle();
		assert.equal(status(wiki).state, 'ready');
		world.permission = 'prompt';
		const asked = world.permissionRequests;
		world.writeFile('wiki.html', wikiPage('saved in another tab', 'r2'));
		browser.showPage();
		await saver.idle();
		assert.equal(status(wiki).state, 'ready', 'left to the next save');
		assert.equal(world.permissionRequests, asked);
		assert.deepEqual(world.modals, []);
	});

	test('what changed is read once for a conflict: the autosaves that follow do not read the file again', async () => {
		const { saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'));
		world.writeFile('wiki.html', wikiPage('saved in another tab', 'r2'));
		await save(saver, wikiPage('v2', 'r3'), 'autosave');
		assert.equal(status(wiki).state, 'conflict');
		await new Promise(resolve => setTimeout(resolve, 10));
		const reads = world.textReads;
		assert.equal(reads, 1, 'the file, once');
		for (const text of ['v3', 'v4']) {
			await save(saver, wikiPage(text, 'r4'), 'autosave');
		}
		await new Promise(resolve => setTimeout(resolve, 10));
		assert.equal(world.textReads, reads);
		// A save the user starts reads it again: another tab may have saved meanwhile.
		await save(saver, wikiPage('v4', 'r4'));
		await new Promise(resolve => setTimeout(resolve, 10));
		assert.equal(world.textReads, reads + 1, 'the file, at the click');
		// Once a save is written, the next conflict is described again.
		await saver.overwrite();
		assert.equal((await save(saver, wikiPage('v5', 'r5'))).error, null);
		world.writeFile('wiki.html', wikiPage('again in another tab', 'r6'));
		await save(saver, wikiPage('v6', 'r7'), 'autosave');
		await new Promise(resolve => setTimeout(resolve, 10));
		assert.equal(world.textReads, reads + 2, 'the file, once more');
	});

	test('what changed is read again for a conflict after "Forget the file", over the same file', async () => {
		const { saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'), { settings: { 'save-style': 'single-file-folder' } });
		world.writeFile('folder/wiki.html', wikiPage('saved in another tab', 'r2'));
		await save(saver, wikiPage('v2', 'r3'), 'autosave');
		assert.equal(status(wiki).file, 'folder/wiki.html');
		await new Promise(resolve => setTimeout(resolve, 10));
		const reads = world.textReads;
		saver.reset();
		await saver.chooseFile();
		await save(saver, wikiPage('v3', 'r4'), 'autosave');
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(status(wiki).file, 'folder/wiki.html');
		await new Promise(resolve => setTimeout(resolve, 10));
		assert.equal(world.textReads, reads + 1);
	});

	test('is not looked for with "Ask before replacing" unticked', async () => {
		const { browser, saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'), { settings: { 'check-consistency?': 'no' } });
		world.writeFile('wiki.html', wikiPage('saved in another tab', 'r2'));
		browser.showPage();
		await saver.idle();
		assert.equal(status(wiki).state, 'ready');
	});

	test('...also in a remembered folder where the wiki file was found by its revision mark; "Replace" downloads its version first', async () => {
		// Opened from disk at an address without a filename: the wiki file is the one with the
		// page's mark, found when the wiki opened. Another tab's save gives it another mark.
		const url = 'content://media/external/downloads/1000224190';
		const world = new World();
		world.dirs.add('folder');
		world.writeFile('folder/notes.html', wikiPage('v1', 'r1'));
		const browser = createBrowser({ world, url, revision: 'r1' });
		const wiki = createWiki({ 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes' });
		const first = { browser, wiki, world, saver: startSaver(browser, wiki).saver };
		assert.equal((await save(first.saver, wikiPage('v2', 'r2'))).error, null);
		const second = reopen(first, { url, revision: 'r2' });
		await second.saver.ready;
		assert.equal(status(second.wiki).file, 'folder/notes.html');
		world.writeFile('folder/notes.html', wikiPage('saved in another tab', 'r3'));
		second.browser.showPage();
		await second.saver.idle();
		assert.equal(status(second.wiki).state, 'conflict');
		assert.equal(status(second.wiki).error, '"notes.html" has changes that this page does not have.');
		second.browser.window.$tw.rootWidget.dispatchEvent({ type: 'ns-overwrite' });
		await saveStarted(world);
		assert.deepEqual(world.downloads.map(download => download.content), [asBackup(wikiPage('saved in another tab', 'r3'))]);
	});

	test('a look that fails does not stop the buttons: "Choose a different file" saves to the file chosen', async () => {
		const { browser, saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'));
		browser.window.$tw.modal.display = () => { throw new Error('the dialog cannot open'); };
		world.writeFile('wiki.html', wikiPage('saved in another tab', 'r2'));
		browser.showPage();
		await saver.idle().catch(() => {});
		world.nextPicks.push('other.html');
		browser.window.$tw.rootWidget.dispatchEvent({ type: 'ns-choose-file' });
		await saveStarted(world);
		assert.equal(status(wiki).file, 'other.html');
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
		await new Promise(resolve => setTimeout(resolve, 10));
		assert.equal(first.world.textReads, 1, 'the check reads the start of the file; what changed, the whole file once');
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
		assert.deepEqual(first.world.fetches, [{ url: 'https://example.com/wiki.html', method: 'OPTIONS' }, { url: 'https://example.com/wiki.html', method: 'HEAD' }], 'only this page: whether it takes PUT, and its headers');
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
		assert.equal(first.world.fetches.filter(request => request.method === 'HEAD').length, 1);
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
