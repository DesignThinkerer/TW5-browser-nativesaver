// The companion plugin that moves files out of the wiki, loaded into a real TiddlyWiki: the
// current one, or the one named by COMPANION_CORE (see companion-oldest.test.mjs). In place of
// the saver plugin there is a folder.js that gives the storage the test chose: the saver's own
// storage module (build/storage.js) on the fake file system or the fake server of harness.mjs.
// File Uploads is loaded, as the demo has it, for its settings; the tests call the uploader as it
// does, and read what the plugin sends to it.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FILES, pluginFileText } from '../scripts/plugin-files.mjs';
import { World, FakeDirectoryHandle, createBrowser, loadModule } from './harness.mjs';

const require = createRequire(import.meta.url);
const core = process.env.COMPANION_CORE || 'tiddlywiki';
const P = '$:/plugins/theophile.dev/nativesaver-files';
const UPLOADS = '$:/plugins/commons/file-uploads';
const SAVER_FOLDER = '$:/plugins/slaymaker1907/browser-nativesaver/folder.js';
const SAVER_STATUS = '$:/temp/plugins/slaymaker1907/browser-nativesaver/status';
// Whether files can be moved: "yes", "no", or "folder" when the server does not take files in the
// folder of the settings, for the settings.
const CAN_MOVE = '$:/temp/plugins/theophile.dev/nativesaver-files/can-move';
const FOLDER_CONFIG = '$:/config/nativesaver-files/folder';
// File Uploads' two settings, which the companion ships.
const UPLOADER_CONFIG = '$:/config/fileUploader';
const ENABLED_CONFIG = '$:/config/fileUploads/uploadsEnabled';
// The files that could not be moved, by tiddler, with the reason: for the settings.
const NOT_MOVED = '$:/temp/plugins/theophile.dev/nativesaver-files/not-moved';
// Copied out of TiddlyWiki's sandbox, to compare with objects made here.
const notMoved = () => JSON.parse(JSON.stringify($tw.wiki.getTiddlerData(NOT_MOVED, {})));
// What TiddlyWiki shows as alerts while `run` runs: on Node.js they go to console.error.
const alertsOf = async run => {
	const alerts = [];
	const real = console.error;
	console.error = (...parts) => { alerts.push(parts.join(' ').replace(/\x1b\[[0-9;]*m/g, '')); };
	try {
		await run();
	} finally {
		console.error = real;
	}
	return alerts;
};

let $tw;

before(async () => {
	const folder = mkdtempSync(join(tmpdir(), 'nativesaver-files-'));
	mkdirSync(join(folder, 'tiddlers'));
	writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: [] }));
	// From build/, as `npm test` compiled it.
	writeFileSync(join(folder, 'tiddlers', 'plugin.json'), pluginFileText(FILES));
	writeFileSync(join(folder, 'tiddlers', 'file-uploads.json'), readFileSync(new URL('../demo/tiddlers/file-uploads.json', import.meta.url)));
	writeFileSync(join(folder, 'tiddlers', 'saver-folder.js'), [
		'/*\\', 'title: ' + SAVER_FOLDER, 'type: application/javascript', 'module-type: library', '\\*/',
		'exports.wikiStorage = function() { return Promise.resolve($tw.testWikiStorage || null); };',
		'exports.isPeerChange = function(title) { return title === $tw.testPeerChange; };', ''
	].join('\n'));
	$tw = require(core + '/boot/boot.js').TiddlyWiki();
	$tw.boot.argv = [folder];
	await new Promise(resolve => $tw.boot.boot(resolve));
});

const ADDRESS = 'https://me.github.io/loader/w/notes/notes.html';
// The files beside the wiki, as the saver gives them when they can be written: through the handle
// of the wiki's folder, "notes", or by HTTP on a server that takes PUT, which holds that folder.
const STORAGES = [
	{
		name: 'the folder\'s handle',
		make(world) {
			world.dirs.add('notes');
			const { window } = createBrowser({ world });
			return loadModule('storage.js', window).handleStorage(new FakeDirectoryHandle(world, 'notes'));
		}
	},
	{
		name: 'a server that takes PUT',
		make(world) {
			world.dirs.add('notes');
			world.writeFile('notes/notes.html', '<html>the wiki</html>');
			world.served = 'notes';
			world.putServer = { etags: true, listing: true };
			const { window } = createBrowser({ url: ADDRESS, world });
			return loadModule('storage.js', window).fetchStorage(ADDRESS);
		}
	}
];
const notesStorage = world => STORAGES[0].make(world);

