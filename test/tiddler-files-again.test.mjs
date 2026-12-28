// Tiddler files, a wiki opened again: over the files as another window, another computer or another
// browser left them, with several windows of it that are not in sync. On both TiddlyWiki versions,
// over a folder handle and a PUT server.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { STATUS } from './harness.mjs';
import { BACKENDS, bootCore, CORES, LOAD_FILES_STATE, reopenFor, rigFor, sleep, storeOf, until } from './tiddler-files-rig.mjs';

for (const core of CORES) describe('tiddler files, opened again, on ' + core.label, () => {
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

	const openAdaptorTab = (...args) => rigFor($tw)(...args);
	const reopen = (...args) => reopenFor($tw)(...args);

	for (const backend of BACKENDS) describe('over ' + backend.name, () => {
		const manifestOf = (tab, world) => tab.formatMod.extractManifest(world.content('folder/wiki.html'));
		const conflictCopies = tab => [...tab.wiki.filterTiddlers('[has[conflict-of]]')];
		const fileNames = world => world.filesUnder('folder/tiddlers/').map(path => path.slice('folder/tiddlers/'.length)).sort();

		// A wiki with these tiddlers, closed once each has its file and the wiki file agrees with them.
		async function savedWiki(tiddlers, settings) {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers, ...(settings ? { settings } : {}) });
			try {
				await tab.flushAndWait();
				await until(() => manifestOf(tab, world)?.snapshot, 'the wiki file saved with its files');
			} finally {
				tab.close();
			}
			return { world, url };
		}

		async function saveByHand(tab) {
			tab.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			await tab.flushAndWait();
		}

		// Two windows of a wiki opened from disk, or two computers whose folder is synced: no tab sync.
		for (const [what, note, file] of [
			['a draft', { title: "Draft of 'Note'", 'draft.of': 'Note', 'draft.title': 'Note' }, "folder/drafts/Draft of 'Note'.tid"],
			['a tiddler', { title: 'Note' }, 'folder/tiddlers/Note.tid']
		]) {
			test(`${what} typed on after its window was hidden and saved: a background save of another window finds no conflict, as the files have it all`, async () => {
				const { world, url } = await savedWiki([{ title: 'Note', text: 'first' }, { title: 'Here', text: 'h' }]);
				const settings = { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes', 'sync-tabs?': 'no' };
				const one = reopen(world, url, { settings }), two = reopen(world, url, { settings });
				let next = null;
				try {
					await one.flushAndWait();
					await two.flushAndWait();
					// The second change waits for the syncer as the window is hidden.
					two.syncer.throttleInterval = 300;
					two.wiki.addTiddler({ ...note, text: 'one' });
					await until(() => world.content(file)?.endsWith('\n\none'), 'the first words');
					two.wiki.addTiddler({ ...note, text: 'one two' });
					await sleep(20);
					const before = world.content('folder/wiki.html');
					two.browser.hidePage();
					await until(() => world.content('folder/wiki.html') !== before, 'the save of the hidden window');
					assert.equal(manifestOf(two, world).snapshot, undefined, 'the files lacked the last words');
					two.browser.showPage();
					two.wiki.addTiddler({ ...note, text: 'one two three' });
					await until(() => world.content(file).endsWith('\n\none two three'), 'the last words');
					await two.flushAndWait();
					assert.equal(two.runUnloadTasks().messages.length, 0, 'it closes without a question');
					// The rig gives each save the same revision mark.
					const saved = world.content('folder/wiki.html').replace('content="rev-snap"', 'content="rev-two"');
					world.writeFile('folder/wiki.html', saved);

					one.wiki.addTiddler({ title: 'Here', text: 'edited in the other window' });
					await one.flushAndWait();
					one.browser.hidePage();
					await one.flushAndWait();
					assert.equal(one.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields.state, 'ready');
					assert.ok(world.content('folder/wiki.html') !== saved, 'saved');
					one.close();
					two.close();
					next = reopen(world, url, { settings });
					await next.flushAndWait();
					assert.equal(next.wiki.getTiddlerText(note.title), 'one two three');
					assert.equal(next.wiki.getTiddlerText('Here'), 'edited in the other window');
					assert.deepEqual(conflictCopies(next), []);
				} finally {
					[one, two, next].forEach(tab => tab?.close());
				}
			});
		}

		for (const [what, unwritten] of [
			['closed before its last edit reached the tiddler\'s file', two => { two.adaptor.saveTiddler = (tiddler, callback) => { two.unanswered = callback; }; }],
			['whose tiddler file refuses the write', two => {
				const { storage } = two.adaptor;
				const put = storage.put;
				two.syncer.logger = { log() {}, alert() {}, setSaveBuffer() {} };
				storage.put = function(path, ...rest) {
					return path === 'tiddlers/Note.tid' ? Promise.reject(new Error('403 Forbidden')) : put.call(this, path, ...rest);
				};
			}]
		]) {
			for (const [other, change] of [
				['edits another tiddler', wiki => wiki.addTiddler({ title: 'Here', text: 'edited in the other window' })],
				['edits the same tiddler', wiki => wiki.addTiddler({ title: 'Note', text: 'edited in the other window' })],
				['deletes the tiddler', wiki => wiki.deleteTiddler('Note')]
			]) {
				test(`the wiki file saved by a window ${what} is not replaced by another window that ${other}: only it has the edit`, async () => {
					const { world, url } = await savedWiki([{ title: 'Note', text: 'first' }, { title: 'Here', text: 'h' }]);
					const settings = { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes', 'sync-tabs?': 'no' };
					const one = reopen(world, url, { settings }), two = reopen(world, url, { settings });
					const status = tab => tab.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields;
					try {
						await one.flushAndWait();
						await two.flushAndWait();
						unwritten(two);
						two.wiki.addTiddler({ title: 'Note', text: 'first, and an hour of work' });
						await sleep(20);
						const before = world.content('folder/wiki.html');
						two.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
						await until(() => world.content('folder/wiki.html') !== before, 'the save');
						await sleep(20);
						two.close();
						// Its syncer would try again without end, and keep the test running.
						two.adaptor.saveTiddler = (tiddler, callback) => callback(null);
						two.unanswered?.(null);
						// The rig gives each save the same revision mark.
						const saved = world.content('folder/wiki.html').replace('content="rev-snap"', 'content="rev-two"');
						world.writeFile('folder/wiki.html', saved);
						assert.ok(world.content('folder/tiddlers/Note.tid').endsWith('\n\nfirst'));

						world.longestWait = 50;
						change(one.wiki);
						await one.flushAndWait();
						one.browser.hidePage();
						await until(() => status(one).state === 'conflict' || world.content('folder/wiki.html') !== saved, 'an answer');
						assert.equal(status(one).state, 'conflict');
						assert.ok(world.content('folder/wiki.html') === saved, 'the wiki file stays');
					} finally {
						[one, two].forEach(tab => tab.close());
					}
				});
			}
		}

		test('a conflict copy with the same text, and other fields, is not the version that only the wiki file has', async () => {
			const task = { title: 'Task', text: '', notes: 'n' };
			const { world, url } = await savedWiki([task]);
			const settings = { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes', 'sync-tabs?': 'no' };
			const one = reopen(world, url, { settings }), two = reopen(world, url, { settings });
			try {
				await one.flushAndWait();
				await two.flushAndWait();
				two.syncer.throttleInterval = 10000;
				two.wiki.addTiddler({ ...task, notes: 'an hour' });
				await until(() => /an hour/.test(world.content('folder/tiddlers/Task.tid')), 'the first change');
				two.wiki.addTiddler({ ...task, notes: 'an hour of work' });
				const before = world.content('folder/wiki.html');
				two.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
				await until(() => world.content('folder/wiki.html') !== before, 'the save');
				const saved = world.content('folder/wiki.html').replace('content="rev-snap"', 'content="rev-two"');
				world.writeFile('folder/wiki.html', saved);
				two.close();
				two.adaptor.saveTiddler = (tiddler, callback) => callback(null);

				world.longestWait = 50;
				one.wiki.addTiddler({ ...task, status: 'closed' });
				await one.flushAndWait();
				assert.equal(conflictCopies(one).length, 1);
				one.wiki.addTiddler({ ...one.wiki.getTiddler('Task').fields, status: 'closed' });
				await one.flushAndWait();
				one.browser.hidePage();
				await one.flushAndWait();
				assert.equal(one.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields.state, 'conflict');
				assert.ok(world.content('folder/wiki.html') === saved, 'the wiki file stays');
			} finally {
				[one, two].forEach(tab => tab.close());
			}
		});

		for (const again of [false, true]) test(`two windows that edit the same tiddler: no conflict either once the conflict copy was merged and deleted${again ? ', and this window took the merged version' : ''}`, async () => {
			const { world, url } = await savedWiki([{ title: 'Note', text: 'first' }]);
			const settings = { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes', 'sync-tabs?': 'no' };
			const one = reopen(world, url, { settings }), two = reopen(world, url, { settings });
			try {
				await one.flushAndWait();
				await two.flushAndWait();
				one.wiki.addTiddler({ title: 'Note', text: 'edited in one' });
				await one.flushAndWait();
				two.wiki.addTiddler({ title: 'Note', text: 'edited in two' });
				const before = world.content('folder/wiki.html');
				two.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' }); // at once: the edit is not in its file
				await until(() => world.content('folder/wiki.html') !== before, 'the save');
				world.writeFile('folder/wiki.html', world.content('folder/wiki.html').replace('content="rev-snap"', 'content="rev-two"'));
				await two.flushAndWait();
				const [copy] = conflictCopies(two);
				assert.equal(two.wiki.getTiddlerText(copy), 'edited in two');
				two.wiki.addTiddler({ title: 'Note', text: 'edited in one, and in two' });
				two.wiki.deleteTiddler(copy);
				await two.flushAndWait();
				if (again) {
					one.wiki.addTiddler({ title: 'Note', text: 'edited in one again' });
					await one.flushAndWait();
					assert.equal(one.wiki.getTiddlerText('Note'), 'edited in one, and in two');
				}

				world.longestWait = 50;
				one.browser.showPage();
				await one.flushAndWait();
				assert.equal(one.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields.state, 'ready');
			} finally {
				[one, two].forEach(tab => tab.close());
			}
		});

		test('two windows that edit the same tiddler, which leaves a conflict copy: the wiki file is no conflict', async () => {
			for (const last of ['the other window', 'the window that saved']) {
				const { world, url } = await savedWiki([{ title: 'Note', text: 'first' }]);
				const settings = { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes', 'sync-tabs?': 'no' };
				const one = reopen(world, url, { settings }), two = reopen(world, url, { settings });
				const waiting = [];
				try {
					await one.flushAndWait();
					await two.flushAndWait();
					const { saveTiddler } = two.adaptor;
					two.adaptor.saveTiddler = (...args) => { waiting.push(args); };
					two.wiki.addTiddler({ title: 'Note', text: 'edited in two' });
					await sleep(20);
					const before = world.content('folder/wiki.html');
					two.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
					await until(() => world.content('folder/wiki.html') !== before, 'the save');
					const saved = world.content('folder/wiki.html').replace('content="rev-snap"', 'content="rev-two"');
					world.writeFile('folder/wiki.html', saved);
					const written = async () => {
						two.adaptor.saveTiddler = saveTiddler;
						waiting.forEach(args => two.adaptor.saveTiddler(...args));
						await two.flushAndWait();
					};
					const edited = async () => {
						one.wiki.addTiddler({ title: 'Note', text: 'edited in one' });
						await one.flushAndWait();
					};
					if (last === 'the other window') {
						await written();
						await edited();
					} else {
						await edited();
						await written();
					}
					assert.equal([...world.files.keys()].filter(path => path.includes(' (conflict ')).length, 1);

					world.longestWait = 50;
					one.browser.hidePage();
					await one.flushAndWait();
					assert.equal(one.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields.state, 'ready', last);
					assert.ok(world.content('folder/wiki.html') !== saved, 'saved');
				} finally {
					[one, two].forEach(tab => tab.close());
				}
			}
		});

		for (const [reaches, more] of [[true, 0], [false, 0], [true, 200], [false, 200]]) {
			test(`a page opened with the wiki file as it was before another window saved an edit that ${reaches ? 'then reaches its file' : 'is in no file'}, among ${more + 2} tiddlers: ${reaches ? 'no conflict' : 'a conflict, some seconds later'}`, async () => {
				const { world, url } = await savedWiki([{ title: 'Note', text: 'first' }, { title: 'Here', text: 'h' }, ...Array.from({ length: more }, (_, i) => ({ title: 'Page ' + i, text: 'Some text. '.repeat(50) }))]);
				const settings = { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes', 'sync-tabs?': 'no' };
				const two = reopen(world, url, { settings });
				const waiting = [];
				let one = null;
				try {
					await two.flushAndWait();
					const { saveTiddler } = two.adaptor;
					two.adaptor.saveTiddler = (...args) => { waiting.push(args); };
					world.writeFile('opened.html', world.content('folder/wiki.html'));
					two.wiki.addTiddler({ title: 'Note', text: 'an hour of work' });
					await sleep(20);
					const before = world.content('folder/wiki.html');
					two.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
					await until(() => world.content('folder/wiki.html') !== before, 'the save');
					const saved = world.content('folder/wiki.html').replace('content="rev-snap"', 'content="rev-two"');
					world.writeFile('folder/wiki.html', saved);

					world.longestWait = 400;
					one = reopen(world, url, { settings, autoPick: false, indexedDB: two.browser.indexedDB, file: 'opened.html' });
					const state = () => one.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status')?.fields.state;
					const shown = world.modals.length;
					await until(() => state() === 'ready', 'ready');
					await sleep(100);
					assert.equal(state(), 'ready');
					if (reaches) {
						two.adaptor.saveTiddler = saveTiddler;
					} else {
						two.adaptor.saveTiddler = (tiddler, callback) => callback(null);
					}
					waiting.forEach(args => two.adaptor.saveTiddler(...args));
					await two.flushAndWait();
					await one.flushAndWait();
					assert.equal(state(), reaches ? 'ready' : 'conflict');
					assert.equal(world.modals.length - shown, reaches ? 0 : 1, 'the dialog tells it');
					one.wiki.addTiddler({ title: 'Here', text: 'edited in the other window' });
					await one.flushAndWait();
					one.browser.hidePage();
					await one.flushAndWait();
					assert.equal(state(), reaches ? 'ready' : 'conflict');
					assert.equal(world.content('folder/wiki.html') === saved, !reaches);
				} finally {
					[one, two].forEach(tab => tab?.close());
				}
			});
		}

		for (const [what, saves, hasSaved] of [['saves', true, true], ['comes into view', false, true], ['comes into view, and has not saved yet,', false, false]]) {
			test(`a window that ${what} just after another one saved the wiki file, and before that one wrote the tiddler's file: no conflict`, async () => {
				const { world, url } = await savedWiki([{ title: 'Note', text: 'first' }, { title: 'Here', text: 'h' }]);
				const settings = { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes', 'sync-tabs?': 'no' };
				const two = reopen(world, url, { settings });
				await two.flushAndWait();
				// Without a save of its own, it has the folder that the other window remembered.
				const one = reopen(world, url, { settings, ...(hasSaved ? {} : { autoPick: false, indexedDB: two.browser.indexedDB }) });
				const file = 'folder/tiddlers/Note.tid';
				try {
					await one.flushAndWait();
					await two.flushAndWait();
					two.syncer.throttleInterval = 400;
					two.wiki.addTiddler({ title: 'Note', text: 'one' });
					await until(() => world.content(file).endsWith('\n\none'), 'the first words');
					two.wiki.addTiddler({ title: 'Note', text: 'one two' });
					const before = world.content('folder/wiki.html');
					two.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
					await until(() => world.content('folder/wiki.html') !== before, 'the save');
					const saved = world.content('folder/wiki.html').replace('content="rev-snap"', 'content="rev-two"');
					world.writeFile('folder/wiki.html', saved);

					world.longestWait = 1000;
					if (saves) {
						one.wiki.addTiddler({ title: 'Here', text: 'edited in the other window' });
						one.browser.hidePage();
					} else {
						one.browser.showPage();
					}
					await sleep(100);
					assert.ok(world.content(file).endsWith('\n\none'), 'not written yet');
					if (saves) {
						await until(() => world.content('folder/wiki.html') !== saved, 'the save of the first window');
					} else {
						await one.saver.idle();
					}
					assert.ok(world.content(file).endsWith('\n\none two'));
					assert.equal(one.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields.state, 'ready');
				} finally {
					[one, two].forEach(tab => tab.close());
				}
			});
		}

		test('two files whose names differ by case only, as Linux allows, stay two tiddlers', async () => {
			const { world, url } = await savedWiki([{ title: 'Paris', text: 'the city' }]);
			world.writeFile('folder/tiddlers/paris.tid', 'title: paris\n\nthe name');
			for (const opening of ['the first opening', 'the second opening']) {
				const tab = reopen(world, url);
				try {
					await tab.flushAndWait();
					assert.deepEqual(fileNames(world), ['Paris.tid', 'paris.tid'], opening);
					assert.equal(tab.wiki.getTiddlerText('Paris'), 'the city', opening);
					assert.equal(tab.wiki.getTiddlerText('paris'), 'the name', opening);
					assert.equal(tab.alerts().length, 0);
					await saveByHand(tab);
				} finally {
					tab.close();
				}
			}
		});

		test('...and each is checked against its own file, and the one that a folder on Windows or macOS does not have is not deleted', async () => {
			// The file left there has one of the two names, and the tiddler `other`.
			for (const [name, gone, other] of [['paris', 'Paris', 'paris'], ['Paris', 'paris', 'Paris'], ['Paris', 'Paris', 'paris'], ['paris', 'paris', 'Paris']]) {
				const { world, url } = await savedWiki([{ title: 'Paris', text: 'the city' }]);
				world.writeFile('folder/tiddlers/paris.tid', 'title: paris\n\nthe name');
				const both = reopen(world, url);
				try {
					await both.flushAndWait();
					await saveByHand(both);
				} finally {
					both.close();
				}
				const left = world.content(`folder/tiddlers/${other}.tid`);
				world.filesUnder('folder/tiddlers/').forEach(path => world.files.delete(path));
				world.writeFile(`folder/tiddlers/${name}.tid`, left);
				// As Firefox saves the wiki file: with the edit, and without a file for it.
				const tab = reopen(world, url, {
					tiddlers: storeOf(world.content('folder/wiki.html')).filter(({ title }) => !title.startsWith('$:/'))
						.map(fields => (fields.title === other ? { ...fields, text: 'edited in Firefox' } : fields))
				});
				try {
					await tab.flushAndWait();
					assert.match(tab.wiki.getTiddlerText(gone) || '', /^the (city|name)$/, gone + ' stays');
					assert.equal(tab.wiki.getTiddlerText(other), 'edited in Firefox');
					assert.deepEqual(fileNames(world).sort(), [name + '.tid', gone + '_1.tid'].sort());
					assert.match(world.content(`folder/tiddlers/${name}.tid`), /edited in Firefox/);
					assert.deepEqual(conflictCopies(tab), []);
				} finally {
					tab.close();
				}
			}
		});

		test('a file changed elsewhere under an open draft leaves the manifest valid: the next opening takes in what changed, and the draft still conflicts', async () => {
			const draft = { title: "Draft of 'Page'", text: 'v1 and a new line', 'draft.of': 'Page', 'draft.title': 'Page' };
			const { world, url } = await savedWiki([{ title: 'Page', text: 'v1' }, { title: 'Gone', text: 'g' }, { title: 'Other', text: 'o' }, draft]);
			world.writeFile('folder/tiddlers/Page.tid', 'title: Page\n\nv2 from Git');
			const next = reopen(world, url);
			try {
				await next.flushAndWait();
				assert.equal(next.wiki.getTiddlerText('Page'), 'v1', 'the page keeps its version while the draft is open');
				await saveByHand(next);
				const manifest = manifestOf(next, world);
				assert.ok(manifest, 'a manifest the next opening can read');
				const hash = await next.formatMod.hash128(next.formatMod.serializeTiddler({ title: 'Page', text: 'v1' }).text);
				assert.equal(manifest.tiddlers['Page.tid'][3], hash, 'it says which version the page has');
			} finally {
				next.close();
			}

			world.files.delete('folder/tiddlers/Gone.tid');
			const again = reopen(world, url);
			try {
				await again.flushAndWait();
				assert.equal(again.wiki.tiddlerExists(LOAD_FILES_STATE), false, 'the folder is not taken for that of another wiki');
				assert.equal(again.adaptor.isActive(), true);
				assert.equal(again.wiki.tiddlerExists('Gone'), false, 'a deletion elsewhere comes in');
				assert.deepEqual(conflictCopies(again), []);

				again.wiki.addTiddler({ title: 'Page', text: draft.text });
				again.wiki.deleteTiddler(draft.title);
				await again.flushAndWait();
				assert.equal(again.wiki.getTiddlerText('Page'), 'v2 from Git');
				assert.deepEqual(conflictCopies(again).map(title => again.wiki.getTiddlerText(title)), [draft.text]);
				assert.equal(world.content('folder/tiddlers/Page.tid'), 'title: Page\n\nv2 from Git');
			} finally {
				again.close();
			}
		});

		test('"Replace", then another page saves, and writes its tiddler files a moment later: the version of "Replace" is kept once, and this page saves', async () => {
			const settings = { 'allow-indexedDB?': 'yes', 'save-style': 'single-file-version-backup', 'backups-to-keep': '0', 'minutes-between-backups': '0', 'compress-backups?': 'no', 'sync-tabs?': 'no' };
			const { world, url } = await savedWiki([{ title: 'Note', text: 'first' }], settings);
			const tab = reopen(world, url, { settings });
			try {
				await tab.flushAndWait();
				const html = world.content('folder/wiki.html');
				// The wiki file as another page saved it: its tiddlers, its manifest, its mark.
				const savedBy = (mark, tiddlers, manifest) => html
					.replace(/(<script class="tiddlywiki-tiddler-store" type="application\/json">)[\s\S]*?(<\/script>)/, (_, start, end) => start + JSON.stringify(tiddlers(storeOf(html))).replace(/</g, '\\u003C') + end)
					.replace(/(<script\b[^>]*\bid=["']nativesaver-tiddlers-manifest["'][^>]*>)[\s\S]*?(<\/script>)/i, (_, start, end) => start + JSON.stringify({ ...tab.formatMod.extractManifest(html), snapshot: undefined, files: undefined, ...manifest }).replace(/</g, '\\u003C') + end)
					.replace(/(<meta name="tw-nativesaver-revision" content=")[^"]*/, (_, start) => start + mark);
				// One without the folder: a conflict.
				const elsewhere = savedBy('elsewhere', all => [...all, { title: 'Only', text: 'in the wiki file only' }]);
				// One with the folder: its edit goes to its file after the wiki file.
				const again = savedBy('again', all => all.map(tiddler => tiddler.title === 'Note' ? { ...tiddler, text: 'typed elsewhere' } : tiddler), { files: true });
				world.longestWait = 300;
				world.writeFile('folder/wiki.html', elsewhere);
				tab.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
				await until(() => tab.wiki.getTiddler(STATUS)?.fields.state === 'conflict', 'the conflict');
				const { writeFile } = world;
				world.writeFile = function(path, content) {
					writeFile.call(this, path, content);
					if (path.startsWith('folder/backups/') && content.includes('in the wiki file only')) {
						world.writeFile = writeFile;
						world.writeFile('folder/wiki.html', again);
						setTimeout(() => world.writeFile('folder/tiddlers/Note.tid', world.content('folder/tiddlers/Note.tid').replace(/first$/, 'typed elsewhere')), 60);
					}
				};
				await tab.saver.overwrite();
				await until(() => tab.wiki.getTiddler(STATUS)?.fields.state !== 'conflict', 'the save');
				assert.equal(tab.wiki.getTiddler(STATUS).fields.state, 'ready', tab.wiki.getTiddler(STATUS).fields.error);
				assert.ok(!world.content('folder/wiki.html').includes('content="again"'), 'saved');
				assert.equal(world.filesUnder('folder/backups/').filter(path => world.content(path).includes('in the wiki file only')).length, 1);
			} finally {
				tab.close();
			}
		});

		// From disk, the folder is out of reach until the user allows access: the opening script does nothing.
		test('a tiddler saved from its draft after the wiki file: the next opening shows it, and its next edit is no conflict', async () => {
			const title = "Draft of 'Note'";
			const draft = { title, text: 'typed', 'draft.of': 'Note', 'draft.title': 'Note' };
			const { world, url } = await savedWiki([{ title: 'Note', text: 'first' }, draft]);
			const file = world.content('folder/wiki.html');
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				tab.wiki.deleteTiddler(title);
				tab.wiki.addTiddler({ title: 'Note', text: 'typed' });
				await tab.flushAndWait();
				assert.deepEqual(world.filesUnder('folder/drafts/'), []);
			} finally {
				tab.close();
			}
			world.writeFile('folder/wiki.html', file);
			const again = reopen(world, url);
			try {
				await again.flushAndWait();
				assert.equal(again.wiki.getTiddlerText('Note'), 'typed');
				assert.equal(again.wiki.tiddlerExists(title), false);
				again.wiki.addTiddler({ title: 'Note', text: 'edited again' });
				await again.flushAndWait();
				assert.deepEqual(conflictCopies(again), []);
				assert.match(world.content('folder/tiddlers/Note.tid'), /edited again$/);
			} finally {
				again.close();
			}
		});

		test('a file added elsewhere under the draft of a tiddler that does not exist yet is not in the manifest, and stays in the folder', async () => {
			const draft = { title: "Draft of 'Idea'", text: 'my idea', 'draft.of': 'Idea', 'draft.title': 'Idea' };
			const { world, url } = await savedWiki([{ title: 'Other', text: 'o' }, draft]);
			world.writeFile('folder/tiddlers/Idea.tid', 'title: Idea\n\nfrom Git');
			for (const opening of ['the first opening', 'the second opening']) {
				const tab = reopen(world, url);
				try {
					await tab.flushAndWait();
					assert.equal(tab.adaptor.isActive(), true, opening);
					assert.equal(world.content('folder/tiddlers/Idea.tid'), 'title: Idea\n\nfrom Git', opening);
					assert.equal(tab.wiki.getTiddlerText(draft.title), 'my idea', opening);
					await saveByHand(tab);
					// Listed without its tiddler in the wiki file, it would count as deleted in the wiki.
					assert.deepEqual(Object.keys(manifestOf(tab, world)?.tiddlers || {}), ['Other.tid'], opening);
				} finally {
					tab.close();
				}
			}
		});

		// The files of the wiki below, with what a power cut, a sync tool or Git left in them.
		const DRAFT = { title: "Draft of 'Other'", text: 'being edited', 'draft.of': 'Other', 'draft.title': 'Other' };
		const damagedWiki = async () => {
			const tiddlers = [{ title: 'Text', text: 'some words' }, { title: 'Photo', type: 'image/png', text: 'iVBORw0KGgo=' }, { title: 'Other', text: 'o' }, DRAFT];
			const { world, url } = await savedWiki(tiddlers);
			const photo = world.content('folder/tiddlers/Photo.json');
			const damaged = {
				'folder/tiddlers/Text.tid': '',
				'folder/tiddlers/Photo.json': `<<<<<<< HEAD\n${photo}\n=======\n${photo}\n>>>>>>> theirs\n`,
				["folder/drafts/Draft of 'Other'.tid"]: ''
			};
			for (const [path, content] of Object.entries(damaged)) {
				assert.ok(world.files.has(path), path);
				world.writeFile(path, content);
			}
			return { world, url, tiddlers, damaged };
		};

		test('a file that cannot be read any more deletes no tiddler: the wiki keeps its version, and the file is left as it is', async () => {
			const { world, url, tiddlers, damaged } = await damagedWiki();
			for (const opening of ['the first opening', 'the second opening']) {
				const tab = reopen(world, url);
				try {
					await tab.flushAndWait();
					await saveByHand(tab);
					for (const { title, text } of tiddlers) {
						assert.equal(tab.wiki.getTiddlerText(title), text, `${title} in the page, ${opening}`);
						assert.ok(storeOf(world.content('folder/wiki.html')).some(fields => fields.title === title && fields.text === text), `${title} in the wiki file, ${opening}`);
					}
					for (const [path, content] of Object.entries(damaged)) {
						assert.equal(world.content(path), content, opening);
						assert.equal(tab.logged.filter(line => line.includes(path.slice('folder/'.length))).length, 1, `${path} named in the console, ${opening}`);
					}
					assert.equal(tab.logged.length, 3);
					assert.deepEqual(conflictCopies(tab), []);
				} finally {
					tab.close();
				}
			}

			// Once the file can be read again, what it has comes in.
			world.writeFile('folder/tiddlers/Text.tid', 'title: Text\n\nrepaired');
			const again = reopen(world, url);
			try {
				await again.flushAndWait();
				assert.equal(again.wiki.getTiddlerText('Text'), 'repaired');
				assert.deepEqual(conflictCopies(again), []);
			} finally {
				again.close();
			}
		});

		for (const [what, change, titles] of [
			['deleted', wiki => wiki.deleteTiddler('Text'), []],
			['renamed', wiki => { wiki.addTiddler({ title: 'Renamed', text: wiki.getTiddlerText('Text') }); wiki.deleteTiddler('Text'); }, ['Renamed']],
			['edited', wiki => wiki.addTiddler({ title: 'Text', text: 'edited' }), ['Text (conflict)']]
		]) {
			test(`a tiddler whose file cannot be read any more, once ${what}, is not back at the next opening`, async () => {
				const { world, url } = await savedWiki([{ title: 'Text', text: 'some words' }]);
				world.writeFile('folder/tiddlers/Text.tid', '');
				for (const opening of ['the first opening', 'the second opening', 'the third opening']) {
					const tab = reopen(world, url);
					try {
						await tab.flushAndWait();
						if (opening === 'the first opening') {
							assert.equal(tab.wiki.getTiddlerText('Text'), 'some words');
							change(tab.wiki);
							await tab.flushAndWait();
							await sleep(50);
							await tab.flushAndWait();
							assert.equal(tab.runUnloadTasks().messages.length, 0, 'nothing left to save');
						}
						const shown = tab.wiki.allTitles().filter(title => !title.startsWith('$:/')).map(title => title.replace(/ \(conflict .*\)$/, ' (conflict)'));
						assert.deepEqual(shown, titles, opening);
						assert.equal(world.content('folder/tiddlers/Text.tid'), '', 'the file is left as it is');
					} finally {
						tab.close();
					}
				}
			});
		}

		test('a file that cannot be read any more is not replaced by an edit saved in the wiki file elsewhere, which is kept as a conflict copy', async () => {
			const { world, url, tiddlers, damaged } = await damagedWiki();
			// As Firefox saves the wiki file: with the edit, and without a file for it.
			const tab = reopen(world, url, { tiddlers: tiddlers.map(fields => (fields.title === 'Text' ? { ...fields, text: 'edited in Firefox' } : fields)) });
			try {
				await tab.flushAndWait();
				assert.equal(world.content('folder/tiddlers/Text.tid'), damaged['folder/tiddlers/Text.tid']);
				assert.deepEqual(conflictCopies(tab).map(title => tab.wiki.getTiddlerText(title)), ['edited in Firefox']);
				assert.equal(tab.wiki.getTiddlerText('Photo'), 'iVBORw0KGgo=', 'the others stay');
			} finally {
				tab.close();
			}
		});

		test('a tiddler whose file cannot be read any more is taken from another file that has it', async () => {
			const { world, url } = await damagedWiki();
			world.writeFile('folder/tiddlers/Text.json', JSON.stringify([{ title: 'Text', text: 'written as .json elsewhere' }]));
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				assert.equal(tab.wiki.getTiddlerText('Text'), 'written as .json elsewhere');
				assert.deepEqual(conflictCopies(tab), []);
				assert.ok(world.files.has('folder/tiddlers/Text.json'));
				assert.equal(world.content('folder/tiddlers/Text.tid'), '');
			} finally {
				tab.close();
			}
		});
	});
});
