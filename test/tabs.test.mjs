// Keeping open tabs of the same wiki in sync over http(s) with BroadcastChannel (src/tabs.ts),
// tested on both current TiddlyWiki and the oldest version the plugin supports.
import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrowser, createWiki, DIALOG, save, SETTINGS, startSaver, STATUS, wikiPage, World } from './harness.mjs';

const require = createRequire(import.meta.url);
const ADDRESS = 'https://me.github.io/loader/w/notes/notes.html';
const EDITING = '$:/temp/plugins/slaymaker1907/browser-nativesaver/editing-elsewhere';
const RELOAD_NEEDED = '$:/temp/plugins/slaymaker1907/browser-nativesaver/reload-needed';

const settle = async (rounds = 4) => {
	for (let i = 0; i < rounds; i++) {
		await new Promise(resolve => setTimeout(resolve, 5));
	}
};

for (const pkg of ['tiddlywiki', 'tiddlywiki-oldest']) {
	describe('open tabs in sync, on ' + pkg, () => {
		let coreTw;

		before(async () => {
			const folder = mkdtempSync(join(tmpdir(), 'nativesaver-tabs-'));
			writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: [] }));
			coreTw = require(pkg).TiddlyWiki();
			coreTw.boot.argv = [folder];
			await new Promise(resolve => coreTw.boot.boot(resolve));
		});

		const openServerWorld = ({ etags = true, listing = true } = {}) => {
			const world = new World();
			world.dirs.add('notes');
			world.served = 'notes';
			world.putServer = { etags, listing };
			world.writeFile('notes/notes.html', wikiPage('as opened', 'r1'));
			return world;
		};

		// Opens one tab of the wiki with a real $tw.Wiki and dirty-tracking saverHandler, matching
		// TiddlyWiki's SaverHandler registration order (initSavers first, then SaverHandler's change listener).
		const openTab = ({ world, url = ADDRESS, revision = 'r1', settings = {}, initialTiddlers = [{ title: 'Kept', text: 'k' }], indexedDB } = {}) => {
			const browser = createBrowser({ world, url, revision, indexedDB });
			const wiki = new coreTw.Wiki();
			wiki.addTiddler({ title: SETTINGS, 'sync-tabs?': 'yes', ...createWiki(settings).settings, ...settings });
			for (const t of initialTiddlers) {
				wiki.addTiddler(t);
			}
			// Drain initial setup change queue before savers attach, as TiddlyWiki boot does.
			wiki.clearTiddlerEventQueue();
			let dirtyUpdates = 0;
			const filterFn = wiki.compileFilter('[all[]] -[prefix[$:/temp/]] -[prefix[$:/state/]] -[[$:/StoryList]] -[[$:/HistoryList]] -[[$:/Import]]');
			const saverHandler = {
				numChanges: 0,
				pendingAutoSave: false,
				autosaves: 0,
				filterFn,
				updateDirtyStatus() { dirtyUpdates++; }
			};
			Object.assign(browser.window.$tw, {
				Tiddler: coreTw.Tiddler,
				wiki,
				saverHandler
			});
			browser.window.$tw.utils.stringifyList = coreTw.utils.stringifyList;
			browser.window.$tw.utils.parseStringArray = coreTw.utils.parseStringArray;

			const { saver } = startSaver(browser, wiki);

			// TiddlyWiki registers SaverHandler's change listener right after initSavers().
			wiki.addEventListener('change', changes => {
				const filtered = saverHandler.filterFn.call(wiki, iterator => {
					for (const [title, change] of Object.entries(changes)) {
						if (pkg === 'tiddlywiki' && !change.normal) {
							continue;
						}
						iterator(wiki.getTiddler(title), title);
					}
				});
				saverHandler.numChanges += filtered.length;
				saverHandler.updateDirtyStatus();
				if (saverHandler.pendingAutoSave) {
					if (saverHandler.numChanges > 0) {
						saverHandler.autosaves++;
					}
					saverHandler.pendingAutoSave = false;
				}
			});

			const shown = () => wiki.getTiddler(STATUS)?.fields || {};
			return { world, browser, wiki, saver, saverHandler, shown, get dirtyUpdates() { return dirtyUpdates; } };
		};

		test('syncs creations, edits and deletions across tabs while keeping StoryList, state/temp and follower dirty state local', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world, url: ADDRESS + '#TabA' });
			const tabB = openTab({ world, url: ADDRESS + '#TabB' });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			await settle();
			tabA.saverHandler.numChanges = 0;
			tabB.saverHandler.numChanges = 0;

			// Per-tab story and UI state stay separate.
			tabA.wiki.addTiddler({ title: '$:/StoryList', list: 'NoteA' });
			tabA.wiki.addTiddler({ title: '$:/HistoryList', text: '[{"title":"NoteA"}]' });
			tabA.wiki.addTiddler({ title: '$:/state/sidebar', text: 'no' });
			tabA.wiki.addTiddler({ title: '$:/temp/search', text: 'query' });
			tabA.wiki.addTiddler({ title: '$:/Import', text: 'pending' });
			tabB.wiki.addTiddler({ title: '$:/StoryList', list: 'Kept' });

			// Normal content creation, custom fields & tags, modification, and deletion sync live.
			tabA.wiki.addTiddler({ title: 'NoteA', text: 'hello from A', tags: '[[project one]] urgent', author: 'me' });
			await settle();

			assert.equal(tabB.wiki.getTiddlerText('NoteA'), 'hello from A');
			assert.deepEqual(Array.from(tabB.wiki.getTiddler('NoteA').fields.tags), ['project one', 'urgent']);
			assert.equal(tabB.wiki.getTiddler('NoteA').fields.author, 'me');
			assert.equal(tabB.wiki.getTiddler('$:/StoryList').fields.list[0], 'Kept', 'Tab B keeps its own StoryList');
			assert.equal(tabB.wiki.getTiddler('$:/state/sidebar'), undefined);
			assert.equal(tabB.wiki.getTiddler('$:/temp/search'), undefined);
			assert.equal(tabB.wiki.getTiddler('$:/Import'), undefined);

			// Originating Tab A is dirty; follower Tab B stays clean and triggers no autosave ping-pong.
			assert.equal(tabA.saverHandler.numChanges, 1);
			assert.equal(tabB.saverHandler.numChanges, 0);
			assert.equal(tabB.saverHandler.autosaves, 0);

			// Deleting Kept in Tab B syncs back to Tab A without marking Tab A extra-dirty for B's edit, while keeping A's own unsaved count.
			tabB.wiki.deleteTiddler('Kept');
			await settle();
			assert.equal(tabA.wiki.getTiddler('Kept'), undefined);
			assert.equal(tabB.saverHandler.numChanges, 1);
			assert.equal(tabA.saverHandler.numChanges, 1, 'Tab A retains its own unsaved dirty count');
		});

		test('isolates different wikis on the same origin and stays inactive on file://', async () => {
			const world = openServerWorld();
			world.dirs.add('other');
			world.writeFile('other/work.html', wikiPage('work', 'r1'));
			const notesA = openTab({ world, url: ADDRESS });
			const otherWiki = openTab({ world, url: 'https://me.github.io/loader/w/other/work.html' });
			const diskA = openTab({ world: new World(), url: 'file:///home/me/notes.html' });
			const diskB = openTab({ world: diskA.world, url: 'file:///home/me/notes.html' });
			await Promise.all([notesA.saver.ready, otherWiki.saver.ready, diskA.saver.ready, diskB.saver.ready]);
			await settle();

			notesA.wiki.addTiddler({ title: 'OnlyInNotes', text: 'secret' });
			diskA.wiki.addTiddler({ title: 'DiskEdit', text: 'local' });
			await settle();

			assert.equal(otherWiki.wiki.getTiddler('OnlyInNotes'), undefined);
			assert.equal(diskB.wiki.getTiddler('DiskEdit'), undefined);
		});

		test('announces open drafts without syncing draft keystrokes, and clears them on commit, cancel or tab close', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world });
			const tabB = openTab({ world });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			await settle();

			// Tab A starts editing "Kept".
			tabA.wiki.addTiddler({ title: "Draft of 'Kept'", text: 'half typed...', 'draft.of': 'Kept', 'draft.title': 'Kept' });
			await settle();

			assert.equal(tabB.wiki.getTiddler("Draft of 'Kept'"), undefined, 'draft tiddler itself stays in Tab A');
			assert.equal(tabB.wiki.getTiddlerText('Kept'), 'k');
			assert.deepEqual(Array.from(tabB.wiki.getTiddler(EDITING)?.fields.list || []), ['Kept']);
			assert.equal(tabB.saverHandler.numChanges, 0);

			// Commit in Tab A: saves new Kept and deletes Draft of 'Kept'.
			tabA.wiki.addTiddler({ title: 'Kept', text: 'finished edit' });
			tabA.wiki.deleteTiddler("Draft of 'Kept'");
			await settle();

			assert.equal(tabB.wiki.getTiddlerText('Kept'), 'finished edit');
			assert.deepEqual(Array.from(tabB.wiki.getTiddler(EDITING)?.fields.list || []), []);

			// Another draft in Tab A, then Tab A closes abruptly: Tab B clears Tab A's draft marker.
			tabA.wiki.addTiddler({ title: "Draft of 'Second'", text: 'wip', 'draft.of': 'Second', 'draft.title': 'Second' });
			await settle();
			assert.deepEqual(Array.from(tabB.wiki.getTiddler(EDITING)?.fields.list || []), ['Second']);

			tabA.browser.closePage();
			await settle();
			assert.deepEqual(Array.from(tabB.wiki.getTiddler(EDITING)?.fields.list || []), []);
		});

		test('advances follower baseline, ETag and dirty state after a save so switching tabs and saving in Tab B causes no false conflict', async () => {
			const world = openServerWorld();
			const backups = { 'save-style': 'single-file-version-backup', 'minutes-between-backups': '0', 'backups-to-keep': '0' };
			const tabA = openTab({ world, settings: backups });
			const tabB = openTab({ world, settings: backups });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			await settle();
			tabA.saverHandler.numChanges = 0;
			tabB.saverHandler.numChanges = 0;

			// Edit in Tab A, synced to Tab B; save from Tab A.
			tabA.wiki.addTiddler({ title: 'FromA', text: '1' });
			await settle();
			assert.equal(tabB.wiki.getTiddlerText('FromA'), '1');
			assert.equal((await save(tabA.saver, wikiPage('with FromA', 'r2'))).error, null);
			await settle();

			// Switching back to Tab B triggers onPageShown -> HEAD check, which sees Tab A's ETag as adopted!
			world.hidden = true;
			tabB.browser.showPage();
			await tabB.saver.idle();
			await settle();
			assert.equal(tabB.shown().state, 'ready', 'no false conflict on tab switch');
			assert.deepEqual(world.modals, []);

			// Also: if Tab A makes an unsaved edit and the user clicks Save in Tab B, Tab A's dirty count clears once Tab B saves it!
			tabA.saverHandler.numChanges = 0;
			tabA.wiki.addTiddler({ title: 'SavedByB', text: '2' });
			await settle();
			assert.equal(tabA.saverHandler.numChanges, 1);
			assert.equal(tabB.wiki.getTiddlerText('SavedByB'), '2');

			assert.equal((await save(tabB.saver, wikiPage('with FromA and SavedByB', 'r3'))).error, null);
			await settle();
			assert.equal(tabB.shown().state, 'ready');
			assert.equal(tabA.saverHandler.numChanges, 0, 'Tab A dirty indicator cleared when Tab B saved its synced edit');
			assert.equal(world.filesUnder('notes/backups/notes/').length, 2);
		});

		test('does not adopt a peer save while an already-rendered local save is in flight', async () => {
			const world = new World();
			const tabA = openTab({ world, url: 'https://example.com/wiki.html' });
			assert.equal((await save(tabA.saver, wikiPage('v1', 'r1'))).error, null);
			await tabA.saver.ready;
			const tabB = openTab({ world, url: 'https://example.com/wiki.html', indexedDB: tabA.browser.indexedDB, revision: 'r1' });
			await tabB.saver.ready;
			await settle();

			// Both tabs start saving pre-rendered HTML simultaneously while writes take 25 ms.
			world.writeDelayMs = 25;
			const [resA, resB] = await Promise.all([
				save(tabA.saver, wikiPage('from A', 'r2')),
				save(tabB.saver, wikiPage('stale from B without A', 'r3'))
			]);
			assert.equal(resA.error, null);
			assert.equal(resB.reported, false);
			assert.equal(tabB.shown().state, 'conflict', 'in-flight pre-rendered save must not overwrite Tab A');
			assert.equal(world.content('wiki.html'), wikiPage('from A', 'r2'));
		});

		test('a newly opened tab catches up with unsaved edits, deletions and open drafts from an existing tab', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world, initialTiddlers: [{ title: 'Kept', text: 'k' }, { title: 'ToDelete', text: 'bye' }] });
			await tabA.saver.ready;
			await settle();

			// Unsaved edits in Tab A (server still has the old version).
			tabA.wiki.addTiddler({ title: 'UnsavedNew', text: 'fresh' });
			tabA.wiki.deleteTiddler('ToDelete');
			tabA.wiki.addTiddler({ title: "Draft of 'Kept'", text: 'editing', 'draft.of': 'Kept', 'draft.title': 'Kept' });
			await settle();

			// Late-joining Tab C opens from the server's un-saved HTML.
			const tabC = openTab({ world, initialTiddlers: [{ title: 'Kept', text: 'k' }, { title: 'ToDelete', text: 'bye' }] });
			await tabC.saver.ready;
			await settle();
			tabC.saverHandler.numChanges = 0;

			assert.equal(tabC.wiki.getTiddlerText('UnsavedNew'), 'fresh');
			assert.equal(tabC.wiki.getTiddler('ToDelete'), undefined);
			assert.deepEqual(Array.from(tabC.wiki.getTiddler(EDITING)?.fields.list || []), ['Kept']);
		});

		test('a saved plugin or code change notifies peer tabs to reload instead of hot-patching code in memory', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world });
			const tabB = openTab({ world });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			await settle();

			tabA.wiki.addTiddler({ title: '$:/custom/module.js', type: 'application/javascript', 'module-type': 'macro', text: 'exports.name = "hi";' });
			await settle();
			assert.equal(tabB.wiki.getTiddler('$:/custom/module.js'), undefined, 'code module is not hot-patched into Tab B');
			assert.equal(tabB.wiki.getTiddler(RELOAD_NEEDED), undefined, 'no reload prompt before the new code is actually saved');

			assert.equal((await save(tabA.saver, wikiPage('with module', 'r2'))).error, null);
			await settle();
			assert.equal(tabB.wiki.getTiddlerText(RELOAD_NEEDED), 'yes');

			// If Tab B tries to save without reloading first, the new plugin on the server is protected by conflict detection.
			const blocked = await save(tabB.saver, wikiPage('without module', 'r3'));
			assert.equal(blocked.reported, false);
			assert.equal(tabB.shown().state, 'conflict');
		});

		test('toggling "Keep open tabs in sync" off and back on stops and resumes syncing without reloading', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world });
			const tabB = openTab({ world });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			await settle();

			tabA.wiki.addTiddler({ title: "Draft of 'Kept'", text: 'd', 'draft.of': 'Kept', 'draft.title': 'Kept' });
			await settle();
			assert.deepEqual(Array.from(tabB.wiki.getTiddler(EDITING)?.fields.list || []), ['Kept']);

			// Disable sync in Tab B: clears remote draft state and ignores new edits from Tab A.
			tabB.wiki.addTiddler({ title: SETTINGS, ...tabB.wiki.getTiddler(SETTINGS).fields, 'sync-tabs?': 'no' });
			await settle();
			assert.deepEqual(Array.from(tabB.wiki.getTiddler(EDITING)?.fields.list || []), []);

			tabA.wiki.addTiddler({ title: 'WhileOff', text: 'missed while off' });
			await settle();
			assert.equal(tabB.wiki.getTiddler('WhileOff'), undefined);

			// Re-enable sync in Tab B: reconnects and catches up with Tab A's unsaved edit and open draft!
			tabB.wiki.addTiddler({ title: SETTINGS, ...tabB.wiki.getTiddler(SETTINGS).fields, 'sync-tabs?': 'yes' });
			await settle();
			assert.equal(tabB.wiki.getTiddlerText('WhileOff'), 'missed while off');
			assert.deepEqual(Array.from(tabB.wiki.getTiddler(EDITING)?.fields.list || []), ['Kept']);
		});
	});
}