for (const kind of STORAGES) describe('the uploader for File Uploads, on ' + core + ', through ' + kind.name, () => {
	const item = (title, type, content) => ({ title, filename: title, type, getBlob: () => new Blob([content], { type }) });
	// One upload task for `items`, run as File Uploads runs it.
	const upload = async (items, { world = new World(), storage = kind.make(world), noLogger = false, keepNotMoved = false } = {}) => {
		$tw.testWikiStorage = storage;
		if (!keepNotMoved) {
			$tw.wiki.deleteTiddler(NOT_MOVED);
		}
		// File Uploads gives its logger, which writes to the console.
		const logged = [];
		const logger = { log: (...parts) => logged.push(parts.map(part => String(part && part.message || part)).join(' ')) };
		const task = $tw.modules.execute(P + '/uploader.js').create(noLogger ? undefined : { logger });
		const results = [];
		let endError = null;
		const initError = await new Promise(resolve => task.initialize(resolve));
		const alerts = await alertsOf(async () => {
			if (!initError) {
				for (const one of items) {
					// What the module gives comes from TiddlyWiki's sandbox: copied, to compare it with objects made here.
					results.push(await new Promise(resolve => task.uploadFile(one, (error, info) => resolve({ error: error ? String(error.message || error) : null, info: JSON.parse(JSON.stringify(info)) }))));
				}
				endError = await new Promise(resolve => task.deinitialize(error => resolve(error ? String(error.message || error) : null)));
			}
		});
		return { world, results, logged, alerts, endError, notMoved: notMoved(), initError: initError || null };
	};
	const uploaded = async (title, type, options) => {
		const { world, results } = await upload([item(title, type, 'DATA')], options);
		assert.equal(results[0].error, null);
		return { world, uri: results[0].info.canonical_uri };
	};

	test('is offered to File Uploads under the name "nativesaver"', () => {
		assert.ok(Object.keys($tw.modules.types.uploader || {}).includes(P + '/uploader.js'));
		assert.equal($tw.modules.execute(P + '/uploader.js').name, 'nativesaver');
	});

	test('writes the file into "files", beside the wiki, and gives its address from the wiki', async () => {
		const { world, results } = await upload([item('photo.png', 'image/png', 'PNGDATA')]);
		assert.equal(world.content('notes/files/photo.png'), 'PNGDATA');
		assert.deepEqual(results, [{ error: null, info: { title: 'photo.png', canonical_uri: 'files/photo.png', uploadComplete: true } }]);
		assert.deepEqual(world.pickerCalls, [], 'nothing asked');
		if (kind === STORAGES[1]) {
			// By PUT, never over another file: the storage's own rule.
			const puts = world.fetches.filter(asked => asked.method === 'PUT');
			assert.deepEqual(puts.map(asked => asked.url), ['https://me.github.io/loader/w/notes/files/photo.png']);
			assert.equal(puts[0].headers['if-none-match'], '*');
			assert.deepEqual(world.fetches.filter(asked => asked.method === 'GET'), [], 'the file written is not downloaded back');
		}
	});

	test('names the file after the tiddler: the extension of its type, and nothing that is a path', async () => {
		const names = async (title, type) => {
			const { world, uri } = await uploaded(title, type);
			return [world.filesUnder('notes/files/')[0].slice('notes/files/'.length), uri];
		};
		assert.deepEqual(await names('My photo', 'image/png'), ['My photo.png', 'files/My%20photo.png']);
		assert.deepEqual(await names('scan.JPG', 'image/jpeg'), ['scan.JPG', 'files/scan.JPG'], 'an extension of the type is kept as it is');
		assert.deepEqual(await names('photo.jpeg', 'image/jpeg'), ['photo.jpeg', 'files/photo.jpeg']);
		assert.deepEqual(await names('report.v2', 'application/pdf'), ['report.v2.pdf', 'files/report.v2.pdf']);
		assert.deepEqual(await names('trips/2026: a "b"?', 'image/png'), ['trips_2026_ a _b__.png', 'files/trips_2026_%20a%20_b__.png']);
		assert.deepEqual(await names(' ..', 'image/png'), ['file.png', 'files/file.png']);
	});

	test('never replaces a file: beside another file with the name, the new one gets "-2"', async () => {
		const world = new World();
		world.dirs.add('notes/files');
		world.writeFile('notes/files/photo.png', 'ANOTHER PHOTO');
		const first = await uploaded('photo.png', 'image/png', { world });
		assert.equal(first.uri, 'files/photo-2.png');
		assert.equal(world.content('notes/files/photo-2.png'), 'DATA');
		assert.equal(world.content('notes/files/photo.png'), 'ANOTHER PHOTO');
		if (kind === STORAGES[1]) {
			assert.deepEqual(world.fetches.filter(asked => asked.method === 'GET'), [], 'another size: not downloaded to compare');
		}
	});

	test('an older saver\'s storage, which gives no entry, still finds a free name and checks the file', async () => {
		const world = new World();
		world.dirs.add('notes/files');
		world.writeFile('notes/files/photo.png', 'ANOTHER PHOTO');
		const { read, write } = kind.make(world);
		const first = await uploaded('photo.png', 'image/png', { world, storage: { read, write } });
		assert.equal(first.uri, 'files/photo-2.png');
		assert.equal(world.content('notes/files/photo-2.png'), 'DATA');
	});

	test('a file with the same content is that file already: it is used, and not written again', async () => {
		const world = new World();
		const first = await uploaded('photo.png', 'image/png', { world });
		const written = world.files.get('notes/files/photo.png').mtime;
		const again = await uploaded('photo.png', 'image/png', { world });
		assert.equal(again.uri, first.uri);
		assert.deepEqual(world.filesUnder('notes/files/'), ['notes/files/photo.png']);
		assert.equal(world.files.get('notes/files/photo.png').mtime, written);
	});

	test('while the saver gives no storage, the task stops before any file', async () => {
		const { results, initError } = await upload([item('photo.png', 'image/png', 'PNGDATA')], { storage: null });
		assert.ok(initError, 'an error for File Uploads');
		assert.deepEqual(results, []);
	});

	test('a write that fails gives no address, so that the tiddler keeps its content, and no error: File Uploads goes on with the next file', async () => {
		const world = new World();
		world.failNextWrite = true;
		const { results, notMoved } = await upload([item('photo.png', 'image/png', 'PNGDATA'), item('other.png', 'image/png', 'OTHER')], { world });
		assert.equal(results[0].error, null, 'File Uploads stops its task at an error');
		assert.deepEqual(results[0].info, { title: 'photo.png' });
		assert.deepEqual(results[1], { error: null, info: { title: 'other.png', canonical_uri: 'files/other.png', uploadComplete: true } });
		assert.deepEqual(Object.keys(notMoved), ['photo.png'], 'the settings say which file, and why');
		assert.ok(notMoved['photo.png']);
		// The writable is aborted: while one is open, Chrome keeps a swap file beside the file.
		assert.equal(world.openWritables, 0);
	});

	test('a file that is not whole once written is not moved either', async () => {
		const world = new World();
		// A storage that keeps only the start of what is written.
		const storage = kind.make(world);
		const lossy = { ...storage, write: (path, blob) => storage.write(path, blob.slice(0, 3)) };
		const { results, notMoved } = await upload([item('photo.png', 'image/png', 'PNGDATA')], { world, storage: lossy });
		assert.match(notMoved['photo.png'], /not written whole/);
		assert.deepEqual(results[0].info, { title: 'photo.png' });
	});

	test('tells once, as the task ends, that files were not moved, and forgets a file once it is moved', async () => {
		const world = new World();
		world.failWritesTo.add('notes/files/photo.png').add('notes/files/other.png');
		const items = [item('photo.png', 'image/png', 'PNGDATA'), item('other.png', 'image/png', 'OTHER'), item('third.png', 'image/png', 'THIRD')];
		const failed = await upload(items, { world });
		assert.deepEqual(failed.alerts, ['2 files could not be moved out of the wiki: the settings of [[Native Saver Companion|' + P + ']] say why']);
		assert.equal(failed.endError, null);
		assert.deepEqual(Object.keys(failed.notMoved).sort(), ['other.png', 'photo.png']);
		world.failWritesTo.delete('notes/files/other.png');
		const again = await upload(items.slice(0, 2), { world, storage: $tw.testWikiStorage, keepNotMoved: true });
		assert.deepEqual(again.alerts, ['A file could not be moved out of the wiki: the settings of [[Native Saver Companion|' + P + ']] say why']);
		assert.deepEqual(Object.keys(again.notMoved), ['photo.png']);
		assert.deepEqual((await upload(items)).alerts, [], 'nothing when all went well');
	});

	test('where File Uploads\' own uploads are enabled, gives it the error as the task ends: it would start again at once', async () => {
		const world = new World();
		world.failNextWrite = true;
		$tw.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'yes' });
		try {
			const { results, alerts, endError } = await upload([item('photo.png', 'image/png', 'PNGDATA'), item('other.png', 'image/png', 'OTHER')], { world });
			assert.equal(results[1].info.canonical_uri, 'files/other.png', 'the other file is moved all the same');
			assert.match(endError, /^A file could not be moved out of the wiki/);
			assert.deepEqual(alerts, [], 'File Uploads shows the error it is given');
		} finally {
			$tw.wiki.deleteTiddler(ENABLED_CONFIG);
		}
	});

	test('says why in the console: the alert of File Uploads only names the tiddler', async () => {
		const world = new World();
		world.failNextWrite = true;
		const failed = await upload([item('photo.png', 'image/png', 'PNGDATA')], { world });
		assert.equal(failed.logged.length, 1);
		assert.ok(failed.logged[0].startsWith('Could not move "photo.png" out of the wiki: '), failed.logged[0]);
		assert.ok(failed.logged[0].endsWith(failed.notMoved['photo.png']), 'with the reason: ' + failed.logged[0]);
		const noStorage = await upload([item('photo.png', 'image/png', 'PNGDATA')], { storage: null });
		assert.deepEqual(noStorage.logged, [String(noStorage.initError)]);
		assert.deepEqual((await upload([item('photo.png', 'image/png', 'PNGDATA')])).logged, [], 'nothing when all went well');
		// Called without a logger, it still says which file was not moved.
		const silent = new World();
		silent.failNextWrite = true;
		assert.ok((await upload([item('photo.png', 'image/png', 'PNGDATA')], { world: silent, noLogger: true })).notMoved['photo.png']);
	});

	test('the folder has the name given in the settings, as one folder', async () => {
		const FOLDER = '$:/config/nativesaver-files/folder';
		try {
			$tw.wiki.addTiddler({ title: FOLDER, text: 'my attachments' });
			if (kind === STORAGES[1]) {
				// The loader writes under "files" and "backups" only, and says so: nothing is moved.
				const { world, results, notMoved } = await upload([item('photo.png', 'image/png', 'DATA')]);
				assert.match(notMoved['photo.png'], /^Could not write "my attachments\/photo.png": 405 Only the wiki, and files under "files\/"/);
				assert.deepEqual(results[0].info, { title: 'photo.png' });
				assert.deepEqual(world.filesUnder('notes/my attachments/'), []);
			} else {
				const named = await uploaded('photo.png', 'image/png');
				assert.equal(named.uri, 'my%20attachments/photo.png');
				assert.equal(named.world.content('notes/my attachments/photo.png'), 'DATA');
				$tw.wiki.addTiddler({ title: FOLDER, text: '../elsewhere/x' });
				assert.equal((await uploaded('photo.png', 'image/png')).uri, '_elsewhere_x/photo.png');
			}
			$tw.wiki.addTiddler({ title: FOLDER, text: ' ' });
			assert.equal((await uploaded('photo.png', 'image/png')).uri, 'files/photo.png', 'empty: the default');
		} finally {
			$tw.wiki.deleteTiddler(FOLDER);
		}
	});
});

