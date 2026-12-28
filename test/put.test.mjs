// Saving by PUT, where the page's web server takes it: the loader, TiddlyStow, a WebDAV server.
// The plugin sends the PUT itself, as TiddlyWiki's own saver for http(s) would, and keeps its
// dialog, its check before a save and its backups, written beside the wiki by PUT too.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { World, DIALOG, createBrowser, createWiki, startSaver, save, withTimeout, wikiPage, asBackup, status, savedOnce, reopen } from './harness.mjs';

const ADDRESS = 'https://me.github.io/loader/w/notes/notes.html';
const LISTED = '$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/';
// A backup at each save, all kept.
const BACKUPS = { 'save-style': 'single-file-version-backup', 'backups-to-keep': '0', 'minutes-between-backups': '0' };
const CHANGED_ELSEWHERE = wikiPage('from another tab', 'r9');

// The wiki notes.html, served from its folder "notes" by a server that takes PUT, opened at its
// address: the page has the file's mark, unless `revision` says otherwise. `server` is what the
// server does, or null for one that only serves files.
function open({ world = new World(), settings, url = ADDRESS, indexedDB, revision = 'r1', server = {} } = {}) {
	world.dirs.add('notes');
	world.served = 'notes';
	world.putServer = server && { etags: true, listing: true, ...server };
	if (!world.files.has('notes/notes.html')) {
		world.writeFile('notes/notes.html', wikiPage('as opened', 'r1'));
	}
	const browser = createBrowser({ url, world, indexedDB, revision });
	const wiki = createWiki(settings);
	const { saver, load } = startSaver(browser, wiki);
	return { browser, wiki, saver, world, load };
}
const methods = world => world.fetches.map(request => request.method);
const requests = (world, method) => world.fetches.filter(request => request.method === method);
const listed = wiki => [...wiki.tiddlers.values()].filter(tiddler => tiddler.title.startsWith(LISTED));
const backups = world => world.filesUnder('notes/backups/notes/').map(path => path.split('/').pop()).sort();
// The time in a backup's name, from a file's time.
const stamp = time => new Date(time).toISOString().replace(/:/g, '-').replace('.', '-');

