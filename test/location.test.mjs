// Choosing and remembering the file or the folder, and the wiki file in the folder.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { World, DIALOG, createBrowser, createWiki, startSaver, save, withTimeout, wikiPage, asBackup, status, savedOnce, reopen } from './harness.mjs';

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

	test('an HTML file that cannot be read, e.g. one deleted meanwhile, is not taken for the wiki, and does not stop the save', async () => {
		const { world, saver } = open({ 'notes.html': wikiPage('v1', 'r1'), 'gone.html': wikiPage('v1', 'r1') }, { revision: 'r1' });
		world.unreadable.add('folder/gone.html');
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content('folder/notes.html'), wikiPage('v2', 'r2'));
		assert.deepEqual(world.confirms, []);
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

	test('a page from a website: named as the save button names downloads, where that name is an HTML filename', async () => {
		const named = async name => {
			const { world, wiki, saver } = open({}, { url: 'https://example.com/' });
			wiki.addTiddler({ title: '$:/config/SaveWikiButton/Filename', text: name });
			await save(saver, 'v1');
			assert.equal(status(wiki).state, 'ready', name);
			return topLevel(world);
		};
		assert.deepEqual(await named('notes.html'), ['folder/notes.html']);
		assert.deepEqual(await named('wikis/notes.html'), ['folder/My Wiki.html'], 'a path: the title');
		assert.deepEqual(await named('wikis\\notes.html'), ['folder/My Wiki.html']);
		assert.deepEqual(await named('notes'), ['folder/My Wiki.html'], 'not an HTML file: the title');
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
		assert.deepEqual(backupsIn(world).sort(), [wikiPage('wiki A', 'rA'), wikiPage('wiki B', 'rB2')].map(asBackup).sort());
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

	for (const style of ['single-file', 'single-file-folder']) {
		test(`turned on once the ${style === 'single-file' ? 'file' : 'folder'} is chosen: it is remembered at once, for the next visit`, async () => {
			const first = await savedOnce('v1', { url: DISK, settings: { 'save-style': style } });
			assert.equal(status(first.wiki).remembered, 'no');
			first.wiki.changeSetting('allow-indexedDB?', 'yes');
			await first.saver.idle();
			assert.equal(status(first.wiki).remembered, 'yes');
			const second = reopen(first, { url: DISK, settings: { 'save-style': style, ...remembering } });
			await second.saver.ready;
			assert.equal(status(second.wiki).state, 'ready');
			assert.equal((await save(second.saver, 'v1')).error, null);
			assert.equal(first.world.pickerCalls.length, 1, 'chosen once in all');
		});
	}

	for (const [url, permission, state] of [[undefined, 'granted', 'ready'], [DISK, 'prompt', 'allow']]) {
		test(`"Save to" changed, then set back before the first save of a visit: the status is as it was, "${state}"`, async () => {
			const first = await savedOnce('v1', { url, settings: remembering });
			first.world.permission = permission;
			const { saver, wiki } = reopen(first, { url, settings: remembering });
			await saver.ready;
			const shown = () => [status(wiki).state, status(wiki).file];
			assert.deepEqual(shown(), [state, 'wiki.html']);
			wiki.changeSetting('save-style', 'single-file-folder');
			assert.deepEqual(shown(), ['choose', '']);
			wiki.changeSetting('save-style', 'single-file');
			assert.deepEqual(shown(), [state, 'wiki.html']);
			wiki.changeSetting('save-style', 'single-file-folder');
			saver.reset();
			wiki.changeSetting('save-style', 'single-file');
			assert.deepEqual(shown(), ['choose', ''], 'not after "Forget the file"');
			await saver.idle();
		});
	}

	test('turned on during a save, then another file chosen before it ends: that one is remembered', async () => {
		const first = await savedOnce(wikiPage('v1', 'r1'), { url: DISK });
		const { world, wiki, saver } = first;
		world.writeDelayMs = 50;
		const saving = save(saver, wikiPage('v2', 'r2'), 'autosave');
		await new Promise(resolve => setTimeout(resolve, 10));
		wiki.changeSetting('allow-indexedDB?', 'yes');
		world.nextPicks = ['new.html'];
		await saver.chooseFile();
		await saving;
		await saver.idle();
		world.writeDelayMs = 0;
		assert.equal((await save(saver, wikiPage('v3', 'r3'))).error, null);
		const second = reopen(first, { url: DISK, revision: 'r3', settings: remembering });
		await second.saver.ready;
		assert.deepEqual([status(second.wiki).state, status(second.wiki).file], ['ready', 'new.html']);
	});

	test('turned off, then on again: this visit\'s file is remembered again', async () => {
		const { browser, wiki, saver } = await savedOnce('v1', { url: DISK, settings: remembering });
		wiki.changeSetting('allow-indexedDB?', 'no');
		wiki.changeSetting('allow-indexedDB?', 'yes');
		await saver.idle();
		assert.equal((await storedKeys(browser.indexedDB)).length, 1);
		assert.equal(status(wiki).remembered, 'yes');
	});

	test('turned on, then "Forget the file": the file is not remembered', async () => {
		const { browser, wiki, saver } = await savedOnce('v1', { url: DISK });
		wiki.changeSetting('allow-indexedDB?', 'yes');
		await new Promise(resolve => setTimeout(resolve, 0));
		saver.reset();
		await saver.idle();
		assert.deepEqual(await storedKeys(browser.indexedDB), []);
		assert.deepEqual([status(wiki).state, status(wiki).remembered], ['choose', 'no']);
	});

	test('turned on with no file chosen yet: nothing is remembered', async () => {
		const browser = createBrowser({ url: DISK });
		const wiki = createWiki();
		const { saver } = startSaver(browser, wiki);
		await saver.ready;
		wiki.changeSetting('allow-indexedDB?', 'yes');
		await saver.idle();
		assert.equal(status(wiki).remembered, 'no');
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
		assert.deepEqual(world.downloads.map(download => download.content), [asBackup(wikiPage('changed elsewhere', 'r9'))]);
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
		assert.deepEqual(first.world.downloads.map(download => download.content), [asBackup(wikiPage('changed elsewhere', 'r9'))]);
		assert.equal((await save(second.saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(first.world.content('folder/wiki.html'), wikiPage('v2', 'r2'));
	});
});

describe('documented contracts for other plugins', () => {
	test('the remembered handle is stored under the documented IndexedDB database, store and SHA-256 address key', async () => {
		const { sha256Hex, loadModule } = await import('./harness.mjs');
		const url = 'https://localhost:8080/notes/wiki.html#SomeTiddler';
		const world = new World();
		world.dirs.add('folder');
		world.writeFile('folder/wiki.html', wikiPage('v0', 'r0'));
		const first = await savedOnce(wikiPage('v1', 'r1'), {
			url, world, revision: 'r0',
			settings: { 'save-style': 'single-file-folder' }
		});
		const remembered = loadModule('remembered.js', first.browser.window);
		assert.equal(remembered.HANDLE_DB_NAME, 'FileHandles-QqiTNHy4qkN9TtIYbd5i');
		assert.equal(remembered.HANDLE_DB_VERSION, 1);
		assert.equal(remembered.HANDLE_STORE_NAME, 'FileHandles');
		assert.equal(remembered.HANDLE_KEY_PREFIX, 'CURRENT_FILE_HANDLE');
		const expectedKey = 'CURRENT_FILE_HANDLE' + await sha256Hex('https://localhost:8080/notes/wiki.html');
		assert.equal(await remembered.handleStorageKey(), expectedKey);

		// Read the handle directly from IndexedDB using only the documented format, as an opening script does.
		const handle = await new Promise((resolve, reject) => {
			const req = first.browser.indexedDB.open('FileHandles-QqiTNHy4qkN9TtIYbd5i', 1);
			req.onerror = () => reject(req.error);
			req.onsuccess = () => {
				const db = req.result;
				const get = db.transaction('FileHandles', 'readonly').objectStore('FileHandles').get(expectedKey);
				get.onsuccess = () => { db.close(); resolve(get.result); };
				get.onerror = () => { db.close(); reject(get.error); };
			};
		});
		assert.equal(handle.kind, 'directory');
		// If an early script opened version 1 without creating the FileHandles store, remembering recovers at version 1.
		const brokenBrowser = createBrowser({ url, world, revision: 'r1' });
		await new Promise((resolve, reject) => {
			const req = brokenBrowser.indexedDB.open('FileHandles-QqiTNHy4qkN9TtIYbd5i', 1);
			req.onerror = () => reject(req.error);
			req.onsuccess = () => { req.result.close(); resolve(); };
		});
		const recovered = await savedOnce(wikiPage('v2', 'r2'), {
			url, world, indexedDB: brokenBrowser.indexedDB, revision: 'r1',
			settings: { 'save-style': 'single-file-folder' }
		});
		assert.equal(status(recovered.wiki).remembered, 'yes');
	});

	test('wikiStorage() reuses one storage instance per folder, and withWikiSaveLock() matches the saver\'s lock (including on Android content:// and ETag-less PUT servers)', async () => {
		const url = 'https://localhost:8080/notes/wiki.html';
		const world = new World();
		world.dirs.add('notes');
		world.served = 'notes';
		world.nextPicks = ['notes'];
		world.writeFile('notes/wiki.html', wikiPage('v0', 'r0'));
		const first = await savedOnce(wikiPage('v1', 'r1'), {
			url, world, revision: 'r0',
			settings: { 'save-style': 'single-file-folder' }
		});
		const saverLock = world.lockRequests.at(-1);
		assert.match(saverLock, /wiki\.html$/);

		// Reopen before any save in the second visit: wikiStorage() returns the same instance across calls,
		// and withWikiSaveLock() uses the exact same lock name.
		const second = reopen(first, { url, revision: 'r1', settings: { 'save-style': 'single-file-folder' } });
		await second.saver.ready;
		const folderMod = second.load('folder.js');
		const s1 = await folderMod.wikiStorage();
		const s2 = await folderMod.wikiStorage();
		assert.ok(s1);
		assert.equal(s1, s2, 'reuses the same WikiStorage instance');
		world.lockRequests.length = 0;
		const value = await folderMod.withWikiSaveLock(async () => 'locked-result');
		assert.equal(value, 'locked-result');
		assert.deepEqual(world.lockRequests, [saverLock]);

		// Android content:// (no filename in URL): even after another tab overwrites the file with a new
		// revision mark, withWikiSaveLock() keeps the wiki file name found at startup instead of falling back
		// to the wiki's title, and rejects when no wiki file is known yet.
		const androidUrl = 'content://com.android.externalstorage.documents/document/primary%3ANotes';
		const androidWorld = new World();
		androidWorld.dirs.add('folder');
		androidWorld.writeFile('folder/actual.html', wikiPage('v0', 'r0'));
		const androidFirst = await savedOnce(wikiPage('v1', 'r1'), {
			url: androidUrl, world: androidWorld, revision: 'r0',
			settings: { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes' }
		});
		const androidLock = androidWorld.lockRequests.at(-1);
		assert.match(androidLock, /actual\.html$/);
		const androidSecond = reopen(androidFirst, {
			url: androidUrl, revision: 'r1',
			settings: { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes' }
		});
		await androidSecond.saver.ready;
		// Another tab writes r99 to actual.html after startup: lock name must still be actual.html!
		androidWorld.writeFile('folder/actual.html', wikiPage('other tab', 'r99'));
		androidWorld.lockRequests.length = 0;
		await androidSecond.load('folder.js').withWikiSaveLock(async () => 'ok');
		assert.deepEqual(androidWorld.lockRequests, [androidLock]);

		const unknownAndroid = reopen({ browser: createBrowser({ url: androidUrl }), world: new World(), wiki: androidSecond.wiki }, {
			url: androidUrl, revision: 'r1', settings: { 'save-style': 'single-file-folder' }
		});
		await unknownAndroid.saver.ready;
		await assert.rejects(unknownAndroid.load('folder.js').withWikiSaveLock(async () => 'nope'), /wiki file/);

		// On a PUT server with ETags, the server serialises writes: no Web Lock is requested.
		// On a PUT server WITHOUT ETags, withWikiSaveLock() takes the Web Lock so same-browser tabs do not race.
		for (const etags of [true, false]) {
			const serverWorld = new World();
			serverWorld.dirs.add('notes');
			serverWorld.served = 'notes';
			serverWorld.putServer = { etags, listing: true };
			serverWorld.writeFile('notes/wiki.html', wikiPage('v1', 'r1'));
			const onServer = reopen({ browser: createBrowser({ url, world: serverWorld }), world: serverWorld, wiki: second.wiki }, { url, revision: 'r1' });
			await onServer.saver.ready;
			serverWorld.lockRequests.length = 0;
			assert.equal(await onServer.load('folder.js').withWikiSaveLock(async () => 42), 42);
			assert.equal(serverWorld.lockRequests.length, etags ? 0 : 1, 'etags=' + etags);
		}
	});
});