// The page's root widget, which hears the messages, and the companion's startup: once for the file.
let started = false;
const startCompanion = () => {
	if (!started) {
		started = true;
		// A real widget, as filters need one.
		$tw.rootWidget = $tw.wiki.makeWidget($tw.wiki.parseText('text/vnd.tiddlywiki', ''));
		$tw.modules.execute(P + '/startup.js').startup();
	}
};
// Sends a message to the root widget's own listeners, as a button of the settings does.
const message = type => Object.getPrototypeOf($tw.rootWidget).dispatchEvent.call($tw.rootWidget, { type });

describe('starting the uploads, on ' + core, () => {
	// What the plugin sent to File Uploads, and whether File Uploads is in the middle of a task.
	let sent = [];
	let busy = false;
	const DELAY = 450; // the plugin waits a moment after a change
	const settle = () => new Promise(resolve => setTimeout(resolve, DELAY));
	const image = (title, text = 'A'.repeat(120000)) => $tw.wiki.addTiddler({ title, type: 'image/png', text });
	// Copied out of TiddlyWiki's sandbox, to compare with arrays made here.
	const titles = event => Array.from($tw.wiki.filterTiddlers(event.param));

	before(() => {
		// File Uploads' settings are the plugins' own: its filter, and the uploader the companion selects.
		startCompanion();
		$tw.rootWidget.dispatchEvent = event => { sent.push(event); return true; };
		$tw.uploadHandler = { isDirty: () => busy };
	});

	// Each test starts with no image in the wiki, a storage that can be written to, and nothing sent.
	const start = async () => {
		for (const title of $tw.wiki.filterTiddlers('[all[tiddlers]type[image/png]]')) {
			$tw.wiki.deleteTiddler(title);
		}
		$tw.testWikiStorage = notesStorage(new World());
		busy = false;
		await settle();
		sent = [];
	};

	test('sends the tiddlers to File Uploads when the files beside the wiki can be written', async () => {
		await start();
		image('my photo.png');
		image('small.png', 'AAAA');
		await settle();
		assert.equal(sent.length, 1);
		assert.equal(sent[0].type, 'tm-upload-tiddlers');
		assert.deepEqual(titles(sent[0]), ['my photo.png'], 'the tiddlers that File Uploads\' filter gives');
	});

	test('sends every title, whatever is in it: File Uploads takes a filter, where brackets, quotes, "+" and "-" have a meaning', async () => {
		await start();
		const names = ['a.png', 'my photo [1].png', 'image[2].png', '-1.png', '+1.png', '~x.png', 'it\'s "one".png', 'say "hi" [3].png', 'it\'s [4].png', '{b}.png', 'z.png'];
		names.forEach(name => image(name));
		// No filter can name this one: it does not hold back the others.
		image('it\'s "both" [5].png');
		await settle();
		assert.equal(sent.length, 1);
		assert.deepEqual(titles(sent[0]).sort(), names.sort());
	});

	test('leaves an image added in another tab to that tab, until it changes here', async () => {
		await start();
		$tw.testPeerChange = 'photo.png';
		try {
			image('photo.png');
			image('mine.png');
			await settle();
		} finally {
			$tw.testPeerChange = null;
		}
		$tw.wiki.addTiddler({ title: 'Other', text: 'x' });
		await settle();
		assert.deepEqual(sent.map(titles), [['mine.png']]);
		image('photo.png', 'B'.repeat(120000));
		await settle();
		assert.deepEqual(titles(sent[1]), ['photo.png']);
	});

	test('waits while they cannot be written, and sends once the saver says they can', async () => {
		await start();
		$tw.testWikiStorage = null;
		image('photo.png');
		await settle();
		assert.deepEqual(sent, []);
		$tw.testWikiStorage = notesStorage(new World());
		$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'ready' });
		await settle();
		assert.equal(sent.length, 1);
		assert.deepEqual(titles(sent[0]), ['photo.png']);
	});

	test('does not send a tiddler again at every change of the wiki or at each save, only when it or the folder changes, files can be moved again, or "Try again" is clicked', async () => {
		$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'ready', file: 'notes/wiki.html' });
		await start();
		image('photo.png');
		await settle();
		assert.equal(sent.length, 1);
		// The file was not moved: the tiddler is as it was.
		$tw.wiki.addTiddler({ title: 'Note', text: 'typing' });
		await settle();
		assert.equal(sent.length, 1, 'not for another tiddler\'s change');
		$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'ready', file: 'notes/wiki.html', 'last-saved': 'now' });
		await settle();
		assert.equal(sent.length, 1, 'not at a save, which changes the saver\'s status');
		image('photo.png', 'B'.repeat(120000));
		await settle();
		assert.equal(sent.length, 2, 'the tiddler changed');
		$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'ready', file: 'other/wiki.html' });
		await settle();
		assert.equal(sent.length, 3, 'the wiki is saved to another folder');
		try {
			$tw.wiki.addTiddler({ title: FOLDER_CONFIG, text: 'photos' });
			await settle();
			assert.equal(sent.length, 4, 'another folder for the files');
		} finally {
			$tw.wiki.deleteTiddler(FOLDER_CONFIG);
		}
		await settle();
		sent = [];
		// Access is lost, then allowed again: the settings are told, and the tiddler is sent again.
		$tw.testWikiStorage = null;
		$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'permission', file: 'other/wiki.html' });
		await settle();
		assert.deepEqual(sent, []);
		$tw.testWikiStorage = notesStorage(new World());
		$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'ready', file: 'other/wiki.html' });
		await settle();
		await settle();
		assert.equal(sent.length, 1, 'files can be moved again');
		message('nsf-try-again');
		await settle();
		assert.equal(sent.length, 2, '"Try again"');
	});

	test('tells the settings whether files can be moved, at each change of the saver\'s status', async () => {
		await start();
		$tw.testWikiStorage = null;
		$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'choose' });
		await settle();
		assert.equal($tw.wiki.getTiddlerText(CAN_MOVE), 'no');
		$tw.testWikiStorage = notesStorage(new World());
		$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'ready' });
		await settle();
		assert.equal($tw.wiki.getTiddlerText(CAN_MOVE), 'yes');
	});

	test('on a server that does not take files in the folder of the settings, as the loader, sends nothing and tells the settings', async () => {
		await start();
		const world = new World();
		$tw.testWikiStorage = STORAGES[1].make(world);
		try {
			$tw.wiki.addTiddler({ title: FOLDER_CONFIG, text: 'photos' });
			image('photo.png');
			await settle();
			assert.deepEqual(sent, [], 'File Uploads would fail at each file');
			assert.equal($tw.wiki.getTiddlerText(CAN_MOVE), 'folder');
			assert.deepEqual(world.fetches.filter(asked => asked.method === 'PUT'), []);
			// Back to "files", which the loader takes: the settings say so, and the tiddler is sent.
			$tw.wiki.deleteTiddler(FOLDER_CONFIG);
			await settle();
			assert.equal($tw.wiki.getTiddlerText(CAN_MOVE), 'yes');
			assert.equal(sent.length, 1);
			assert.deepEqual(titles(sent[0]), ['photo.png']);
		} finally {
			$tw.wiki.deleteTiddler(FOLDER_CONFIG);
		}
	});

	test('the storage of an older saver, which cannot say where the server takes files, can be written', async () => {
		await start();
		const { read, write, list } = notesStorage(new World());
		$tw.testWikiStorage = { read, write, list };
		$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'ready' });
		image('photo.png');
		await settle();
		assert.equal($tw.wiki.getTiddlerText(CAN_MOVE), 'yes');
		assert.equal(sent.length, 1);
	});

	test('forgets what it found beside the wiki when the wiki file or the files\' folder changes, not at each save', async () => {
		const found = ['unused', 'put-back-ask', 'put-back'].map(name => '$:/temp/plugins/theophile.dev/nativesaver-files/' + name);
		const find = () => found.forEach(title => $tw.wiki.addTiddler({ title, text: 'found' }));
		const kept = () => found.filter(title => $tw.wiki.tiddlerExists(title)).length;
		try {
			await start();
			$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'ready', file: 'notes/notes.html', 'last-saved': '1' });
			await settle();
			find();
			$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'ready', file: 'notes/notes.html', 'last-saved': '2' });
			await settle();
			assert.equal(kept(), 3, 'a save');
			$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'ready', file: 'other/other.html', 'last-saved': '3' });
			await settle();
			assert.equal(kept(), 0, 'another wiki file');
			find();
			$tw.wiki.addTiddler({ title: '$:/config/nativesaver-files/folder', text: 'images' });
			await settle();
			assert.equal(kept(), 0, 'another folder for the files');
		} finally {
			$tw.wiki.deleteTiddler('$:/config/nativesaver-files/folder');
			found.forEach(title => $tw.wiki.deleteTiddler(title));
		}
	});

	test('tells once that the files beside the wiki are not encrypted, while it has a password', async () => {
		await start();
		const TOLD = `The files beside the wiki are not encrypted: they open without its password. To put them back into the wiki, see the settings of [[Native Saver Companion|${P}]].`;
		const MARK = '$:/config/nativesaver-files/told-not-encrypted';
		const told = change => alertsOf(async () => { change(); await settle(); });
		const point = (title, _canonical_uri, fields = {}) => $tw.wiki.addTiddler({ title, type: 'image/png', text: '', _canonical_uri, ...fields });
		const DRAFT = "Draft of 'web.png'";
		try {
			assert.deepEqual(await told(() => point('photo.png', 'files/photo.png')), [], 'no password');
			assert.equal($tw.wiki.tiddlerExists(MARK), false);
			assert.deepEqual(await told(() => $tw.crypto.setPassword('secret')), [TOLD], 'a password, with a file already there');
			assert.deepEqual(await told(() => point('other.png', 'files/other.png')), [], 'told already');
			// The wiki keeps that it was told, for the next openings. One that had both before this version was not.
			assert.equal($tw.wiki.getTiddlerText(MARK), 'yes');
			assert.deepEqual(await told(() => $tw.wiki.deleteTiddler(MARK)), [TOLD], 'a wiki that had both already');
			// Without the password, that stays: an open tab that has none yet would undo it in the others.
			await told(() => { $tw.crypto.setPassword(null); $tw.wiki.deleteTiddler('photo.png'); $tw.wiki.deleteTiddler('other.png'); });
			assert.equal($tw.wiki.getTiddlerText(MARK), 'yes');
			// Another wiki, with a password and no file but one on the web, whose address is being typed:
			// nothing to tell.
			$tw.wiki.deleteTiddler(MARK);
			assert.deepEqual(await told(() => { point('web.png', 'https://example.com/web.png'); point(DRAFT, 'htt', { 'draft.of': 'web.png', 'draft.title': 'web.png' }); $tw.crypto.setPassword('secret'); }), []);
			assert.deepEqual(await told(() => point('photo.png', 'files/photo.png')), [TOLD], 'its first file');
		} finally {
			$tw.crypto.setPassword(null);
			$tw.wiki.deleteTiddler(DRAFT);
			$tw.wiki.deleteTiddler(MARK);
			await settle();
		}
	});

	test('sends nothing while File Uploads is busy, and then sends', async () => {
		await start();
		busy = true;
		image('photo.png');
		await settle();
		assert.deepEqual(sent, []);
		busy = false;
		$tw.wiki.addTiddler({ title: 'Note', text: 'the task ended, and something changed' });
		await settle();
		assert.equal(sent.length, 1);
	});

	test('sends nothing for another uploader, when switched off in the settings, or without File Uploads', async () => {
		const quiet = async (title, text, what) => {
			await start();
			// The wiki's own tiddler, if any: the plugins' shadows stay.
			const before = $tw.wiki.tiddlerExists(title) ? $tw.wiki.getTiddler(title) : null;
			$tw.wiki.addTiddler({ title, text });
			try {
				image('photo.png');
				await settle();
				assert.deepEqual(sent, [], what);
			} finally {
				before ? $tw.wiki.addTiddler(before) : $tw.wiki.deleteTiddler(title);
			}
		};
		await quiet('$:/config/fileUploader', 'dummy', 'another uploader is selected');
		await quiet('$:/config/nativesaver-files/enabled', 'no', 'switched off');
		const handler = $tw.uploadHandler;
		try {
			await start();
			$tw.uploadHandler = undefined;
			image('photo.png');
			await settle();
			assert.deepEqual(sent, [], 'File Uploads is not installed');
		} finally {
			$tw.uploadHandler = handler;
		}
	});
});

