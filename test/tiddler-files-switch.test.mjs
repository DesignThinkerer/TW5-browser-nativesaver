// What the settings of tiddler files are told (#286 Step 3): the state as the folder is reached,
// asked about, refused or left, the alert that asks, "Save to" set to the folder the first time,
// and a wiki file that came to a folder without its tiddler files. On current TiddlyWiki and
// 5.2.2, over a folder handle and a PUT server.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { SETTINGS, wikiPage, World } from './harness.mjs';
import { BACKENDS, bootCore, CORES, ENABLED_CONFIG, LOAD_FILES_STATE, reopenFor, rigFor, storeOf, until } from './tiddler-files-rig.mjs';

const STATE = '$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state';
const DRAFT = { title: "Draft of 'Beta'", text: 'being edited', 'draft.of': 'Beta', 'draft.title': 'Beta' };
const ASKS = /^The wiki's folder has (\d+) tiddler files? that would change the wiki\. See the settings of Native Saver Tiddlers\.$/;

for (const core of CORES) describe('the state of tiddler files, on ' + core.label, () => {
	let $tw, bootFolder;

	before(async () => {
		const booted = await bootCore(core.pkg);
		$tw = booted.$tw;
		bootFolder = booted.folder;
	});

	after(() => {
		if (bootFolder) {
			rmSync(bootFolder, { recursive: true, force: true });
		}
	});

	const open = (...args) => rigFor($tw)(...args);

	const reopen = (...args) => reopenFor($tw)(...args);

	const state = tab => tab.wiki.getTiddlerText(STATE);
	const says = (tab, wanted) => until(() => state(tab) === wanted, 'the state "' + wanted + '", not "' + state(tab) + '"');
	const asking = tab => tab.alerts().map(alert => alert.fields.message).filter(message => ASKS.test(message));
	const tiddlerFile = (tab, world, name) => tab.formatMod.deserializeTiddlerFile(name, world.content('folder/tiddlers/' + name));
	const savedManifest = (tab, world) => tab.formatMod.extractManifest(world.content('folder/wiki.html'));

	const seedOtherFiles = (w, noteFile = 'Note.tid') => {
		w.dirs.add('folder/tiddlers');
		w.writeFile('folder/tiddlers/' + noteFile, 'title: Note\n\ndisk note');
		w.writeFile('folder/tiddlers/FromNode.tid', 'title: FromNode\n\nfrom node');
	};

	for (const backend of BACKENDS) describe('over ' + backend.name, () => {
		test('says "yes" once every tiddler has its file', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = open({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Alpha', text: 'first' }] });
			try {
				await tab.flushAndWait();
				await says(tab, 'yes');
				assert.ok(world.files.has('folder/tiddlers/Alpha.tid'));
				assert.deepEqual(asking(tab), []);
			} finally {
				tab.close();
			}
		});

		test('tells once that the files written before the wiki had a password are not encrypted, with the setting selected or cleared', async () => {
			const MARK = '$:/config/nativesaver-tiddlers/told-not-encrypted';
			const TOLD = 'The wiki has a password: it is saved as one file. The files already in "tiddlers" and "drafts" are not encrypted: they open without it.';
			const told = tab => tab.alerts().map(alert => alert.fields.message);
			const { world, url, onDisk } = backend.makeWorld();
			let html;
			const first = open({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Alpha', text: 'first' }] });
			try {
				await first.flushAndWait();
				await says(first, 'yes');
				await until(() => savedManifest(first, world)?.snapshot, 'the wiki file saved with its files');
				assert.equal(first.wiki.tiddlerExists(MARK), false, 'no password yet');
				html = world.content('folder/wiki.html');
				first.tw.crypto.setPassword('secret');
				await first.flushAndWait();
				assert.deepEqual(told(first), [TOLD]);
				assert.equal(first.wiki.getTiddlerText(MARK), 'yes', 'for the next openings');
				first.tw.crypto.clearPassword();
				await first.flushAndWait();
				first.tw.crypto.setPassword('another');
				await first.flushAndWait();
				assert.deepEqual(told(first), [TOLD], 'told already');
				first.tw.crypto.clearPassword();
			} finally {
				first.close();
			}
			// Opened with the setting cleared, the manifest of the page says that there are files.
			world.writeFile('folder/wiki.html', html);
			const cleared = reopen(world, url, { enabled: false });
			try {
				await cleared.flushAndWait();
				assert.deepEqual(told(cleared), []);
				cleared.tw.crypto.setPassword('secret');
				await cleared.flushAndWait();
				assert.deepEqual(told(cleared), [TOLD]);
			} finally {
				cleared.close();
			}
		});

		test('...and tells nothing in a wiki without tiddler files', async () => {
			for (const options of [{ enabled: false }, { encrypted: true }, { otherAdaptors: { '$:/plugins/tiddlywiki/tiddlyweb/tiddlywebadaptor.js': { adaptorClass: class {} } } }]) {
				const { world, url, onDisk } = backend.makeWorld();
				const tab = open({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Alpha', text: 'first' }], ...options });
				try {
					await tab.flushAndWait();
					tab.tw.crypto.setPassword('secret');
					await tab.flushAndWait();
					assert.deepEqual(tab.alerts(), []);
					assert.equal(tab.wiki.tiddlerExists('$:/config/nativesaver-tiddlers/told-not-encrypted'), false);
				} finally {
					tab.close();
				}
			}
		});

		test('says "ask" in a folder with other tiddler files, with one alert, then "yes" once they are loaded', async () => {
			const { world, url, onDisk } = backend.makeWorld(seedOtherFiles);
			const tab = open({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Note', text: 'wiki note' }] });
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				assert.equal(tab.wiki.getTiddler(LOAD_FILES_STATE).fields.count, '2');
				assert.equal(asking(tab).length, 1, 'one alert');
				assert.equal(ASKS.exec(asking(tab)[0])[1], '2');
				// The folder is looked at again, e.g. when the saver's settings change: the question
				// stands, and is not asked a second time.
				tab.wiki.addTiddler({ title: STATE, text: 'wait' });
				tab.wiki.addTiddler(new $tw.Tiddler(tab.wiki.getTiddler(SETTINGS), { 'debug?': 'yes' }));
				await says(tab, 'ask');
				await tab.flushAndWait();
				assert.equal(asking(tab).length, 1, 'still one alert');

				tab.tw.rootWidget.dispatchEvent({ type: 'nst-load-files' });
				await says(tab, 'yes');
				await tab.flushAndWait();
				assert.deepEqual(asking(tab), [], 'the alert that asked is gone');
				assert.equal(tab.wiki.getTiddlerText('Note'), 'disk note');
			} finally {
				tab.close();
			}
		});

		test('says "keep" once the wiki\'s tiddlers are kept, and the alert is gone', async () => {
			const { world, url, onDisk } = backend.makeWorld(seedOtherFiles);
			const tab = open({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Note', text: 'wiki note' }] });
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				tab.tw.rootWidget.dispatchEvent({ type: 'nst-keep-wiki' });
				await says(tab, 'keep');
				await tab.flushAndWait();
				assert.deepEqual(asking(tab), []);
				assert.equal(tab.wiki.getTiddlerText('Note'), 'wiki note');
				assert.equal(world.content('folder/tiddlers/Note.tid'), 'title: Note\n\ndisk note');
			} finally {
				tab.close();
			}
		});

		test('a wiki file opened in a folder without its tiddler files keeps its tiddlers, and writes them there', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const first = open({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Alpha', text: 'first' }, { title: 'Beta', text: 'second' }, DRAFT] });
			try {
				await first.flushAndWait();
				await until(() => savedManifest(first, world) && savedManifest(first, world).snapshot, 'the wiki file saved with its files');
				assert.ok(world.files.has('folder/tiddlers/Alpha.tid'));
			} finally {
				first.close();
			}

			// The wiki file alone is copied to another folder: here, the files beside it are gone.
			for (const path of [...world.filesUnder('folder/tiddlers/'), ...world.filesUnder('folder/drafts/')]) {
				world.files.delete(path);
			}
			world.dirs.delete('folder/tiddlers');
			world.dirs.delete('folder/drafts');
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'yes');
				assert.equal(tab.wiki.getTiddlerText('Alpha'), 'first', 'no tiddler is deleted');
				assert.equal(tab.wiki.getTiddlerText('Beta'), 'second');
				assert.equal(tab.wiki.getTiddlerText(DRAFT.title), 'being edited');
				assert.equal(tiddlerFile(tab, world, 'Alpha.tid').fields.text, 'first', 'and each has its file again');
				assert.equal(tiddlerFile(tab, world, 'Beta.tid').fields.text, 'second');
				assert.equal(world.filesUnder('folder/drafts/').length, 1);
				assert.deepEqual(tab.alerts(), []);
				// The wiki file is saved with them, as the first time.
				await until(() => tab.getRenderCount() > 0 && savedManifest(tab, world).snapshot, 'the wiki file saved again');
				assert.deepEqual(Object.values(savedManifest(tab, world).tiddlers).map(entry => entry[0]).sort(), ['Alpha', 'Beta']);
			} finally {
				tab.close();
			}
		});

		test('a wiki file opened in a folder with other tiddler files, and none of its own, asks before it loads them', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const first = open({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Note', text: 'wiki note' }, { title: 'Beta', text: 'second' }] });
			try {
				await first.flushAndWait();
				await until(() => savedManifest(first, world) && savedManifest(first, world).snapshot, 'the wiki file saved with its files');
			} finally {
				first.close();
			}
			for (const path of world.filesUnder('folder/tiddlers/')) {
				world.files.delete(path);
			}
			// Files from elsewhere, under other names: one holds a tiddler the wiki has too.
			seedOtherFiles(world, 'a note from elsewhere.tid');
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				assert.equal(tab.wiki.getTiddlerText('Note'), 'wiki note', 'nothing changes before the answer');
				assert.equal(tab.wiki.getTiddlerText('Beta'), 'second', 'and no tiddler is deleted');
				assert.equal(world.files.has('folder/tiddlers/Beta.tid'), false);

				tab.tw.rootWidget.dispatchEvent({ type: 'nst-load-files' });
				await says(tab, 'yes');
				await tab.flushAndWait();
				assert.equal(tab.wiki.getTiddlerText('Note'), 'disk note');
				assert.equal(tab.wiki.getTiddlerText('Beta'), 'second');
				assert.equal(tiddlerFile(tab, world, 'Beta.tid').fields.text, 'second');
				assert.equal(tab.wiki.allTitles().filter(title => title.startsWith('Note (conflict ')).length, 1);
			} finally {
				tab.close();
			}
		});

		test('a wiki file opened beside the tiddlers of TiddlyWiki on Node.js, and none of its own, says "node" with a filename, and writes nothing there', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const first = open({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Note', text: 'wiki note' }, { title: 'photo.png', type: 'image/png', text: 'iVBORw0KGgo=' }] });
			try {
				await first.flushAndWait();
				await until(() => savedManifest(first, world) && savedManifest(first, world).snapshot, 'the wiki file saved with its files');
			} finally {
				first.close();
			}
			for (const path of world.filesUnder('folder/tiddlers/')) {
				world.files.delete(path);
			}
			// The folder of a wiki that TiddlyWiki on Node.js serves: an image has its fields in a .meta file.
			world.writeFile('folder/tiddlers/a note from elsewhere.tid', 'title: Note\n\ndisk note');
			world.writeFile('folder/tiddlers/photo.png', 'PNG');
			world.writeFile('folder/tiddlers/photo.png.meta', 'title: photo.png\ntype: image/png\n');
			const there = world.filesUnder('folder/tiddlers/').sort();
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'node');
				assert.equal(tab.wiki.getTiddler(STATE).fields.file, 'photo.png.meta');
				assert.equal(tab.adaptor.isActive(), false);
				assert.deepEqual(tab.alerts(), [], 'no question, and no alert');
				assert.equal(tab.wiki.getTiddlerText('Note'), 'wiki note', 'the wiki keeps its tiddlers');

				tab.wiki.addTiddler({ title: 'Note', text: 'wiki note 2' });
				await tab.flushAndWait();
				await until(() => storeOf(world.content('folder/wiki.html')).some(fields => fields.text === 'wiki note 2'), 'the edit saved in the wiki file');
				assert.deepEqual(world.filesUnder('folder/tiddlers/').sort(), there);
				assert.equal(savedManifest(tab, world), null, 'one file, as a wiki that never had tiddler files');
			} finally {
				tab.close();
			}
		});

		test('disabled in the settings, then enabled again in the same page, says "yes" again', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = open({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Alpha', text: 'first' }] });
			try {
				await tab.flushAndWait();
				await says(tab, 'yes');
				tab.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'no' });
				await tab.flushAndWait();
				assert.equal(tab.adaptor.isActive(), false);
				tab.wiki.addTiddler({ title: 'Alpha', text: 'edited as one file' });
				await tab.flushAndWait();
				assert.equal(tiddlerFile(tab, world, 'Alpha.tid').fields.text, 'first');

				tab.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'yes' });
				await until(() => tab.adaptor.isActive() && tab.adaptor.isReady(), 'tiddler files to start again');
				await tab.flushAndWait();
				assert.equal(state(tab), 'yes');
				assert.equal(tiddlerFile(tab, world, 'Alpha.tid').fields.text, 'edited as one file');
			} finally {
				tab.close();
			}
		});

		test('the edits made while the folder was out of reach go to their files once it is back', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = open({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Alpha', text: 'first' }, { title: 'Beta', text: 'second' }] });
			const set = fields => tab.wiki.addTiddler(new $tw.Tiddler(tab.wiki.getTiddler(SETTINGS), fields));
			try {
				await tab.flushAndWait();
				await says(tab, 'yes');
				set({ 'enable-saver?': 'no' });
				await says(tab, 'wait');
				tab.wiki.addTiddler({ title: 'Alpha', text: 'edited meanwhile' });
				tab.wiki.addTiddler({ title: 'Gamma', text: 'new' });
				tab.wiki.deleteTiddler('Beta');
				await tab.flushAndWait();
				assert.equal(tiddlerFile(tab, world, 'Alpha.tid').fields.text, 'first');

				set({ 'enable-saver?': 'yes' });
				await until(() => ['yes', 'ask'].includes(state(tab)), 'the folder to be reached');
				await tab.flushAndWait();
				assert.equal(state(tab), 'yes', 'nothing is asked');
				assert.equal(tiddlerFile(tab, world, 'Alpha.tid').fields.text, 'edited meanwhile');
				assert.deepEqual(world.filesUnder('folder/tiddlers/').sort(), ['folder/tiddlers/Alpha.tid', 'folder/tiddlers/Gamma.tid'], 'and no conflict copy');
				assert.deepEqual(tab.alerts(), []);
			} finally {
				tab.close();
			}
		});
	});

	test('the wiki\'s tiddlers get their files in another folder chosen in the same page, and are there at the next opening', async () => {
		const world = new World();
		for (const folder of ['copy', 'notes']) {
			world.dirs.add(folder);
			world.writeFile(folder + '/wiki.html', wikiPage('init', 'r1'));
		}
		const url = 'file:///home/me/notes/wiki.html';
		const files = ['notes/tiddlers/Alpha.tid', 'notes/tiddlers/Beta.tid', 'notes/tiddlers/Later.tid'];
		world.nextPicks = ['copy'];
		const tab = open({ world, url, autoPick: true, tiddlers: [{ title: 'Alpha', text: 'first' }, { title: 'Beta', text: 'second' }, DRAFT] });
		try {
			await tab.flushAndWait();
			await says(tab, 'yes');
			assert.ok(world.files.has('copy/tiddlers/Alpha.tid'));

			// The first folder was a copy: the user chooses the one the wiki was opened from.
			world.nextPicks = ['notes'];
			world.activation = true;
			await tab.saver.chooseFile();
			await tab.saver.overwrite();
			await tab.flushAndWait();
			await says(tab, 'yes');
			tab.wiki.addTiddler({ title: 'Later', text: 'written there' });
			await tab.flushAndWait();
			assert.deepEqual(world.filesUnder('notes/tiddlers/').sort(), files);
			tab.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			await tab.flushAndWait();
		} finally {
			tab.close();
		}

		world.nextPicks = ['notes'];
		const again = reopen(world, url, { file: 'notes/wiki.html' });
		try {
			await again.flushAndWait();
			await says(again, 'yes');
			assert.equal(again.wiki.getTiddlerText('Alpha'), 'first');
			assert.equal(again.wiki.getTiddlerText('Beta'), 'second');
			assert.equal(again.wiki.getTiddlerText(DRAFT.title), 'being edited');
			assert.deepEqual(world.filesUnder('notes/tiddlers/').sort(), files);
			assert.equal(world.filesUnder('notes/drafts/').length, 1);
			assert.equal(world.filesUnder('copy/tiddlers/').length, 2, 'the first folder is left as it was');
			assert.deepEqual(again.alerts(), []);
		} finally {
			again.close();
		}
	});

	test('says "wait" until the folder is chosen, and "Save to" is set to the folder the first time, so that the dialog asks for it', async () => {
		const tab = open({ url: 'file:///home/me/folder/wiki.html', settings: { 'save-style': 'single-file', 'allow-indexedDB?': 'yes' } });
		try {
			await tab.saver.ready;
			assert.equal(tab.wiki.getTiddler(SETTINGS).fields['save-style'], 'single-file-folder');
			assert.equal(tab.wiki.getTiddler(SETTINGS).fields['allow-indexedDB?'], 'yes', 'the other settings are kept');
			assert.equal(tab.wiki.getTiddler(tab.conflictsMod.SAVER_STATUS).fields.state, 'choose');
			await says(tab, 'wait');
		} finally {
			tab.close();
		}

		// Not where the browser has no folder picker, nor with the saver disabled.
		for (const options of [{ pickers: false }, { settings: { 'save-style': 'single-file', 'enable-saver?': 'no' } }]) {
			const other = open({ url: 'https://example.com/wiki.html', settings: { 'save-style': 'single-file' }, ...options });
			try {
				assert.equal(other.wiki.getTiddler(SETTINGS).fields['save-style'], 'single-file');
			} finally {
				other.close();
			}
		}
	});

	test('"Save to" is left as it is in a wiki that already has its manifest', async () => {
		const { world, url } = BACKENDS[0].makeWorld();
		const first = open({ world, url, autoPick: true, tiddlers: [{ title: 'Alpha', text: 'first' }] });
		try {
			await first.flushAndWait();
			await until(() => savedManifest(first, world) && savedManifest(first, world).snapshot, 'the wiki file saved with its files');
		} finally {
			first.close();
		}
		const tab = reopen(world, url, { autoPick: false, settings: { 'save-style': 'single-file' } });
		try {
			await tab.saver.ready;
			assert.equal(tab.wiki.getTiddler(SETTINGS).fields['save-style'], 'single-file', 'the user\'s choice since then');
		} finally {
			tab.close();
		}
	});

	test('says "password" while the wiki has one, and the edits made meanwhile go to their files once it is cleared', async () => {
		const { world, url } = BACKENDS[0].makeWorld();
		const tab = open({ world, url, autoPick: true, tiddlers: [{ title: 'Alpha', text: 'first' }] });
		try {
			await tab.flushAndWait();
			await says(tab, 'yes');
			tab.tw.crypto.setPassword('secret');
			await tab.flushAndWait();
			assert.equal(state(tab), 'password');
			tab.wiki.addTiddler({ title: 'Alpha', text: 'edited with a password' });
			tab.wiki.addTiddler({ title: 'Secret', text: 'written with a password' });
			await tab.flushAndWait();
			assert.equal(tiddlerFile(tab, world, 'Alpha.tid').fields.text, 'first', 'nothing is written with a password');
			assert.equal(world.files.has('folder/tiddlers/Secret.tid'), false);

			tab.tw.crypto.clearPassword();
			await until(() => tab.adaptor.isActive() && tab.adaptor.isReady(), 'tiddler files to start again');
			await tab.flushAndWait();
			assert.equal(state(tab), 'yes');
			assert.equal(tiddlerFile(tab, world, 'Alpha.tid').fields.text, 'edited with a password');
			assert.equal(tiddlerFile(tab, world, 'Secret.tid').fields.text, 'written with a password');
		} finally {
			tab.close();
		}
	});

	test('says "refused" on a server that takes no file in tiddlers', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.served = 'folder';
		world.putServer = { tiddlers: false, etags: true, listing: true };
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		const tab = open({ world, url: 'https://me.github.io/loader/w/folder/wiki.html', tiddlers: [{ title: 'Alpha', text: 'first' }] });
		try {
			await tab.flushAndWait();
			await says(tab, 'refused');
			assert.equal(tab.adaptor.isActive(), false);
			assert.equal(world.filesUnder('folder/tiddlers/').length, 0);
		} finally {
			tab.close();
		}
	});

	test('says "refused" on a WebDAV server, which lists a folder by PROPFIND: nothing is written there', async () => {
		for (const server of [{}, { folderPage: 200 }]) {
			const world = new World();
			world.dirs.add('folder');
			world.served = 'folder';
			world.putServer = { webDav: true, etags: true, ...server };
			world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
			const tab = open({ world, url: 'https://dav.example/folder/wiki.html', tiddlers: [{ title: 'Alpha', text: 'first' }] });
			try {
				await tab.flushAndWait();
				await says(tab, 'refused');
				assert.equal(tab.adaptor.isActive(), false);
				assert.deepEqual(world.filesUnder('folder/'), ['folder/wiki.html']);
				assert.deepEqual([...world.dirs], ['folder'], 'no folder is created');
				// The server is asked which it is with one list, of the wiki's folder.
				assert.deepEqual(world.fetches.filter(request => request.method === 'PROPFIND').map(request => request.url), ['https://dav.example/folder/']);
				tab.wiki.addTiddler({ title: 'Beta', text: 'second' });
				await tab.flushAndWait();
				assert.deepEqual(world.filesUnder('folder/'), ['folder/wiki.html'], 'an edit goes to no file of its own');
			} finally {
				tab.close();
			}
		}
	});

	test('a wiki opened with the setting cleared has no state: enabling it takes a save and a reload', async () => {
		const tab = open({ enabled: false, attachSyncer: false, tiddlers: [{ title: 'Alpha', text: 'first' }] });
		try {
			assert.equal(tab.adaptorMod.adaptorClass, undefined);
			assert.equal(tab.wiki.tiddlerExists(STATE), false);
		} finally {
			tab.close();
		}
	});

	test('a wiki that just got the plugin stays one file until the setting is selected: nothing starts, and "Save to" is left as it is', async () => {
		const tab = open({ enabled: null, attachSyncer: false, url: 'file:///home/me/folder/wiki.html', settings: { 'save-style': 'single-file' }, tiddlers: [{ title: 'Alpha', text: 'first' }] });
		try {
			await tab.saver.ready;
			assert.equal(tab.adaptorMod.adaptorClass, undefined);
			assert.equal(tab.wiki.tiddlerExists(STATE), false);
			assert.equal(tab.wiki.tiddlerExists(ENABLED_CONFIG), false, 'the setting is the user\'s to select');
			assert.equal(tab.wiki.getTiddler(SETTINGS).fields['save-style'], 'single-file');
			assert.doesNotMatch(tab.renderHtml(), /id="nativesaver-tiddlers-(manifest|open)"/, 'no manifest and no opening script in the saved wiki');
		} finally {
			tab.close();
		}
	});

	// Up to 0.49.2 the plugin started once installed, with no tiddler for its setting.
	test('a wiki that already saves its tiddlers to files, with no setting of its own, goes on, and its setting is written as selected', async () => {
		const { world, url } = BACKENDS[0].makeWorld();
		const first = open({ world, url, autoPick: true, tiddlers: [{ title: 'Alpha', text: 'first' }] });
		try {
			await first.flushAndWait();
			await until(() => savedManifest(first, world) && savedManifest(first, world).snapshot, 'the wiki file saved with its files');
		} finally {
			first.close();
		}
		const tab = reopen(world, url, { enabled: null });
		try {
			assert.equal(typeof tab.adaptorMod.adaptorClass, 'function');
			assert.equal(tab.wiki.tiddlerExists(ENABLED_CONFIG), true);
			assert.equal(tab.wiki.getTiddlerText(ENABLED_CONFIG), 'yes');
			await says(tab, 'yes');
			tab.wiki.addTiddler({ title: 'Alpha', text: 'second' });
			await tab.flushAndWait();
			assert.equal(tiddlerFile(tab, world, 'Alpha.tid').fields.text, 'second');
		} finally {
			tab.close();
		}
		// Cleared by the user, the wiki is one file, with its manifest or not.
		const cleared = reopen(world, url, { enabled: false, attachSyncer: false });
		try {
			assert.equal(cleared.adaptorMod.adaptorClass, undefined);
		} finally {
			cleared.close();
		}
	});

	test('where the wiki syncs with a server, a save keeps the manifest without the opening script, as with the setting cleared', async () => {
		const { world, url } = BACKENDS[0].makeWorld();
		const first = open({ world, url, autoPick: true, tiddlers: [{ title: 'Alpha', text: 'first' }] });
		try {
			await first.flushAndWait();
			await until(() => savedManifest(first, world) && savedManifest(first, world).snapshot, 'the wiki file saved with its files');
		} finally {
			first.close();
		}
		// The same wiki, with the plugin of a server, e.g. TiddlyWeb's for TiddlyWiki on Node.js.
		const tab = reopen(world, url, { attachSyncer: false, otherAdaptors: { '$:/plugins/tiddlywiki/tiddlyweb/tiddlywebadaptor.js': { adaptorClass: class {} } } });
		try {
			assert.equal(tab.adaptorMod.adaptorClass, undefined);
			assert.equal(state(tab), 'server');
			const html = tab.renderHtml();
			assert.match(html, /id="nativesaver-tiddlers-manifest"/);
			assert.doesNotMatch(html, /id="nativesaver-tiddlers-open"/, 'no file is read before TiddlyWiki starts');
			assert.doesNotMatch(html, /"snapshot":"/);
		} finally {
			tab.close();
		}
	});
});