describe('on a server that takes PUT, such as the loader', () => {
	test('the wiki saves by PUT, with the ETag it knows, without a picker, the dialog or a lock, whatever "Save to" says', async () => {
		const { saver, wiki, world } = open({ settings: { 'save-style': 'single-file', 'show-welcome-modal?': 'yes' } });
		await saver.ready;
		assert.equal(status(wiki).state, 'ready');
		assert.equal(status(wiki).file, 'notes.html');
		assert.equal(status(wiki).server, 'checks');
		assert.equal(status(wiki).remembered, 'no');
		assert.equal(status(wiki)['opened-from'], 'web');
		assert.deepEqual(world.modals, []);
		// At startup: whether the server takes PUT, then the start of the file for its ETag and mark.
		assert.deepEqual(methods(world), ['OPTIONS', 'GET']);
		assert.ok(world.fetches.every(request => request.url === ADDRESS), 'the page\'s own address');
		const known = world.etagOf('notes/notes.html');
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		assert.deepEqual(world.pickerCalls, []);
		assert.deepEqual(world.lockRequests, [], 'the server serialises the saves');
		// A save checks the file, then writes over the version it knows.
		assert.deepEqual(methods(world).slice(2), ['HEAD', 'PUT']);
		const [put] = requests(world, 'PUT');
		assert.equal(put.url, ADDRESS);
		assert.equal(put.headers['if-match'], known);
		assert.equal(put.headers['content-type'], 'text/html;charset=UTF-8');
		assert.equal(status(wiki).state, 'ready');
		assert.notEqual(status(wiki)['last-saved'], '');
		// The next save sends the ETag the answer gave.
		const after = world.etagOf('notes/notes.html');
		assert.equal((await save(saver, wikiPage('again', 'r3'))).error, null);
		assert.equal(requests(world, 'PUT')[1].headers['if-match'], after);
		assert.equal(world.content('notes/notes.html'), wikiPage('again', 'r3'));
	});

	test('the start of the file is read once at startup, 64 kB of it at most', async () => {
		const world = new World();
		world.dirs.add('notes');
		world.writeFile('notes/notes.html', wikiPage('x'.repeat(400000), 'r1'));
		const { saver, wiki } = open({ world });
		await saver.ready;
		assert.equal(status(wiki).state, 'ready');
		assert.deepEqual(methods(world), ['OPTIONS', 'GET']);
		assert.ok(world.streamed >= 65536 && world.streamed < 100000, 'read ' + world.streamed + ' bytes');
		assert.equal(world.cancelledReads, 1);
		await save(saver, wikiPage('saved', 'r2'));
		assert.deepEqual(methods(world).slice(2), ['HEAD', 'PUT'], 'not read again');
	});

	test('the file remembered for the page is neither used nor kept', async () => {
		// Before the server took PUT: the same address chose another file, which is remembered.
		const world = new World();
		world.nextPicks = ['other.html'];
		const before = await savedOnce(wikiPage('elsewhere', 'r0'), { url: ADDRESS, world });
		const { saver, wiki } = open({ world, indexedDB: before.browser.indexedDB });
		await saver.ready;
		assert.equal(status(wiki).file, 'notes.html');
		assert.equal(status(wiki).remembered, 'no');
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		assert.equal(world.content('other.html'), wikiPage('elsewhere', 'r0'));
		// Without the server, the page still has its own.
		world.putServer = null;
		const after = reopen({ ...before, world }, { url: ADDRESS, revision: 'r0' });
		await after.saver.ready;
		assert.equal(status(after.wiki).file, 'other.html');
		assert.equal(status(after.wiki).server, '');
	});

	test('a save started before the server answers waits for it', async () => {
		const world = new World();
		world.answerDelayMs = 30;
		const { saver } = open({ world });
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		assert.deepEqual(world.pickerCalls, []);
	});

	test('a server that does not take PUT, or does not answer, is any website: the first save asks for the file', async () => {
		const plain = open({ server: null }); // such as python3 -m http.server in the wiki's folder
		assert.equal((await save(plain.saver, 'saved')).error, null);
		assert.equal(plain.world.pickerCalls.length, 1);
		assert.equal(plain.world.content('wiki.html'), 'saved');
		assert.equal(status(plain.wiki).server, '');
		const silent = new World();
		silent.silentServer = true;
		silent.longestWait = 20; // the page gives the server a few seconds
		const { saver, wiki, world } = open({ world: silent });
		await withTimeout(saver.ready, 2000, 'opening the wiki');
		assert.equal((await save(saver, 'saved')).error, null);
		assert.equal(world.pickerCalls.length, 1);
		assert.equal(status(wiki).server, '');
		const disk = open({ url: 'file:///home/me/notes/notes.html' });
		await disk.saver.ready;
		assert.deepEqual(disk.world.fetches, [], 'a page opened from disk has no server');
	});

	test('a file changed elsewhere stops the save: the dialog offers "Reload", nothing is replaced, and no picker opens', async () => {
		const { saver, wiki, world } = open();
		await saver.ready;
		world.writeFile('notes/notes.html', CHANGED_ELSEWHERE);
		const result = await save(saver, wikiPage('saved', 'r2'));
		assert.equal(result.reported, false);
		assert.equal(status(wiki).state, 'conflict');
		assert.match(status(wiki).error, /^"notes\.html" has changes that this page does not have\.$/);
		assert.equal(status(wiki)['can-reload'], 'yes');
		assert.equal(status(wiki)['website-version'], '');
		assert.equal(world.content('notes/notes.html'), CHANGED_ELSEWHERE);
		assert.deepEqual(world.modals, [DIALOG]);
		assert.deepEqual(world.pickerCalls, []);
		// Another ETag: the start of the file is read for its mark, then the file once, for what
		// changed, and nothing is written.
		assert.deepEqual(methods(world).slice(2), ['HEAD', 'GET', 'GET']);
		// Once this tab has saved, the message says so.
		world.writeFile('notes/notes.html', wikiPage('as opened', 'r1'));
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		world.writeFile('notes/notes.html', CHANGED_ELSEWHERE);
		await save(saver, wikiPage('saved again', 'r3'));
		assert.equal(status(wiki).state, 'conflict');
		assert.match(status(wiki).error, /^"notes\.html" was changed elsewhere since this tab last saved it\.$/);
	});

	test('...also when another tab saves between the check and the write: the server refuses the PUT', async () => {
		const { saver, wiki, world } = open();
		await saver.ready;
		world.beforeRequest = method => {
			if (method === 'PUT') {
				world.beforeRequest = null;
				world.writeFile('notes/notes.html', CHANGED_ELSEWHERE);
			}
		};
		const result = await save(saver, wikiPage('saved', 'r2'));
		assert.equal(result.reported, false);
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(status(wiki)['can-reload'], 'yes');
		assert.equal(world.content('notes/notes.html'), CHANGED_ELSEWHERE);
		assert.deepEqual(world.modals, [DIALOG]);
	});

	test('a file rewritten unchanged, e.g. by a sync tool, is saved over: its ETag changed, its mark is this page\'s', async () => {
		const { saver, wiki, world } = open();
		await saver.ready;
		world.touch('notes/notes.html');
		const touched = world.etagOf('notes/notes.html');
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		assert.equal(status(wiki).state, 'ready');
		assert.deepEqual(methods(world).slice(2), ['HEAD', 'GET', 'PUT']);
		assert.equal(requests(world, 'PUT')[0].headers['if-match'], touched, 'the ETag of the file as read');
	});

	test('after a save, a file with this page\'s mark but another size, e.g. edited by hand, is a conflict; one rewritten unchanged is not', async () => {
		const { saver, wiki, world } = open();
		await saver.ready;
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		world.touch('notes/notes.html');
		assert.equal((await save(saver, wikiPage('saved again', 'r3'))).error, null, 'another time, the same size and mark');
		assert.equal(world.content('notes/notes.html'), wikiPage('saved again', 'r3'));
		// A script leaves the mark as it is: another size is another content.
		world.writeFile('notes/notes.html', wikiPage('saved again', 'r3') + '<!-- edited by hand -->');
		const result = await save(saver, wikiPage('saved once more', 'r4'));
		assert.equal(result.reported, false);
		assert.equal(status(wiki).state, 'conflict');
		assert.match(status(wiki).error, /was changed elsewhere since this tab last saved it/);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved again', 'r3') + '<!-- edited by hand -->');
		// Told by the HEAD's size: the check does not read the file; what changed reads it once.
		assert.deepEqual(methods(world).slice(-3), ['PUT', 'HEAD', 'GET']);
	});

	test('on opening, a file with another mark gives the conflict state; "Replace" downloads its version, then saves over that one only', async () => {
		const world = new World();
		world.dirs.add('notes');
		world.writeFile('notes/notes.html', CHANGED_ELSEWHERE);
		const { saver, wiki, browser } = open({ world, settings: { 'save-style': 'single-file', 'show-welcome-modal?': 'yes' } });
		await saver.ready;
		assert.equal(status(wiki).state, 'conflict');
		assert.match(status(wiki).error, /"notes\.html" has changes that this page does not have/);
		assert.equal(status(wiki)['can-reload'], 'yes');
		assert.deepEqual(world.modals, [DIALOG]);
		// Then the file once, for what changed.
		assert.deepEqual(methods(world), ['OPTIONS', 'GET', 'GET']);
		await saver.overwrite();
		assert.ok(world.events.includes('tm-save-wiki'), 'then saves');
		assert.deepEqual(world.downloads.map(download => download.content), [asBackup(CHANGED_ELSEWHERE)]);
		assert.equal(world.downloads[0].name, 'notes.replaced-' + stamp(world.files.get('notes/notes.html').mtime) + '.html');
		const replaced = world.etagOf('notes/notes.html');
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		const [put] = requests(world, 'PUT');
		assert.equal(put.headers['if-match'], replaced);
		assert.equal(status(wiki).state, 'ready');
		assert.equal(browser.world.pickerCalls.length, 0);
	});

	test('with "Keep backups": a backup is PUT under backups/<name>/, listed at its address, and old ones are deleted', async () => {
		const { saver, wiki, world } = open({ settings: { ...BACKUPS, 'backups-to-keep': '2' } });
		await saver.ready;
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal((await save(saver, wikiPage('v3', 'r3'))).error, null);
		assert.equal(backups(world).length, 2);
		const puts = requests(world, 'PUT').filter(request => request.url.includes('/backups/'));
		assert.equal(puts.length, 2);
		for (const put of puts) {
			assert.match(put.url, /\/w\/notes\/backups\/notes\/notes\.\d{4}-[^/]*\.html$/);
			assert.equal(put.headers['if-none-match'], '*', 'never replaces a file');
		}
		assert.deepEqual(listed(wiki).map(backup => backup.url).sort(), backups(world).map(name => 'backups/notes/' + name));
		assert.deepEqual(listed(wiki).map(backup => backup.title).sort(), backups(world).map(name => LISTED + 'backups/notes/' + name));
		assert.equal(status(wiki)['backup-folder'], 'backups/notes');
		assert.equal(world.blobs.size, 0);
		assert.equal((await save(saver, wikiPage('v4', 'r4'))).error, null);
		assert.equal(backups(world).length, 2, 'two kept');
		assert.equal(requests(world, 'DELETE').length, 1);
		assert.match(requests(world, 'DELETE')[0].url, /\/w\/notes\/backups\/notes\/notes\.\d{4}-[^/]*\.html$/);
		assert.equal(listed(wiki).length, 2);
		// The oldest and the newest stay.
		assert.deepEqual(backups(world).map(name => world.content('notes/backups/notes/' + name)), [wikiPage('v2', 'r2'), wikiPage('v4', 'r4')].map(asBackup));
	});

	test('a backup that the server only accepts (202) is not kept: the save stops, and no older backup is deleted for it', async () => {
		const { saver, wiki, world } = open({ settings: { ...BACKUPS, 'backups-to-keep': '2' } });
		await saver.ready;
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal((await save(saver, wikiPage('v3', 'r3'))).error, null);
		const kept = backups(world);
		assert.equal(kept.length, 2);
		world.answerWith = (method, path) => method === 'PUT' && path.startsWith('backups/') ? { status: 202, headers: {} } : null;
		const result = await save(saver, wikiPage('v4', 'r4'));
		assert.match(result.error, /Could not write "backups\/notes\/notes\..*\.html": 202 Accepted/);
		assert.equal(status(wiki).state, 'error');
		assert.deepEqual(backups(world), kept, 'both are still there');
		assert.equal(world.content('notes/notes.html'), wikiPage('v3', 'r3'));
		world.answerWith = null;
		assert.equal((await save(saver, wikiPage('v5', 'r5'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('v5', 'r5'));
		assert.equal(backups(world).length, 2);
	});

	test('a backup that the server sends to another address, e.g. its login page, stops the save as the save itself does: no alert, and the dialog shows once', async () => {
		const { saver, wiki, world } = open({ settings: BACKUPS });
		await saver.ready;
		world.answerWith = method => method === 'PUT' ? { status: 200, headers: { 'content-type': 'text/html' }, body: '<!doctype html><p>Log in</p>', redirected: 'https://me.github.io/login' } : null;
		for (const text of ['v2', 'v3']) {
			const result = await save(saver, wikiPage(text, 'r2'), 'autosave');
			assert.equal(result.reported, false, 'no alert');
			assert.deepEqual([status(wiki).state, status(wiki).error], ['error', 'The server sent the save of "notes.html" to another address: https://me.github.io/login']);
		}
		assert.deepEqual(world.modals, [DIALOG], 'once');
		assert.deepEqual(backups(world), []);
		world.answerWith = null;
		assert.equal((await save(saver, wikiPage('v4', 'r4'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('v4', 'r4'));
		assert.equal(backups(world).length, 1);
	});

	test('a backup PUT is compressed as on disk, when that makes it smaller', async () => {
		const { saver, world } = open({ settings: BACKUPS });
		await saver.ready;
		const text = wikiPage(Array.from({ length: 3000 }, (_, i) => `<div title="Note ${i}">note ${i}</div>`).join('\n'), 'r2');
		assert.equal((await save(saver, text)).error, null);
		assert.equal(world.content('notes/notes.html'), text);
		const page = world.content('notes/backups/notes/' + backups(world)[0]);
		assert.ok(page.length < text.length / 3, `${page.length} bytes for a wiki of ${text.length}`);
		const data = page.match(/<script id="nativesaver-backup" type="application\/octet-stream">([^<]*)<\/script>/)[1];
		assert.equal(gunzipSync(Buffer.from(data, 'base64')).toString('utf8'), asBackup(text));
	});

	test('...and with "Compress backups" disabled, PUT as it is', async () => {
		const { saver, world } = open({ settings: { ...BACKUPS, 'compress-backups?': 'no' } });
		await saver.ready;
		const text = wikiPage(Array.from({ length: 3000 }, (_, i) => `<div title="Note ${i}">note ${i}</div>`).join('\n'), 'r2');
		assert.equal((await save(saver, text)).error, null);
		assert.equal(world.content('notes/backups/notes/' + backups(world)[0]), asBackup(text));
	});

	test('"Replace" with backups keeps the file\'s version as a backup, dated when it was changed', async () => {
		const { saver, wiki, world } = open({ settings: BACKUPS });
		await saver.ready;
		world.writeFile('notes/notes.html', CHANGED_ELSEWHERE);
		const changedAt = world.files.get('notes/notes.html').mtime;
		await save(saver, wikiPage('saved', 'r2'));
		assert.equal(status(wiki).state, 'conflict');
		await saver.overwrite();
		assert.deepEqual(world.downloads, []);
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		assert.equal(world.content('notes/backups/notes/notes.' + stamp(changedAt) + '.html'), asBackup(CHANGED_ELSEWHERE));
		assert.equal(backups(world).length, 2, 'the replaced version, and the save');
		assert.equal(status(wiki).state, 'ready');
	});

	// A conflict, found by a save, over CHANGED_ELSEWHERE.
	const inConflict = async options => {
		const tab = open(options);
		await tab.saver.ready;
		tab.world.writeFile('notes/notes.html', CHANGED_ELSEWHERE);
		await save(tab.saver, wikiPage('saved', 'r2'));
		assert.equal(status(tab.wiki).state, 'conflict');
		return tab;
	};
	const AGAIN = wikiPage('changed once more', 'r10');

	for (const [what, server] of [
		['', {}],
		[', on a server without ETags', { etags: false }],
		[', on a server that gives none after a save', { putEtags: false }],
		[', on a server that ignores If-Match, as nginx', { webDav: true, ifMatch: 'ignored' }],
		[', on a server that refuses the ETag it gives, as Apache can', { webDav: true, ifMatch: 'refused' }]
	]) {
		test(`"Replace", then the file changes again before the save${what}: not replaced, and the conflict shows again`, async () => {
			const { saver, wiki, world } = await inConflict({ server });
			await saver.overwrite();
			world.writeFile('notes/notes.html', AGAIN);
			const result = await save(saver, wikiPage('saved', 'r2'));
			assert.equal(result.reported, false);
			assert.equal(world.content('notes/notes.html'), AGAIN);
			assert.equal(status(wiki).state, 'conflict');
			// Nor by the next save.
			await save(saver, wikiPage('saved', 'r2'), 'autosave');
			assert.equal(world.content('notes/notes.html'), AGAIN);
			await saver.overwrite();
			assert.deepEqual(world.downloads.map(download => download.content), [CHANGED_ELSEWHERE, AGAIN].map(asBackup));
			assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
			assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
			assert.equal((await save(saver, wikiPage('saved again', 'r3'))).error, null);
			assert.equal(status(wiki).state, 'ready');
		});

		test(`"Replace", then the file is deleted before the save${what}: the save creates it again`, async () => {
			const { saver, wiki, world } = await inConflict({ server });
			await saver.overwrite();
			world.files.delete('notes/notes.html');
			assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
			assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
			assert.equal(status(wiki).state, 'ready');
		});

		test(`"Replace" of a file that is gone or empty${what}: saved, unless it has content again by then`, async () => {
			for (const nothing of [world => world.files.delete('notes/notes.html'), world => world.writeFile('notes/notes.html', '')]) {
				for (const again of [false, true]) {
					const { saver, wiki, world } = await inConflict({ server });
					nothing(world);
					await saver.overwrite();
					assert.deepEqual(world.downloads, []);
					if (again) {
						world.writeFile('notes/notes.html', AGAIN);
					}
					await save(saver, wikiPage('saved', 'r2'));
					assert.equal(world.content('notes/notes.html'), again ? AGAIN : wikiPage('saved', 'r2'));
					assert.equal(status(wiki).state, again ? 'conflict' : 'ready');
				}
			}
		});
	}

	test('"Replace" with backups, while the file changes again as its version is copied: not replaced; the next "Replace" keeps that version too', async () => {
		const { saver, wiki, world } = await inConflict({ settings: BACKUPS });
		const changedAt = world.files.get('notes/notes.html').mtime;
		await saver.overwrite();
		world.beforeRequest = (method, path) => {
			if (method === 'PUT' && path.startsWith('backups/')) {
				world.beforeRequest = null;
				world.writeFile('notes/notes.html', AGAIN);
			}
		};
		await save(saver, wikiPage('saved', 'r2'));
		assert.equal(world.content('notes/notes.html'), AGAIN);
		assert.equal(status(wiki).state, 'conflict');
		const kept = time => world.content('notes/backups/notes/notes.' + stamp(time) + '.html');
		assert.equal(kept(changedAt), asBackup(CHANGED_ELSEWHERE));
		const changedAgainAt = world.files.get('notes/notes.html').mtime;
		await saver.overwrite();
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		assert.equal(kept(changedAgainAt), asBackup(AGAIN));
		assert.equal(status(wiki).state, 'ready');
	});

	test('"Replace", then the file is edited by hand, which leaves its mark, or has none, on a server without ETags: not replaced', async () => {
		for (const [kept, again] of [[CHANGED_ELSEWHERE, wikiPage('edited by hand since', 'r9')], [wikiPage('no mark'), wikiPage('no mark, changed again')]]) {
			const { saver, wiki, world } = open({ server: { etags: false } });
			await saver.ready;
			world.writeFile('notes/notes.html', kept);
			await save(saver, wikiPage('saved', 'r2'));
			await saver.overwrite();
			world.writeFile('notes/notes.html', again);
			await save(saver, wikiPage('saved', 'r2'));
			assert.equal(world.content('notes/notes.html'), again);
			assert.equal(status(wiki).state, 'conflict');
		}
	});

	test('a server that ignores If-Match, as nginx: a file changed while the backup is sent is not replaced', async () => {
		const { saver, wiki, world } = open({ settings: BACKUPS, server: { webDav: true, ifMatch: 'ignored' } });
		await saver.ready;
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		world.beforeRequest = (method, path) => {
			if (method === 'PUT' && path.startsWith('backups/')) {
				world.beforeRequest = null;
				world.writeFile('notes/notes.html', CHANGED_ELSEWHERE);
			}
		};
		await save(saver, wikiPage('v3', 'r3'));
		assert.equal(world.content('notes/notes.html'), CHANGED_ELSEWHERE);
		assert.equal(status(wiki).state, 'conflict');
	});

	test('a server that refuses the ETag it gives, as Apache within a second of the last save: the file is as it was, and saved', async () => {
		const { saver, wiki, world } = open({ server: { webDav: true, ifMatch: 'refused' } });
		await saver.ready;
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal((await save(saver, wikiPage('v3', 'r3'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('v3', 'r3'));
		world.writeFile('notes/notes.html', CHANGED_ELSEWHERE);
		await save(saver, wikiPage('v4', 'r4'));
		assert.equal(world.content('notes/notes.html'), CHANGED_ELSEWHERE);
		assert.equal(status(wiki).state, 'conflict');
	});

	test('a file and a page without a mark: a file changed since the page was opened is a conflict, by its ETag', async () => {
		const world = new World();
		world.dirs.add('notes');
		world.writeFile('notes/notes.html', wikiPage('as opened'));
		const { saver, wiki } = open({ world, revision: null });
		await saver.ready;
		assert.equal(status(wiki).state, 'ready');
		world.writeFile('notes/notes.html', wikiPage('changed elsewhere'));
		await save(saver, wikiPage('saved', 'r2'));
		assert.equal(world.content('notes/notes.html'), wikiPage('changed elsewhere'));
		assert.equal(status(wiki).state, 'conflict');
	});

	const LOGIN = '<!doctype html><p>Log in</p>';
	const HTML = { 'content-type': 'text/html' };

	for (const [what, server, saves, settings] of [
		['"Replace"', {}, 'replace'],
		['"Replace", where pages are compressed', { webDav: true, gzip: true }, 'replace'],
		['"Replace", with "Ask before replacing a file changed elsewhere" disabled', {}, 'replace', { 'check-consistency?': 'no' }],
		['a save, where pages are compressed', { webDav: true, gzip: true }, 'saved, longer than it was'],
		['a save of as many bytes as the file has', {}, 'as 0pened']
	]) {
		test(`${what}, answered by a login page: it does not count`, async () => {
			const { saver, wiki, world } = saves === 'replace' ? await inConflict({ server }) : open({ server });
			await saver.ready;
			if (settings) {
				wiki.changeSetting('check-consistency?', 'no');
			}
			if (saves === 'replace') {
				await saver.overwrite();
			}
			const before = world.content('notes/notes.html');
			world.answerWith = method => method === 'PUT' ? { status: 200, headers: HTML, body: LOGIN } : null;
			await save(saver, wikiPage(saves, 'r2'));
			assert.equal(world.content('notes/notes.html'), before);
			assert.equal(status(wiki).state, 'error');
			assert.match(status(wiki).error, /The server did not save "notes\.html"/);
		});
	}

	test('every answer is a login page, since the session ended: no save counts, "Replace" neither', async () => {
		for (const headers of [HTML, { ...HTML, 'content-length': String(LOGIN.length) }, { ...HTML, 'content-encoding': 'gzip' }]) {
			const { saver, wiki, world } = open();
			await saver.ready;
			world.answerWith = () => ({ status: 200, headers, body: LOGIN });
			await save(saver, wikiPage('edited since', 'r2'));
			assert.notEqual(status(wiki).state, 'ready');
			await saver.overwrite();
			await save(saver, wikiPage('edited since', 'r2'));
			assert.notEqual(status(wiki).state, 'ready');
			world.answerWith = null;
			await save(saver, wikiPage('edited since', 'r2'));
			assert.equal(world.content('notes/notes.html'), wikiPage('edited since', 'r2'), 'once logged in again');
			assert.equal(status(wiki).state, 'ready');
		}
	});

	test('the saves after edits never ask: a conflict shows the dialog once, and the save button shows it again', async () => {
		const { saver, wiki, world } = open();
		await saver.ready;
		world.writeFile('notes/notes.html', CHANGED_ELSEWHERE);
		for (const text of ['v2', 'v3']) {
			const result = await save(saver, wikiPage(text, 'r2'), 'autosave');
			assert.equal(result.reported, false);
			assert.equal(status(wiki).state, 'conflict');
		}
		assert.deepEqual(world.modals, [DIALOG], 'once');
		world.closedModals = 1; // "Not now"
		await save(saver, wikiPage('v4', 'r2'));
		assert.deepEqual(world.modals, [DIALOG, DIALOG]);
		assert.deepEqual(world.pickerCalls, []);
		assert.equal(world.content('notes/notes.html'), CHANGED_ELSEWHERE);
	});

	test('a server without ETags, such as TiddlyStow: saves send no If-Match, the status says so, and a file changed elsewhere is still found from its mark', async () => {
		const { saver, wiki, world } = open({ server: { etags: false } });
		await saver.ready;
		assert.equal(status(wiki).state, 'ready');
		assert.equal(status(wiki).server, 'no-checks');
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		const [put] = requests(world, 'PUT');
		assert.equal(put.headers['if-match'], undefined);
		// Without an ETag to compare, the start of the file is read before each save, and its size
		// is asked for after.
		assert.deepEqual(methods(world).slice(2), ['HEAD', 'GET', 'PUT', 'HEAD']);
		world.writeFile('notes/notes.html', CHANGED_ELSEWHERE);
		const result = await save(saver, wikiPage('saved again', 'r3'));
		assert.equal(result.reported, false);
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(world.content('notes/notes.html'), CHANGED_ELSEWHERE);
		assert.equal(requests(world, 'PUT').length, 1);
	});

	test('a server that does not list its files, such as an older loader: the wiki saves, no backup is written, and the settings say so', async () => {
		const { saver, wiki, world } = open({ server: { listing: false }, settings: BACKUPS });
		await saver.ready;
		assert.equal(status(wiki).state, 'ready');
		assert.equal(status(wiki)['no-backups'], 'yes');
		assert.equal(status(wiki)['backup-folder'], '');
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		assert.deepEqual(backups(world), []);
		assert.deepEqual(requests(world, 'PUT').map(request => request.url), [ADDRESS]);
		assert.equal(status(wiki)['no-backups'], 'yes');
		assert.deepEqual(listed(wiki), []);
		// Where the server lists its files, the field is empty.
		const listing = open({ settings: BACKUPS });
		await listing.saver.ready;
		assert.equal(status(listing.wiki)['no-backups'], '');
	});

	test('wikiFolder() gives null, and wikiStorage() the files beside the wiki; on disk, wikiStorage() is the folder\'s', async () => {
		const { saver, load, world } = open({ settings: { 'save-style': 'single-file' } });
		await saver.ready;
		assert.equal(await load('folder.js').wikiFolder(), null, 'no handle: the server holds the folder');
		const storage = await load('folder.js').wikiStorage();
		assert.ok(storage, 'the storage');
		await storage.write('files/note.txt', 'hi');
		assert.equal(world.content('notes/files/note.txt'), 'hi');
		assert.deepEqual((await storage.list('files')).map(entry => [entry.kind, entry.name, entry.size]), [['file', 'note.txt', 2]]);
		assert.equal(await (await storage.read('files/note.txt')).text(), 'hi');
		// On disk, the folder's; on a website, none.
		const disk = await savedOnce('v1', { url: 'file:///home/me/notes/wiki.html', settings: { 'save-style': 'single-file-folder' } });
		const diskStorage = await disk.load('folder.js').wikiStorage();
		await diskStorage.write('files/note.txt', 'on disk');
		assert.equal(disk.world.content('folder/files/note.txt'), 'on disk');
		const website = await savedOnce('v1', { url: 'https://example.com/wiki.html', settings: { 'save-style': 'single-file-folder' } });
		assert.equal(await website.load('folder.js').wikiStorage(), null);
	});

	test('"Keep backups" applies whatever "Save to" says, and the status stays ready when "Save to" changes', async () => {
		const { saver, wiki, world } = open({ settings: { 'save-style': 'single-file' } });
		await saver.ready;
		wiki.changeSetting('save-style', 'single-file-version-backup');
		assert.equal(status(wiki).state, 'ready');
		assert.equal(status(wiki).file, 'notes.html');
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(backups(world).length, 1);
		wiki.changeSetting('save-style', 'single-file');
		assert.equal(status(wiki).state, 'ready');
		assert.equal((await save(saver, wikiPage('saved again', 'r3'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved again', 'r3'));
		assert.equal(backups(world).length, 1);
	});

	test('a save the server refuses, e.g. while Chrome asks again for access, stops without an alert, and the dialog shows once', async () => {
		const { saver, wiki, world } = open();
		await saver.ready;
		world.permission = 'prompt';
		for (const text of ['v2', 'v3']) {
			const result = await save(saver, wikiPage(text, 'r2'), 'autosave');
			assert.equal(result.reported, false, 'no alert');
			assert.equal(status(wiki).state, 'error');
			assert.equal(status(wiki).error, 'Chrome asks again for access to the folder "notes". To allow it, open https://example.com/loader/ in another tab and click "Allow access".');
		}
		assert.deepEqual(world.modals, [DIALOG], 'once');
		assert.equal(world.content('notes/notes.html'), wikiPage('as opened', 'r1'));
		world.permission = 'granted';
		assert.equal((await save(saver, wikiPage('v4', 'r2'))).error, null);
		assert.equal(status(wiki).state, 'ready');
	});

	test('after a save, a check the server refuses, e.g. once a login expired, is not a conflict: the save stops without an alert, and the dialog shows once', async () => {
		const { saver, wiki, world } = open();
		await saver.ready;
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		// The login page, whose size is not the file's.
		world.answerWith = method => ({ status: 401, headers: { 'content-type': 'text/html', 'content-length': '512' }, body: method === 'HEAD' ? null : '<!doctype html><p>Log in</p>' });
		for (const text of ['v3', 'v4']) {
			const result = await save(saver, wikiPage(text, 'r3'), 'autosave');
			assert.equal(result.reported, false, 'no alert');
			assert.deepEqual([status(wiki).state, status(wiki).error], ['error', 'The server refused the save (401 Unauthorized).']);
		}
		assert.deepEqual(world.modals, [DIALOG], 'once');
		assert.equal(requests(world, 'PUT').length, 1, 'nothing written');
		world.answerWith = null;
		assert.equal((await save(saver, wikiPage('v5', 'r5'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('v5', 'r5'));
		assert.equal(status(wiki).state, 'ready');
	});

	test('an answer that does not say the file was written, such as 202 or 207, is not a save: an alert says so', async () => {
		for (const [code, name] of [[202, 'Accepted'], [207, 'Multi-Status']]) {
			const { saver, wiki, world } = open();
			await saver.ready;
			world.answerWith = method => method === 'PUT' ? { status: code, headers: {} } : null;
			const result = await save(saver, wikiPage('v2', 'r2'));
			assert.equal(result.error, `The server did not save "notes.html" (${code} ${name})`, 'reported');
			assert.deepEqual([status(wiki).state, status(wiki).error], ['error', `The server did not save "notes.html" (${code} ${name})`]);
			assert.equal(world.content('notes/notes.html'), wikiPage('as opened', 'r1'));
			world.answerWith = null;
			assert.equal((await save(saver, wikiPage('v3', 'r3'))).error, null);
			assert.equal(world.content('notes/notes.html'), wikiPage('v3', 'r3'));
			assert.equal(status(wiki).state, 'ready');
		}
	});

	test('a save that the server sends to another address, e.g. its login page, is not a save: it stops without an alert, and the dialog shows once', async () => {
		const { saver, wiki, world } = open();
		await saver.ready;
		world.answerWith = method => method === 'PUT' ? { status: 200, headers: { 'content-type': 'text/html' }, body: '<!doctype html><p>Log in</p>', redirected: 'https://me.github.io/login' } : null;
		for (const text of ['v2', 'v3']) {
			const result = await save(saver, wikiPage(text, 'r2'), 'autosave');
			assert.equal(result.reported, false, 'no alert');
			assert.deepEqual([status(wiki).state, status(wiki).error], ['error', 'The server sent the save of "notes.html" to another address: https://me.github.io/login']);
		}
		assert.deepEqual(world.modals, [DIALOG], 'once');
		assert.equal(world.content('notes/notes.html'), wikiPage('as opened', 'r1'));
		world.answerWith = null;
		assert.equal((await save(saver, wikiPage('v4', 'r4'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('v4', 'r4'));
		assert.equal(status(wiki).state, 'ready');
	});

	test('a save answered without an ETag, e.g. by a login page in front of the server: the file is asked for, and one with the ETag it had, or none, and another size than what was sent is not a save', async () => {
		// The login page answers the PUT alone, or the HEAD after it too.
		for (const [etags, both] of [[true, false], [false, false], [true, true]]) {
			const { saver, wiki, world } = open({ server: { etags } });
			await saver.ready;
			// 200 with a page of its own, and nothing written.
			let put = false;
			world.answerWith = method => {
				const page = method === 'PUT' || (both && put && method === 'HEAD');
				put = put || method === 'PUT';
				return page ? { status: 200, headers: { 'content-type': 'text/html', 'content-length': '29' }, body: method === 'HEAD' ? null : '<!doctype html><p>Log in</p>' } : null;
			};
			for (const text of ['a longer text than the one opened', 'a longer text than the one opened, again']) {
				put = false;
				const result = await save(saver, wikiPage(text, 'r2'), 'autosave');
				assert.equal(result.reported, false, 'no alert');
				assert.deepEqual([status(wiki).state, status(wiki).error], ['error', 'The server did not save "notes.html": the file there does not have the size of what was sent']);
			}
			assert.deepEqual(world.modals, [DIALOG], 'once');
			assert.deepEqual(methods(world).slice(-2), ['PUT', 'HEAD']);
			assert.equal(world.content('notes/notes.html'), wikiPage('as opened', 'r1'));
			world.answerWith = null;
			assert.equal((await save(saver, wikiPage('v4', 'r4'))).error, null);
			assert.equal(world.content('notes/notes.html'), wikiPage('v4', 'r4'));
			assert.equal(status(wiki).state, 'ready');
		}
	});

	test('a server that answers a PUT without an ETag, and HEAD without the file\'s size, such as Tiddlyhost: a new ETag is a save, and the next one goes over it', async () => {
		const { saver, wiki, world } = open({ server: { putEtags: false } });
		await saver.ready;
		world.answerWith = method => method === 'HEAD' ? { status: 200, headers: { etag: world.etagOf('notes/notes.html'), 'content-length': '0' } } : null;
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		const afterFirst = world.etagOf('notes/notes.html');
		assert.equal((await save(saver, wikiPage('saved again', 'r3'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved again', 'r3'));
		assert.equal(status(wiki).state, 'ready');
		assert.deepEqual(methods(world).slice(2), ['HEAD', 'PUT', 'HEAD', 'HEAD', 'PUT', 'HEAD']);
		assert.equal(requests(world, 'PUT')[1].headers['if-match'], afterFirst, 'over the version of the first save');
	});

	for (const gzip of [false, true]) {
		const where = 'on a server that answers a PUT without an ETag' + (gzip ? ' and compresses pages, so that HEAD gives no size' : '');

		test(where + ', a version that another device writes right after the save is not taken for this save: the next one is a conflict', async () => {
			const { saver, wiki, world } = open({ server: gzip ? { webDav: true, gzip } : { putEtags: false } });
			await saver.ready;
			let put = false;
			world.beforeRequest = method => {
				if (method === 'HEAD' && put) {
					world.beforeRequest = null;
					world.writeFile('notes/notes.html', CHANGED_ELSEWHERE);
				}
				put = put || method === 'PUT';
			};
			assert.equal((await save(saver, wikiPage('mine', 'r2'))).error, null);
			assert.equal(world.beforeRequest, null, 'changed meanwhile');
			await save(saver, wikiPage('mine again', 'r3'));
			assert.equal(status(wiki).state, 'conflict');
			assert.equal(world.content('notes/notes.html'), CHANGED_ELSEWHERE);
		});

		test(where + ', a file that a script changed after a save, and left with its mark, is a conflict', async () => {
			const { saver, wiki, world } = open({ server: gzip ? { webDav: true, gzip } : { putEtags: false } });
			await saver.ready;
			assert.equal((await save(saver, wikiPage('mine', 'r2'))).error, null);
			const changed = wikiPage('mine, and what a script added', 'r2');
			world.writeFile('notes/notes.html', changed);
			await save(saver, wikiPage('mine again', 'r3'));
			assert.equal(status(wiki).state, 'conflict');
			assert.equal(world.content('notes/notes.html'), changed);
			// Rewritten as it was, e.g. by a sync tool, it is this tab's file still.
			const other = open({ server: gzip ? { webDav: true, gzip } : { putEtags: false } });
			await other.saver.ready;
			assert.equal((await save(other.saver, wikiPage('mine', 'r2'))).error, null);
			other.world.writeFile('notes/notes.html', wikiPage('mine', 'r2'));
			assert.equal((await save(other.saver, wikiPage('mine again', 'r3'))).error, null);
			assert.equal(other.world.content('notes/notes.html'), wikiPage('mine again', 'r3'));
		});
	}

	test('on a server that answers a PUT without an ETag and alters what it stores, the next save goes over it: the file has the mark of the save', async () => {
		const { saver, wiki, world } = open({ server: { putEtags: false } });
		await saver.ready;
		let put = false;
		world.beforeRequest = method => {
			if (method === 'HEAD' && put) {
				put = false;
				world.writeFile('notes/notes.html', world.content('notes/notes.html') + '<!-- served by me -->');
			}
			put = put || method === 'PUT';
		};
		for (const text of ['v2', 'v3', 'v4']) {
			assert.equal((await save(saver, wikiPage(text, text))).error, null);
			assert.equal(status(wiki).state, 'ready', text);
			assert.match(world.content('notes/notes.html'), new RegExp(text));
		}
	});

	test('on a server without ETags, a save counts where the file\'s size cannot be asked for after it: no HEAD, or no answer', async () => {
		const { saver, wiki, world } = open({ server: { etags: false } });
		await saver.ready;
		world.answerWith = method => method === 'HEAD' ? { status: 405, headers: { allow: 'GET, PUT, OPTIONS' } } : null;
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		world.answerWith = null;
		// The network fails right after the PUT: the file is written all the same.
		let put = false;
		world.beforeRequest = method => {
			if (method === 'HEAD' && put) {
				world.beforeRequest = null;
				throw new TypeError('Failed to fetch');
			}
			put = put || method === 'PUT';
		};
		assert.equal((await save(saver, wikiPage('saved again', 'r3'))).error, null);
		assert.equal(world.beforeRequest, null, 'asked');
		assert.equal(world.content('notes/notes.html'), wikiPage('saved again', 'r3'));
		assert.equal(status(wiki).state, 'ready');
		assert.equal((await save(saver, wikiPage('saved once more', 'r4'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved once more', 'r4'));
		assert.equal(status(wiki).state, 'ready');
	});

	test('on Apache that compresses pages (mod_deflate), whose ETags then end in "-gzip": saves go over the version the page knows, and a change elsewhere is a conflict', async () => {
		const { saver, wiki, world } = open({ server: { webDav: true, gzip: true } });
		await saver.ready;
		for (const text of ['v2', 'v3']) {
			const known = world.etagOf('notes/notes.html');
			assert.equal((await save(saver, wikiPage(text, text))).error, null, status(wiki).error);
			assert.equal(world.content('notes/notes.html'), wikiPage(text, text));
			assert.equal(requests(world, 'PUT').at(-1).headers['if-match'], known);
		}
		assert.equal(status(wiki).state, 'ready');
		world.writeFile('notes/notes.html', CHANGED_ELSEWHERE);
		await save(saver, wikiPage('v4', 'r4'));
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(world.content('notes/notes.html'), CHANGED_ELSEWHERE);
	});

	test('a server without ETags that compresses the page and adds to it: saves go on, and the whole file is not read for each', async () => {
		const { saver, wiki, world } = open({ server: { etags: false } });
		world.answerWith = method => method === 'HEAD' || method === 'GET' ? {
			status: 200, headers: { 'content-type': 'text/html', 'content-encoding': 'br' },
			body: method === 'GET' ? world.content('notes/notes.html') + '<script src="/added.js"></script>' : null
		} : null;
		await saver.ready;
		for (const text of ['v2', 'v3', 'v4']) {
			assert.equal((await save(saver, wikiPage(text, text))).error, null, status(wiki).error);
			assert.equal(status(wiki).state, 'ready');
			assert.equal(world.content('notes/notes.html'), wikiPage(text, text));
		}
	});

	test('a server that fails with a page of its own: the message gives the status once', async () => {
		const { saver, world } = open();
		await saver.ready;
		world.answerWith = method => method === 'PUT' ? { status: 500, headers: { 'content-type': 'text/html' }, body: '<html><h1>Internal Server Error</h1></html>' } : null;
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, 'The server did not save "notes.html" (500 Internal Server Error)');
	});

	test('a server that does not answer HEAD still saves: the start of the file is read instead', async () => {
		const { saver, world } = open();
		await saver.ready;
		world.answerWith = method => method === 'HEAD' ? { status: 405, headers: { allow: 'GET, PUT, OPTIONS' } } : null;
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal((await save(saver, wikiPage('saved again', 'r3'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved again', 'r3'));
		assert.deepEqual(methods(world).slice(2), ['HEAD', 'GET', 'PUT', 'HEAD', 'GET', 'PUT']);
	});

	test('a server that compresses the page and gives no ETag: the compressed size is not taken for another content', async () => {
		const { saver, wiki, world } = open({ server: { etags: false } });
		await saver.ready;
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		world.answerWith = method => method === 'HEAD' ? { status: 200, headers: { 'content-type': 'text/html', 'content-encoding': 'gzip', 'content-length': '100' } } : null;
		assert.equal((await save(saver, wikiPage('saved again', 'r3'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved again', 'r3'));
		assert.equal(status(wiki).state, 'ready');
		// A file changed elsewhere is still found, from its mark.
		world.writeFile('notes/notes.html', CHANGED_ELSEWHERE);
		await save(saver, wikiPage('saved once more', 'r4'));
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(world.content('notes/notes.html'), CHANGED_ELSEWHERE);
	});

	test('a file changed elsewhere is told when the tab comes back into view, without a save', async () => {
		const { browser, saver, wiki, world } = open();
		await saver.ready;
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		world.writeFile('notes/notes.html', CHANGED_ELSEWHERE);
		browser.showPage();
		await saver.idle();
		assert.equal(status(wiki).state, 'conflict');
		assert.equal(status(wiki)['can-reload'], 'yes');
		assert.deepEqual(world.modals, [DIALOG]);
		assert.equal(requests(world, 'PUT').length, 1, 'nothing written');
		assert.equal(world.content('notes/notes.html'), CHANGED_ELSEWHERE);
	});

	test('a save that fails on the server is reported, and the next save works', async () => {
		const { saver, wiki, world } = open();
		await saver.ready;
		world.failNextWrite = true;
		const result = await save(saver, wikiPage('saved', 'r2'));
		assert.equal(result.reported, true);
		assert.match(result.error, /500/);
		assert.match(result.error, /Disk full/);
		assert.equal(status(wiki).state, 'error');
		assert.equal(world.content('notes/notes.html'), wikiPage('as opened', 'r1'));
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
	});

	test('a wiki file deleted on the server is created again by the next save', async () => {
		const { saver, wiki, world } = open();
		await saver.ready;
		world.files.delete('notes/notes.html');
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		assert.equal(requests(world, 'PUT')[0].headers['if-match'], undefined, 'no version to match');
		world.files.delete('notes/notes.html');
		assert.equal((await save(saver, wikiPage('saved again', 'r3'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved again', 'r3'));
		assert.equal(status(wiki).state, 'ready');
		assert.deepEqual([world.modals, world.pickerCalls], [[], []]);
	});

	test('with its folder gone on the server, saves stop with the server\'s message, without an alert, and the dialog shows once', async () => {
		const gone = 'The folder "notes" was moved or deleted. Add it again in the loader.';
		const { saver, wiki, world } = open();
		await saver.ready;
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
	});

	test('the status says the page can be installed as an app where the browser installs apps and the page has a manifest link, as the loader gives, and the page is not an app yet', async () => {
		const installable = async (fields, server = {}) => {
			const world = Object.assign(new World(), fields);
			const { saver, wiki } = open({ world, server });
			await saver.ready;
			return status(wiki).install;
		};
		assert.equal(await installable({ installable: true, manifestLink: true }), 'yes');
		assert.equal(await installable({ installable: false, manifestLink: true }), '', 'a browser without navigator.install()');
		assert.equal(await installable({ installable: true, manifestLink: false }), '', 'a page without a manifest: the browser has nothing to install');
		assert.equal(await installable({ installable: true, manifestLink: true, standalone: true }), '', 'already open as an app');
		assert.equal(await installable({ installable: true, manifestLink: true }, null), 'yes', 'wherever the page has a manifest link, PUT or not');
	});

	test('"Install app" calls navigator.install() with no argument, on the click: the browser reads the page\'s own manifest', async () => {
		const world = Object.assign(new World(), { installable: true, manifestLink: true });
		const { saver, wiki, browser } = open({ world });
		await saver.ready;
		browser.window.$tw.rootWidget.dispatchEvent({ type: 'ns-install-app' });
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepEqual(world.installs, [[]]);
		assert.deepEqual(world.modals, []);
		assert.equal(status(wiki).state, 'ready');
	});

	test('a WebDAV server that answers 204 No Content with DAV on OPTIONS is recognized as taking PUT', async () => {
		const world = new World();
		world.dirs.add('notes');
		world.writeFile('notes/notes.html', wikiPage('as opened', 'r1'));
		world.answerWith = method => method === 'OPTIONS' ? { status: 204, headers: { dav: '1, 2', allow: 'GET, HEAD, PUT, OPTIONS' } } : null;
		const { saver, wiki } = open({ world });
		await saver.ready;
		assert.equal(status(wiki).server, 'checks');
		assert.equal(status(wiki).state, 'ready');
	});

	test('an error answer to HEAD that happens to carry the old ETag is not mistaken for an unchanged file', async () => {
		const { saver, wiki, world } = open();
		await saver.ready;
		const knownEtag = world.etagOf('notes/notes.html');
		world.answerWith = () => ({ status: 401, headers: { etag: knownEtag, 'content-type': 'text/plain' }, body: 'Log in again' });
		const result = await save(saver, wikiPage('v2', 'r2'), 'autosave');
		assert.equal(result.reported, false);
		assert.equal(status(wiki).state, 'error');
		assert.equal(requests(world, 'PUT').length, 0, 'did not attempt PUT when HEAD returned 401');
	});

	test('saves by PUT, keeps backups, gives wikiStorage() and detects conflicts even without file pickers (e.g. Firefox or plain-HTTP WebDAV)', async () => {
		for (const [url, stripPickers] of [
			[ADDRESS, true],
			['http://nas.local/notes/notes.html', false]
		]) {
			const world = new World();
			world.dirs.add('notes');
			world.served = 'notes';
			world.putServer = { etags: true, listing: true };
			world.writeFile('notes/notes.html', wikiPage('as opened', 'r1'));
			const browser = createBrowser({ url, world, revision: 'r1' });
			if (stripPickers) {
				delete browser.window.showSaveFilePicker;
				delete browser.window.showDirectoryPicker;
				delete browser.window.showOpenFilePicker;
			} else {
				browser.window.isSecureContext = false;
			}
			const wiki = createWiki(BACKUPS);
			const { saver, load } = startSaver(browser, wiki);
			assert.notEqual(saver, null, url);
			await saver.ready;
			assert.equal(status(wiki).state, 'ready', url);
			assert.equal(status(wiki).server, 'checks', url);
			assert.notEqual(await load('folder.js').wikiStorage(), null, 'companion gets wikiStorage() in ' + url);
			assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null, url);
			assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'), url);
			assert.equal(backups(world).length, 1, url);
			world.writeFile('notes/notes.html', CHANGED_ELSEWHERE);
			const blocked = await save(saver, wikiPage('mine', 'r3'));
			assert.equal(blocked.reported, false, url);
			assert.equal(status(wiki).state, 'conflict', url);
			assert.deepEqual(world.modals, [DIALOG], url);
		}
	});

	test('a > 64 kB compressed backup copied over the wiki file on the server (including one from 0.45.0 to 0.48.0) opens as ready, reading only the start, and saves by PUT', async () => {
		const { randomBytes } = await import('node:crypto');
		const largeBody = Array.from({ length: 14000 }, (_, i) => `<div title="Note ${i}">${randomBytes(12).toString('hex')}</div>`).join('\n');
		const made = open({ settings: BACKUPS });
		await made.saver.ready;
		await save(made.saver, wikiPage(largeBody, 'r1'));
		const newBackup = made.world.content('notes/backups/notes/' + backups(made.world)[0]);
		const legacyBackup = newBackup.replace(/<meta name="tw-nativesaver-revision"[^>]*>\n?/, '');
		assert.ok(legacyBackup.length > 70 * 1024, `expected > 64 kB backup, got ${legacyBackup.length}`);
		for (const [label, backupHtml] of [['new backup', newBackup], ['0.45.0-0.48.0 backup', legacyBackup]]) {
			const world = new World();
			world.dirs.add('notes');
			world.writeFile('notes/notes.html', backupHtml);
			const { saver, wiki } = open({ world, revision: 'r1 backup' });
			await saver.ready;
			assert.equal(status(wiki).state, 'ready', label);
			assert.ok(world.streamed < 100000, `${label}: streamed only ${world.streamed} bytes`);
			assert.equal((await save(saver, wikiPage('saved after restore', 'r2'))).error, null, label);
			assert.equal(world.content('notes/notes.html'), wikiPage('saved after restore', 'r2'), label);
		}
	});
});