describe('the files moved out, on ' + core, () => {
	const T = '$:/temp/plugins/theophile.dev/nativesaver-files/';
	const files = () => $tw.modules.execute(P + '/files.js');
	// The tiddlers the tests add.
	const TITLES = ['Used', 'Spaced', 'Elsewhere', 'Dotted', 'Upper', 'Percent', 'Old', 'New'];
	after(() => {
		for (const title of [...TITLES, '$:/config/nativesaver-files/enabled', T + 'unused', T + 'put-back', T + 'put-back-ask', CAN_MOVE]) {
			$tw.wiki.deleteTiddler(title);
		}
		$tw.testWikiStorage = null;
	});
	// A folder with four files, and the tiddlers that point to two of them: one by a name with a
	// space, encoded as the uploader writes it. One more points elsewhere. The system's own files
	// are there too.
	const moved = () => {
		for (const title of TITLES) {
			$tw.wiki.deleteTiddler(title);
		}
		const world = new World();
		const storage = notesStorage(world);
		for (const [path, content] of [['files/used.png', 'PNG\u00e9'], ['files/a b.png', 'spaced'], ['files/unused.png', 'old'], ['files/sub/old.txt', 'older'], ['files/.DS_Store', 'macOS'], ['files/sub/Thumbs.db', 'Windows']]) {
			world.writeFile('notes/' + path, content);
		}
		world.dirs.add('notes/files').add('notes/files/sub');
		$tw.testWikiStorage = storage;
		$tw.wiki.addTiddler({ title: 'Used', type: 'image/png', text: '', _canonical_uri: 'files/used.png' });
		$tw.wiki.addTiddler({ title: 'Spaced', type: 'text/plain', text: '', _canonical_uri: 'files/a%20b.png' });
		$tw.wiki.addTiddler({ title: 'Elsewhere', type: 'image/png', text: '', _canonical_uri: 'https://example.com/files/x.png' });
		$tw.wiki.deleteTiddler('$:/config/nativesaver-files/enabled');
		return world;
	};

	test('lists the files of the folder, in its folders too, that no tiddler points to, without the system\'s own', async () => {
		moved();
		await files().listUnused();
		assert.deepEqual($tw.wiki.getTiddler(T + 'unused').fields.list, ['files/sub/old.txt', 'files/unused.png']);
		assert.deepEqual($tw.utils.parseStringArray($tw.wiki.getTiddler(T + 'unused').fields.labels), ['files/sub/old.txt (5 bytes)', 'files/unused.png (3 bytes)']);
		assert.equal($tw.wiki.getTiddler(T + 'unused').fields.size, '8 bytes', 'in all');
		assert.equal($tw.wiki.getTiddlerText(T + 'unused'), '');
	});

	test('gives the sizes of the unused files as file managers do, and their total', async () => {
		const world = moved();
		world.writeFile('notes/files/sub/old.txt', 'x'.repeat(1500));
		world.writeFile('notes/files/big.bin', 'x'.repeat(2500000));
		await files().listUnused();
		assert.deepEqual($tw.utils.parseStringArray($tw.wiki.getTiddler(T + 'unused').fields.labels), ['files/big.bin (2.5 MB)', 'files/sub/old.txt (2 kB)', 'files/unused.png (3 bytes)']);
		assert.equal($tw.wiki.getTiddler(T + 'unused').fields.size, '2.5 MB');
	});

	test('asks before putting the files back: how many, and their size', async () => {
		// In ASCII: the fake files give their length as their size.
		moved().writeFile('notes/files/used.png', 'PNGDATA');
		await files().askPutBack();
		assert.equal($tw.wiki.getTiddlerText(T + 'put-back-ask'), 'Put 2 files (13 bytes) back into the wiki? The wiki file grows by at least their size, and moving files out is disabled.');
		assert.equal($tw.wiki.getTiddlerText('$:/config/nativesaver-files/enabled'), 'yes', 'nothing done yet');
		assert.equal($tw.wiki.getTiddler('Used').fields._canonical_uri, 'files/used.png');
		$tw.wiki.deleteTiddler('Spaced');
		await files().askPutBack();
		assert.equal($tw.wiki.getTiddlerText(T + 'put-back-ask'), 'Put 1 file (7 bytes) back into the wiki? The wiki file grows by at least its size, and moving files out is disabled.');
		await files().putBack();
		assert.equal($tw.wiki.tiddlerExists(T + 'put-back-ask'), false, 'answered');
		assert.equal($tw.wiki.getTiddler('Used').fields._canonical_uri, undefined);
	});

	test('asks without the size where the server does not list its files, and does not ask when nothing can be put back', async () => {
		moved();
		const world = new World();
		$tw.testWikiStorage = STORAGES[1].make(world);
		world.putServer.listing = false;
		await files().askPutBack();
		assert.equal($tw.wiki.getTiddlerText(T + 'put-back-ask'), 'Put 2 files back into the wiki? The wiki file grows by at least their size, and moving files out is disabled.');
		$tw.wiki.deleteTiddler('Used');
		$tw.wiki.deleteTiddler('Spaced');
		await files().askPutBack();
		assert.equal($tw.wiki.tiddlerExists(T + 'put-back-ask'), false);
		assert.equal($tw.wiki.getTiddlerText(T + 'put-back'), 'No tiddler points to a file beside the wiki');
		$tw.testWikiStorage = null;
		await files().askPutBack();
		assert.equal($tw.wiki.tiddlerExists(T + 'put-back-ask'), false);
		assert.equal($tw.wiki.getTiddlerText(T + 'put-back'), 'The files beside the wiki cannot be read now.');
		assert.equal($tw.wiki.getTiddlerText('$:/config/nativesaver-files/enabled'), 'yes');
	});

	test('takes an address as the browser does: with "./" and "..", a "%" that is no escape, in any letter case', async () => {
		const world = moved();
		world.writeFile('notes/files/100%.png', 'percent');
		$tw.wiki.addTiddler({ title: 'Dotted', type: 'image/png', text: '', _canonical_uri: './files/sub/../unused.png' });
		$tw.wiki.addTiddler({ title: 'Upper', type: 'text/plain', text: '', _canonical_uri: 'Files/Sub/Old.txt' });
		$tw.wiki.addTiddler({ title: 'Percent', type: 'image/png', text: '', _canonical_uri: 'files/100%.png' });
		await files().listUnused();
		assert.deepEqual($tw.wiki.getTiddler(T + 'unused').fields.list, [], 'Windows and macOS find a file in any letter case');
		await files().putBack();
		assert.equal($tw.wiki.getTiddlerText('Dotted'), Buffer.from('old').toString('base64'));
		assert.equal($tw.wiki.getTiddlerText('Percent'), Buffer.from('percent').toString('base64'));
	});

	test('puts the files back into the tiddlers that point to them, after disabling moving files out; the files stay', async () => {
		const world = moved();
		await files().putBack();
		assert.equal($tw.wiki.getTiddlerText('$:/config/nativesaver-files/enabled'), 'no', 'or File Uploads would move them out again');
		// Five bytes, one over 127: the base64 has its padding.
		assert.equal($tw.wiki.getTiddlerText('Used'), Buffer.from('PNG\u00e9').toString('base64'));
		assert.equal($tw.wiki.getTiddler('Used').fields._canonical_uri, undefined);
		assert.equal($tw.wiki.getTiddlerText('Spaced'), 'spaced', 'a text type, as text');
		assert.equal($tw.wiki.getTiddler('Elsewhere').fields._canonical_uri, 'https://example.com/files/x.png');
		assert.equal($tw.wiki.getTiddlerText(T + 'put-back'), 'Put 2 files back into their tiddlers. They stay beside the wiki. Moving files out is now disabled.');
		assert.equal(world.content('notes/files/used.png'), 'PNG\u00e9');
	});

	test('puts back a file of a type TiddlyWiki does not know as text when it is text, else as base64, e.g. a QuickTime video', async () => {
		moved();
		const bytes = { 'clip.mov': [0x52, 0xff, 0xfb, 0x90], 'black.bmp': [0x42, 0x4d, 0, 0, 1], 'config.yaml': [...Buffer.from('a: \u00e9')], 'old.org': [0x6f, 0xe9] };
		$tw.testWikiStorage = { read: async path => new Blob([Uint8Array.from(bytes[path.replace('files/', '')])]) };
		const types = { 'clip.mov': 'video/quicktime', 'black.bmp': 'image/x-bmp', 'config.yaml': 'application/x-yaml', 'old.org': 'text/org' };
		for (const [name, type] of Object.entries(types)) {
			$tw.wiki.addTiddler({ title: name, type, text: '', _canonical_uri: 'files/' + name });
		}
		await files().putBack();
		for (const name of ['clip.mov', 'black.bmp']) {
			assert.equal($tw.wiki.getTiddlerText(name), Buffer.from(bytes[name]).toString('base64'));
		}
		assert.equal($tw.wiki.getTiddlerText('config.yaml'), 'a: \u00e9');
		assert.equal($tw.wiki.getTiddlerText('old.org'), 'o\ufffd', 'its type says that it is text');
		Object.keys(types).forEach(name => $tw.wiki.deleteTiddler(name));
	});

	test('says when a file cannot be read, and keeps its tiddler as it is', async () => {
		const world = moved();
		world.files.delete('notes/files/used.png');
		await files().putBack();
		assert.equal($tw.wiki.getTiddler('Used').fields._canonical_uri, 'files/used.png');
		assert.equal($tw.wiki.getTiddlerText(T + 'put-back'), 'Put 1 file back into its tiddler. It stays beside the wiki. Could not read: files/used.png. Moving files out is now disabled.');
	});

	test('in a wiki with a password, says that the files left beside it are not encrypted', async () => {
		$tw.crypto.setPassword('secret');
		try {
			moved();
			await files().putBack();
			assert.equal($tw.wiki.getTiddlerText(T + 'put-back'), 'Put 2 files back into their tiddlers. They stay beside the wiki, not encrypted. Moving files out is now disabled.');
			const world = moved();
			world.files.delete('notes/files/used.png');
			await files().putBack();
			assert.match($tw.wiki.getTiddlerText(T + 'put-back'), /^Put 1 file back into its tiddler\. It stays beside the wiki, not encrypted\. /);
		} finally {
			$tw.crypto.setPassword(null);
		}
	});

	test('puts back the files of another folder beside the wiki too, e.g. the one set before', async () => {
		const world = moved();
		world.writeFile('notes/images/old.png', 'OLD');
		world.dirs.add('notes/images');
		$tw.wiki.addTiddler({ title: 'Old', type: 'image/png', text: '', _canonical_uri: 'images/old.png' });
		await files().putBack();
		assert.equal($tw.wiki.getTiddlerText('Old'), Buffer.from('OLD').toString('base64'));
		assert.equal($tw.wiki.getTiddlerText(T + 'put-back'), 'Put 3 files back into their tiddlers. They stay beside the wiki. Moving files out is now disabled.');
	});

	test('leaves as it is a tiddler deleted, or pointed elsewhere, while its file is read', async () => {
		moved();
		const storage = $tw.testWikiStorage;
		$tw.testWikiStorage = {
			list: path => storage.list(path),
			read: async path => {
				const file = await storage.read(path);
				$tw.wiki.deleteTiddler('Spaced');
				$tw.wiki.addTiddler(new $tw.Tiddler($tw.wiki.getTiddler('Used'), { _canonical_uri: 'https://example.com/new.png', tags: 'edited' }));
				return file;
			}
		};
		await files().putBack();
		assert.equal($tw.wiki.tiddlerExists('Spaced'), false);
		assert.equal($tw.wiki.getTiddler('Used').fields._canonical_uri, 'https://example.com/new.png');
		assert.equal($tw.wiki.getTiddlerText('Used'), '');
		assert.equal($tw.wiki.getTiddlerText(T + 'put-back'), 'No tiddler points to a file beside the wiki. Moving files out is now disabled.');
	});

	test('waits for File Uploads to finish a file it is moving out, and puts that one back too', async () => {
		const world = moved();
		const handler = $tw.uploadHandler;
		let busy = true;
		$tw.uploadHandler = { isDirty: () => busy };
		try {
			const putting = files().putBack();
			await new Promise(resolve => setTimeout(resolve, 50));
			// File Uploads ends its task: the tiddler points to its file.
			world.writeFile('notes/files/new.png', 'NEW');
			$tw.wiki.addTiddler({ title: 'New', type: 'image/png', text: '', _canonical_uri: 'files/new.png' });
			busy = false;
			await putting;
			assert.equal($tw.wiki.getTiddlerText('New'), Buffer.from('NEW').toString('base64'));
		} finally {
			$tw.uploadHandler = handler;
		}
	});

	test('when the files cannot be read, says so, and leaves moving files out as it was', async () => {
		moved();
		$tw.testWikiStorage = null;
		await files().putBack();
		assert.equal($tw.wiki.getTiddlerText('$:/config/nativesaver-files/enabled'), 'yes');
		assert.equal($tw.wiki.getTiddlerText(T + 'put-back'), 'The files beside the wiki cannot be read now.');
	});

	test('says when no tiddler points to a file beside the wiki', async () => {
		moved();
		await files().putBack();
		await files().putBack();
		assert.equal($tw.wiki.getTiddlerText(T + 'put-back'), 'No tiddler points to a file beside the wiki. Moving files out is now disabled.');
	});

	test('runs once at a time when "Put back" is clicked twice while files are being read', async () => {
		moved();
		const storage = $tw.testWikiStorage;
		let reads = 0;
		let release;
		const gate = new Promise(resolve => { release = resolve; });
		const origRead = storage.read.bind(storage);
		storage.read = async path => {
			reads++;
			await gate;
			return origRead(path);
		};
		const first = files().putBack();
		const second = files().putBack();
		await new Promise(resolve => setTimeout(resolve, 10));
		release();
		await Promise.all([first, second]);
		assert.equal(reads, 2, 'only one putBack pass over the two moved files');
	});

	test('on a server that does not list its files, says so', async () => {
		const world = new World();
		$tw.testWikiStorage = STORAGES[1].make(world);
		world.putServer.listing = false;
		await files().listUnused();
		assert.equal($tw.wiki.getTiddlerText(T + 'unused'), 'The server does not list its files.');
	});

	test('on a WebDAV server, which lists a folder by PROPFIND, lists the unused files', async () => {
		const world = moved();
		world.writeFile('notes/notes.html', '<html>the wiki</html>');
		world.served = 'notes';
		world.putServer = { webDav: true, etags: true };
		$tw.testWikiStorage = loadModule('storage.js', createBrowser({ url: ADDRESS, world }).window).fetchStorage(ADDRESS);
		await files().listUnused();
		assert.deepEqual($tw.wiki.getTiddler(T + 'unused').fields.list, ['files/sub/old.txt', 'files/unused.png']);
		assert.equal($tw.wiki.getTiddler(T + 'unused').fields.size, '8 bytes');
		assert.equal($tw.wiki.getTiddlerText(T + 'unused'), '');
	});

	test('the settings offer both while files can be moved, say what was found, and the startup hears their messages', () => {
		const text = () => $tw.wiki.renderTiddler('text/html', P + '/settings').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
		$tw.wiki.addTiddler({ title: CAN_MOVE, text: 'no' });
		assert.doesNotMatch(text(), /List unused files|Put the files back/);
		$tw.wiki.addTiddler({ title: CAN_MOVE, text: 'yes' });
		assert.match(text(), /List unused files/);
		assert.match(text(), /Put the files back into the wiki/);
		assert.match(text(), /Putting them back disables moving files out, or File Uploads would move them out again\. No file is deleted\./);
		$tw.wiki.addTiddler({ title: T + 'unused', list: '[[files/a b.png]] files/x.png', labels: '[[files/a b.png (6 bytes)]] [[files/x.png (2 kB)]]', size: '2 kB', text: '' });
		assert.match(text(), /No tiddler points to these files, 2 kB in all: files\/a b\.png \(6 bytes\) files\/x\.png \(2 kB\) Wikitext, a backup, or another wiki in this folder, can still use them\. Delete them in your file manager if you no longer need them\./);
		$tw.wiki.addTiddler({ title: T + 'put-back-ask', text: 'Put 2 files (11 bytes) back into the wiki? The wiki file grows by at least their size, and moving files out is disabled.' });
		assert.match(text(), /Put 2 files \(11 bytes\) back into the wiki\? The wiki file grows by at least their size, and moving files out is disabled\. Put back Keep them out/);
		$tw.wiki.deleteTiddler(T + 'put-back-ask');
		assert.doesNotMatch(text(), /Keep them out/);
		$tw.wiki.addTiddler({ title: T + 'unused', list: '', text: '' });
		assert.match(text(), /A tiddler points to every file in the folder(?! ?\.)/);
		const listeners = new Map();
		const rootWidget = $tw.rootWidget;
		$tw.rootWidget = { addEventListener: (type, fn) => listeners.set(type, fn) };
		$tw.wiki.addEventListener = () => {};
		try {
			$tw.modules.execute(P + '/startup.js').startup();
		} finally {
			$tw.rootWidget = rootWidget;
			delete $tw.wiki.addEventListener;
		}
		assert.deepEqual([...listeners.keys()].sort(), ['nsf-ask-put-back', 'nsf-list-unused', 'nsf-put-back', 'nsf-try-again']);
	});

	test('the startup button listeners catch unexpected storage rejections instead of leaking unhandled rejections', async () => {
		const listeners = new Map();
		const rootWidget = $tw.rootWidget;
		$tw.rootWidget = { addEventListener: (type, fn) => listeners.set(type, fn) };
		$tw.wiki.addEventListener = () => {};
		try {
			$tw.modules.execute(P + '/startup.js').startup();
		} finally {
			$tw.rootWidget = rootWidget;
			delete $tw.wiki.addEventListener;
		}
		const filesMod = $tw.modules.execute(P + '/files.js');
		const orig = { listUnused: filesMod.listUnused, askPutBack: filesMod.askPutBack, putBack: filesMod.putBack };
		for (const key of Object.keys(orig)) {
			filesMod[key] = async () => { throw new Error('exploded ' + key); };
		}
		const logged = [];
		const origError = console.error;
		console.error = err => logged.push(err && err.message);
		let unhandled = null;
		const onUnhandled = err => { unhandled = err; };
		process.on('unhandledRejection', onUnhandled);
		try {
			for (const [type, fn] of [...listeners.entries()].sort()) {
				assert.equal(fn(), false, type);
			}
			await new Promise(resolve => setTimeout(resolve, 20));
		} finally {
			process.off('unhandledRejection', onUnhandled);
			console.error = origError;
			Object.assign(filesMod, orig);
		}
		assert.equal(unhandled, null);
		assert.deepEqual(logged.sort(), ['exploded askPutBack', 'exploded listUnused', 'exploded putBack']);
	});
});

