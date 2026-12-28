// The saver as TiddlyWiki calls it: saving, its status and dialog, autosaves, the buttons.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { World, DIALOG, createBrowser, createWiki, moduleLoader, startSaver, save, wikiPage, status, savedOnce, reopen } from './harness.mjs';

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

describe('browser support', () => {
	test('the saver is offered when the browser has the save file picker', () => {
		const browser = createBrowser();
		delete browser.window.showOpenFilePicker;
		assert.notEqual(startSaver(browser, createWiki()).saver, null);
	});

	test('without the save file picker, stands down on disk and on websites that do not take PUT', async () => {
		const fromDisk = createBrowser({ url: 'file:///home/me/wiki.html' });
		delete fromDisk.window.showSaveFilePicker;
		const diskWiki = createWiki({ 'show-welcome-modal?': 'yes' });
		assert.equal(startSaver(fromDisk, diskWiki).saver, null);
		assert.equal(status(diskWiki).state, 'unsupported');

		const world = new World();
		const fromWeb = createBrowser({ url: 'https://example.com/wiki.html', world });
		delete fromWeb.window.showSaveFilePicker;
		const webWiki = createWiki({ 'show-welcome-modal?': 'yes' });
		const { saver } = startSaver(fromWeb, webWiki);
		assert.notEqual(saver, null, 'created over http(s) to ask whether the server takes PUT');
		assert.equal(status(webWiki).state, 'unsupported');
		await saver.ready;
		assert.equal(status(webWiki).state, 'unsupported');
		assert.deepEqual(world.modals, [], 'no welcome dialog when unsupported');
		const attempt = await save(saver, 'v1');
		assert.equal(attempt.handled, false, 'passes saves on to TiddlyWiki\'s other savers');
		assert.equal(attempt.reported, false);
	});

	test('a backup opened from its file, in backups/<wiki>/, is a copy to look at too', () => {
		for (const url of [
			'file:///home/me/my%20notes/backups/my%20wiki/my%20wiki.2026-11-29T08-18-18-664Z.html',
			'http://localhost:8000/backups/wiki/wiki.2026-11-29T08-18-18-664Z.html#Some%20tiddler'
		]) {
			const wiki = createWiki({ 'show-welcome-modal?': 'yes' });
			assert.equal(startSaver(createBrowser({ url }), wiki).saver, null, url);
			assert.equal(status(wiki).state, 'copy', url);
			// For the note on the files moved out, which a backup opened from disk does not show.
			assert.equal(status(wiki)['opened-from'], url.startsWith('file:') ? 'disk' : 'web', url);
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
		assert.equal(status(wiki)['opened-from'], 'disk', 'not over http(s): files/ is not beside it');
		assert.deepEqual(world.modals, []);
	});

	test('over http(s), a backup opened in a tab is not saved over by TiddlyWiki\'s other savers: the save button downloads the copy', () => {
		const BACKUP = 'http://localhost:8000/notes/backups/wiki/wiki.2026-11-29T08-18-18-664Z.html';
		const copySaver = url => moduleLoader(createBrowser({ url }).window)('backup-copy.js');
		// Only where another saver could save to the backup's own address: over http(s). Not from
		// disk, nor for a copy read from the folder, which TiddlyWiki downloads, nor in the wiki itself.
		for (const [url, takes] of [
			[BACKUP, true],
			['https://dav.example.com/backups/my%20wiki/my%20wiki.2026-11-29T08-18-18-664Z.html#Some%20tiddler', true],
			['file:///home/me/notes/backups/wiki/wiki.2026-11-29T08-18-18-664Z.html', false],
			['blob:https://example.com/0b2d3c1e-7a51-4c62-9a3e-5d1f0c9b8a77', false],
			['http://localhost:8000/notes/wiki.html', false]
		]) {
			assert.equal(copySaver(url).canSave({ wiki: createWiki(), savers: [] }), takes, url);
		}
		// TiddlyWiki's savers, as its handler holds them: its saver for http(s), which saves to the
		// page's address where the server takes PUT, as every address of a WebDAV server does.
		const downloaded = [];
		const download = { info: { name: 'download', priority: 100, capabilities: ['save', 'download'] }, save: (text, method, callback, options) => { downloaded.push([text, options]); callback(null); return true; } };
		const put = { info: { name: 'put', priority: 2000, capabilities: ['save', 'autosave'] }, save: () => assert.fail('the saver for http(s) is not asked') };
		const handler = { wiki: createWiki(), savers: [] };
		const module = copySaver(BACKUP);
		assert.equal(module.canSave(handler), true);
		const saver = module.create(handler.wiki);
		handler.savers.push(download, put, saver);
		assert.ok(saver.info.priority > put.info.priority, 'asked before the others');
		assert.deepEqual(saver.info.capabilities, ['save', 'autosave']);
		// After an edit: the save is taken, and nothing is saved. The wiki stays unsaved.
		let reported = [];
		assert.equal(saver.save('edited', 'autosave', err => reported.push(err)), true);
		assert.deepEqual([reported, downloaded], [[], []]);
		// The save button: TiddlyWiki's own download, as the status says.
		const options = { variables: { filename: '' } };
		assert.equal(saver.save('edited', 'save', err => reported.push(err), options), true);
		assert.deepEqual(downloaded, [['edited', options]]);
		assert.deepEqual(reported, [null]);
		// Without TiddlyWiki's download saver, the save says so, and still goes to no other saver.
		handler.savers.splice(0, 1);
		reported = [];
		assert.equal(saver.save('edited', 'save', err => reported.push(err), options), true);
		assert.deepEqual(reported, ['This browser cannot download the copy.']);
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

	test('back from the other mode to the folder in use, the status is the one it had, e.g. a conflict', async () => {
		const { saver, wiki, world } = await savedOnce('v1', { settings: { 'save-style': 'single-file-folder' } });
		const fields = () => [status(wiki).state, status(wiki).file, status(wiki).error, status(wiki)['can-reload']];
		world.writeFile('folder/wiki.html', 'saved elsewhere');
		await save(saver, 'v2');
		const conflict = fields();
		assert.equal(conflict[0], 'conflict');
		wiki.changeSetting('save-style', 'single-file');
		assert.equal(status(wiki).state, 'choose');
		wiki.changeSetting('save-style', 'single-file-folder');
		assert.deepEqual(fields(), conflict);
		// Where Chrome asks again for access.
		world.permission = 'prompt';
		await save(saver, 'v3', 'autosave');
		const allow = fields();
		assert.equal(allow[0], 'allow');
		wiki.changeSetting('save-style', 'single-file');
		wiki.changeSetting('save-style', 'single-file-version-backup');
		assert.deepEqual(fields(), allow);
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

describe('the text of a save', () => {
	test('is written as TiddlyWiki rendered it, also when it has no revision mark', async () => {
		const world = new World();
		const { saver } = startSaver(createBrowser({ world }), createWiki());
		await save(saver, wikiPage('v1'));
		assert.equal(world.content('wiki.html'), wikiPage('v1'));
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

	test('the saver listens for its seven messages once TiddlyWiki has started', async () => {
		const browser = createBrowser();
		const { saver } = startSaver(browser, createWiki());
		await saver.ready;
		assert.deepEqual(Object.keys(browser.window.$tw.rootWidget.listeners).sort(),
			['ns-allow-access', 'ns-choose-file', 'ns-choose-folder', 'ns-combine', 'ns-forget-file', 'ns-install-app', 'ns-overwrite']);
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

	for (const remembered of [false, true]) {
		test(`"ns-choose-folder", cancelled, leaves "Save to" and the file as they were${remembered ? ', with the file remembered' : ''}`, async () => {
			const { browser, saver, wiki, world } = await savedOnce('v1', { settings: remembered ? { 'allow-indexedDB?': 'yes' } : {} });
			const style = wiki.settings['save-style'];
			world.nextPicks = ['cancel'];
			assert.equal(send(browser, 'ns-choose-folder'), false);
			await until(() => world.pickerCalls.length === 2, 'the folder picker to open');
			await new Promise(resolve => setTimeout(resolve, 30));
			assert.equal(world.pickerCalls[1].kind, 'directory');
			assert.equal(wiki.settings['save-style'], style, '"Save to" as it was');
			assert.deepEqual([status(wiki).state, status(wiki).file, status(wiki).error], ['ready', 'wiki.html', '']);
			const autosave = await save(saver, 'v2', 'autosave');
			assert.deepEqual([autosave.error, world.content('wiki.html')], [null, 'v2']);
			assert.deepEqual(world.modals, []);
			assert.equal(world.pickerCalls.length, 2, 'the autosave does not ask');
		});
	}

	for (const [from, to, file] of [['single-file', 'single-file-folder', 'wiki.html'], ['single-file-folder', 'single-file', 'folder/wiki.html']]) {
		for (const [what, method] of [['a cancelled picker', 'save'], ['an autosave', 'autosave']]) {
			test(`"Save to" changed from ${from}, then back after ${what}: the wiki still saves to its file`, async () => {
				const { saver, wiki, world } = await savedOnce('v1', { settings: { 'save-style': from } });
				wiki.changeSetting('save-style', to);
				world.nextPicks = ['cancel'];
				assert.equal((await save(saver, 'v2', method)).reported, false);
				assert.deepEqual([status(wiki).state, status(wiki).file], ['choose', '']);
				const asked = world.pickerCalls.length;
				wiki.changeSetting('save-style', from);
				assert.deepEqual([status(wiki).state, status(wiki).file, status(wiki).error], ['ready', file, '']);
				assert.equal((await save(saver, 'v3', 'autosave')).error, null);
				assert.equal(world.content(file), 'v3');
				assert.equal(world.pickerCalls.length, asked, 'nothing to choose again');
			});
		}
	}

	test('"ns-choose-folder" turns "Save to" to the folder once it is chosen, then saves there', async () => {
		const { browser, saver, wiki, world } = await savedOnce('v1');
		const before = world.events.filter(event => event === 'tm-save-wiki').length;
		assert.equal(send(browser, 'ns-choose-folder'), false);
		await until(() => world.events.filter(event => event === 'tm-save-wiki').length > before, 'the save to start');
		assert.deepEqual(world.pickerCalls.map(call => call.kind), ['file', 'directory']);
		assert.equal(wiki.settings['save-style'], 'single-file-folder');
		assert.equal((await save(saver, 'v2')).error, null);
		assert.deepEqual([status(wiki).state, status(wiki).file, world.content('folder/wiki.html')], ['ready', 'folder/wiki.html', 'v2']);
		assert.equal(world.content('wiki.html'), 'v1', 'the file chosen first stays as it was');
	});

	test('"ns-choose-folder" keeps the backups of a wiki that saves to its folder', async () => {
		const { browser, wiki, world } = await savedOnce('v1', { settings: { 'save-style': 'single-file-version-backup' } });
		const picked = world.pickerCalls.length;
		assert.equal(send(browser, 'ns-choose-folder'), false);
		await until(() => world.pickerCalls.length > picked, 'the folder picker to open');
		await new Promise(resolve => setTimeout(resolve, 30));
		assert.equal(wiki.settings['save-style'], 'single-file-version-backup');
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
