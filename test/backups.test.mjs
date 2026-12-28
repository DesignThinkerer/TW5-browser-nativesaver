// The dated backups: their names, which are kept, and their list in the settings.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import vm from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { World, createBrowser, createWiki, startSaver, save, wikiPage, asBackup, status, savedOnce, reopen } from './harness.mjs';

describe('versioned backups', () => {
	// A backup at each save, as the tests below count them. `spaced`: as by default.
	const settings = { 'save-style': 'single-file-version-backup', 'minutes-between-backups': '0' };
	const spaced = { 'save-style': 'single-file-version-backup' };
	const keepAll = { ...settings, 'backups-to-keep': '0' };

	const backups = (world, folder = 'folder/backups/wiki/') => world.filesUnder(folder).map(path => path.split('/').pop()).sort();
	// The server's answers about this page that the folder's questions asked for.
	const heads = world => world.fetches.filter(request => request.method === 'HEAD');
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

	test('a file of the folder that cannot be read, e.g. one deleted while the folder is listed, stops neither the backup nor the save', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.writeFile('folder/~$report.docx', 'a temporary file');
		world.unreadable.add('folder/~$report.docx');
		const { saver } = await savedOnce('v1', { world, settings });
		assert.equal(world.content('folder/wiki.html'), 'v1');
		assert.equal(backups(world).length, 1);
		assert.equal((await save(saver, 'v2')).error, null);
		assert.equal(world.content('folder/wiki.html'), 'v2');
		assert.equal(backups(world).length, 2);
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
		// Without compression, so that each backup has the size of its text.
		const world = new World();
		world.compressionAvailable = false;
		const { saver, wiki } = await savedOnce('first', { world, settings: keepAll });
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
		// Before that, the page asked whether it takes PUT.
		assert.deepEqual(world.fetches, [{ url: 'http://localhost:8000/wiki.html', method: 'OPTIONS' }, { url: 'http://localhost:8000/wiki.html', method: 'HEAD' }]);
		assert.equal(listed(wiki)[0].url, 'backups/wiki/' + listed(wiki)[0].name);
		await save(saver, 'v2');
		const list = listed(wiki);
		assert.equal(list.length, 2);
		for (const backup of list) {
			assert.equal(backup.url, 'backups/wiki/' + backup.name);
		}
		assert.equal(world.blobs.size, 0);
		await save(saver, 'v3');
		assert.equal(heads(world).length, 1, 'asked once');
		assert.ok(listed(wiki).every(backup => backup.url === 'backups/wiki/' + backup.name));
	});

	test('...and right away when the wiki opens with the folder remembered', async () => {
		const world = new World();
		world.served = 'folder';
		const first = await savedOnce('v1', { url: 'http://localhost:8000/wiki.html#Some%20tiddler', world, settings });
		world.fetches.length = 0;
		const second = reopen(first, { url: 'http://localhost:8000/wiki.html#Some%20tiddler' });
		await second.saver.ready;
		assert.deepEqual(world.fetches, [{ url: 'http://localhost:8000/wiki.html', method: 'OPTIONS' }, { url: 'http://localhost:8000/wiki.html', method: 'HEAD' }], 'without the #fragment');
		assert.deepEqual(listed(second.wiki).map(backup => backup.url), listed(second.wiki).map(backup => 'backups/wiki/' + backup.name));
		assert.equal(listed(second.wiki).length, 1);
	});

	test('a website that has its own copy of the wiki is asked twice at most, and backups are read from the folder', async () => {
		const world = new World();
		const { saver, wiki } = await savedOnce('v1', { url: 'https://example.com/wiki.html', world, settings });
		for (const text of ['v2', 'v3', 'v4', 'v5']) {
			await save(saver, text);
		}
		assert.equal(heads(world).length, 2);
		assert.ok(world.fetches.every(request => request.url === 'https://example.com/wiki.html'), 'only this page');
		assert.ok(listed(wiki).every(backup => backup.url.startsWith('blob:')));
		assert.equal(world.blobs.size, 5);
	});

	test('the server\'s answer serves both questions: a conflict does not ask again what the backups\' addresses asked', async () => {
		const world = new World();
		world.served = 'folder';
		const { saver, wiki } = await savedOnce(wikiPage('v1', 'r1'), { url: 'http://localhost:8000/wiki.html', world, settings });
		assert.equal(heads(world).length, 1, 'asked for the backups\' addresses');
		world.writeFile('folder/wiki.html', wikiPage('changed elsewhere', 'r9'));
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(status(wiki)['can-reload'], 'yes', 'the server serves the file: reloading opens it');
		assert.equal(heads(world).length, 1, 'not asked again');
	});

	test('...and the two questions count together: a website with its own copy, asked twice, is not asked about a conflict', async () => {
		const world = new World();
		const { saver, wiki } = await savedOnce(wikiPage('v1', 'r1'), { url: 'https://example.com/wiki.html', world, settings });
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(heads(world).length, 2);
		world.writeFile('folder/wiki.html', wikiPage('changed elsewhere', 'r9'));
		await save(saver, wikiPage('v3', 'r3'));
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(status(wiki)['can-reload'], 'no');
		assert.equal(heads(world).length, 2, 'not asked again');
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

	// Waits until `condition` holds, a second at most: the list follows a change of the settings.
	const until = async condition => {
		for (let tries = 0; tries < 100 && !condition(); tries++) {
			await new Promise(resolve => setTimeout(resolve, 10));
		}
	};

	test('"Keep backups" enabled with the folder in use lists the backups already there, before the next save', async () => {
		const { world, names } = withBackups([MINUTE, DAY]);
		const { wiki } = await savedOnce('v1', { world, settings: { 'save-style': 'single-file-folder' } });
		assert.deepEqual(listed(wiki), []);
		wiki.changeSetting('save-style', 'single-file-version-backup');
		await until(() => listed(wiki).length === 2);
		assert.deepEqual(listed(wiki).map(backup => backup.name), [names[MINUTE], names[DAY]]);
		assert.equal(status(wiki)['backup-folder'], 'folder/backups/wiki');
		assert.deepEqual(backups(world), [names[DAY], names[MINUTE]], 'none written');
	});

	test('...and with the folder remembered from an earlier visit, before any save', async () => {
		const { world, names } = withBackups([MINUTE, DAY]);
		const first = await savedOnce('v1', { world, settings: { 'save-style': 'single-file-folder' } });
		const second = reopen(first);
		await second.saver.ready;
		assert.deepEqual(listed(second.wiki), []);
		second.wiki.changeSetting('save-style', 'single-file-version-backup');
		await until(() => listed(second.wiki).length === 2);
		assert.deepEqual(listed(second.wiki).map(backup => backup.name), [names[MINUTE], names[DAY]]);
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
	// A world whose folder has the wiki's folder of backups already, from an earlier visit.
	const withBackupFolder = () => {
		const world = new World();
		for (const dir of ['folder', 'folder/backups', 'folder/backups/wiki']) {
			world.dirs.add(dir);
		}
		return world;
	};

	test('the first backup creates their folder, without listing it', async () => {
		const { world } = await savedOnce('v1', { settings });
		assert.equal(listings(world), 0);
		assert.equal(backups(world).length, 1);
	});

	test('the page keeps the list of backups: only its first save lists their folder, once', async () => {
		const { saver, wiki, world } = await savedOnce('v1', { world: withBackupFolder(), settings: { ...settings, 'backups-to-keep': '2' } });
		assert.equal(listings(world), 1, 'to prune and to list them for the settings');
		await save(saver, 'v2');
		await save(saver, 'v3');
		assert.equal(listings(world), 1);
		assert.deepEqual(backups(world).map(name => world.content('folder/backups/wiki/' + name)), ['v1', 'v3'], 'pruned as before');
		assert.deepEqual(listed(wiki).map(backup => backup.name).sort(), backups(world));
	});

	test('a backup deleted elsewhere: the save that cannot delete it lists the folder again', async () => {
		const { saver, wiki, world } = await savedOnce('v1', { world: withBackupFolder(), settings: { ...settings, 'backups-to-keep': '2' } });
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
		const { saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'), { world: withBackupFolder(), settings });
		// A backup from another device, which a sync tool brings with the wiki file, unchanged.
		const elsewhere = backupAt(MINUTE);
		world.writeFile('folder/backups/wiki/' + elsewhere, 'from another device');
		world.writeFile('folder/wiki.html', wikiPage('v1', 'r1'));
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(listings(world), 2);
		assert.ok(listed(wiki).some(backup => backup.name === elsewhere), 'its backup is listed');
	});

	test('with the check before saving disabled, each save lists the folder, once', async () => {
		const { saver, world } = await savedOnce('v1', { world: withBackupFolder(), settings: { ...settings, 'check-consistency?': 'no' } });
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

	test('a backup already named after the time of the save, e.g. made before the clock went back, stays: the new one takes the next millisecond', async () => {
		await withClock(async () => {
			const { world, names } = withBackups([0]);
			await savedOnce('v1', { world, settings });
			assert.equal(world.content('folder/wiki.html'), 'v1');
			assert.deepEqual(backups(world), [names[0], backupAt(-1)]);
			assert.deepEqual(backupContents(world), ['age 0', 'v1']);
		});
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

	test('...unless it was changed elsewhere meanwhile: then it asks, as for any other file there', async () => {
		for (const style of ['single-file-folder', 'single-file-version-backup']) {
			const { saver, wiki, world } = await savedOnce('v1', { settings: { ...settings, 'save-style': style } });
			wiki.settings['wiki-file-name'] = 'updated.html';
			await save(saver, 'v2');
			world.writeFile('folder/wiki.html', 'from another computer');
			wiki.settings['wiki-file-name'] = '';
			await save(saver, 'v3', 'autosave');
			assert.deepEqual([status(wiki).state, status(wiki).error, world.confirms], ['error', '"folder" already has "wiki.html".', []], style + ': no question for an autosave');
			world.confirmAnswer = false;
			await save(saver, 'v3');
			assert.equal(world.confirms.length, 1);
			assert.equal(world.content('folder/wiki.html'), 'from another computer');
			world.confirmAnswer = true;
			assert.equal((await save(saver, 'v3')).error, null);
			assert.equal(world.content('folder/wiki.html'), 'v3');
		}
	});

	test('...also when the first save back to it fails: a change made since is a conflict', async () => {
		for (const style of ['single-file-folder', 'single-file-version-backup']) {
			const { saver, wiki, world } = await savedOnce('v1', { settings: { ...settings, 'save-style': style } });
			wiki.settings['wiki-file-name'] = 'updated.html';
			await save(saver, 'v2');
			wiki.settings['wiki-file-name'] = '';
			world.failNextWrite = true;
			assert.match((await save(saver, 'v3', 'autosave')).error, /Disk full/, style);
			assert.equal(world.content('folder/wiki.html'), 'v1');
			world.writeFile('folder/wiki.html', 'from another computer');
			await save(saver, 'v4', 'autosave');
			assert.deepEqual([status(wiki).state, world.confirms], ['conflict', []], style);
			assert.equal(world.content('folder/wiki.html'), 'from another computer');
		}
	});

	test('...nor for the same file under a name in another case, where the file system does not tell case apart', async () => {
		const { saver, wiki, world } = await savedOnce('v1', { settings });
		// "Wiki.html" is "wiki.html", as on Windows and macOS.
		for (const name of ['get', 'has', 'set', 'delete']) {
			const own = world.files[name].bind(world.files);
			world.files[name] = (path, ...value) => own(path.replace(/Wiki\.html$/, 'wiki.html'), ...value);
		}
		wiki.settings['wiki-file-name'] = 'Wiki.html';
		assert.equal((await save(saver, 'v2')).error, null);
		const asked = world.confirms.length;
		wiki.settings['wiki-file-name'] = '';
		assert.equal((await save(saver, 'v3')).error, null);
		assert.equal(world.confirms.length, asked);
		assert.equal(world.content('folder/wiki.html'), 'v3');
	});

	test('switching back to a file whose last backup is old makes a new one, and lists those of that file', async () => {
		await withClock(async advance => {
			const { saver, wiki, world } = await savedOnce('v1', { settings: { ...settings, 'minutes-between-backups': '10' } });
			advance(20 * MINUTE);
			wiki.settings['wiki-file-name'] = 'updated.html';
			await save(saver, 'v2');
			assert.deepEqual([backups(world).length, backups(world, 'folder/backups/updated/').length], [1, 1]);
			advance(MINUTE);
			wiki.settings['wiki-file-name'] = '';
			await save(saver, 'v3');
			assert.equal(backups(world).length, 2);
			assert.equal(status(wiki)['backup-folder'], 'folder/backups/wiki');
		});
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

	// A wiki of about 300 kB, which compresses as a real one does, to about a quarter.
	const bigWiki = (version = 'v1') => wikiPage(Array.from({ length: 6000 }, (_, i) => `<div title="Note ${i}" modified="2026${String(i * 7919 % 10007).padStart(10, '0')}">${version}: ${randomBytes(6).toString('hex')} and the text of note ${i}</div>`).join('\n'), 'r1');
	// The wiki in a backup page: its data, base64 of gzip.
	const DATA = /<script id="nativesaver-backup" type="application\/octet-stream">([A-Za-z0-9+/=]*)<\/script>/;
	const unzipped = page => gunzipSync(Buffer.from(page.match(DATA)[1], 'base64')).toString('utf8');
	// Runs the script of a backup page as a browser does, with or without DecompressionStream: what
	// it writes in place of itself, and the text it shows instead.
	const opened = async (page, { decompression = true } = {}) => {
		const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]);
		assert.equal(scripts.length, 1);
		const written = [];
		const shown = [];
		const document = {
			getElementById: id => (id === 'nativesaver-backup' ? { textContent: page.match(DATA)[1] } : null),
			open: () => written.push('open'),
			write: html => written.push(html),
			close: () => written.push('close'),
			body: { set textContent(text) { shown.push(text); } }
		};
		const window = { DecompressionStream: decompression ? DecompressionStream : undefined };
		vm.runInNewContext(scripts[0], { window, document, atob, Uint8Array, Blob, Response });
		for (let wait = 0; wait < 200 && !written.includes('close') && !shown.length; wait++) {
			await new Promise(resolve => setTimeout(resolve, 10));
		}
		return { written, shown };
	};

	test('a backup is a page about 4 times smaller than the wiki, which unzips it as it opens', async () => {
		const text = bigWiki();
		const { wiki, world } = await savedOnce(text, { settings });
		assert.equal(world.content('folder/wiki.html'), text, 'the wiki file itself is as it was saved');
		const [name] = backups(world);
		const page = world.content('folder/backups/wiki/' + name);
		assert.ok(page.length < text.length / 3, `${page.length} bytes for a wiki of ${text.length}`);
		assert.match(page, /^<!doctype html>\n/);
		assert.ok(page.includes('<title>' + name + '</title>'), 'titled by its name until it opens');
		assert.ok(!page.includes('Note 1'), 'the wiki is only in the data');
		assert.equal(unzipped(page), asBackup(text), 'gzip, as any tool unzips it');
		assert.deepEqual(await opened(page), { written: ['open', asBackup(text), 'close'], shown: [] }, 'the page writes the wiki in place of itself');
		assert.equal(listed(wiki)[0].size, Math.round(page.length / 1e3) + ' kB', 'listed with its size on disk');
	});

	test('...and in a browser that cannot unzip it, the page says so', async () => {
		const { world } = await savedOnce(bigWiki(), { settings });
		const page = world.content('folder/backups/wiki/' + backups(world)[0]);
		assert.deepEqual(await opened(page, { decompression: false }), {
			written: [],
			shown: ['This browser cannot open this backup. It opens in Chrome 80, Firefox 113, Safari 16.4 and later versions.']
		});
	});

	test('...and damaged data is said so too', async () => {
		const { world } = await savedOnce(bigWiki(), { settings });
		const page = world.content('folder/backups/wiki/' + backups(world)[0]);
		const damaged = page.replace(DATA, (match, data) => match.replace(data, data.slice(0, 1000) + data.slice(1004)));
		const { written, shown } = await opened(damaged);
		assert.deepEqual(written, []);
		assert.equal(shown.length, 1);
		assert.match(shown[0], /^This backup cannot be opened: \S/);
	});

	test('each backup is compressed, and the list made from the folder gives their sizes on disk', async () => {
		const { saver, world, ...tab } = await savedOnce(bigWiki('v1'), { settings: keepAll });
		await save(saver, bigWiki('v2'));
		const names = backups(world);
		assert.equal(names.length, 2);
		assert.deepEqual(names.map(name => unzipped(world.content('folder/backups/wiki/' + name)).match(/>(v\d):/)[1]), ['v1', 'v2']);
		const again = reopen({ saver, world, ...tab }, { revision: 'r1' });
		await again.saver.ready;
		assert.equal((await save(again.saver, bigWiki('v3'))).error, null);
		const sizes = Object.fromEntries(listed(again.wiki).map(backup => [backup.name, backup.size]));
		assert.equal(Object.keys(sizes).length, 3);
		for (const name of backups(world)) {
			assert.equal(sizes[name], Math.round(world.content('folder/backups/wiki/' + name).length / 1e3) + ' kB', name);
		}
	});

	test('a backup that compression does not make smaller, e.g. a short wiki, is the wiki as it is', async () => {
		const noise = randomBytes(3000).toString('base64');
		const { saver, world } = await savedOnce('v1', { settings });
		assert.equal((await save(saver, noise)).error, null);
		assert.deepEqual(backups(world).map(name => world.content('folder/backups/wiki/' + name)), ['v1', noise]);
	});

	test('with "Compress backups" disabled, a backup is the wiki as it is', async () => {
		const text = bigWiki();
		const { world } = await savedOnce(text, { settings: { ...settings, 'compress-backups?': 'no' } });
		assert.equal(world.content('folder/backups/wiki/' + backups(world)[0]), asBackup(text));
	});

	test('...from the next backup, without reloading, and the backups already made stay as they are', async () => {
		const texts = [bigWiki('v1'), bigWiki('v2'), bigWiki('v3')];
		const { saver, wiki, world } = await savedOnce(texts[0], { settings: keepAll });
		const contents = () => backups(world).map(name => world.content('folder/backups/wiki/' + name));
		wiki.changeSetting('compress-backups?', 'no');
		assert.equal((await save(saver, texts[1])).error, null);
		assert.equal(unzipped(contents()[0]), asBackup(texts[0]), 'the backup made before stays compressed');
		assert.equal(contents()[1], asBackup(texts[1]), 'a plain copy');
		wiki.changeSetting('compress-backups?', 'yes');
		assert.equal((await save(saver, texts[2])).error, null);
		assert.equal(unzipped(contents()[2]), asBackup(texts[2]));
	});

	test('in a browser without CompressionStream, a backup is the wiki as it is', async () => {
		const world = new World();
		world.compressionAvailable = false;
		const text = bigWiki();
		await savedOnce(text, { world, settings });
		assert.equal(world.content('folder/backups/wiki/' + backups(world)[0]), asBackup(text));
	});

	test('in folder mode without backups, "Replace" on a remembered folder whose access is asked again prompts for the folder and downloads the file first', async () => {
		const folderOnly = { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes' };
		const first = await savedOnce(wikiPage('v1', 'r1'), { settings: folderOnly });
		first.world.writeFile('folder/wiki.html', wikiPage('changed elsewhere', 'r9'));
		first.world.permission = 'prompt';
		const second = reopen(first, { revision: 'r1' });
		await second.saver.ready;
		await second.saver.overwrite();
		assert.equal(first.world.permissionRequests, 1);
		assert.equal(first.world.downloads.length, 1);
		assert.equal(first.world.downloads[0].content, asBackup(wikiPage('changed elsewhere', 'r9')));
	});

	test('in folder mode without backups, "Replace" after access to the active folder is asked again asks on the folder handle, not the file handle', async () => {
		const folderOnly = { 'save-style': 'single-file-folder' };
		const { saver, wiki, world } = await savedOnce(wikiPage('v1', 'r1'), { settings: folderOnly });
		world.writeFile('folder/wiki.html', wikiPage('changed elsewhere', 'r9'));
		await save(saver, wikiPage('v2', 'r2'));
		assert.equal(status(wiki).state, 'conflict');
		world.permission = 'prompt';
		world.answerToPrompt = 'denied';
		await saver.overwrite();
		assert.equal(status(wiki).state, 'allow');
		assert.match(status(wiki).error, /"folder"/);
		assert.doesNotMatch(status(wiki).error, /"wiki\.html"/);
	});

	test('a compressed backup copied over the wiki file opens as ready, matches by revision on Android, and is not compressed twice', async () => {
		// > 64 kB compressed, so fileRevision() reads only a 64 kB prefix of the backup page.
		const largeBody = Array.from({ length: 14000 }, (_, i) => `<div title="Note ${i}">${randomBytes(12).toString('hex')}</div>`).join('\n');
		const first = await savedOnce(wikiPage(largeBody, 'r1'), {
			url: 'file:///home/me/folder/wiki.html',
			settings: { ...settings, 'allow-indexedDB?': 'yes' }
		});
		const [backupName] = backups(first.world);
		const backupHtml = first.world.content('folder/backups/wiki/' + backupName);
		assert.ok(backupHtml.length > 70 * 1024, `expected > 64 kB compressed backup, got ${backupHtml.length}`);
		assert.match(backupHtml.slice(0, 512), /<meta name="tw-nativesaver-revision" content="r1 backup">/, 'carries the revision mark in <head>');
		assert.match(unzipped(backupHtml).slice(0, 512), /<meta name="tw-nativesaver-revision" content="r1 backup">/, 'as the wiki in it does');
		// Restore the backup over wiki.html, and reopen from that restored file, with the mark of the wiki in it.
		first.world.writeFile('folder/wiki.html', backupHtml);
		const restored = reopen(first, { url: 'file:///home/me/folder/wiki.html', revision: 'r1 backup' });
		await restored.saver.ready;
		assert.equal(status(restored.wiki).state, 'ready', 'no false conflict on a restored backup');
		// On Android without a filename in the address, the restored backup in the folder is matched by its mark.
		const androidUrl = 'content://media/external/downloads/1000224190';
		const androidSaved = await savedOnce(wikiPage(largeBody, 'r1'), {
			url: androidUrl,
			settings: { ...settings, 'allow-indexedDB?': 'yes' }
		});
		androidSaved.world.writeFile('folder/My Wiki.html', backupHtml);
		const android = reopen(androidSaved, { url: androidUrl, revision: 'r1 backup' });
		await android.saver.ready;
		assert.equal(status(android.wiki).state, 'ready', 'matched on Android');
		assert.equal(status(android.wiki).file, 'folder/My Wiki.html');
		// Saving writes a plain uncompressed wiki file over wiki.html.
		assert.equal((await save(restored.saver, wikiPage('after restore', 'r2'))).error, null);
		assert.equal(first.world.content('folder/wiki.html'), wikiPage('after restore', 'r2'));
		// If "Replace" keeps a file that is already a compressed backup, it is not wrapped in a second backup page.
		first.world.writeFile('folder/wiki.html', backupHtml);
		const other = reopen(first, { url: 'file:///home/me/folder/wiki.html', revision: 'r99' });
		await other.saver.ready;
		assert.equal(status(other.wiki).state, 'conflict');
		await other.saver.overwrite();
		await save(other.saver, wikiPage('replaced', 'r100'));
		const latestKept = backups(first.world).map(name => first.world.content('folder/backups/wiki/' + name));
		for (const content of latestKept) {
			if (DATA.test(content)) {
				assert.doesNotMatch(unzipped(content), DATA, 'never double-compressed');
			}
		}
	});

	test('...and so does a > 64 kB compressed backup made by 0.45.0 to 0.48.0, without a revision mark in its outer <head>', async () => {
		const largeBody = Array.from({ length: 14000 }, (_, i) => `<div title="Note ${i}">${randomBytes(12).toString('hex')}</div>`).join('\n');
		const first = await savedOnce(wikiPage(largeBody, 'r1'), {
			url: 'file:///home/me/wiki.html',
			settings: { 'save-style': 'single-file', 'allow-indexedDB?': 'yes' }
		});
		// Build a 0.45.0-0.48.0 backup (strip any outer <meta name="tw-nativesaver-revision">).
		const withBackup = await savedOnce(wikiPage(largeBody, 'r1'), { settings });
		const legacyBackup = withBackup.world.content('folder/backups/wiki/' + backups(withBackup.world)[0])
			.replace(/<meta name="tw-nativesaver-revision"[^>]*>\n?/, '');
		assert.ok(legacyBackup.length > 70 * 1024, `expected > 64 kB legacy backup, got ${legacyBackup.length}`);
		assert.doesNotMatch(legacyBackup.slice(0, 512), /tw-nativesaver-revision/);
		first.world.writeFile('wiki.html', legacyBackup);
		const restored = reopen(first, { url: 'file:///home/me/wiki.html', revision: 'r1 backup' });
		await restored.saver.ready;
		assert.equal(status(restored.wiki).state, 'ready', 'legacy compressed backup opens as ready');
		assert.equal((await save(restored.saver, wikiPage('saved over legacy backup', 'r2'))).error, null);
		assert.equal(first.world.content('wiki.html'), wikiPage('saved over legacy backup', 'r2'));
	});
});