describe('the companion plugin in TiddlyWiki, on ' + core, () => {
	const render = title => $tw.wiki.renderTiddler('text/html', title);

	test('loads with its uploader and its startup module', () => {
		const plugin = $tw.wiki.getTiddler(P);
		assert.equal($tw.utils.stringifyList(plugin.fields.list), 'readme settings');
		assert.ok(Object.keys($tw.modules.types.startup).includes(P + '/startup.js'));
		const startup = $tw.modules.execute(P + '/startup.js');
		assert.deepEqual(Array.from(startup.platforms), ['browser'], 'nothing to do on a server');
		assert.equal(startup.synchronous, true);
	});

	test('ships its settings switched on, with "files" as the folder', () => {
		assert.equal($tw.wiki.getTiddlerText('$:/config/nativesaver-files/enabled'), 'yes');
		assert.equal($tw.wiki.getTiddlerText('$:/config/nativesaver-files/folder'), 'files');
		assert.ok($tw.wiki.isShadowTiddler('$:/config/nativesaver-files/folder'));
	});

	test('sets up File Uploads: its uploader is this one, and its own uploads are off, by shadows that win over its', () => {
		// File Uploads ships the second, as "yes". Shadows go in the order of plugin-priority, then
		// title, and a plugin with a priority comes first: File Uploads has 0, the companion none.
		assert.equal($tw.wiki.getTiddler(UPLOADS).fields['plugin-priority'], '0');
		assert.equal($tw.wiki.getTiddler(P).fields['plugin-priority'], undefined);
		assert.equal($tw.wiki.getSubTiddler(UPLOADS, ENABLED_CONFIG).fields.text, 'yes', 'File Uploads\' own');
		for (const title of [UPLOADER_CONFIG, ENABLED_CONFIG]) {
			assert.equal($tw.wiki.tiddlerExists(title), false, title + ' is not a tiddler of the wiki');
			assert.equal($tw.wiki.getShadowSource(title), P);
		}
		assert.equal($tw.wiki.getTiddlerText(UPLOADER_CONFIG), 'nativesaver');
		assert.equal($tw.wiki.getTiddlerText(ENABLED_CONFIG), 'no');
		// The user's own choice, with "Toggle file uploads", is a tiddler of the wiki: it wins over both.
		$tw.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'yes' });
		try {
			assert.equal($tw.wiki.getTiddlerText(ENABLED_CONFIG), 'yes');
		} finally {
			$tw.wiki.deleteTiddler(ENABLED_CONFIG);
		}
	});

	test('its readme and its settings render, without a link to a missing tiddler', () => {
		for (const title of [P + '/readme', P + '/settings']) {
			const html = render(title);
			assert.ok(html.length > 100, title);
			assert.doesNotMatch(html, /Undefined widget|tc-tiddlylink-missing/, title);
		}
		assert.match(render(P + '/settings'), /type="checkbox"/);
		assert.match(render(P + '/settings'), /Move files out of the wiki/);
	});

	test('its settings say whether files are moved, and show the saver\'s folder, or that the saver is needed', () => {
		const text = () => render(P + '/settings').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
		const before = $tw.wiki.getTiddler(CAN_MOVE);
		try {
			$tw.wiki.addTiddler({ title: CAN_MOVE, text: 'yes' });
			assert.match(text(), /Files go into files beside the wiki file(?! ?\.)/);
			$tw.wiki.addTiddler({ title: CAN_MOVE, text: 'no' });
			assert.match(text(), /Nothing is moved yet: the wiki has to be saved to its folder, or by a server, and opened from there(?! ?\.)/);
			assert.doesNotMatch(text(), /List unused files/);
			$tw.wiki.addTiddler({ title: FOLDER_CONFIG, text: 'photos' });
			$tw.wiki.addTiddler({ title: CAN_MOVE, text: 'folder' });
			assert.match(text(), /Nothing is moved: the server does not take files in photos \. The loader takes them in files only\./);
			assert.doesNotMatch(text(), /Files go into|Nothing is moved yet/);
			assert.match(text(), /List unused files/, 'the files beside the wiki can still be read');
			$tw.wiki.deleteTiddler(FOLDER_CONFIG);
			assert.match(text(), /Needs the Native Saver plugin(?! ?\.)/, 'the saver is not in this wiki');
			assert.doesNotMatch(text(), /could not be moved|Try again/);
			$tw.wiki.addTiddler({ title: NOT_MOVED, type: 'application/json', text: JSON.stringify({ 'bad.png': 'The name is not allowed.', 'My Photo': 'No space left.' }) });
			assert.match(text(), /These files could not be moved out of the wiki: My Photo: No space left\. bad\.png: The name is not allowed\. Try again/);
		} finally {
			before ? $tw.wiki.addTiddler(before) : $tw.wiki.deleteTiddler(CAN_MOVE);
			$tw.wiki.deleteTiddler(NOT_MOVED);
		}
	});

	test('its settings say that the files are not encrypted, while the wiki has a password', () => {
		const text = () => render(P + '/settings').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
		const note = /The wiki has a password, but the files moved out are not encrypted: they open without it(?! ?\.)/;
		assert.doesNotMatch(text(), note);
		$tw.crypto.setPassword('secret');
		try {
			assert.match(text(), note);
		} finally {
			$tw.crypto.setPassword(null);
		}
		assert.doesNotMatch(text(), note);
	});

	test('adds the library that has File Uploads to "Get more plugins", as the tiddler its site gives', () => {
		const URL = 'https://saqimtiaz.github.io/SQPL/library/index.html';
		// What "Get more plugins" lists.
		const libraries = () => Array.from($tw.wiki.filterTiddlers('[all[tiddlers+shadows]tag[$:/tags/PluginLibrary]]'));
		assert.ok(libraries().includes('SQPL'), libraries().join(' '));
		assert.ok($tw.wiki.isShadowTiddler('SQPL'));
		const library = $tw.wiki.getTiddler('SQPL');
		assert.equal(library.fields.url, URL);
		assert.equal(library.fields.caption, 'SQ Plugin Library');
		assert.match(render('SQPL'), /File Uploads/);
		assert.doesNotMatch(render('SQPL'), /tc-tiddlylink-missing/);
		// A wiki that got the tiddler from the site keeps its own, and lists the library once.
		$tw.wiki.addTiddler({ title: 'SQPL', tags: '$:/tags/PluginLibrary', caption: 'SQ Plugin Library', url: URL, text: 'From the site' });
		try {
			assert.equal(libraries().filter(title => $tw.wiki.getTiddler(title).fields.url === URL).length, 1);
			assert.equal($tw.wiki.getTiddlerText('SQPL'), 'From the site');
		} finally {
			$tw.wiki.deleteTiddler('SQPL');
		}
	});
});

