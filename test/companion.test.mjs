// The companion plugin that moves files out of the wiki, loaded into a real TiddlyWiki: the
// current one, or the one named by COMPANION_CORE (see companion-oldest.test.mjs). In place of
// the saver plugin there is a folder.js that gives the folder the test chose, from the fake file
// system of harness.mjs. In place of the File Uploads plugin, the tests call the uploader as
// File Uploads does, and read what the plugin sends to it.
import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FILES, pluginFileText } from '../scripts/plugin-files.mjs';
import { World, FakeDirectoryHandle } from './harness.mjs';

const require = createRequire(import.meta.url);
const core = process.env.COMPANION_CORE || 'tiddlywiki';
const P = '$:/plugins/theophile.dev/nativesaver-files';
const SAVER_FOLDER = '$:/plugins/slaymaker1907/browser-nativesaver/folder.js';
const SAVER_STATUS = '$:/temp/plugins/slaymaker1907/browser-nativesaver/status';
// Whether files can be moved: "yes" or "no", for the settings.
const CAN_MOVE = '$:/temp/plugins/theophile.dev/nativesaver-files/can-move';
// File Uploads' own filter: the binary tiddlers of 100 kB and more that are not external yet.
const FILTER = '[all[tiddlers]is[binary]!is[draft]!has[_canonical_uri]] :filter[get[text]length[]compare:integer:gteq[100000]]';

let $tw;

before(async () => {
	const folder = mkdtempSync(join(tmpdir(), 'nativesaver-files-'));
	mkdirSync(join(folder, 'tiddlers'));
	writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: [] }));
	// From build/, as `npm test` compiled it.
	writeFileSync(join(folder, 'tiddlers', 'plugin.json'), pluginFileText(FILES));
	writeFileSync(join(folder, 'tiddlers', 'saver-folder.js'), [
		'/*\\', 'title: ' + SAVER_FOLDER, 'type: application/javascript', 'module-type: library', '\\*/',
		'exports.wikiFolder = function() { return Promise.resolve($tw.testWikiFolder || null); };', ''
	].join('\n'));
	$tw = require(core + '/boot/boot.js').TiddlyWiki();
	$tw.boot.argv = [folder];
	await new Promise(resolve => $tw.boot.boot(resolve));
});

// The wiki's folder, "notes", as the saver gives it when it can be written to.
const notesFolder = world => {
	world.dirs.add('notes');
	return new FakeDirectoryHandle(world, 'notes');
};

