// Tiddler-files sync adaptor, per-tiddler conflicts, and <head> manifest macro (#286 Step 3):
// tested with real $tw.Syncer and Native Saver across both current TiddlyWiki and 5.2.2, over
// both folder handles and PUT servers (with and without tiddlers/ write support).
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { SETTINGS, wikiPage, World } from './harness.mjs';
import { BACKENDS, bootCore, CORES, ENABLED_CONFIG, LOAD_FILES_STATE, reopenFor, rigFor, sleep, storeOf, until } from './tiddler-files-rig.mjs';

for (const core of CORES) describe('tiddler-files sync adaptor and conflicts, on ' + core.label, () => {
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

	// Answers "Load N tiddler files" and waits until the folder is open and synced.
	async function loadFolderFiles(tab) {
		tab.tw.rootWidget.dispatchEvent({ type: 'nst-load-files' });
		await until(() => tab.adaptor.isActive() && tab.adaptor.isReady(), 'folder opened after "Load"');
		await tab.flushAndWait();
	}

	test('adaptor.js sets adaptorClass only when $tw.browser is true and the setting is selected', () => {
		const off = openAdaptorTab({ enabled: false, attachSyncer: false });
		assert.equal(off.adaptorMod.adaptorClass, undefined);
		off.close();

		const installed = openAdaptorTab({ enabled: null, attachSyncer: false });
		assert.equal(installed.adaptorMod.adaptorClass, undefined, 'installed, and not selected yet');
		installed.close();

		const node = openAdaptorTab({ browserFlag: false, attachSyncer: false });
		assert.equal(node.adaptorMod.adaptorClass, undefined);
		node.close();

		const on = openAdaptorTab({ attachSyncer: false });
		assert.equal(typeof on.adaptorMod.adaptorClass, 'function');
		on.close();
	});

	test('adaptor.js leaves the wiki to another sync adaptor, as in a wiki that TiddlyWiki on Node.js serves, and tells the settings', () => {
		const STATE = '$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state';
		const TIDDLYWEB = '$:/plugins/tiddlywiki/tiddlyweb/tiddlywebadaptor.js';
		// TiddlyWiki uses the first sync adaptor that offers a class: this one offers none then.
		const served = openAdaptorTab({ attachSyncer: false, otherAdaptors: { [TIDDLYWEB]: { adaptorClass: class {} } } });
		assert.equal(served.adaptorMod.adaptorClass, undefined);
		assert.equal(served.wiki.getTiddlerText(STATE), 'server');
		served.close();

		// The settings say so with the setting cleared too.
		const cleared = openAdaptorTab({ enabled: false, attachSyncer: false, otherAdaptors: { [TIDDLYWEB]: { adaptorClass: class {} } } });
		assert.equal(cleared.adaptorMod.adaptorClass, undefined);
		assert.equal(cleared.wiki.getTiddlerText(STATE), 'server');
		cleared.close();

		// TiddlyWeb's module offers no class in a page opened from disk: a copy of such a wiki
		// saves its tiddlers to files.
		const copy = openAdaptorTab({ attachSyncer: false, otherAdaptors: { [TIDDLYWEB]: {} } });
		assert.equal(typeof copy.adaptorMod.adaptorClass, 'function');
		assert.notEqual(copy.wiki.getTiddlerText(STATE), 'server');
		copy.close();

		// On Node.js nothing is told: the plugin does not run there.
		const node = openAdaptorTab({ browserFlag: false, attachSyncer: false, otherAdaptors: { [TIDDLYWEB]: { adaptorClass: class {} } } });
		assert.equal(node.adaptorMod.adaptorClass, undefined);
		assert.equal(node.wiki.getTiddlerText(STATE), undefined);
		node.close();
	});

	for (const backend of BACKENDS) describe('over ' + backend.name, () => {
		test('routes content to tiddlers/, drafts to drafts/, code to snapshot, and ignores ephemeral tiddlers', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk });
			try {
				await tab.flushAndWait();

				// Content (.tid and .json), colliding filenames, ephemeral state, and draft.
				tab.wiki.addTiddler({ title: 'Hello Note', text: 'body text', tags: 'Journal' });
				tab.wiki.addTiddler({ title: 'data.json', type: 'application/json', text: '{"k":1}' });
				tab.wiki.addTiddler({ title: 'photo.png', type: 'image/png', text: 'iVBORw0KGgo=' });
				tab.wiki.addTiddler({ title: 'A/B', text: 'slash' });
				tab.wiki.addTiddler({ title: 'A_B', text: 'underscore' });
				tab.wiki.addTiddler({ title: '$:/StoryList', list: '[[Hello Note]]' });
				tab.wiki.addTiddler({ title: '$:/state/sidebar', text: 'yes' });
				tab.wiki.addTiddler({ title: '$:/temp/volatile', text: 'tmp' });
				tab.wiki.addTiddler({ title: '$:/HistoryList', text: '[]' });
				tab.wiki.addTiddler({ title: "Draft of 'Hello Note'", text: 'editing', 'draft.of': 'Hello Note', 'draft.title': 'Hello Note' });

				await tab.flushAndWait();

				assert.ok(world.files.has('folder/tiddlers/Hello Note.tid'));
				assert.ok(world.files.has('folder/tiddlers/data.json.tid'), 'text of another type than wikitext: a .tid file too');
				assert.ok(world.files.has('folder/tiddlers/photo.png.json'), 'an image in the wiki');
				const allTiddlerFiles = world.filesUnder('folder/tiddlers/');
				assert.ok(allTiddlerFiles.includes('folder/tiddlers/A_B.tid'));
				assert.ok(allTiddlerFiles.includes('folder/tiddlers/A_B_1.tid'));
				assert.equal(world.filesUnder('folder/drafts/').length, 1);

				for (const path of [...allTiddlerFiles, ...world.filesUnder('folder/drafts/')]) {
					const parsed = tab.formatMod.deserializeTiddlerFile(path, world.content(path));
					assert.ok(!parsed.fields.title.startsWith('$:/StoryList'));
					assert.ok(!parsed.fields.title.startsWith('$:/state/'));
					assert.ok(!parsed.fields.title.startsWith('$:/temp/'));
					assert.ok(!parsed.fields.title.startsWith('$:/HistoryList'));
				}

				// Switching a content tiddler from .tid to .json moves it and removes the old file.
				tab.wiki.addTiddler({ title: 'Hello Note', text: 'body text', note: ' a value that a .tid file cannot hold' });
				await tab.flushAndWait();
				assert.equal(world.files.has('folder/tiddlers/Hello Note.tid'), false);
				assert.ok(world.files.has('folder/tiddlers/Hello Note.json'));

				// Deleting draft and content removes their files.
				tab.wiki.deleteTiddler("Draft of 'Hello Note'");
				tab.wiki.deleteTiddler('Hello Note');
				await tab.flushAndWait();
				assert.equal(world.filesUnder('folder/drafts/').length, 0);
				assert.equal(world.files.has('folder/tiddlers/Hello Note.json'), false);

				// Code and snapshot-only edits never write to tiddlers/ or drafts/ and trigger a silent snapshot.
				const snapshotsBefore = tab.autosaves.length;
				tab.wiki.addTiddler({ title: '$:/custom/macro.js', type: 'application/javascript', 'module-type': 'macro', text: 'exports.name = "x";' });
				tab.wiki.addTiddler({ title: '$:/custom/raw', tags: '$:/tags/RawMarkup', text: '<!-- raw -->' });
				tab.wiki.addTiddler({ title: '$:/config/SyncCustom', text: 'val' });
				await tab.flushAndWait();

				assert.ok(tab.autosaves.length > snapshotsBefore, 'code edit triggered immediate snapshot');
				const remaining = world.filesUnder('folder/tiddlers/');
				assert.equal(remaining.some(p => p.includes('macro') || p.includes('raw') || p.includes('SyncCustom')), false);

				// Deleting a code tiddler also triggers a snapshot.
				const snapshotsBeforeDelete = tab.autosaves.length;
				tab.wiki.deleteTiddler('$:/custom/macro.js');
				await tab.flushAndWait();
				assert.ok(tab.autosaves.length > snapshotsBeforeDelete, 'deleting code tiddler triggered immediate snapshot');
			} finally {
				tab.close();
			}
		});

		test('renders <head> manifest via $:/core/save/all after revision-mark, matching stored files', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk });
			try {
				await tab.flushAndWait();
				tab.wiki.addTiddler({ title: 'Alpha', text: 'first note' });
				tab.wiki.addTiddler({ title: "Draft of 'Beta'", text: 'draft note', 'draft.of': 'Beta', 'draft.title': 'Beta' });
				await tab.flushAndWait();

				const fullHtml = tab.wiki.renderTiddler('text/plain', '$:/core/save/all');
				const revIdx = fullHtml.indexOf('name="tw-nativesaver-revision"');
				const manIdx = fullHtml.indexOf('id="nativesaver-tiddlers-manifest"');
				const headEnd = fullHtml.indexOf('</head>');
				assert.ok(revIdx > 0 && manIdx > revIdx && manIdx < headEnd, 'manifest sits inside <head> after revision mark');

				const manifest = tab.formatMod.extractManifest(fullHtml);
				assert.ok(manifest && manifest.version === 1);
				assert.ok(manifest.tiddlers['Alpha.tid']);
				assert.equal(manifest.tiddlers['Alpha.tid'][0], 'Alpha');
				assert.match(manifest.tiddlers['Alpha.tid'][3], /^[0-9a-f]{32}$/);
				const draftEntries = Object.entries(manifest.drafts);
				assert.equal(draftEntries.length, 1);
				assert.equal(draftEntries[0][1][0], "Draft of 'Beta'");
			} finally {
				tab.close();
			}
		});

		test('detects per-tiddler edit conflict, neutralizes conflict copy, and adopts sameContent edits cleanly', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk });
			try {
				await tab.flushAndWait();
				tab.wiki.addTiddler({ title: 'Shared', text: 'v1' });
				await tab.flushAndWait();

				// Simulate another device editing folder/tiddlers/Shared.tid while this tab kept v1.
				world.writeFile('folder/tiddlers/Shared.tid', 'title: Shared\n\nfrom disk v2');

				tab.wiki.addTiddler({ title: 'Shared', text: 'local v2', tags: '$:/tags/PageTemplate PlainTag' });
				await tab.flushAndWait();

				const diskNow = tab.formatMod.deserializeTiddlerFile('Shared.tid', world.content('folder/tiddlers/Shared.tid'));
				assert.equal(diskNow.fields.text, 'from disk v2', 'disk copy is preserved');
				assert.equal(tab.wiki.getTiddlerText('Shared'), 'from disk v2', 'wiki loads disk copy');

				const conflictTitle = tab.wiki.allTitles().find(t => t.startsWith('Shared (conflict '));
				assert.ok(conflictTitle, 'conflict copy created in wiki');
				const copy = tab.wiki.getTiddler(conflictTitle);
				assert.equal(copy.fields['conflict-of'], 'Shared');
				assert.equal(copy.fields.text, 'local v2');
				assert.equal(copy.fields['conflict-tags'], '$:/tags/PageTemplate');
				assert.deepEqual(copy.fields.tags, ['PlainTag']);
				assert.ok(tab.alerts().length >= 1, 'alert displayed for conflict');

				// Also test makeConflictCopy neutralization for module-type / plugin-type directly.
				const codeCopy = tab.conflictsMod.makeConflictCopy(
					new $tw.Tiddler({ title: '$:/my/mod', 'module-type': 'macro', 'plugin-type': 'theme', tags: '$:/tags/StartupAction UserTag', text: 'x' }),
					() => false,
					new Date('2026-12-11T15:02:31Z')
				);
				assert.equal(codeCopy.fields['module-type'], undefined);
				assert.equal(codeCopy.fields['plugin-type'], undefined);
				assert.equal(codeCopy.fields['conflict-module-type'], 'macro');
				assert.equal(codeCopy.fields['conflict-plugin-type'], 'theme');
				assert.equal(codeCopy.fields['conflict-tags'], '$:/tags/StartupAction');
				assert.deepEqual(codeCopy.fields.tags, ['UserTag']);

				// Bookkeeping-only difference (modified/revision changed on disk) produces no conflict copy.
				const beforeCount = tab.wiki.allTitles().filter(t => t.includes('(conflict ')).length;
				world.writeFile('folder/tiddlers/Shared.tid', 'title: Shared\nmodified: 20261211000000000\nrevision: external-rev\n\nfrom disk v2');
				tab.wiki.addTiddler({ title: 'Shared', modified: '20261211120000000', text: 'from disk v2' });
				await tab.flushAndWait();
				const afterCount = tab.wiki.allTitles().filter(t => t.includes('(conflict ')).length;
				assert.equal(afterCount, beforeCount, 'no new conflict copy for sameContent');
			} finally {
				tab.close();
			}
		});

		// Code is in the wiki file only: no file of its own has it.
		const CODE = { title: 'MyStartup', tags: '$:/tags/StartupAction', text: '<$action-setfield $tiddler=a text=b/>' };

		test('asks before closing with a code edit that is not in the wiki file, with automatic saving disabled', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: [{ title: '$:/config/AutoSave', text: 'no' }] });
			const save = async () => {
				tab.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
				await tab.flushAndWait();
			};
			const inWikiFile = () => world.content('folder/wiki.html').includes(CODE.title);
			try {
				await tab.flushAndWait();
				await save();
				tab.wiki.addTiddler({ title: 'Text', text: 'x' });
				await tab.flushAndWait();
				assert.equal(tab.runUnloadTasks().messages.length, 0, 'an edit of content is in its file');

				tab.wiki.addTiddler(CODE);
				await tab.flushAndWait();
				assert.equal(inWikiFile(), false);
				assert.equal(tab.runUnloadTasks().messages.length, 1);

				await save();
				assert.equal(inWikiFile(), true);
				assert.equal(tab.runUnloadTasks().messages.length, 0, 'saved');

				tab.wiki.deleteTiddler(CODE.title);
				await tab.flushAndWait();
				assert.equal(tab.runUnloadTasks().messages.length, 1, 'deleted, but still in the wiki file');
			} finally {
				tab.close();
			}
		});

		test('with automatic saving disabled, a wiki opened for the first time with its folder closes without a question, until something is edited', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: [{ title: '$:/config/AutoSave', text: 'no' }, { title: 'Text', text: 'x' }] });
			const save = async () => {
				tab.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
				await tab.flushAndWait();
			};
			try {
				await tab.flushAndWait();
				await until(() => world.files.has('folder/tiddlers/Text.tid'), 'the files');
				await tab.flushAndWait();
				assert.equal(tab.runUnloadTasks().messages.length, 0, 'nothing was edited');
				tab.wiki.addTiddler({ title: 'Text', text: 'edited' });
				await tab.flushAndWait();
				// The click that gives access to the folder saves the wiki file. Over http, it has no
				// manifest yet, and the next opening would show the old text.
				assert.equal(tab.runUnloadTasks().messages.length, onDisk ? 0 : 1);
				await save();
				assert.equal(tab.runUnloadTasks().messages.length, 0, 'saved');
				tab.wiki.addTiddler({ title: 'Text', text: 'edited again' });
				await tab.flushAndWait();
				assert.equal(tab.runUnloadTasks().messages.length, 0, 'an edit of content is in its file');
				tab.wiki.addTiddler(CODE);
				await tab.flushAndWait();
				assert.equal(tab.runUnloadTasks().messages.length, 1);
			} finally {
				tab.close();
			}
		});

		if (backend.name !== 'folder handle') {
			test('with automatic saving disabled, a change after the files were first written: asks before closing, as the next opening would not read them', async () => {
				const loadFiles = tab => tab.tw.rootWidget.dispatchEvent({ type: 'nst-load-files' });
				const edit = tab => tab.wiki.addTiddler({ title: 'Text', text: 'edited' });
				const whileOpening = after => tab => {
					const { openFolder } = tab.adaptor;
					tab.adaptor.openFolder = async function(...args) {
						const result = await openFolder.apply(this, args);
						after(tab);
						return result;
					};
				};
				for (const [what, change, { files = {}, opening = () => {} } = {}] of [
					['a deletion', tab => tab.wiki.deleteTiddler('Text')],
					['an edit before the files are written', () => {}, { opening: edit }],
					['an edit while the files are written', () => {}, { opening: whileOpening(edit) }],
					['files loaded that differ', loadFiles, { files: { 'folder/tiddlers/Text.tid': 'title: Text\n\nin the file' } }]
				]) {
					const { world, url } = backend.makeWorld(made => {
						made.dirs.add('folder/tiddlers');
						Object.entries(files).forEach(([path, text]) => made.writeFile(path, text));
					});
					const tab = openAdaptorTab({ world, url, tiddlers: [{ title: '$:/config/AutoSave', text: 'no' }, { title: 'Text', text: 'x' }] });
					try {
						opening(tab);
						await tab.flushAndWait();
						change(tab);
						await until(() => tab.adaptor.isActive() && tab.adaptor.isReady(), 'the files');
						await tab.flushAndWait();
						assert.ok(!tab.formatMod.extractManifest(world.content('folder/wiki.html')), what);
						assert.equal(tab.runUnloadTasks().messages.length, 1, what);
						tab.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
						await tab.flushAndWait();
						assert.equal(tab.runUnloadTasks().messages.length, 0, what + ', saved');
					} finally {
						tab.close();
					}
				}
			});
		}

		for (const [what, code, draft] of [['code edited', true, false], ['a draft typed', false, true]]) {
			test(`with automatic saving disabled, ${what} while the wiki file is written: asks before closing only with the code`, async () => {
				const { world, url, onDisk } = backend.makeWorld();
				const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: [{ title: '$:/config/AutoSave', text: 'no' }] });
				const save = () => tab.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
				const inWikiFile = () => world.content('folder/wiki.html').includes(CODE.title);
				try {
					await tab.flushAndWait();
					save();
					await tab.flushAndWait();
					if (!code) {
						tab.wiki.addTiddler(CODE);
						await tab.flushAndWait();
					}
					world.answerDelayMs = world.writeDelayMs = 100;
					const lastSaved = () => tab.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields['last-saved'];
					const before = lastSaved();
					save();
					await sleep(10);
					if (code) {
						tab.wiki.addTiddler(CODE);
					}
					if (draft) {
						tab.wiki.addTiddler({ title: "Draft of 'Note'", text: 'typed meanwhile', 'draft.of': 'Note', 'draft.title': 'Note' });
					}
					await until(() => lastSaved() !== before, 'the save');
					world.answerDelayMs = world.writeDelayMs = 0;
					await tab.flushAndWait();
					assert.equal(inWikiFile(), !code);
					assert.equal(tab.runUnloadTasks().messages.length, code ? 1 : 0);

					save();
					await tab.flushAndWait();
					assert.equal(inWikiFile(), true);
					assert.equal(tab.runUnloadTasks().messages.length, 0, 'saved');
				} finally {
					tab.close();
				}
			});
		}

		test('with automatic saving disabled, a setting typed just before "Save": nothing to ask once it is saved, though the syncer takes it up later', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: [{ title: '$:/config/AutoSave', text: 'no' }] });
			const type = text => tab.wiki.addTiddler({ title: '$:/config/nativesaver-files/folder', text });
			try {
				await tab.flushAndWait();
				tab.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
				await tab.flushAndWait();
				tab.syncer.throttleInterval = 300;
				let taken = 0;
				const run = tab.adaptor.saveTiddler;
				tab.adaptor.saveTiddler = function(tiddler, ...rest) {
					taken += tiddler.fields.title === '$:/config/nativesaver-files/folder' ? 1 : 0;
					return run.call(this, tiddler, ...rest);
				};
				type('im');
				await until(() => taken === 1, 'the first change');
				type('images');
				await sleep(30);
				tab.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
				await until(() => world.content('folder/wiki.html').includes('"images"'), 'the save');
				assert.equal(taken, 1, 'the syncer waits');
				await until(() => taken === 2, 'the second change');
				await tab.flushAndWait();
				assert.equal(tab.runUnloadTasks().messages.length, 0, 'the wiki file has it');

				tab.syncer.throttleInterval = 10;
				tab.wiki.addTiddler({ title: 'Text', text: 'x' });
				await tab.flushAndWait();
				assert.equal(tab.runUnloadTasks().messages.length, 0, 'an edit of content is in its file');
				type('pictures');
				await tab.flushAndWait();
				assert.equal(tab.runUnloadTasks().messages.length, 1, 'not saved');
			} finally {
				tab.close();
			}
		});

		test('asks before closing with a code edit that no automatic save could write to the wiki file', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk });
			try {
				await tab.flushAndWait();
				tab.wiki.addTiddler(CODE);
				await until(() => world.content('folder/wiki.html').includes(CODE.title), 'the automatic save');
				await tab.flushAndWait();
				assert.equal(tab.runUnloadTasks().messages.length, 0, 'saved');

				world.failWritesTo.add('folder/wiki.html');
				world.answerWith = (method, path) => (method === 'PUT' && path === 'wiki.html' ? { status: 500, headers: {} } : null);
				tab.wiki.addTiddler({ ...CODE, title: 'MyOther' });
				await tab.flushAndWait();
				assert.equal(world.content('folder/wiki.html').includes('MyOther'), false);
				assert.equal(tab.runUnloadTasks().messages.length, 1);
				const tried = tab.autosaves.length;
				tab.browser.hidePage();
				await tab.flushAndWait();
				assert.equal(tab.autosaves.length, tried + 1, 'tried once as the tab is hidden, not without end');
				tab.browser.showPage();

				world.failWritesTo.clear();
				world.answerWith = null;
				tab.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
				await tab.flushAndWait();
				assert.equal(world.content('folder/wiki.html').includes('MyOther'), true);
				assert.equal(tab.runUnloadTasks().messages.length, 0);
			} finally {
				tab.close();
			}
		});

		// A tab with the notes in their files and in the wiki file, and the wiki file as saved from
		// it by `edit` in another browser, on another computer.
		const savedElsewhere = async (edit, { pickers = false } = {}) => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: ['Edited', 'Deleted', 'Here', 'Other'].map(title => ({ title, text: 'first' })) });
			await tab.flushAndWait();
			assert.equal(await tab.folderMod.saveSnapshot(), true);
			await tab.flushAndWait();
			const html = world.content('folder/wiki.html');
			assert.ok(tab.formatMod.extractManifest(html).snapshot, 'the wiki file and the files agree');
			const elsewhere = openAdaptorTab({ world: new World(), url: 'file:///home/me/folder/wiki.html', pickers, tiddlers: storeOf(html), manifestHtml: html });
			try {
				await sleep(20);
				edit(elsewhere.wiki, world);
				await sleep(20);
				assert.equal(elsewhere.adaptor.isActive(), false);
				const saved = elsewhere.renderHtml().replace('content="rev-snap"', 'content="rev-elsewhere"');
				const manifest = elsewhere.formatMod.extractManifest(saved);
				assert.ok(manifest && !manifest.snapshot, 'saved without the files');
				world.writeFile('folder/wiki.html', saved);
				return { world, tab, saved };
			} finally {
				elsewhere.close();
			}
		};
		const snapshotAfterEdit = async tab => {
			tab.wiki.addTiddler({ title: 'Here', text: 'edited here' });
			await tab.flushAndWait();
			tab.browser.hidePage();
			await tab.flushAndWait();
		};
		const saverState = tab => tab.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields.state;

		for (const [what, edit] of [
			['an edit', wiki => wiki.addTiddler({ title: 'Edited', text: 'in Firefox' })],
			['a new tiddler', wiki => wiki.addTiddler({ title: 'New', text: 'in Firefox' })],
			['a deletion', wiki => wiki.deleteTiddler('Deleted')]
		]) {
			test('a background save does not replace a wiki file saved elsewhere, without the files, with ' + what, async () => {
				const { world, tab, saved } = await savedElsewhere(edit);
				try {
					await snapshotAfterEdit(tab);
					assert.ok(world.content('folder/wiki.html') === saved, 'the wiki file is as it was saved elsewhere');
					assert.equal(saverState(tab), 'conflict');
					assert.deepEqual(world.modals, [], 'nothing opens for a background save');

					await until(() => tab.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields['can-combine'] === 'yes', 'the lists');
					await tab.saver.combine();
					await tab.flushAndWait();
					assert.equal(saverState(tab), 'ready');
					assert.equal(tab.wiki.getTiddlerText('Here'), 'edited here');
					assert.deepEqual([tab.wiki.getTiddlerText('Edited'), tab.wiki.getTiddlerText('New'), tab.wiki.tiddlerExists('Deleted')], [
						what === 'an edit' ? 'in Firefox' : 'first', what === 'a new tiddler' ? 'in Firefox' : undefined, what !== 'a deletion'
					]);
					assert.equal(world.files.has('folder/tiddlers/Deleted.tid'), what !== 'a deletion');
					assert.equal(world.files.has('folder/tiddlers/New.tid'), what === 'a new tiddler');
				} finally {
					tab.close();
				}
			});
		}

		test('a background save replaces a wiki file saved elsewhere whose changes are all in the tiddler files', async () => {
			const { world, tab } = await savedElsewhere((wiki, folder) => {
				// As another computer does, whose files come with the wiki file by a sync tool.
				wiki.addTiddler({ title: 'Edited', text: 'on a laptop' });
				folder.writeFile('folder/tiddlers/Edited.tid', 'title: Edited\n\non a laptop');
				wiki.addTiddler({ title: 'New', text: 'on a laptop' });
				folder.writeFile('folder/tiddlers/New.tid', 'title: New\n\non a laptop');
				wiki.deleteTiddler('Deleted');
				folder.files.delete('folder/tiddlers/Deleted.tid');
			});
			try {
				await snapshotAfterEdit(tab);
				assert.equal(saverState(tab), 'ready');
				assert.match(world.content('folder/wiki.html'), /edited here/);
				assert.match(world.content('folder/tiddlers/Edited.tid'), /on a laptop/);
			} finally {
				tab.close();
			}
		});

		test('a background save that failed does not stop the later ones', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk });
			try {
				await tab.flushAndWait();
				world.failWritesTo.add('folder/wiki.html');
				world.answerWith = (method, path) => (method === 'PUT' && path === 'wiki.html' ? { status: 500, headers: {} } : null);
				tab.wiki.addTiddler({ title: 'Here', text: 'edited' });
				await tab.flushAndWait();
				assert.equal(await tab.folderMod.saveSnapshot(), false);
				assert.equal(saverState(tab), 'error');

				tab.browser.hidePage();
				await tab.flushAndWait();
				assert.equal(saverState(tab), 'error');
				const tried = tab.autosaves.length;
				await sleep(60);
				assert.equal(tab.autosaves.length, tried, 'not tried without end');

				world.failWritesTo.clear();
				world.answerWith = null;
				tab.browser.hidePage();
				await tab.flushAndWait();
				assert.equal(saverState(tab), 'ready');
				assert.match(world.content('folder/wiki.html'), /edited/);
				assert.deepEqual(world.modals, []);
			} finally {
				tab.close();
			}
		});

		// The page changes the tiddler again while its file is read and the copy is written, or
		// while the save waits for the lock of the wiki file.
		for (const { what, elsewhere, first, title, copies } of [
			{ what: 'an edit made while an earlier one is saved over a file changed elsewhere', elsewhere: 'from Git', first: 'one', title: 'from Git', copies: ['one', 'one, two'] },
			{ what: 'an edit made while an earlier one is saved over a file deleted elsewhere', elsewhere: null, first: 'one', title: undefined, copies: ['one', 'one, two'] },
			{ what: 'a tiddler created again while its file, changed elsewhere, is not deleted', elsewhere: 'from Git', first: null, title: 'from Git', copies: ['one, two'] }
		]) {
			test(`keeps as a conflict copy ${what}`, async () => {
				const { world, url, onDisk } = backend.makeWorld();
				const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Todo', text: '' }] });
				try {
					await tab.flushAndWait();
					if (elsewhere) {
						world.writeFile('folder/tiddlers/Todo.tid', 'title: Todo\n\n' + elsewhere);
					} else {
						world.files.delete('folder/tiddlers/Todo.tid');
					}
					const release = onDisk ? world.holdLocks() : () => { world.answerDelayMs = 0; };
					world.answerDelayMs = 60;
					if (first) {
						tab.wiki.addTiddler({ title: 'Todo', text: first });
					} else {
						tab.wiki.deleteTiddler('Todo');
					}
					await until(() => tab.syncer.numTasksInProgress > 0, 'the save or the deletion under way');
					tab.wiki.addTiddler({ title: 'Todo', text: 'one, two' });
					await sleep(10);
					release();
					await tab.flushAndWait();

					assert.equal(tab.wiki.getTiddlerText('Todo'), title, 'the page has what the folder has');
					const kept = tab.wiki.allTitles().filter(t => t.startsWith('Todo (conflict '));
					assert.deepEqual(kept.map(t => tab.wiki.getTiddlerText(t)).sort(), copies);
					for (const copy of kept) {
						const { file } = tab.storeMod.getStore(tab.wiki).get('tiddlers', copy);
						assert.ok(world.content('folder/tiddlers/' + file).endsWith('\n\n' + tab.wiki.getTiddlerText(copy)), copy + ' has its file');
					}
				} finally {
					tab.close();
				}
			});
		}

		test('tracks draft base revisions across commits, cancels, and renames, and detects external deletes', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk });
			try {
				await tab.flushAndWait();
				tab.wiki.addTiddler({ title: 'Doc', text: 'base v1' });
				await tab.flushAndWait();

				// 1. Open draft at base v1, external change to base v2 on disk, commit draft -> conflict against v1!
				tab.wiki.addTiddler({ title: "Draft of 'Doc'", text: 'draft edit', 'draft.of': 'Doc', 'draft.title': 'Doc' });
				await tab.flushAndWait();
				world.writeFile('folder/tiddlers/Doc.tid', 'title: Doc\n\ndisk v2 while drafting');

				tab.wiki.addTiddler({ title: 'Doc', text: 'draft edit' });
				tab.wiki.deleteTiddler("Draft of 'Doc'");
				await tab.flushAndWait();

				assert.equal(tab.wiki.getTiddlerText('Doc'), 'disk v2 while drafting');
				assert.ok(tab.wiki.allTitles().some(t => t.startsWith('Doc (conflict ')), 'draft commit detected stale base hash');

				// 2. Cancelling a draft discards its base revision; clean edit afterward succeeds without conflict.
				tab.wiki.addTiddler({ title: "Draft of 'Doc'", text: 'abandoned', 'draft.of': 'Doc', 'draft.title': 'Doc' });
				await tab.flushAndWait();
				tab.wiki.deleteTiddler("Draft of 'Doc'");
				await tab.flushAndWait();
				assert.equal(world.filesUnder('folder/drafts/').length, 0);

				tab.wiki.addTiddler({ title: 'Doc', text: 'clean v3' });
				await tab.flushAndWait();
				assert.ok(world.content('folder/tiddlers/Doc.tid').includes('clean v3'));

				// 3. Renaming Old -> New via draft when Old.tid changed externally refuses to delete Old.tid and restores disk Old.
				tab.wiki.addTiddler({ title: 'Old', text: 'old v1' });
				await tab.flushAndWait();
				tab.wiki.addTiddler({ title: "Draft of 'Old'", text: 'renamed body', 'draft.of': 'Old', 'draft.title': 'New' });
				await tab.flushAndWait();
				world.writeFile('folder/tiddlers/Old.tid', 'title: Old\n\nexternal update on Old');

				tab.wiki.addTiddler({ title: 'New', text: 'renamed body' });
				tab.wiki.deleteTiddler("Draft of 'Old'");
				tab.wiki.deleteTiddler('Old');
				await tab.flushAndWait();

				assert.ok(world.files.has('folder/tiddlers/Old.tid'), 'Old.tid preserved when externally changed');
				assert.equal(tab.wiki.getTiddlerText('Old'), 'external update on Old');
				assert.ok(world.files.has('folder/tiddlers/New.tid'), 'New.tid written');
				assert.ok(tab.alerts().length >= 2);

				// 4. Local edit when file was deleted externally: saves conflict copy, removes deleted title from wiki.
				tab.wiki.addTiddler({ title: 'EphemeralDisk', text: 'v1' });
				await tab.flushAndWait();
				world.files.delete('folder/tiddlers/EphemeralDisk.tid');
				tab.wiki.addTiddler({ title: 'EphemeralDisk', text: 'edited after external delete' });
				await tab.flushAndWait();

				assert.equal(tab.wiki.tiddlerExists('EphemeralDisk'), false, 'deleted title removed from wiki');
				assert.equal(world.files.has('folder/tiddlers/EphemeralDisk.tid'), false, 'no resurrected original file');
				const delCopy = tab.wiki.allTitles().find(t => t.startsWith('EphemeralDisk (conflict '));
				assert.ok(delCopy, 'user edit preserved as conflict copy');
				assert.equal(tab.wiki.getTiddlerText(delCopy), 'edited after external delete');

				// 5. Local delete when file changed on disk: refuses to delete disk file and restores disk content.
				tab.wiki.addTiddler({ title: 'ToDelete', text: 'v1' });
				await tab.flushAndWait();
				world.writeFile('folder/tiddlers/ToDelete.tid', 'title: ToDelete\n\nkept from other device');
				tab.wiki.deleteTiddler('ToDelete');
				await tab.flushAndWait();

				assert.ok(world.files.has('folder/tiddlers/ToDelete.tid'));
				assert.equal(tab.wiki.getTiddlerText('ToDelete'), 'kept from other device');
			} finally {
				tab.close();
			}
		});

		test('reconciles sync-tool conflicted copies and cleans up duplicate identical files', async () => {
			const { world, url, onDisk } = backend.makeWorld(w => {
				w.dirs.add('folder/tiddlers');
				w.writeFile('folder/tiddlers/Note.tid', 'title: Note\n\ncanonical text');
				w.writeFile("folder/tiddlers/Note (Laptop's conflicted copy 2026-12-11).tid", 'title: Note\n\ndropbox conflict');
				w.writeFile('folder/tiddlers/Other.tid', 'title: Other\n\nother text');
				w.writeFile('folder/tiddlers/Other.sync-conflict-20261211-150231-DEV1.tid', 'title: Other\n\nsyncthing conflict');
				w.writeFile('folder/tiddlers/Same.tid', 'title: Same\n\nsame body');
				w.writeFile('folder/tiddlers/Same (SFConflict user@example 2026-12-11).tid', 'title: Same\nmodified: 20261211120000000\n\nsame body');
				// Arbitrary second filename deserializing to an already-claimed title.
				w.writeFile('folder/tiddlers/Extra-copy.tid', 'title: Note\n\narbitrary duplicate');
			});

			const tab = openAdaptorTab({
				world,
				url,
				autoPick: onDisk,
				tiddlers: [
					{ title: 'Note', text: 'canonical text' },
					{ title: 'Other', text: 'other text' },
					{ title: 'Same', text: 'same body' }
				]
			});
			try {
				await tab.flushAndWait();

				const filesNow = world.filesUnder('folder/tiddlers/');
				assert.equal(filesNow.some(p => p.includes('conflicted copy') || p.includes('sync-conflict') || p.includes('SFConflict') || p.endsWith('Extra-copy.tid')), false, 'raw sync conflict files removed after conversion');
				assert.equal(tab.wiki.getTiddlerText('Note'), 'canonical text');
				assert.equal(tab.wiki.getTiddlerText('Other'), 'other text');

				const noteConflicts = tab.wiki.allTitles().filter(t => t.startsWith('Note (conflict '));
				assert.equal(noteConflicts.length, 2, 'both Note conflict files preserved as separate conflict tiddlers');
				const otherConflicts = tab.wiki.allTitles().filter(t => t.startsWith('Other (conflict '));
				assert.equal(otherConflicts.length, 1);
				const sameConflicts = tab.wiki.allTitles().filter(t => t.startsWith('Same (conflict '));
				assert.equal(sameConflicts.length, 0, 'identical sameContent duplicate removed silently');
				assert.ok(tab.alerts().length >= 1);
			} finally {
				tab.close();
			}
		});
	});

	for (const backend of BACKENDS) describe('turning on and off, over ' + backend.name, () => {
		// The wiki file as last saved, by a silent snapshot or by the save after picking the folder.
		const lastSnapshot = tab => {
			const saved = tab.world.content('folder/wiki.html');
			return typeof saved === 'string' ? saved : new TextDecoder().decode(saved);
		};
		const savedWithManifest = tab => until(() => tab.formatMod.extractManifest(lastSnapshot(tab)), 'snapshot carrying the manifest');
		const OPEN_SCRIPT = 'id="nativesaver-tiddlers-open"';
		const titlesIn = section => Object.values(section).map(entry => entry[0]).sort();

		test('turning on writes every content tiddler and draft, then a snapshot carrying the manifest', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({
				world, url, autoPick: onDisk,
				tiddlers: [
					{ title: 'A', text: 'alpha' },
					{ title: 'B', type: 'image/png', text: 'iVBORw0KGgo=' },
					{ title: "Draft of 'A'", text: 'alpha edit', 'draft.of': 'A', 'draft.title': 'A' },
					{ title: '$:/config/SyncCustom', text: 'stays in the HTML' }
				]
			});
			try {
				await tab.flushAndWait();
				await savedWithManifest(tab);
				assert.equal(tab.wiki.tiddlerExists(LOAD_FILES_STATE), false, 'nothing to ask');
				assert.ok(world.content('folder/tiddlers/A.tid').includes('alpha'));
				assert.ok(world.files.has('folder/tiddlers/B.json'));
				assert.deepEqual(world.filesUnder('folder/tiddlers/').sort(), ['folder/tiddlers/A.tid', 'folder/tiddlers/B.json'], 'settings and code stay in the HTML');
				assert.equal(world.filesUnder('folder/drafts/').length, 1);
				const manifest = tab.formatMod.extractManifest(lastSnapshot(tab));
				assert.deepEqual(titlesIn(manifest.tiddlers), ['A', 'B']);
				assert.deepEqual(titlesIn(manifest.drafts), ["Draft of 'A'"]);
				assert.ok(manifest.snapshot, 'snapshot stamp');
				assert.ok(lastSnapshot(tab).includes(OPEN_SCRIPT));
			} finally {
				tab.close();
			}
		});

		test('an export cut short resumes at the next opening, keeping the files already written', async () => {
			const { world, url, onDisk } = backend.makeWorld(w => {
				w.dirs.add('folder/tiddlers');
				w.writeFile('folder/tiddlers/A.tid', 'title: A\n\nalpha');
			});
			const writtenBefore = world.files.get('folder/tiddlers/A.tid').mtime;
			const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: [{ title: 'A', text: 'alpha' }, { title: 'B', text: 'beta' }] });
			try {
				await tab.flushAndWait();
				await savedWithManifest(tab);
				assert.equal(tab.wiki.tiddlerExists(LOAD_FILES_STATE), false, 'files holding the wiki\'s tiddlers need no question');
				assert.equal(world.files.get('folder/tiddlers/A.tid').mtime, writtenBefore, 'A.tid not written again');
				assert.ok(world.content('folder/tiddlers/B.tid').includes('beta'));
				assert.deepEqual(titlesIn(tab.formatMod.extractManifest(lastSnapshot(tab)).tiddlers), ['A', 'B']);
			} finally {
				tab.close();
			}
		});

		const seedNodeFolder = w => {
			w.dirs.add('folder/tiddlers');
			w.writeFile('folder/tiddlers/Note.tid', 'title: Note\n\ndisk note');
			w.writeFile('folder/tiddlers/FromNode.tid', 'title: FromNode\n\nfrom node');
			w.writeFile('folder/tiddlers/Same.tid', 'title: Same\n\nsame body');
		};
		const wikiTiddlers = [
			{ title: 'Note', text: 'wiki note' },
			{ title: 'Same', text: 'same body' },
			{ title: 'Local', text: 'local only' }
		];

		test('a folder with other tiddler files asks first; "Load" lets the files win and keeps the wiki\'s versions as conflict copies', async () => {
			const { world, url, onDisk } = backend.makeWorld(seedNodeFolder);
			const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: wikiTiddlers });
			try {
				await tab.flushAndWait();
				assert.equal(tab.wiki.getTiddler(LOAD_FILES_STATE).fields.count, '2', 'Note and FromNode would change the wiki');
				assert.equal(tab.adaptor.isActive(), false);
				assert.equal(world.files.has('folder/tiddlers/Local.tid'), false, 'nothing written before the answer');
				assert.equal(tab.wiki.getTiddlerText('Note'), 'wiki note');

				await loadFolderFiles(tab);
				await savedWithManifest(tab);
				assert.equal(tab.wiki.tiddlerExists(LOAD_FILES_STATE), false);
				assert.equal(tab.wiki.getTiddlerText('Note'), 'disk note');
				assert.equal(tab.wiki.getTiddlerText('FromNode'), 'from node');
				const copies = tab.wiki.allTitles().filter(t => t.startsWith('Note (conflict '));
				assert.equal(copies.length, 1);
				assert.equal(tab.wiki.getTiddlerText(copies[0]), 'wiki note');
				assert.equal(world.content('folder/tiddlers/Note.tid'), 'title: Note\n\ndisk note', 'the file is not written over');
				assert.ok(world.content('folder/tiddlers/Local.tid').includes('local only'));
				assert.ok(world.filesUnder('folder/tiddlers/Note (conflict ').length === 1, 'the conflict copy has a file too');
				assert.ok(tab.alerts().length >= 1);
				const manifest = tab.formatMod.extractManifest(lastSnapshot(tab));
				assert.deepEqual(titlesIn(manifest.tiddlers), ['FromNode', 'Local', 'Note', copies[0], 'Same'].sort());
			} finally {
				tab.close();
			}
		});

		test('"Load" replaces no code of the wiki by a file with the same title, and such a file is not counted', async () => {
			const STARTUP = { title: 'Startup', tags: '$:/tags/StartupAction', text: '<$action-navigate $to="Home"/>' };
			const seedStartup = w => {
				w.dirs.add('folder/tiddlers');
				w.writeFile('folder/tiddlers/Startup.tid', 'title: Startup\n\na note from another wiki');
			};
			const seedBoth = w => {
				seedStartup(w);
				w.writeFile('folder/tiddlers/Note.tid', 'title: Note\n\ndisk note');
			};
			// With the startup action's file alone, there is nothing to ask.
			for (const [seed, count] of [[seedBoth, '1'], [seedStartup, null]]) {
				const { world, url, onDisk } = backend.makeWorld(seed);
				const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: [STARTUP, { title: 'Local', text: 'local only' }] });
				try {
					await tab.flushAndWait();
					const asked = tab.wiki.getTiddler(LOAD_FILES_STATE);
					if (asked) {
						await loadFolderFiles(tab);
					}
					await savedWithManifest(tab);
					const startup = tab.wiki.getTiddler('Startup');
					assert.deepEqual([startup.fields.text, startup.fields.tags], [STARTUP.text, [STARTUP.tags]], 'the startup action stays');
					assert.equal(world.content('folder/tiddlers/Startup.tid'), 'title: Startup\n\na note from another wiki', 'and the file is left as it is');
					assert.equal(asked ? asked.fields.count : null, count, 'the files that would change the wiki');
					assert.equal(tab.wiki.getTiddlerText('Note'), count ? 'disk note' : undefined);
					assert.deepEqual(titlesIn(tab.formatMod.extractManifest(lastSnapshot(tab)).tiddlers), count ? ['Local', 'Note'] : ['Local']);
					assert.equal(tab.alerts().length, 0);
				} finally {
					tab.close();
				}
			}
		});

		test('"Keep the wiki\'s" writes nothing to the folder for this visit, and the next opening asks again', async () => {
			const { world, url, onDisk } = backend.makeWorld(seedNodeFolder);
			const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: wikiTiddlers });
			try {
				await tab.flushAndWait();
				assert.ok(tab.wiki.tiddlerExists(LOAD_FILES_STATE));
				tab.tw.rootWidget.dispatchEvent({ type: 'nst-keep-wiki' });
				await tab.flushAndWait();
				assert.equal(tab.wiki.tiddlerExists(LOAD_FILES_STATE), false);
				assert.equal(tab.adaptor.isActive(), false);

				tab.wiki.addTiddler({ title: 'Later', text: 'after keeping' });
				tab.wiki.addTiddler({ title: 'Note', text: 'wiki note 2' });
				await tab.flushAndWait();
				await until(() => lastSnapshot(tab).includes('after keeping'), 'edits saved in the HTML');
				assert.ok(lastSnapshot(tab).includes('after keeping'));
				assert.equal(tab.formatMod.extractManifest(lastSnapshot(tab)), null, 'no manifest before the folder is loaded');
				assert.deepEqual(world.filesUnder('folder/tiddlers/').sort(), ['folder/tiddlers/FromNode.tid', 'folder/tiddlers/Note.tid', 'folder/tiddlers/Same.tid']);
				assert.equal(world.content('folder/tiddlers/Note.tid'), 'title: Note\n\ndisk note');
			} finally {
				tab.close();
			}

			const next = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: wikiTiddlers });
			try {
				await next.flushAndWait();
				assert.equal(next.wiki.getTiddler(LOAD_FILES_STATE).fields.count, '2', 'asks again');
			} finally {
				next.close();
			}
		});

		// A folder as TiddlyWiki on Node.js writes it: an image beside its .meta file, a tiddler
		// filed in a subfolder, or tiddlywiki.files. The plugin reads none of them, and would
		// write a second file for each tiddler of the wiki that such a file holds.
		const FILES_STATE = '$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state';
		const stateOf = tab => {
			const tiddler = tab.wiki.getTiddler(FILES_STATE);
			return tiddler ? [tiddler.fields.text, tiddler.fields.file] : [];
		};
		const NODE_FOLDERS = [
			{
				name: 'a file with a .meta file beside it', unreadable: 'photo.png.meta',
				seed: w => {
					w.writeFile('folder/tiddlers/photo.png', 'PNG');
					w.writeFile('folder/tiddlers/photo.png.meta', 'title: photo.png\ntype: image/png\n');
				},
				tiddler: { title: 'photo.png', type: 'image/png', text: 'iVBORw0KGgo=' }
			},
			{
				name: 'a subfolder', unreadable: 'journal',
				seed: w => {
					w.dirs.add('folder/tiddlers/journal');
					w.writeFile('folder/tiddlers/journal/Today.tid', 'title: Today\n\ntoday');
				},
				tiddler: { title: 'Today', text: 'today' }
			},
			{
				name: 'tiddlywiki.files', unreadable: 'tiddlywiki.files',
				seed: w => {
					w.writeFile('folder/tiddlers/tiddlywiki.files', '{"tiddlers":[{"file":"today.txt","fields":{"title":"Today"}}]}');
					w.writeFile('folder/tiddlers/today.txt', 'today');
				},
				tiddler: { title: 'Today', text: 'today' }
			}
		];
		const seedNodeWiki = extra => w => {
			w.dirs.add('folder/tiddlers');
			w.writeFile('folder/tiddlers/Note.tid', 'title: Note\n\na note');
			extra(w);
		};

		for (const nodeFolder of NODE_FOLDERS) {
			test(`a folder of TiddlyWiki on Node.js, with ${nodeFolder.name}, is left as it is, and the settings are told`, async () => {
				const { world, url, onDisk } = backend.makeWorld(seedNodeWiki(nodeFolder.seed));
				const before = world.filesUnder('folder/').sort();
				const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Note', text: 'a note' }, nodeFolder.tiddler] });
				try {
					await tab.flushAndWait();
					await until(() => stateOf(tab)[0] !== 'wait', 'the folder reached');
					await tab.flushAndWait();
					assert.deepEqual(world.filesUnder('folder/').filter(file => file !== 'folder/wiki.html').sort(), before.filter(file => file !== 'folder/wiki.html'), 'no second file for a tiddler that Node.js keeps its own way');
					assert.deepEqual(stateOf(tab), ['node', nodeFolder.unreadable]);
					assert.equal(tab.adaptor.isActive(), false);
					assert.equal(tab.wiki.tiddlerExists(LOAD_FILES_STATE), false, 'no question about files to load');
					assert.equal(tab.alerts().length, 0);

					tab.wiki.addTiddler({ title: 'Later', text: 'after the check' });
					await tab.flushAndWait();
					await until(() => lastSnapshot(tab).includes('after the check'), 'edits saved in the HTML');
					assert.equal(tab.formatMod.extractManifest(lastSnapshot(tab)), null, 'no manifest');
					assert.deepEqual(world.filesUnder('folder/tiddlers/').sort(), before.filter(file => file.startsWith('folder/tiddlers/')), 'the folder stays as it was');
					assert.deepEqual(stateOf(tab), ['node', nodeFolder.unreadable]);
				} finally {
					tab.close();
				}
			});
		}

		test('the hidden folder of a sync tool in tiddlers does not stop the plugin', async () => {
			const { world, url, onDisk } = backend.makeWorld(seedNodeWiki(w => {
				w.dirs.add('folder/tiddlers/.stfolder');
				w.writeFile('folder/tiddlers/.stfolder/marker', '');
			}));
			const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Note', text: 'a note' }, { title: 'B', text: 'beta' }] });
			try {
				await tab.flushAndWait();
				await savedWithManifest(tab);
				assert.deepEqual(stateOf(tab), ['yes', undefined]);
				assert.ok(world.content('folder/tiddlers/B.tid').includes('beta'));
			} finally {
				tab.close();
			}
		});

		test('once the files of Node.js are gone, clearing the setting and selecting it again starts the plugin', async () => {
			const { world, url, onDisk } = backend.makeWorld(seedNodeWiki(w => {
				NODE_FOLDERS[0].seed(w);
				NODE_FOLDERS[1].seed(w);
			}));
			const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Note', text: 'a note' }, { title: 'B', text: 'beta' }] });
			const selectAgain = async () => {
				tab.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'no' });
				await tab.flushAndWait();
				tab.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'yes' });
				await tab.flushAndWait();
			};
			try {
				await tab.flushAndWait();
				await until(() => stateOf(tab)[0] === 'node', 'left as it is');
				assert.deepEqual(stateOf(tab), ['node', 'journal'], 'a folder is listed before a file');
				world.files.delete('folder/tiddlers/journal/Today.tid');
				world.dirs.delete('folder/tiddlers/journal');

				tab.wiki.addTiddler({ title: 'Edit', text: 'the check is not made again at each change' });
				await tab.flushAndWait();
				assert.deepEqual(stateOf(tab), ['node', 'journal']);

				await selectAgain();
				await until(() => stateOf(tab)[1] === 'photo.png.meta', 'the settings to name what is still there, not "' + stateOf(tab)[1] + '"');
				assert.equal(tab.adaptor.isActive(), false);
				world.files.delete('folder/tiddlers/photo.png');
				world.files.delete('folder/tiddlers/photo.png.meta');

				await selectAgain();
				await until(() => tab.adaptor.isActive() && tab.adaptor.isReady(), 'started');
				await tab.flushAndWait();
				await until(() => world.files.has('folder/tiddlers/B.tid'), 'export');
				assert.deepEqual(stateOf(tab), ['yes', undefined]);
			} finally {
				tab.close();
			}
		});

		test('a wiki that already has its files stops once TiddlyWiki on Node.js has written there: no tiddler leaves the wiki, and nothing is written', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tiddlers = [{ title: 'Note', text: 'a note' }, { title: 'photo.png', type: 'image/png', text: 'iVBORw0KGgo=' }];
			const first = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers });
			let html;
			try {
				await first.flushAndWait();
				await savedWithManifest(first);
				html = lastSnapshot(first);
				assert.ok(world.files.has('folder/tiddlers/photo.png.json'));
			} finally {
				first.close();
			}
			// As its server does for an image edited there: its own two files, in place of the plugin's.
			world.files.delete('folder/tiddlers/photo.png.json');
			world.writeFile('folder/tiddlers/photo.png', 'PNG');
			world.writeFile('folder/tiddlers/photo.png.meta', 'caption: edited on the server\ntitle: photo.png\ntype: image/png');
			world.writeFile('folder/tiddlers/Note.tid', 'title: Note\n\nedited on the server');
			const there = world.filesUnder('folder/tiddlers/').sort();
			// The page of the wiki file as last saved: its revision mark, and its manifest if it has one.
			const reopen = (saved, own) => openAdaptorTab({
				world, url, autoPick: onDisk, manifestHtml: saved, tiddlers: own,
				revision: /<meta name="tw-nativesaver-revision" content="([^"]*)">/.exec(saved)[1]
			});
			const next = reopen(html, tiddlers);
			try {
				await next.flushAndWait();
				await until(() => stateOf(next)[0] !== 'wait', 'the folder reached');
				await next.flushAndWait();
				assert.equal(next.wiki.getTiddlerText('photo.png'), 'iVBORw0KGgo=', 'the image stays in the wiki');
				assert.deepEqual(stateOf(next), ['node', 'photo.png.meta']);
				assert.equal(next.adaptor.isActive(), false);
				assert.equal(next.wiki.getTiddlerText('Note'), 'a note', 'nothing is taken in');
				assert.equal(next.alerts().length, 0);

				next.wiki.addTiddler({ title: 'Later', text: 'after the check' });
				await next.flushAndWait();
				await until(() => lastSnapshot(next).includes('after the check'), 'edits saved in the HTML');
				assert.ok(lastSnapshot(next).includes('iVBORw0KGgo='), 'the wiki file still has the image');
				assert.equal(next.formatMod.extractManifest(lastSnapshot(next)), null, 'one file, as a wiki that never had tiddler files');
				assert.deepEqual(world.filesUnder('folder/tiddlers/').sort(), there, 'the folder stays as the server left it');
				html = lastSnapshot(next);
			} finally {
				next.close();
			}

			// With those two files gone, the wiki starts as the first time: it asks, and deletes nothing.
			world.files.delete('folder/tiddlers/photo.png');
			world.files.delete('folder/tiddlers/photo.png.meta');
			const again = reopen(html, [...tiddlers, { title: 'Later', text: 'after the check' }]);
			try {
				await again.flushAndWait();
				await until(() => again.wiki.tiddlerExists(LOAD_FILES_STATE), 'the question about the file that differs');
				assert.equal(again.wiki.getTiddler(LOAD_FILES_STATE).fields.count, '1', 'Note.tid, as the server left it');
				await loadFolderFiles(again);
				await until(() => world.files.has('folder/tiddlers/photo.png.json'), 'the image written again');
				assert.equal(again.wiki.getTiddlerText('photo.png'), 'iVBORw0KGgo=');
				assert.equal(again.wiki.getTiddlerText('Note'), 'edited on the server');
				assert.deepEqual(stateOf(again), ['yes', undefined]);
			} finally {
				again.close();
			}
		});

		// Text that is not wikitext: a .tid file, as wikitext. Up to 0.50 it was a .json file.
		const STYLE = { title: 'Style', type: 'text/css', tags: '$:/tags/Stylesheet', text: 'body {\n  color: red;\n}\n' };
		const textOf = (world, path) => {
			const content = world.content(path);
			return typeof content === 'string' || content === undefined ? content : new TextDecoder().decode(content);
		};
		const tiddlerFiles = world => world.filesUnder('folder/tiddlers/').map(path => path.slice('folder/tiddlers/'.length)).sort();
		const conflictCopies = tab => tab.wiki.filterTiddlers('[has[conflict-of]]');
		// The page of the wiki file as last saved: its revision mark and its manifest.
		const reopenSaved = (world, url, onDisk, saved, own) => openAdaptorTab({
			world, url, autoPick: onDisk, manifestHtml: saved, tiddlers: own,
			revision: /<meta name="tw-nativesaver-revision" content="([^"]*)">/.exec(saved)[1]
		});
		// The folder and the wiki file as 0.50 left them for `fields`: a .json file, and its hash in
		// the manifest. `change` can change the manifest further. Returns the wiki file.
		async function asWrittenBy050(tab, world, html, fields, change = () => {}) {
			const format = tab.formatMod;
			const text = format.serializeTiddler(new $tw.Tiddler(fields), 'as.json').text;
			const script = /(<script\b[^>]*\bid=["']nativesaver-tiddlers-manifest["'][^>]*>)([\s\S]*?)(<\/script>)/i;
			const manifest = JSON.parse(script.exec(html)[2]);
			const folder = fields['draft.of'] ? 'drafts' : 'tiddlers';
			for (const [file, entry] of Object.entries(manifest[folder])) {
				if (entry[0] === fields.title) {
					delete manifest[folder][file];
					world.files.delete(`folder/${folder}/${file}`);
				}
			}
			const file = fields.title + '.json';
			world.writeFile(`folder/${folder}/${file}`, text);
			manifest[folder][file] = [fields.title, Buffer.byteLength(text), world.files.get(`folder/${folder}/${file}`).mtime, await format.hash128(text)];
			change(manifest);
			return html.replace(script, (all, open, json, close) => open + JSON.stringify(manifest).replace(/</g, '\\u003c') + close);
		}

		test('a stylesheet and a Markdown note go to .tid files, as text, and an image in the wiki to a .json file', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tiddlers = [STYLE, { title: 'Notes', type: 'text/x-markdown', text: '# Monday\n\n- one\n' }, { title: 'photo.png', type: 'image/png', text: 'iVBORw0KGgo=' }];
			const first = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers });
			let html;
			try {
				await first.flushAndWait();
				await savedWithManifest(first);
				html = lastSnapshot(first);
				assert.deepEqual(tiddlerFiles(world), ['Notes.tid', 'Style.tid', 'photo.png.json']);
				assert.equal(textOf(world, 'folder/tiddlers/Notes.tid'), 'title: Notes\ntype: text/x-markdown\n\n# Monday\n\n- one\n');
				assert.equal(textOf(world, 'folder/tiddlers/Style.tid'), 'tags: $:/tags/Stylesheet\ntitle: Style\ntype: text/css\n\nbody {\n  color: red;\n}\n');
			} finally {
				first.close();
			}
			// Edited elsewhere, as in a text editor: the file's version comes in.
			world.writeFile('folder/tiddlers/Notes.tid', 'title: Notes\ntype: text/x-markdown\n\n# Tuesday\n');
			const next = reopenSaved(world, url, onDisk, html, tiddlers);
			try {
				await next.flushAndWait();
				await until(() => next.wiki.getTiddlerText('Notes') === '# Tuesday\n', 'the note as edited elsewhere');
				assert.equal(next.wiki.getTiddler('Notes').fields.type, 'text/x-markdown');
				assert.equal(next.wiki.getTiddlerText('Style'), STYLE.text);
				assert.equal(next.alerts().length, 0);
				assert.deepEqual(tiddlerFiles(world), ['Notes.tid', 'Style.tid', 'photo.png.json']);
			} finally {
				next.close();
			}
		});

		test('a .json file that 0.50 wrote for a stylesheet stays until the stylesheet is edited, and is then a .tid file', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tiddlers = [{ title: 'Note', text: 'a note' }, STYLE];
			const first = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers });
			let html;
			try {
				await first.flushAndWait();
				await savedWithManifest(first);
				html = await asWrittenBy050(first, world, lastSnapshot(first), STYLE);
			} finally {
				first.close();
			}
			assert.deepEqual(tiddlerFiles(world), ['Note.tid', 'Style.json']);
			const next = reopenSaved(world, url, onDisk, html, tiddlers);
			try {
				await next.flushAndWait();
				await until(() => stateOf(next)[0] === 'yes', 'the folder reached');
				await next.flushAndWait();
				assert.deepEqual(tiddlerFiles(world), ['Note.tid', 'Style.json'], 'nothing is written again as the wiki opens');
				assert.equal(next.wiki.getTiddlerText('Style'), STYLE.text);
				assert.equal(conflictCopies(next).length, 0);
				assert.equal(next.alerts().length, 0);

				next.wiki.addTiddler({ ...STYLE, text: 'body {\n  color: blue;\n}\n' });
				await next.flushAndWait();
				await until(() => world.files.has('folder/tiddlers/Style.tid'), 'the stylesheet written as a .tid file');
				await until(() => !world.files.has('folder/tiddlers/Style.json'), 'its .json file removed');
				assert.equal(textOf(world, 'folder/tiddlers/Style.tid'), 'tags: $:/tags/Stylesheet\ntitle: Style\ntype: text/css\n\nbody {\n  color: blue;\n}\n');
				assert.deepEqual(tiddlerFiles(world), ['Note.tid', 'Style.tid']);
				assert.equal(conflictCopies(next).length, 0);
				assert.equal(next.alerts().length, 0);
			} finally {
				next.close();
			}
		});

		test('such a .json file changed elsewhere comes in without a conflict copy, also where the wiki file was saved while it did not agree with its files', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const draft = { title: "Draft of 'Note'", 'draft.of': 'Note', 'draft.title': 'Note', type: 'text/css', text: 'a {}' };
			const tiddlers = [{ title: 'Note', text: 'a note' }, STYLE, draft];
			const first = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers });
			let html, elsewhere;
			try {
				await first.flushAndWait();
				await savedWithManifest(first);
				// As a wiki file saved while the setting was cleared: its manifest has no `snapshot`, and
				// each tiddler of the wiki file is compared with the hash of its file.
				html = await asWrittenBy050(first, world, lastSnapshot(first), STYLE, manifest => { delete manifest.snapshot; });
				html = await asWrittenBy050(first, world, html, draft);
				elsewhere = first.formatMod.serializeTiddler(new $tw.Tiddler({ ...STYLE, text: 'body { color: green; }' }), 'as.json').text;
			} finally {
				first.close();
			}
			assert.deepEqual(world.filesUnder('folder/drafts/'), ["folder/drafts/Draft of 'Note'.json"]);
			// Another device, still on 0.50, edits the stylesheet.
			world.writeFile('folder/tiddlers/Style.json', elsewhere);
			const next = reopenSaved(world, url, onDisk, html, tiddlers);
			try {
				await next.flushAndWait();
				await until(() => next.wiki.getTiddlerText('Style') === 'body { color: green; }', 'the stylesheet as edited elsewhere');
				await next.flushAndWait();
				assert.equal(conflictCopies(next).join(), '', 'the wiki file had the stylesheet as its file was: no edit of its own to keep');
				assert.equal(next.alerts().length, 0);
				assert.equal(next.wiki.getTiddlerText('Note'), 'a note');
				assert.deepEqual(world.filesUnder('folder/drafts/'), ["folder/drafts/Draft of 'Note'.json"], 'the draft, not edited either, is not written again');
			} finally {
				next.close();
			}
		});

		test('a wiki file without its manifest keeps the .json file of its stylesheet, and writes no second file for it', async () => {
			// As 0.50 wrote it: `serializeTiddler` gives this text for a file named .json (a test of the formats).
			const before = '[\n    {\n        "title": "Style",\n        "type": "text/css",\n        "tags": "$:/tags/Stylesheet",\n        "text": "body {\\n  color: red;\\n}\\n"\n    }\n]';
			const { world, url, onDisk } = backend.makeWorld(w => {
				w.dirs.add('folder/tiddlers');
				w.writeFile('folder/tiddlers/Style.json', before);
			});
			const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Note', text: 'a note' }, STYLE] });
			try {
				await tab.flushAndWait();
				await savedWithManifest(tab);
				assert.equal(tab.wiki.tiddlerExists(LOAD_FILES_STATE), false, 'the file holds the stylesheet as the wiki has it: nothing to ask');
				assert.deepEqual(tiddlerFiles(world), ['Note.tid', 'Style.json']);
				assert.equal(textOf(world, 'folder/tiddlers/Style.json'), before);
				assert.deepEqual(titlesIn(tab.formatMod.extractManifest(lastSnapshot(tab)).tiddlers), ['Note', 'Style']);
			} finally {
				tab.close();
			}
		});

		test('turning off stops writing files and deletes none, keeps the last manifest; turning on again writes the edits made meanwhile', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: [{ title: 'A', text: 'alpha' }, { title: 'B', text: 'beta' }] });
			try {
				await tab.flushAndWait();
				await until(() => world.files.has('folder/tiddlers/B.tid'), 'export');

				tab.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'no' });
				await tab.flushAndWait();
				assert.equal(tab.adaptor.isActive(), false);
				tab.wiki.addTiddler({ title: 'New', text: 'while off' });
				tab.wiki.addTiddler({ title: 'A', text: 'alpha 2' });
				tab.wiki.deleteTiddler('B');
				await tab.flushAndWait();
				await until(() => lastSnapshot(tab).includes('while off'), 'edits saved in the HTML');
				assert.equal(world.files.has('folder/tiddlers/New.tid'), false);
				assert.equal(world.content('folder/tiddlers/A.tid').includes('alpha 2'), false);
				assert.ok(world.files.has('folder/tiddlers/B.tid'), 'no file is deleted');
				const html = lastSnapshot(tab);
				assert.equal(html.includes(OPEN_SCRIPT), false, 'no open script while off');
				const kept = tab.formatMod.extractManifest(html);
				assert.deepEqual(titlesIn(kept.tiddlers), ['A', 'B'], 'the last manifest stays');
				assert.equal(kept.snapshot, undefined, 'no snapshot stamp while off');

				tab.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'yes' });
				await until(() => tab.adaptor.isActive() && tab.adaptor.isReady(), 'on again');
				await tab.flushAndWait();
				await until(() => world.files.has('folder/tiddlers/New.tid'), 'edits made while off written');
				assert.equal(tab.wiki.tiddlerExists(LOAD_FILES_STATE), false, 'no question when turning on again');
				assert.ok(world.content('folder/tiddlers/A.tid').includes('alpha 2'));
				assert.equal(world.files.has('folder/tiddlers/B.tid'), false, 'B deleted while off');
			} finally {
				tab.close();
			}
		});

		test('opened turned off, the page keeps the manifest it had, without the open script', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const first = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers: [{ title: 'A', text: 'alpha' }] });
			let html;
			try {
				await first.flushAndWait();
				await savedWithManifest(first);
				html = lastSnapshot(first);
			} finally {
				first.close();
			}
			const off = openAdaptorTab({ world, url, enabled: false, attachSyncer: false, manifestHtml: html, tiddlers: [{ title: 'A', text: 'alpha' }] });
			try {
				const rendered = off.macroMod.run.call({ wiki: off.wiki });
				assert.equal(rendered.includes(OPEN_SCRIPT), false);
				assert.deepEqual(titlesIn(off.formatMod.extractManifest(rendered).tiddlers), ['A']);
			} finally {
				off.close();
			}
		});
	});

	for (const backend of BACKENDS) describe('opened again, over ' + backend.name, () => {
		const manifestOf = (tab, world) => tab.formatMod.extractManifest(world.content('folder/wiki.html'));
		const conflictCopies = tab => [...tab.wiki.filterTiddlers('[has[conflict-of]]')];
		const fileNames = world => world.filesUnder('folder/tiddlers/').map(path => path.slice('folder/tiddlers/'.length)).sort();

		// A wiki with these tiddlers, closed once each has its file and the wiki file agrees with them.
		async function savedWiki(tiddlers) {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = openAdaptorTab({ world, url, autoPick: onDisk, tiddlers });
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

	test('on disk before user click: queues edits while !isReady() and flushes when askForWikiFolder() grants access', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.nextPicks = ['folder'];
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		const tab = openAdaptorTab({ world, url: 'file:///home/me/folder/wiki.html', autoPick: false });
		try {
			await tab.saver.ready;
			assert.equal(tab.adaptor.isActive(), true);
			assert.equal(tab.adaptor.isReady(), false);

			tab.wiki.addTiddler({ title: 'QueuedBeforeClick', text: 'waiting for folder' });
			await sleep(30);
			assert.equal(world.files.has('folder/tiddlers/QueuedBeforeClick.tid'), false, 'cannot write before folder click');
			assert.equal(tab.syncer.isDirty(), true, 'syncer keeps edit queued');

			world.activation = true;
			const ok = await tab.folderMod.askForWikiFolder();
			assert.equal(ok, true);
			await tab.flushAndWait();

			assert.equal(tab.adaptor.isReady(), true);
			assert.ok(world.files.has('folder/tiddlers/QueuedBeforeClick.tid'));
			assert.equal(tab.syncer.isDirty(), false);
		} finally {
			tab.close();
		}
	});

	test('encrypted wiki writes no plaintext tiddler/draft files, omits <head> manifest, and falls back to single-file save', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.nextPicks = ['folder'];
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		const tab = openAdaptorTab({ world, url: 'file:///home/me/folder/wiki.html', autoPick: true });
		try {
			await tab.flushAndWait();
			tab.wiki.addTiddler({ title: 'PlainBefore', text: 'ok' });
			await tab.flushAndWait();
			assert.ok(world.files.has('folder/tiddlers/PlainBefore.tid'));

			// Turn on encryption.
			tab.tw.crypto.setPassword('secret');
			tab.wiki.addTiddler({ title: 'SecretNote', text: 'private' });
			await tab.flushAndWait();

			assert.equal(world.files.has('folder/tiddlers/SecretNote.tid'), false);
			assert.equal(tab.adaptor.isActive(), false);
			const html = tab.renderHtml();
			assert.equal(tab.formatMod.extractManifest(html), null, 'no manifest script in encrypted wiki');
			const fullEncryptedHtml = tab.wiki.renderTiddler('text/plain', '$:/core/save/all');
			assert.equal(tab.formatMod.extractManifest(fullEncryptedHtml), null, '$:/core/save/all omits <head> manifest when encrypted');
			assert.equal(fullEncryptedHtml.includes('nativesaver-tiddlers-manifest'), false);
			assert.ok(fullEncryptedHtml.includes('encryptedStoreArea'), '$:/core/save/all renders encrypted store area');
			assert.ok(tab.autosaves.length > 0 || world.content('folder/wiki.html').includes('SecretNote'), 'falls back to wiki file save');
		} finally {
			tab.close();
		}
	});

	test('single-file-only PUT server (like TiddlyStow v2): adaptor turns inactive and falls back to single wiki PUT', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.served = 'folder';
		world.putServer = { tiddlers: false, etags: true, listing: true };
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		const tab = openAdaptorTab({ world, url: 'https://example.com/folder/wiki.html', autoPick: false });
		try {
			await tab.flushAndWait();
			assert.equal(tab.adaptor.isActive(), false);
			assert.equal(tab.adaptor.isReady(), true);

			tab.wiki.addTiddler({ title: 'SingleFileNote', text: 'saved in html' });
			await tab.flushAndWait();

			assert.equal(world.filesUnder('folder/tiddlers/').length, 0);
			assert.ok(world.content('folder/wiki.html').includes('SingleFileNote'));
		} finally {
			tab.close();
		}
	});

	for (const encrypted of [false, true]) {
		test('a wiki saved as one file, ' + (encrypted ? 'as it is encrypted' : 'on a server that takes no other') + ': asks before closing with what was typed while a save was written', async () => {
			const world = new World();
			world.dirs.add('folder');
			world.served = 'folder';
			world.putServer = { tiddlers: encrypted, etags: true, listing: true };
			world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
			const tab = openAdaptorTab({ world, url: 'https://example.com/folder/wiki.html', encrypted });
			try {
				await tab.flushAndWait();
				world.answerDelayMs = 60;
				tab.wiki.addTiddler({ title: 'Other', text: 'edited' });
				await until(() => tab.saveWikiCalls.length > 0, 'the automatic save');
				await sleep(20);
				tab.wiki.addTiddler({ title: "Draft of 'Note'", text: 'typed meanwhile', 'draft.of': 'Note', 'draft.title': 'Note' });
				await tab.flushAndWait();
				await sleep(150);
				assert.doesNotMatch(world.content('folder/wiki.html'), /typed meanwhile/);
				assert.equal(tab.body.classList.contains('tc-dirty'), true);
				assert.equal(tab.runUnloadTasks().messages.length, 1);
				// Once saved, there is nothing to ask.
				world.answerDelayMs = 0;
				await tab.tw.saverHandler.saveWiki();
				await sleep(50);
				await tab.flushAndWait();
				assert.equal(tab.body.classList.contains('tc-dirty'), false);
				assert.equal(tab.runUnloadTasks().messages.length, 0);
			} finally {
				tab.close();
			}
		});
	}

	test('TabSync over http(s): follower skips duplicate writes and adopts peer file revision so next edit saves without conflict', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.served = 'folder';
		world.putServer = { tiddlers: true, etags: true, listing: true };
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));

		const tabA = openAdaptorTab({ world, url: 'https://me.github.io/loader/w/folder/wiki.html', autoPick: false });
		const tabB = openAdaptorTab({ world, url: 'https://me.github.io/loader/w/folder/wiki.html', autoPick: false });
		try {
			await tabA.flushAndWait();
			await tabB.flushAndWait();

			tabA.wiki.addTiddler({ title: 'SyncedNote', text: 'from A' });
			await tabA.flushAndWait();
			await until(() => tabB.wiki.getTiddlerText('SyncedNote') === 'from A', 'Tab B receives SyncedNote');
			await tabB.flushAndWait();
			assert.equal(tabB.alerts().length, 0);

			// Now Tab B edits the same note: should overwrite cleanly using adopted hash/etag with no conflict copy.
			tabB.wiki.addTiddler({ title: 'SyncedNote', text: 'edited by B' });
			await tabB.flushAndWait();

			assert.equal(tabB.alerts().length, 0);
			assert.equal(tabB.wiki.allTitles().filter(t => t.includes('(conflict ')).length, 0);
			assert.ok(world.content('folder/tiddlers/SyncedNote.tid').includes('edited by B'));
		} finally {
			tabA.close();
			tabB.close();
		}
	});

	test('Thread 1: isSnapshotOnly bridge distinguishes content-only snapshots from all snapshot-only categories', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.nextPicks = ['folder'];
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		const tab = openAdaptorTab({
			world,
			url: 'file:///home/me/folder/wiki.html',
			autoPick: true,
			tiddlers: [
				{ title: 'PlainNote', text: 'v1' },
				{ title: '$:/plugins/demo/macro', 'module-type': 'macro', text: 'exports.run = () => "v1";' },
				{ title: 'CustomRaw', tags: '$:/tags/RawMarkup', text: '<meta name="raw" content="1">' },
				{ title: 'BootAction', tags: '$:/tags/StartupAction', text: '<$action-setfield $tiddler="$:/temp/boot" text="1"/>' }
			]
		});
		try {
			await tab.flushAndWait();
			tab.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			await tab.flushAndWait();

			const baseline = new tab.mergeMod.Baseline();
			baseline.take(tab.wiki);
			const baseSnapshot = tab.renderHtml();
			const makeSnapshotFile = mutate => {
				const list = [];
				for (const [title, tiddler] of baseline.tiddlers) {
					list.push({ ...tiddler.getFieldStrings(), title });
				}
				mutate(list);
				const store = '<script class="tiddlywiki-tiddler-store" type="application/json">' + JSON.stringify(list).replace(/</g, '\\u003C') + '</script>';
				const html = `<!doctype html><html><head><meta name="tw-nativesaver-revision" content="rev-other"></head><body>${store}</body></html>`;
				return new tab.Blob([html], { type: 'text/html' });
			};

			assert.equal(await tab.folderMod.isContentOnlySnapshot(baseline, new tab.Blob([baseSnapshot], { type: 'text/html' })), true);
			assert.equal(await tab.folderMod.isContentOnlySnapshot(baseline, makeSnapshotFile(list => {
				const note = list.find(t => t.title === 'PlainNote');
				note.text = 'updated externally in snapshot';
				list.push({ title: 'NewContent', text: 'hello' });
			})), true, 'content-only edits must not trigger snapshot conflict');

			const codeMutations = [
				['module-type change', list => { list.find(t => t.title === '$:/plugins/demo/macro').text = 'exports.run = () => "v2";'; }],
				['$:/tags/RawMarkup change', list => { list.find(t => t.title === 'CustomRaw').text = '<meta name="raw" content="2">'; }],
				['$:/tags/StartupAction change', list => { list.find(t => t.title === 'BootAction').text = 'v2'; }],
				['settings-data change', list => {
					const s = list.find(t => t.title === SETTINGS);
					if (s) s['save-style'] = 'single-file';
					else list.push({ title: SETTINGS, 'save-style': 'single-file' });
				}],
				['tiddler-files enabled config change', list => { list.push({ title: ENABLED_CONFIG, text: 'no' }); }],
				['draft of code tiddler added', list => {
					list.push({ title: "Draft of '$:/plugins/demo/macro'", 'draft.of': '$:/plugins/demo/macro', 'draft.title': '$:/plugins/demo/macro', text: 'drafting code' });
				}]
			];
			for (const [label, mutate] of codeMutations) {
				assert.equal(await tab.folderMod.isContentOnlySnapshot(baseline, makeSnapshotFile(mutate)), false, label);
			}

			// End-to-end save when disk wiki.html has newer revision + only content diff: saves cleanly without conflict state.
			const contentOnlyDisk = `<!doctype html><html><head><meta name="tw-nativesaver-revision" content="rev-external"></head><body><script class="tiddlywiki-tiddler-store" type="application/json">${JSON.stringify([
				...[...baseline.tiddlers.values()].map(t => t.getFieldStrings()),
				{ title: 'ExternalContent', text: 'content diff only' }
			]).replace(/</g, '\\u003C')}</script></body></html>`;
			world.writeFile('folder/wiki.html', contentOnlyDisk);
			tab.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			await tab.flushAndWait();
			assert.equal(tab.wiki.getTiddler(tab.conflictsMod.SAVER_STATUS).fields.state, 'ready');
			assert.equal(world.confirms.length, 0);
		} finally {
			tab.close();
		}
	});

	test('Thread 2: folder unlock preserves dirty pre-unlock edits as conflict copies and adopts clean external .tid updates', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.dirs.add('folder/tiddlers');
		world.nextPicks = ['folder'];
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		world.writeFile('folder/tiddlers/Note.tid', 'title: Note\n\nexternal v2 on disk');
		world.writeFile('folder/tiddlers/CleanExternal.tid', 'title: CleanExternal\n\nupdated externally cleanly');

		const tab = openAdaptorTab({
			world,
			url: 'file:///home/me/folder/wiki.html',
			autoPick: false,
			tiddlers: [
				{ title: 'Note', text: 'initial v1' },
				{ title: 'CleanExternal', text: 'initial v1' }
			]
		});
		try {
			await tab.saver.ready;
			assert.equal(tab.adaptor.isReady(), false);

			// User modifies Note locally BEFORE clicking to grant folder access.
			tab.wiki.addTiddler({ title: 'Note', text: 'local offline edit' });
			await sleep(25);
			assert.equal(tab.syncer.isDirty(), true);

			world.activation = true;
			assert.equal(await tab.folderMod.askForWikiFolder(), true);
			await tab.flushAndWait();
			assert.equal(tab.wiki.getTiddler(LOAD_FILES_STATE).fields.count, '2', 'asks before loading the two differing files');
			assert.equal(tab.wiki.getTiddlerText('Note'), 'local offline edit');
			await loadFolderFiles(tab);

			// Clean external tiddler is loaded into the wiki; dirty local Note edit is NOT clobbered nor allowed to overwrite disk v2.
			assert.equal(tab.wiki.getTiddlerText('CleanExternal'), 'updated externally cleanly');
			assert.equal(tab.wiki.getTiddlerText('Note'), 'external v2 on disk');
			assert.ok(world.content('folder/tiddlers/Note.tid').includes('external v2 on disk'));
			const copyTitle = tab.wiki.allTitles().find(t => t.startsWith('Note (conflict '));
			assert.ok(copyTitle, 'conflict copy created for dirty offline edit against external disk update');
			assert.equal(tab.wiki.getTiddlerText(copyTitle), 'local offline edit');
			assert.ok(tab.alerts().length >= 1);
		} finally {
			tab.close();
		}
	});

	test('Thread 3: non-folder/unsupported environments report isActive=false, isReady=true, and encryption reset re-reconciles', async () => {
		// (a) enable-saver?: no
		{
			const tab = openAdaptorTab({
				url: 'file:///home/me/folder/wiki.html',
				settings: { 'enable-saver?': 'no', 'save-style': 'single-file-folder' }
			});
			try {
				await tab.saver.ready;
				await sleep(20);
				assert.equal(tab.adaptor.isActive(), false);
				assert.equal(tab.adaptor.isReady(), true);
				tab.wiki.addTiddler({ title: 'LocalOnly', text: 'ok' });
				await tab.flushAndWait();
				assert.equal(tab.syncer.isDirty(), false);
			} finally {
				tab.close();
			}
		}

		// (b) settings-data omitting save-style falls back to shipped plugin sub-tiddler
		{
			const singleTab = openAdaptorTab({
				url: 'file:///home/me/folder/wiki.html',
				rawSettings: { 'enable-saver?': 'yes' },
				shippedSettings: { 'save-style': 'single-file' },
				// A wiki that had tiddler files already: the first time, "Save to" is set to the folder.
				manifestHtml: '<script id="nativesaver-tiddlers-manifest" type="application/json">{"version":1,"tiddlers":{},"drafts":{}}</script>'
			});
			try {
				await singleTab.saver.ready;
				await sleep(20);
				assert.equal(singleTab.adaptor.isActive(), false);
				assert.equal(singleTab.adaptor.isReady(), true);
			} finally {
				singleTab.close();
			}

			const folderTab = openAdaptorTab({
				url: 'file:///home/me/folder/wiki.html',
				rawSettings: { 'enable-saver?': 'yes' },
				shippedSettings: { 'save-style': 'single-file-folder' }
			});
			try {
				await folderTab.saver.ready;
				await sleep(20);
				assert.equal(folderTab.adaptor.isActive(), true);
				assert.equal(folderTab.adaptor.isReady(), false);
			} finally {
				folderTab.close();
			}
		}

		// (c) content:// URI
		{
			const tab = openAdaptorTab({ url: 'content://downloads/public_downloads/123' });
			try {
				await tab.saver.ready;
				await sleep(20);
				assert.equal(tab.adaptor.isActive(), false);
				assert.equal(tab.adaptor.isReady(), true);
			} finally {
				tab.close();
			}
		}

		// (d) remote web site saved to local folder (pageIsIn === false -> state: ready, no storage)
		{
			const world = new World();
			world.dirs.add('folder');
			world.nextPicks = ['folder'];
			world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
			const tab = openAdaptorTab({ world, url: 'https://remote.example/wiki.html', autoPick: false });
			try {
				await tab.saver.ready;
				world.activation = true;
				await tab.saver.chooseFile();
				await tab.flushAndWait();
				assert.equal(tab.wiki.getTiddler(tab.conflictsMod.SAVER_STATUS).fields.state, 'ready');
				assert.equal(tab.adaptor.isActive(), false);
				assert.equal(tab.adaptor.isReady(), true);
			} finally {
				tab.close();
			}
		}

		// (e) opened backup copy with remembered parent folder handle (state: copy)
		{
			const world = new World();
			world.dirs.add('folder');
			world.dirs.add('folder/backups');
			world.dirs.add('folder/backups/wiki');
			world.nextPicks = ['folder'];
			world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
			world.writeFile('folder/backups/wiki/wiki.2026-11-29T08-18-18-664Z.html', wikiPage('init', 'r1'));
			const first = openAdaptorTab({ world, url: 'file:///home/me/folder/wiki.html', autoPick: true });
			await first.flushAndWait();
			const idb = first.browser.indexedDB;
			first.close();

			const copyTab = openAdaptorTab({
				world,
				indexedDB: idb,
				url: 'file:///home/me/folder/backups/wiki/wiki.2026-11-29T08-18-18-664Z.html',
				autoPick: false
			});
			try {
				assert.equal(copyTab.saver, null);
				await sleep(25);
				assert.equal(copyTab.wiki.getTiddler(copyTab.conflictsMod.SAVER_STATUS).fields.state, 'copy');
				assert.equal(copyTab.adaptor.isActive(), false);
				assert.equal(copyTab.adaptor.isReady(), true);
			} finally {
				copyTab.close();
			}
		}

		// (f) toggling encryption off resets reconciledStorage so reconcileSyncToolConflicts runs again
		{
			const world = new World();
			world.dirs.add('folder');
			world.nextPicks = ['folder'];
			world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
			const tab = openAdaptorTab({ world, url: 'file:///home/me/folder/wiki.html', autoPick: true });
			try {
				await tab.flushAndWait();
				tab.wiki.addTiddler({ title: 'Note', text: 'v1' });
				await tab.flushAndWait();

				tab.tw.crypto.setPassword('pw');
				await tab.flushAndWait();
				assert.equal(tab.adaptor.isActive(), false);

				world.writeFile("folder/tiddlers/Note (someone's conflicted copy 2026-12-11).tid", 'title: Note\n\nfrom dropbox while encrypted');

				tab.tw.crypto.clearPassword();
				await tab.flushAndWait();
				assert.equal(tab.adaptor.isActive(), true);
				const imported = () => tab.wiki.allTitles().find(t => t.startsWith('Note (conflict '));
				await until(imported, 'sync-tool conflict imported when returning from encryption');
				assert.equal(tab.wiki.getTiddlerText(imported()), 'from dropbox while encrypted');
				await until(() => !world.files.has("folder/tiddlers/Note (someone's conflicted copy 2026-12-11).tid"), 'the sync tool\'s file is deleted');
			} finally {
				tab.close();
			}
		}
	});

	for (const backend of BACKENDS) describe('Thread 4 collisions over ' + backend.name, () => {
		test('preserves untracked colliding .tid/.json files on save and extension switch', async () => {
			const { world, url, onDisk } = backend.makeWorld(w => {
				w.dirs.add('folder/tiddlers');
				w.writeFile('folder/tiddlers/A_B.tid', 'title: A:B\n\nexisting colon tid');
			});
			const tab = openAdaptorTab({ world, url, autoPick: onDisk });
			try {
				await tab.flushAndWait();
				assert.equal(tab.wiki.getTiddler(LOAD_FILES_STATE).fields.count, '1', 'asks before loading A:B');
				await loadFolderFiles(tab);
				assert.equal(tab.wiki.getTiddlerText('A:B'), 'existing colon tid');
				tab.wiki.addTiddler({ title: 'A/B', text: 'slash body' });
				await tab.flushAndWait();

				assert.ok(world.content('folder/tiddlers/A_B.tid').includes('title: A:B'), 'untracked A:B.tid untouched');
				assert.ok(world.files.has('folder/tiddlers/A_B_1.tid'), 'A/B gets suffix _1.tid');
				assert.ok(world.content('folder/tiddlers/A_B_1.tid').includes('slash body'));

				// Write an untracked colliding .json file externally, then switch A/B to JSON so ConflictError must track it before retry.
				world.writeFile('folder/tiddlers/A_B.json', JSON.stringify([{ title: 'A?B', type: 'application/json', text: '{"question":1}' }]));
				tab.wiki.addTiddler({ title: 'A/B', type: 'image/png', text: 'c2xhc2g=' });
				await tab.flushAndWait();

				assert.deepEqual(JSON.parse(world.content('folder/tiddlers/A_B.json')), [{ title: 'A?B', type: 'application/json', text: '{"question":1}' }]);
				assert.equal(world.files.has('folder/tiddlers/A_B_1.tid'), false, 'old .tid deleted after extension switch');
				assert.ok(world.files.has('folder/tiddlers/A_B_1.json'), 'switched to A_B_1.json without overwrite');
				assert.ok(world.content('folder/tiddlers/A_B_1.json').includes('c2xhc2g='));
			} finally {
				tab.close();
			}
		});
	});

	test('Thread 5: pre-unlock drafts commit cleanly when disk unchanged, detect conflicts when changed, and ignore stale pending bases', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.dirs.add('folder/tiddlers');
		world.nextPicks = ['folder'];
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		world.writeFile('folder/tiddlers/Doc.tid', 'title: Doc\n\nv1');
		world.writeFile('folder/tiddlers/Doc2.tid', 'title: Doc2\n\nv1');

		const tab = openAdaptorTab({
			world,
			url: 'file:///home/me/folder/wiki.html',
			autoPick: false,
			tiddlers: [
				{ title: 'Doc', text: 'v1' },
				{ title: 'Doc2', text: 'v1' }
			]
		});
		try {
			await tab.saver.ready;
			// Open drafts before unlock (no <head> manifest yet -> baseHash initially null).
			tab.wiki.addTiddler({ title: "Draft of 'Doc'", text: 'draft 1', 'draft.of': 'Doc', 'draft.title': 'Doc' });
			tab.wiki.addTiddler({ title: "Draft of 'Doc2'", text: 'draft 2', 'draft.of': 'Doc2', 'draft.title': 'Doc2' });
			await sleep(20);

			world.activation = true;
			assert.equal(await tab.folderMod.askForWikiFolder(), true);
			await tab.flushAndWait();

			// Doc is unchanged on disk -> commit succeeds cleanly; Doc2 changed on disk -> conflict copy preserved.
			world.writeFile('folder/tiddlers/Doc2.tid', 'title: Doc2\n\nexternal v2');
			tab.wiki.addTiddler({ title: 'Doc', text: 'committed clean' });
			tab.wiki.deleteTiddler("Draft of 'Doc'");
			tab.wiki.addTiddler({ title: 'Doc2', text: 'committed stale' });
			tab.wiki.deleteTiddler("Draft of 'Doc2'");
			await tab.flushAndWait();

			assert.ok(world.content('folder/tiddlers/Doc.tid').includes('committed clean'));
			assert.equal(tab.wiki.allTitles().filter(t => t.startsWith('Doc (conflict ')).length, 0);
			assert.equal(tab.wiki.getTiddlerText('Doc2'), 'external v2');
			assert.ok(tab.wiki.allTitles().some(t => t.startsWith('Doc2 (conflict ')));

			// Stale pendingSaves/pendingDeletes must be cleared if immediately overwritten/deleted in subsequent wiki edits.
			tab.wiki.addTiddler({ title: 'Old', text: 'v1' });
			await tab.flushAndWait();
			tab.wiki.addTiddler({ title: "Draft of 'Old'", text: 'renamed', 'draft.of': 'Old', 'draft.title': 'New' });
			await tab.flushAndWait();
			tab.wiki.addTiddler({ title: 'New', text: 'renamed' });
			tab.wiki.deleteTiddler("Draft of 'Old'");
			tab.wiki.deleteTiddler('Old');
			tab.wiki.addTiddler({ title: 'Old', text: 'recreated before flush' });
			await tab.flushAndWait();

			tab.wiki.addTiddler({ title: 'Old', text: 'v2' });
			await tab.flushAndWait();
			tab.wiki.deleteTiddler('Old');
			await tab.flushAndWait();
			assert.equal(world.files.has('folder/tiddlers/Old.tid'), false, 'delete succeeds cleanly without stale pendingDeletes conflict');

			tab.wiki.addTiddler({ title: "Draft of 'Doc'", text: 'temp draft', 'draft.of': 'Doc', 'draft.title': 'Doc' });
			await tab.flushAndWait();
			tab.wiki.addTiddler({ title: 'Doc', text: 'aborted commit' });
			tab.wiki.deleteTiddler("Draft of 'Doc'");
			tab.wiki.deleteTiddler('Doc');
			await tab.flushAndWait();
			tab.wiki.addTiddler({ title: 'Doc', text: 'reborn' });
			await tab.flushAndWait();
			tab.wiki.addTiddler({ title: 'Doc', text: 'reborn v2' });
			await tab.flushAndWait();
			assert.ok(world.content('folder/tiddlers/Doc.tid').includes('reborn v2'));
		} finally {
			tab.close();
		}
	});

	test('Thread 6: fallback mode batches saves, tracks tc-dirty and beforeunload across drafts/AutoSave=no, and coalesces code snapshots', async () => {
		// (a, b) Single-file PUT fallback batches 5 content saves into 1 render; drafts set tc-dirty & unload warning without saving.
		{
			const world = new World();
			world.dirs.add('folder');
			world.served = 'folder';
			world.putServer = { tiddlers: false, etags: true, listing: true };
			world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
			const tab = openAdaptorTab({ world, url: 'https://example.com/folder/wiki.html', autoPick: false });
			try {
				await tab.flushAndWait();
				const rendersBefore = tab.getRenderCount();
				for (let i = 1; i <= 5; i++) {
					tab.wiki.addTiddler({ title: `BatchNote${i}`, text: `body ${i}` });
				}
				await tab.flushAndWait();
				assert.equal(tab.getRenderCount() - rendersBefore, 1, '5 fallback content edits coalesce into 1 saveWiki render');
				assert.equal(tab.body.classList.contains('tc-dirty'), false);
				assert.equal(tab.runUnloadTasks().messages.length, 0);

				const savesBeforeDraft = tab.saveWikiCalls.length;
				tab.wiki.addTiddler({ title: "Draft of 'BatchNote1'", text: 'wip', 'draft.of': 'BatchNote1', 'draft.title': 'BatchNote1' });
				await tab.flushAndWait();
				assert.equal(tab.saveWikiCalls.length, savesBeforeDraft, 'draft edit does not trigger autosave');
				assert.equal(tab.body.classList.contains('tc-dirty'), true, 'draft marks tc-dirty in fallback mode');
				assert.equal(tab.runUnloadTasks().messages.length, 1, 'draft sets unload warning in fallback mode');

				// Ephemeral changes afterward must not let Syncer strip tc-dirty.
				tab.wiki.addTiddler({ title: '$:/state/sidebar', text: 'open' });
				await tab.flushAndWait();
				assert.equal(tab.body.classList.contains('tc-dirty'), true, 'ephemeral task preserves tc-dirty');
			} finally {
				tab.close();
			}
		}

		// (c) AutoSave=no keeps tc-dirty and unload warning until manual save clears both.
		{
			const world = new World();
			world.dirs.add('folder');
			world.served = 'folder';
			world.putServer = { tiddlers: false, etags: true, listing: true };
			world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
			const tab = openAdaptorTab({
				world,
				url: 'https://example.com/folder/wiki.html',
				autoPick: false,
				tiddlers: [{ title: '$:/config/AutoSave', text: 'no' }]
			});
			try {
				await tab.flushAndWait();
				const rendersBefore = tab.getRenderCount();
				tab.wiki.addTiddler({ title: 'ManualSaveNote', text: 'unsaved' });
				await tab.flushAndWait();

				assert.equal(tab.getRenderCount(), rendersBefore, 'AutoSave=no skips autosave');
				assert.equal(tab.body.classList.contains('tc-dirty'), true);
				assert.equal(tab.runUnloadTasks().messages.length, 1);

				tab.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
				await tab.flushAndWait();
				assert.equal(tab.getRenderCount() - rendersBefore, 1);
				assert.equal(tab.body.classList.contains('tc-dirty'), false);
				assert.equal(tab.runUnloadTasks().messages.length, 0);
				assert.ok(world.content('folder/wiki.html').includes('ManualSaveNote'));
			} finally {
				tab.close();
			}
		}

		// (d) Active tiddler-files mode coalesces multiple synchronous code edits into 1 autosave snapshot render.
		{
			const world = new World();
			world.dirs.add('folder');
			world.nextPicks = ['folder'];
			world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
			const tab = openAdaptorTab({ world, url: 'file:///home/me/folder/wiki.html', autoPick: true });
			try {
				await tab.flushAndWait();
				const autosavesBefore = tab.autosaves.length;
				const rendersBefore = tab.getRenderCount();
				tab.wiki.addTiddler({ title: '$:/plugins/demo/c1', 'module-type': 'macro', text: '1' });
				tab.wiki.addTiddler({ title: '$:/plugins/demo/c2', 'module-type': 'macro', text: '2' });
				tab.wiki.addTiddler({ title: 'RawTag', tags: '$:/tags/RawMarkup', text: '<meta name="k" content="3">' });
				await tab.flushAndWait();

				assert.equal(tab.autosaves.length - autosavesBefore, 1, '3 code edits coalesce into 1 snapshot save');
				assert.equal(tab.getRenderCount() - rendersBefore, 1);
			} finally {
				tab.close();
			}
		}
	});

	test('Thread 7: conflict alert escapes HTML, widgets, transclusions, macros, and WikiWords under AlertTemplate', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.nextPicks = ['folder'];
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		const title = '<svg onload=alert(1)> {{$:/SiteTitle}} <<now>> <$button class="evil">BOOM</$button> WikiWord';
		const tab = openAdaptorTab({
			world,
			url: 'file:///home/me/folder/wiki.html',
			autoPick: true,
			tiddlers: [{ title: '$:/SiteTitle', text: 'SECRET_SITE_TITLE' }]
		});
		try {
			await tab.flushAndWait();
			tab.wiki.addTiddler({ title, text: 'v1' });
			await tab.flushAndWait();

			const file = tab.adaptor.getTiddlerInfo(tab.wiki.getTiddler(title)).file;
			world.writeFile(`folder/tiddlers/${file}`, tab.formatMod.serializeTiddler({ title, text: 'external v2' }).text);
			tab.wiki.addTiddler({ title, text: 'local v3' });
			await tab.flushAndWait();

			const alerts = tab.alerts();
			assert.equal(alerts.length, 1);
			const rendered = tab.wiki.renderTiddler('text/html', '$:/core/ui/AlertTemplate', {
				variables: { currentTiddler: alerts[0].fields.title }
			});
			assert.equal(rendered.includes('<svg onload'), false);
			assert.equal(rendered.includes('<button class="evil"'), false);
			assert.equal(rendered.includes('SECRET_SITE_TITLE'), false);
			assert.equal(rendered.includes('<a '), false);
			assert.ok(rendered.includes('&lt;svg onload=alert(1)&gt;'));
			assert.ok(rendered.includes('{{$:/SiteTitle}}'));
			assert.ok(rendered.includes('&lt;&lt;now&gt;&gt;'));
			assert.ok(rendered.includes('&lt;$button class="evil"&gt;BOOM&lt;/$button&gt;'));
		} finally {
			tab.close();
		}
	});

	test('Thread 8: BroadcastChannel isolates distinct query strings and writeConflictCopy retries same-second disk collisions', async () => {
		const world = new World();
		world.dirs.add('folder');
		world.served = 'folder';
		world.putServer = { tiddlers: true, etags: true, listing: true };
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));

		const tabA = openAdaptorTab({ world, url: 'https://me.github.io/loader/w/folder/wiki.html?wiki=a' });
		const tabB = openAdaptorTab({ world, url: 'https://me.github.io/loader/w/folder/wiki.html?wiki=b' });
		try {
			await tabA.flushAndWait();
			await tabB.flushAndWait();

			tabA.wiki.addTiddler({ title: 'QueryIsolated', text: 'from A' });
			await tabA.flushAndWait();
			await sleep(25);
			assert.equal(tabB.storeMod.getStore(tabB.wiki).get('tiddlers', 'QueryIsolated'), null, 'different query string does not share store BroadcastChannel');
		} finally {
			tabA.close();
			tabB.close();
		}

		// Same-second conflict copy collision on disk retries with " (2)" without failing syncer.
		const world2 = new World();
		world2.dirs.add('folder');
		world2.nextPicks = ['folder'];
		world2.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		const tab = openAdaptorTab({ world: world2, url: 'file:///home/me/folder/wiki.html', autoPick: true });
		try {
			await tab.flushAndWait();
			tab.wiki.addTiddler({ title: 'CollideNote', text: 'v1' });
			await tab.flushAndWait();

			const now = Date.now();
			for (const offset of [0, 1000, 2000]) {
				const stamp = tab.conflictsMod.formatConflictStamp(new Date(now + offset));
				world2.writeFile(`folder/tiddlers/CollideNote (conflict ${stamp}).tid`, 'title: UnrelatedDiskFile\n\ncollide');
			}
			world2.writeFile('folder/tiddlers/CollideNote.tid', 'title: CollideNote\n\nexternal disk v2');
			tab.wiki.addTiddler({ title: 'CollideNote', text: 'local v3' });
			await tab.flushAndWait();

			const retryTitle = tab.wiki.allTitles().find(t => /^CollideNote \(conflict .+ \(2\)$/.test(t));
			assert.ok(retryTitle, 'writeConflictCopy retried with (2) suffix');
			assert.equal(tab.wiki.getTiddlerText(retryTitle), 'local v3');
			assert.equal(tab.syncer.isDirty(), false);
		} finally {
			tab.close();
		}
	});
});