describe('with File Uploads\' own handler, on ' + core, () => {
	const SAVED = { title: SAVER_STATUS, state: 'ready', file: 'notes/wiki.html' };
	const settle = (ms = 900) => new Promise(resolve => setTimeout(resolve, ms));
	const TITLES = ['a.png', 'bad.png', 'c.png', 'd.png'];
	const out = () => TITLES.filter(title => $tw.wiki.getTiddler(title).fields._canonical_uri);
	let world;
	let handler;
	let refused;

	before(() => {
		startCompanion();
		// The root widget's own dispatch, which a test above replaced, and no image of the tests above.
		delete $tw.rootWidget.dispatchEvent;
		for (const title of $tw.wiki.filterTiddlers('[all[tiddlers]type[image/png]]')) {
			$tw.wiki.deleteTiddler(title);
		}
		handler = $tw.uploadHandler;
		// As in the browser: a notifier, and File Uploads' handler, which hears "tm-upload-tiddlers".
		$tw.notifier = { display() {} };
		$tw.addUnloadTask = () => {};
		$tw.uploadHandler = new $tw.UploadHandler({ wiki: $tw.wiki });
		// TiddlyWiki's sandbox on Node.js has no atob(): the item's content is made here.
		const handlerClass = Object.getPrototypeOf($tw.uploadHandler);
		const taskFor = handlerClass.getUploadTask;
		handlerClass.getUploadTask = function(tiddlers) {
			const task = taskFor.call(this, tiddlers);
			if (task) {
				task.getTiddlerUploadItem = tiddler => ({ title: tiddler.fields.title, filename: tiddler.fields.title, type: tiddler.fields.type, getBlob: () => new Blob(['DATA of ' + tiddler.fields.title], { type: tiddler.fields.type }) });
			}
			return task;
		};
	});
	after(() => {
		$tw.uploadHandler = handler;
		for (const title of [...TITLES, 'bad too.png', NOT_MOVED, SAVER_STATUS, CAN_MOVE]) {
			$tw.wiki.deleteTiddler(title);
		}
		$tw.testWikiStorage = null;
	});

	test('a file that cannot be written does not hold back the others, is not tried at each save, and shows one alert', async () => {
		world = new World();
		const storage = notesStorage(world);
		// The folder refuses one name.
		refused = [];
		$tw.testWikiStorage = Object.assign(Object.create(storage), {
			write(path, content) {
				if (/bad/.test(path) && world.refuseBad) {
					refused.push(path);
					return Promise.reject(new Error('The name is not allowed.'));
				}
				return storage.write(path, content);
			}
		});
		world.refuseBad = true;
		const log = console.log;
		console.log = () => {};
		try {
			const alerts = await alertsOf(async () => {
				for (const title of TITLES) {
					$tw.wiki.addTiddler({ title, type: 'image/png', text: 'A'.repeat(120000) });
				}
				$tw.wiki.addTiddler(SAVED);
				await settle();
				assert.deepEqual(out(), ['a.png', 'c.png', 'd.png']);
				assert.deepEqual(world.filesUnder('notes/files/').sort(), ['notes/files/a.png', 'notes/files/c.png', 'notes/files/d.png']);
				assert.deepEqual(notMoved(), { 'bad.png': 'The name is not allowed.' });
				// Three saves: each changes the saver's status.
				for (let save = 1; save <= 3; save++) {
					$tw.wiki.addTiddler({ ...SAVED, 'last-saved': String(save) });
					await settle();
				}
				assert.equal(refused.length, 1, 'tried once');
			});
			assert.deepEqual(alerts, ['A file could not be moved out of the wiki: the settings of [[Native Saver Companion|' + P + ']] say why']);

			// "Try again" in the settings: tried, with a new alert while it still fails.
			assert.equal((await alertsOf(async () => {
				message('nsf-try-again');
				await settle();
			})).length, 1);
			assert.equal(refused.length, 2);

			// The folder takes the name now: the file is moved, and the settings no longer list it.
			world.refuseBad = false;
			assert.deepEqual(await alertsOf(async () => {
				message('nsf-try-again');
				await settle();
			}), []);
			assert.deepEqual(out(), TITLES);
			assert.equal($tw.wiki.getTiddler(NOT_MOVED), undefined);
		} finally {
			console.log = log;
		}
	});

	test('a file that was not moved is forgotten when its tiddler is deleted', async () => {
		world.refuseBad = true;
		const log = console.log;
		console.log = () => {};
		try {
			await alertsOf(async () => {
				$tw.wiki.addTiddler({ title: 'bad too.png', type: 'image/png', text: 'B'.repeat(120000) });
				await settle();
				assert.deepEqual(Object.keys(notMoved()), ['bad too.png']);
				$tw.wiki.deleteTiddler('bad too.png');
				await settle();
				assert.equal($tw.wiki.getTiddler(NOT_MOVED), undefined);
			});
		} finally {
			console.log = log;
		}
	});
});