describe('the uploader for File Uploads, on ' + core, () => {
	const item = (title, type, content) => ({ title, filename: title, type, getBlob: () => new Blob([content], { type }) });
	// One upload task for `items`, run as File Uploads runs it.
	const upload = async (items, { world = new World(), folder = notesFolder(world), noLogger = false } = {}) => {
		$tw.testWikiFolder = folder;
		// File Uploads gives its logger, which writes to the console.
		const logged = [];
		const logger = { log: (...parts) => logged.push(parts.map(part => String(part && part.message || part)).join(' ')) };
		const task = $tw.modules.execute(P + '/uploader.js').create(noLogger ? undefined : { logger });
		const results = [];
		const initError = await new Promise(resolve => task.initialize(resolve));
		if (!initError) {
			for (const one of items) {
				// What the module gives comes from TiddlyWiki's sandbox: copied, to compare it with objects made here.
				results.push(await new Promise(resolve => task.uploadFile(one, (error, info) => resolve({ error: error ? String(error.message || error) : null, info: JSON.parse(JSON.stringify(info)) }))));
			}
			await new Promise(resolve => task.deinitialize(resolve));
		}
		return { world, results, logged, initError: initError || null };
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
		world.writeFile('notes/files/photo.png', 'ANOTHER PHOTO');
		const first = await uploaded('photo.png', 'image/png', { world });
		assert.equal(first.uri, 'files/photo-2.png');
		assert.equal(world.content('notes/files/photo-2.png'), 'DATA');
		assert.equal(world.content('notes/files/photo.png'), 'ANOTHER PHOTO');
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

	test('without the wiki\'s folder, the task stops before any file', async () => {
		const { results, initError } = await upload([item('photo.png', 'image/png', 'PNGDATA')], { folder: null });
		assert.ok(initError, 'an error for File Uploads');
		assert.deepEqual(results, []);
	});

	test('a write that fails gives an error and no address, so that the tiddler keeps its content', async () => {
		const world = new World();
		world.failNextWrite = true;
		const { results } = await upload([item('photo.png', 'image/png', 'PNGDATA')], { world });
		assert.ok(results[0].error);
		assert.deepEqual(results[0].info, { title: 'photo.png' });
		// The writable is aborted: while one is open, Chrome keeps a swap file beside the file.
		assert.equal(world.openWritables, 0);
	});

	test('a file that is not whole on the disk gives an error too', async () => {
		const world = new World();
		// A folder whose files keep only the start of what is written.
		const lossy = handle => new Proxy(handle, {
			get(target, key) {
				if (key === 'getDirectoryHandle' || key === 'getFileHandle') {
					return async (...args) => lossy(await target[key](...args));
				}
				if (key === 'createWritable') {
					return async () => {
						const writable = await target.createWritable();
						return { write: async data => writable.write((await data.text()).slice(0, 3)), close: () => writable.close() };
					};
				}
				const value = target[key];
				return typeof value === 'function' ? value.bind(target) : value;
			}
		});
		const { results } = await upload([item('photo.png', 'image/png', 'PNGDATA')], { world, folder: lossy(notesFolder(world)) });
		assert.match(results[0].error, /not written whole/);
		assert.deepEqual(results[0].info, { title: 'photo.png' });
	});

	test('says why in the console: the alert of File Uploads only names the tiddler', async () => {
		const world = new World();
		world.failNextWrite = true;
		const failed = await upload([item('photo.png', 'image/png', 'PNGDATA')], { world });
		assert.equal(failed.logged.length, 1);
		assert.ok(failed.logged[0].startsWith('Could not move "photo.png" out of the wiki: '), failed.logged[0]);
		assert.ok(failed.logged[0].endsWith(failed.results[0].error), 'with the reason: ' + failed.logged[0]);
		const noFolder = await upload([item('photo.png', 'image/png', 'PNGDATA')], { folder: null });
		assert.deepEqual(noFolder.logged, [String(noFolder.initError)]);
		assert.deepEqual((await upload([item('photo.png', 'image/png', 'PNGDATA')])).logged, [], 'nothing when all went well');
		// Called without a logger, it still gives its errors.
		const silent = new World();
		silent.failNextWrite = true;
		assert.ok((await upload([item('photo.png', 'image/png', 'PNGDATA')], { world: silent, noLogger: true })).results[0].error);
	});

	test('the folder has the name given in the settings, as one folder', async () => {
		const FOLDER = '$:/config/nativesaver-files/folder';
		try {
			$tw.wiki.addTiddler({ title: FOLDER, text: 'my attachments' });
			const named = await uploaded('photo.png', 'image/png');
			assert.equal(named.uri, 'my%20attachments/photo.png');
			assert.equal(named.world.content('notes/my attachments/photo.png'), 'DATA');
			$tw.wiki.addTiddler({ title: FOLDER, text: '../elsewhere/x' });
			assert.equal((await uploaded('photo.png', 'image/png')).uri, '_elsewhere_x/photo.png');
			$tw.wiki.addTiddler({ title: FOLDER, text: ' ' });
			assert.equal((await uploaded('photo.png', 'image/png')).uri, 'files/photo.png', 'empty: the default');
		} finally {
			$tw.wiki.deleteTiddler(FOLDER);
		}
	});
});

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
		// The page's root widget, which hears the messages: a real widget, as filters need one.
		$tw.rootWidget = $tw.wiki.makeWidget($tw.wiki.parseText('text/vnd.tiddlywiki', ''));
		$tw.rootWidget.dispatchEvent = event => { sent.push(event); return true; };
		$tw.uploadHandler = { isDirty: () => busy };
		$tw.wiki.addTiddler({ title: '$:/config/fileUploader', text: 'nativesaver' });
		$tw.wiki.addTiddler({ title: '$:/config/fileUploadFilter', text: FILTER });
		$tw.modules.execute(P + '/startup.js').startup();
	});

	// Each test starts with no image in the wiki, a folder that can be written to, and nothing sent.
	const start = async () => {
		for (const title of $tw.wiki.filterTiddlers('[all[tiddlers]type[image/png]]')) {
			$tw.wiki.deleteTiddler(title);
		}
		$tw.testWikiFolder = notesFolder(new World());
		busy = false;
		await settle();
		sent = [];
	};

	test('sends the tiddlers to File Uploads when the wiki\'s folder can be written to', async () => {
		await start();
		image('my photo.png');
		image('small.png', 'AAAA');
		await settle();
		assert.equal(sent.length, 1);
		assert.equal(sent[0].type, 'tm-upload-tiddlers');
		assert.deepEqual(titles(sent[0]), ['my photo.png'], 'the tiddlers that File Uploads\' filter gives');
	});

	test('waits while the folder cannot be written to, and sends once the saver says it can', async () => {
		await start();
		$tw.testWikiFolder = null;
		image('photo.png');
		await settle();
		assert.deepEqual(sent, []);
		$tw.testWikiFolder = notesFolder(new World());
		$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'ready' });
		await settle();
		assert.equal(sent.length, 1);
		assert.deepEqual(titles(sent[0]), ['photo.png']);
	});

	test('does not send a tiddler again at every change of the wiki, only when it changes or the saver\'s status does', async () => {
		await start();
		image('photo.png');
		await settle();
		assert.equal(sent.length, 1);
		// File Uploads failed: the tiddler is as it was.
		$tw.wiki.addTiddler({ title: 'Note', text: 'typing' });
		await settle();
		assert.equal(sent.length, 1, 'not for another tiddler\'s change');
		image('photo.png', 'B'.repeat(120000));
		await settle();
		assert.equal(sent.length, 2, 'the tiddler changed');
		$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'ready', file: 'notes/wiki.html' });
		await settle();
		assert.equal(sent.length, 3, 'the saver\'s status changed: another folder, or access allowed');
	});

	test('tells the settings whether files can be moved, at each change of the saver\'s status', async () => {
		await start();
		$tw.testWikiFolder = null;
		$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'choose' });
		await settle();
		assert.equal($tw.wiki.getTiddlerText(CAN_MOVE), 'no');
		$tw.testWikiFolder = notesFolder(new World());
		$tw.wiki.addTiddler({ title: SAVER_STATUS, state: 'ready' });
		await settle();
		assert.equal($tw.wiki.getTiddlerText(CAN_MOVE), 'yes');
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
			const before = $tw.wiki.getTiddler(title);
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
			assert.match(text(), /Nothing is moved yet\. The wiki has to save to its folder, and be opened from there(?! ?\.)/);
			assert.match(text(), /Needs the Native Saver plugin(?! ?\.)/, 'the saver is not in this wiki');
		} finally {
			before ? $tw.wiki.addTiddler(before) : $tw.wiki.deleteTiddler(CAN_MOVE);
		}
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
