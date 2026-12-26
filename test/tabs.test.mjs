// Keeping open tabs of the same wiki in sync over http(s) with BroadcastChannel (src/tabs.ts),
// tested on both current TiddlyWiki and the oldest version the plugin supports.
import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asBackup, createBrowser, createWiki, DIALOG, save, SETTINGS, startSaver, STATUS, wikiPage, World } from './harness.mjs';

const require = createRequire(import.meta.url);
const ADDRESS = 'https://me.github.io/loader/w/notes/notes.html';
const EDITING = '$:/temp/plugins/slaymaker1907/browser-nativesaver/editing-elsewhere';
const RELOAD_NEEDED = '$:/temp/plugins/slaymaker1907/browser-nativesaver/reload-needed';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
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
		// `password`: the one the wiki was opened with. Each tab has its own, as each page's TiddlyWiki.
		const openTab = ({ world, url = ADDRESS, revision = 'r1', settings = {}, initialTiddlers = [{ title: 'Kept', text: 'k' }], indexedDB, password = null } = {}) => {
			const browser = createBrowser({ world, url, revision, indexedDB });
			const crypto = new coreTw.utils.Crypto();
			crypto.setPassword(password);
			browser.window.$tw.crypto = crypto;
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

			const { saver, load } = startSaver(browser, wiki);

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
			return { crypto, world, browser, wiki, saver, folderMod: load('folder.js'), saverHandler, shown, get dirtyUpdates() { return dirtyUpdates; } };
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

		// Gives `tab` a plugin with `shadows`, again at each call, and queues a change of each shadow
		// tiddler as TiddlyWiki's startup/plugins.js does. The plugin is not in the page's story.
		const givePlugin = (tab, shadows) => {
			const tiddlers = Object.fromEntries(Object.entries(shadows).map(([title, text]) => [title, { title, text }]));
			tab.wiki.addTiddler({ title: '$:/temp/info-plugin', type: 'application/json', 'plugin-type': 'info', text: JSON.stringify({ tiddlers }) });
			tab.wiki.readPluginInfo(['$:/temp/info-plugin']);
			tab.wiki.registerPluginTiddlers('info', ['$:/temp/info-plugin']);
			tab.wiki.unpackPluginTiddlers();
			Object.keys(shadows).forEach(title => tab.wiki.enqueueTiddlerEvent(title, false, true));
		};

		test('a plugin\'s shadow tiddlers stay in their tab, e.g. $:/info/ at each resize of the window, and one that is changed, then deleted, is as shipped in each tab', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world });
			const tabB = openTab({ world });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			givePlugin(tabA, { '$:/info/width': '1000', '$:/config/shipped': 'yes' });
			givePlugin(tabB, { '$:/info/width': '800', '$:/config/shipped': 'yes' });
			await settle();
			givePlugin(tabA, { '$:/info/width': '640', '$:/config/shipped': 'yes' });
			await settle();
			assert.equal(tabB.wiki.getTiddlerText('$:/info/width'), '800');
			assert.equal(tabB.wiki.tiddlerExists('$:/info/width'), false, 'or the next save writes it into the wiki file');

			// The user's own version of a shadow tiddler is content.
			tabA.wiki.addTiddler({ title: '$:/config/shipped', text: 'no' });
			await settle();
			assert.equal(tabB.wiki.getTiddlerText('$:/config/shipped'), 'no');
			givePlugin(tabA, { '$:/info/width': '700', '$:/config/shipped': 'yes' });
			await settle();
			assert.equal(tabB.wiki.getTiddlerText('$:/config/shipped'), 'no', 'still the user\'s');
			tabB.saverHandler.numChanges = 0;
			tabA.wiki.deleteTiddler('$:/config/shipped');
			await settle();
			for (const tab of [tabA, tabB]) {
				assert.equal(tab.wiki.getTiddlerText('$:/config/shipped'), 'yes');
				assert.equal(tab.wiki.tiddlerExists('$:/config/shipped'), false);
			}
			assert.equal(tabB.saverHandler.numChanges, 0, 'a change of tab A only');
		});

		test('$:/isEncrypted stays in its tab: TiddlyWiki keeps it in step with the password of each tab', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world, url: ADDRESS + '#TabA' });
			const tabB = openTab({ world, url: ADDRESS + '#TabB' });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			tabB.wiki.addTiddler({ title: '$:/isEncrypted', text: 'no' });
			await settle();
			assert.equal(tabA.wiki.getTiddler('$:/isEncrypted'), undefined);
			// A password is set in tab A.
			tabA.wiki.addTiddler({ title: '$:/isEncrypted', text: 'yes' });
			tabA.wiki.addTiddler({ title: 'NoteA', text: 'a' });
			await settle();
			assert.equal(tabB.wiki.getTiddlerText('NoteA'), 'a');
			assert.equal(tabB.wiki.getTiddlerText('$:/isEncrypted'), 'no', 'tab B has no password');
			tabA.wiki.deleteTiddler('$:/isEncrypted');
			tabA.wiki.addTiddler({ title: 'NoteA', text: 'b' });
			await settle();
			assert.equal(tabB.wiki.getTiddlerText('NoteA'), 'b');
			assert.equal(tabB.wiki.getTiddlerText('$:/isEncrypted'), 'no');
			// A tab that opens is not sent it either.
			tabA.wiki.addTiddler({ title: '$:/isEncrypted', text: 'yes' });
			await settle();
			const tabC = openTab({ world, url: ADDRESS + '#TabC' });
			await tabC.saver.ready;
			await settle();
			assert.equal(tabC.wiki.getTiddlerText('NoteA'), 'b');
			assert.equal(tabC.wiki.getTiddler('$:/isEncrypted'), undefined);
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

		for (const saved of [true, false]) test(`a backup put back in place of the wiki file is not changed by a tab that was open before, ${saved ? 'and saved since' : 'on the version of that backup'}`, async () => {
			const world = openServerWorld();
			const before = openTab({ world });
			await before.saver.ready;
			before.wiki.addTiddler({ title: 'Kept', text: 'ruined by mistake' });
			await settle();
			if (saved) {
				assert.equal((await save(before.saver, wikiPage('ruined', 'r2'))).error, null);
			}
			before.wiki.addTiddler({ title: 'Later', text: 'not saved' });
			await settle();
			world.writeFile('notes/notes.html', asBackup(wikiPage('as opened', 'r1')));
			const restored = openTab({ world, revision: 'r1 backup' });
			await restored.saver.ready;
			await settle();
			before.wiki.addTiddler({ title: 'Kept', text: 'edited once more' });
			await settle();
			assert.equal(restored.wiki.getTiddlerText('Kept'), 'k');
			assert.equal(restored.wiki.getTiddlerText('Later'), undefined);
			restored.wiki.addTiddler({ title: 'Mine', text: 'after the backup' });
			await settle();
			assert.equal(before.wiki.getTiddlerText('Mine'), undefined, 'nor does it change that tab');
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

		// Saves as TiddlyWiki's SaverHandler does, which counts no change once the saver calls back.
		let revision = 100;
		const saveCounted = (tab, whenSaved = () => {}) => new Promise(resolve => {
			assert.equal(tab.saver.save(wikiPage('saved', 'r' + ++revision), 'save', err => {
				assert.equal(err, null);
				whenSaved();
				tab.saverHandler.numChanges = 0;
				tab.saverHandler.updateDirtyStatus();
				settle().then(resolve);
			}), true);
		});

		for (const [place, open] of [
			['on a server', () => openTab({ world: Object.assign(openServerWorld(), { answerDelayMs: 25 }) })],
			['to a file', () => openTab({ world: Object.assign(new World(), { writeDelayMs: 25 }), url: 'https://example.com/wiki.html' })]
		]) {
			test('an edit made while a save is written stays counted as a change, ' + place, async () => {
				const tab = open();
				await tab.saver.ready;
				tab.wiki.addTiddler({ title: 'Kept', text: 'in the save' });
				tab.wiki.addTiddler({ title: 'Reverted', text: 'as saved' });
				await settle();
				for (const edit of [
					() => tab.wiki.addTiddler({ title: 'Kept', text: 'after the save was rendered' }),
					() => tab.wiki.addTiddler({ title: 'New', text: 'n' }),
					() => tab.wiki.deleteTiddler('New'),
					() => tab.wiki.addTiddler({ title: "Draft of 'Kept'", text: 'typing', 'draft.of': 'Kept', 'draft.title': 'Kept' })
				]) {
					const saving = saveCounted(tab);
					await settle(1);
					edit();
					await saving;
					assert.ok(tab.saverHandler.numChanges > 0, 'the file lacks it: ' + edit);
				}
				// The next save has them all. What it does not write, or finds as it was, is no change.
				const saving = saveCounted(tab);
				await settle(1);
				tab.wiki.addTiddler({ title: 'Reverted', text: 'something else' });
				await settle(1);
				tab.wiki.addTiddler({ title: 'Reverted', text: 'as saved' });
				tab.wiki.addTiddler({ title: '$:/StoryList', list: 'Kept' });
				tab.wiki.addTiddler({ title: '$:/state/tab', text: 'open' });
				await saving;
				assert.equal(tab.saverHandler.numChanges, 0);
			});
		}

		test('two saves that overlap leave no change counted when the second has the edit made during the first', async () => {
			const tab = openTab({ world: Object.assign(openServerWorld(), { answerDelayMs: 25 }) });
			await tab.saver.ready;
			const first = saveCounted(tab);
			await settle(1);
			tab.wiki.addTiddler({ title: 'Kept', text: 'edited' });
			await settle(1);
			await Promise.all([first, saveCounted(tab)]);
			assert.equal(tab.saverHandler.numChanges, 0);
		});

		test('an edit made during a save stays counted as a change when the next save, which has it, fails', async () => {
			const world = openServerWorld();
			const tab = openTab({ world });
			await tab.saver.ready;
			world.answerDelayMs = 25;
			// Before the second save is sent.
			const first = saveCounted(tab, () => { world.offline = true; });
			await settle(1);
			tab.wiki.addTiddler({ title: 'Kept', text: 'edited' });
			await settle(1);
			const second = save(tab.saver, wikiPage('with the edit', 'second'), 'autosave');
			await Promise.all([first, second]);
			assert.notEqual(tab.shown().state, 'ready');
			assert.ok(tab.saverHandler.numChanges > 0);
		});

		test('an edit of another tab, taken while a save is written, is a change of that tab only', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world });
			const tabB = openTab({ world });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			await settle();
			tabA.saverHandler.numChanges = 0;
			tabB.saverHandler.numChanges = 0;
			world.answerDelayMs = 40;
			const saving = saveCounted(tabA);
			await settle(1);
			tabB.wiki.addTiddler({ title: 'FromB', text: 'b' });
			await saving;
			assert.equal(tabA.wiki.getTiddlerText('FromB'), 'b');
			assert.equal(tabA.saverHandler.numChanges, 0);
			assert.equal(tabB.saverHandler.numChanges, 1);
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

		// Back in view, a tab checks the file: `state` is then "ready", or "conflict".
		const backInView = async tab => {
			tab.world.hidden = true;
			tab.browser.showPage();
			await tab.saver.idle();
			await settle();
			return tab.shown().state;
		};

		// The wiki's tiddlers, as a save writes them, and the page that holds them.
		const contentOf = wiki => {
			const tiddlers = [];
			wiki.each((tiddler, title) => /^\$:\/(temp|state)\//.test(title) || tiddlers.push(tiddler.getFieldStrings()));
			return tiddlers.sort((a, b) => a.title < b.title ? -1 : 1);
		};
		const storePage = (tiddlers, mark) => wikiPage('<script class="tiddlywiki-tiddler-store" type="application/json">'
			+ JSON.stringify(tiddlers).replace(/</g, '\\u003C') + '</script>', mark);
		const saveContent = async (tab, mark) => {
			const result = await save(tab.saver, storePage(contentOf(tab.wiki), mark));
			await settle();
			return result;
		};
		const until = async (done, what) => {
			for (let i = 0; i < 200 && !done(); i++) {
				await settle(1);
			}
			assert.ok(done(), what);
		};
		// Two tabs of a wiki with `tiddlers`.
		const twoTabs = async (tiddlers = [{ title: 'Kept', text: 'k' }]) => {
			const world = openServerWorld();
			// A tab that finds the file changed waits for another one to tell of its save.
			world.longestWait = 100;
			const tabs = [openTab({ world, initialTiddlers: tiddlers }), openTab({ world, initialTiddlers: tiddlers })];
			await Promise.all(tabs.map(tab => tab.saver.ready));
			await settle();
			world.writeFile('notes/notes.html', storePage(contentOf(tabs[0].wiki), 'r1'));
			tabs.forEach(tab => { tab.saverHandler.numChanges = 0; });
			return { world, tabA: tabs[0], tabB: tabs[1] };
		};

		test('after "Combine and save" in a tab, the other tab has what was combined and takes the save: no conflict there', async () => {
			const { world, tabA, tabB } = await twoTabs();
			assert.equal((await saveContent(tabB, 'r2')).error, null);
			world.writeFile('notes/notes.html', storePage([...contentOf(tabB.wiki), { title: 'External', text: 'from the phone' }], 'x1'));
			assert.equal(await backInView(tabB), 'conflict');
			await until(() => tabB.shown()['can-combine'] === 'yes', 'the lists');
			await tabB.saver.combine();
			assert.equal((await saveContent(tabB, 'r3')).error, null);
			assert.deepEqual(contentOf(tabA.wiki), contentOf(tabB.wiki));
			assert.equal(await backInView(tabA), 'ready');
			tabA.wiki.addTiddler({ title: 'FromA', text: 'a' });
			await settle();
			assert.equal((await saveContent(tabA, 'r4')).error, null);
			assert.equal(await backInView(tabB), 'ready');
		});

		test('two tabs that each resolved a conflict over the file still follow each other, with what each edited during the conflict', async () => {
			const { world, tabA, tabB } = await twoTabs();
			world.writeFile('notes/notes.html', storePage([...contentOf(tabB.wiki), { title: 'External', text: 'from the phone' }], 'x1'));
			assert.deepEqual([await backInView(tabB), await backInView(tabA)], ['conflict', 'conflict']);
			tabA.wiki.addTiddler({ title: 'In A meanwhile', text: 'a' });
			tabB.wiki.addTiddler({ title: 'In B meanwhile', text: 'b' });
			await settle();
			assert.deepEqual(contentOf(tabA.wiki), contentOf(tabB.wiki));
			await until(() => tabB.shown()['can-combine'] === 'yes' && tabA.shown()['can-combine'] === 'yes', 'the lists');
			assert.equal(tabA.shown()['changed-on-page'], '[[In A meanwhile]] [[In B meanwhile]]');
			await tabB.saver.combine();
			assert.equal((await saveContent(tabB, 'r2')).error, null);
			await tabA.saver.combine();
			assert.equal((await saveContent(tabA, 'r3')).error, null);
			let mark = 4;
			for (const [from, to] of [[tabA, tabB], [tabB, tabA], [tabA, tabB], [tabB, tabA]]) {
				from.wiki.addTiddler({ title: 'Edit ' + mark, text: 'e' });
				await settle();
				assert.equal((await saveContent(from, 'r' + mark++)).reported, true, 'saved');
				assert.equal(await backInView(to), 'ready');
				assert.deepEqual(contentOf(to.wiki), contentOf(from.wiki));
			}
		});

		test('a tab in a conflict goes on taking the edits of a tab it follows, also once a third tab opens: no edit of it is lost by "Combine and save"', async () => {
			// The tab where the user types shows the conflict too, or was not looked at yet.
			for (const seen of [false, true]) {
				const { world, tabA, tabB } = await twoTabs([{ title: 'Kept', text: 'k' }, { title: 'Note', text: 'first' }]);
				const external = contentOf(tabA.wiki).map(fields => fields.title === 'Note' ? { ...fields, text: 'from the phone' } : fields);
				world.writeFile('notes/notes.html', storePage(external, 'x1'));
				assert.equal(await backInView(tabA), 'conflict');
				if (seen) {
					assert.equal(await backInView(tabB), 'conflict');
				}
				const third = openTab({ world, revision: 'x1', initialTiddlers: external });
				await third.saver.ready;
				await settle();
				tabB.wiki.addTiddler({ title: 'Note', text: 'typed in B' });
				await settle();
				assert.equal(tabA.wiki.getTiddlerText('Note'), 'typed in B');
				await until(() => tabA.shown().changes === 'read', 'the lists');
				assert.deepEqual([tabA.shown()['changed-on-both'], tabA.shown()['can-combine']], ['Note', '']);
				await tabA.saver.combine();
				await settle();
				assert.equal(tabB.wiki.getTiddlerText('Note'), 'typed in B');
			}
		});

		test('a conflict in two tabs, with one reloaded and "Combine and save" in the other: each then follows the other again', async () => {
			const { world, tabA, tabB } = await twoTabs();
			world.writeFile('notes/notes.html', storePage([...contentOf(tabB.wiki), { title: 'External', text: 'from the phone' }], 'x1'));
			assert.deepEqual([await backInView(tabA), await backInView(tabB)], ['conflict', 'conflict']);
			tabB.wiki.addTiddler({ title: 'In B', text: 'b' });
			await settle();
			tabA.browser.closePage();
			const reloaded = openTab({ world, revision: 'x1', initialTiddlers: [{ title: 'Kept', text: 'k' }, { title: 'External', text: 'from the phone' }] });
			await reloaded.saver.ready;
			await settle();
			reloaded.wiki.addTiddler({ title: 'In A', text: 'a' });
			await settle();
			await until(() => tabB.shown()['can-combine'] === 'yes', 'the lists');
			await tabB.saver.combine();
			assert.equal((await saveContent(tabB, 'r2')).error, null);
			assert.equal(await backInView(reloaded), 'ready');
			let mark = 3;
			for (const [from, to] of [[reloaded, tabB], [tabB, reloaded], [reloaded, tabB]]) {
				from.wiki.addTiddler({ title: 'Edit ' + mark, text: 'e' });
				await settle();
				assert.equal((await saveContent(from, 'r' + mark++)).reported, true, 'saved');
				assert.equal(await backInView(to), 'ready');
				assert.deepEqual(contentOf(to.wiki), contentOf(from.wiki));
			}
			assert.deepEqual(['In A', 'In B', 'External'].filter(title => !tabB.wiki.tiddlerExists(title)), []);
		});

		test('...and an edit of the reloaded tab, not saved yet, of what the file changed stays, and comes to the other tab', async () => {
			const { world, tabA, tabB } = await twoTabs([{ title: 'Kept', text: 'k' }, { title: 'Note', text: 'first' }]);
			const external = contentOf(tabA.wiki).map(fields => fields.title === 'Note' ? { ...fields, text: 'from the phone' } : fields);
			world.writeFile('notes/notes.html', storePage(external, 'x1'));
			assert.equal(await backInView(tabB), 'conflict');
			tabB.wiki.addTiddler({ title: 'In B', text: 'b' });
			await settle();
			tabA.browser.closePage();
			const reloaded = openTab({ world, revision: 'x1', initialTiddlers: external });
			await reloaded.saver.ready;
			await settle();
			reloaded.wiki.addTiddler({ title: 'Note', text: 'typed after the reload' });
			await settle();
			await until(() => tabB.shown()['can-combine'] === 'yes', 'the lists');
			await tabB.saver.combine();
			// The first save after it fails: the next one is as good.
			world.failNextWrite = true;
			assert.match((await saveContent(tabB, 'r2')).error, /500 Disk full/);
			assert.equal((await saveContent(tabB, 'r3')).error, null);
			assert.equal(await backInView(reloaded), 'ready');
			assert.ok(reloaded.saverHandler.numChanges > 0, 'its edit is not saved');
			for (const tab of [reloaded, tabB]) {
				assert.deepEqual([tab.wiki.getTiddlerText('Note'), tab.wiki.getTiddlerText('In B')], ['typed after the reload', 'b']);
			}
		});

		test('an edit made in a tab opened during the conflict, of a tiddler that the other tab edited too, is not replaced by "Combine and save" there: a conflict', async () => {
			for (const change of ['edited', 'deleted']) {
				const { world, tabA, tabB } = await twoTabs([{ title: 'Kept', text: 'k' }, { title: 'Note', text: 'first' }]);
				const external = [...contentOf(tabA.wiki), { title: 'External', text: 'from the phone' }];
				if (change === 'edited') {
					tabA.wiki.addTiddler({ title: 'Note', text: 'a draft of an idea' });
				} else {
					tabA.wiki.deleteTiddler('Note');
				}
				await settle();
				world.writeFile('notes/notes.html', storePage(external, 'x1'));
				assert.equal(await backInView(tabA), 'conflict');
				tabB.browser.closePage();
				const reloaded = openTab({ world, revision: 'x1', initialTiddlers: external });
				await reloaded.saver.ready;
				await settle();
				reloaded.wiki.addTiddler({ title: 'Note', text: 'typed again, and longer' });
				await settle();
				await until(() => tabA.shown()['can-combine'] === 'yes', 'the lists');
				await tabA.saver.combine();
				assert.equal((await saveContent(tabA, 'r2')).error, null);
				assert.equal(reloaded.wiki.getTiddlerText('Note'), 'typed again, and longer', change);
				assert.equal(await backInView(reloaded), 'conflict', change);
				await until(() => reloaded.shown().changes === 'read', 'the lists');
				assert.equal(reloaded.shown()['changed-on-both'], 'Note', change);
			}
		});

		test('an edit taken from a third tab is not replaced by "Combine and save" in a tab that never had it', async () => {
			const { world, tabA, tabB } = await twoTabs([{ title: 'Kept', text: 'k' }, { title: 'Note', text: 'first' }]);
			const edited = [...contentOf(tabA.wiki), { title: 'External', text: 'from the phone' }];
			world.writeFile('notes/notes.html', storePage(edited, 'x1'));
			assert.equal(await backInView(tabA), 'conflict');
			await until(() => tabA.shown()['can-combine'] === 'yes', 'the lists');
			await tabA.saver.combine();
			world.failNextWrite = true;
			assert.match((await saveContent(tabA, 'r2')).error, /500 Disk full/);
			const third = openTab({ world, revision: 'x1', initialTiddlers: edited });
			await third.saver.ready;
			await settle();
			world.writeFile('notes/notes.html', storePage(edited.map(fields => (fields.title === 'Note' ? { ...fields, text: 'from the phone' } : fields)), 'x2'));
			tabB.wiki.addTiddler({ title: 'Note', text: 'typed in B' });
			await settle();
			assert.equal(tabA.wiki.getTiddlerText('Note'), 'typed in B');
			// The third tab did not take it, or shows it as changed on both sides.
			assert.equal(await backInView(third), 'conflict');
			await until(() => third.shown().changes === 'read', 'the lists');
			await third.saver.combine();
			await saveContent(third, 'r3');
			assert.deepEqual([tabA, tabB].map(tab => tab.wiki.getTiddlerText('Note')), ['typed in B', 'typed in B']);
			assert.equal((await saveContent(tabA, 'r4')).error, null);
			assert.equal(tabA.shown().state, 'conflict');
		});

		test('a tab whose "Combine and save" could not be written, and one that has the file\'s version: neither replaces an edit of the other', async () => {
			for (const opened of ['before', 'after']) {
				const { world, tabA, tabB } = await twoTabs([{ title: 'Kept', text: 'k' }, { title: 'Note', text: 'first' }]);
				const external = [...contentOf(tabA.wiki), { title: 'External', text: 'from the phone' }];
				world.writeFile('notes/notes.html', storePage(external, 'x1'));
				assert.equal(await backInView(tabA), 'conflict');
				tabB.browser.closePage();
				const open = async () => {
					const tab = openTab({ world, revision: 'x1', initialTiddlers: external });
					await tab.saver.ready;
					await settle();
					return tab;
				};
				let reloaded = opened === 'before' ? await open() : null;
				await until(() => tabA.shown()['can-combine'] === 'yes', 'the lists');
				await tabA.saver.combine();
				world.failNextWrite = true;
				assert.match((await saveContent(tabA, 'r2')).error, /500 Disk full/);
				reloaded = reloaded || await open();
				reloaded.wiki.addTiddler({ title: 'Note', text: 'typed after the reload' });
				await settle();
				tabA.wiki.addTiddler({ title: 'Note', text: 'typed in A' });
				await settle();
				assert.deepEqual([tabA, reloaded].map(tab => tab.wiki.getTiddlerText('Note')), ['typed in A', 'typed after the reload'], opened);
				assert.equal((await saveContent(tabA, 'r3')).error, null);
				assert.equal(await backInView(reloaded), 'conflict', opened);
				await until(() => reloaded.shown().changes === 'read', 'the lists');
				assert.equal(reloaded.shown()['changed-on-both'], 'Note', opened);
			}
		});

		test('an edit made while "Combine and save" is written comes to a tab opened during the conflict', async () => {
			const { world, tabA, tabB } = await twoTabs();
			const external = [...contentOf(tabA.wiki), { title: 'External', text: 'from the phone' }];
			world.writeFile('notes/notes.html', storePage(external, 'x1'));
			assert.equal(await backInView(tabA), 'conflict');
			tabB.browser.closePage();
			const reloaded = openTab({ world, revision: 'x1', initialTiddlers: external });
			await reloaded.saver.ready;
			await settle();
			await until(() => tabA.shown()['can-combine'] === 'yes', 'the lists');
			await tabA.saver.combine();
			world.answerDelayMs = 30;
			const saved = saveContent(tabA, 'r2');
			await sleep(5);
			tabA.wiki.addTiddler({ title: 'Meanwhile', text: 'typed' });
			assert.equal((await saved).error, null);
			world.answerDelayMs = 0;
			await settle();
			assert.equal(reloaded.wiki.getTiddlerText('Meanwhile'), 'typed');
			assert.equal((await saveContent(tabA, 'r3')).error, null);
			assert.equal(await backInView(reloaded), 'ready');
		});

		test('a tab whose "Combine and save" could not be written at first: the next save is taken by a tab opened during the conflict, with an edit made since in a third', async () => {
			const { world, tabA, tabB } = await twoTabs();
			const external = [...contentOf(tabA.wiki), { title: 'External', text: 'from the phone' }];
			world.writeFile('notes/notes.html', storePage(external, 'x1'));
			assert.equal(await backInView(tabA), 'conflict');
			const third = openTab({ world, revision: 'x1', initialTiddlers: external });
			await third.saver.ready;
			await settle();
			await until(() => tabA.shown()['can-combine'] === 'yes', 'the lists');
			await tabA.saver.combine();
			world.failNextWrite = true;
			assert.match((await saveContent(tabA, 'r2')).error, /500 Disk full/);
			tabB.wiki.addTiddler({ title: 'In B', text: 'b' });
			await settle();
			assert.equal((await saveContent(tabA, 'r3')).error, null);
			assert.equal(await backInView(third), 'ready');
			assert.deepEqual(contentOf(third.wiki), contentOf(tabA.wiki));
		});

		test('a tab brought back with Back, or whose sync is enabled again, on an older version: the other tab does not take its edits', async () => {
			for (const how of ['back', 'setting']) {
				const { tabA, tabB } = await twoTabs([{ title: 'Kept', text: 'k' }, { title: 'Note', text: 'first' }]);
				const sync = value => tabB.wiki.addTiddler({ ...tabB.wiki.getTiddler(SETTINGS).getFieldStrings(), 'sync-tabs?': value });
				if (how === 'back') {
					tabB.browser.pageEvent('pagehide');
				} else {
					sync('no');
				}
				await settle();
				tabA.wiki.addTiddler({ title: 'Note', text: 'written in A' });
				await settle();
				assert.equal((await saveContent(tabA, 'r2')).error, null);
				if (how === 'back') {
					tabB.browser.pageEvent('pageshow');
				} else {
					sync('yes');
				}
				await settle();
				assert.equal(await backInView(tabB), 'conflict', how);
				tabB.wiki.addTiddler({ title: 'Note', text: 'first, then edited in B' });
				await settle();
				assert.equal(tabA.wiki.getTiddlerText('Note'), 'written in A', how);
			}
		});

		test('a tab brought back during a conflict of the other tab, or whose sync is enabled again: the edits go both ways', async () => {
			for (const how of ['back', 'setting']) {
				for (const finds of ['no conflict', 'the conflict first']) {
					const { world, tabA, tabB } = await twoTabs([{ title: 'Kept', text: 'k' }, { title: 'Note', text: 'first' }, { title: 'Other', text: 'first' }]);
					const sync = value => tabB.wiki.addTiddler({ ...tabB.wiki.getTiddler(SETTINGS).getFieldStrings(), 'sync-tabs?': value });
					how === 'back' ? tabB.browser.pageEvent('pagehide') : sync('no');
					await settle();
					world.writeFile('notes/notes.html', storePage([...contentOf(tabA.wiki), { title: 'External', text: 'from the phone' }], 'x1'));
					assert.equal(await backInView(tabA), 'conflict');
					if (finds === 'the conflict first') {
						assert.equal(await backInView(tabB), 'conflict');
					}
					how === 'back' ? tabB.browser.pageEvent('pageshow') : sync('yes');
					await settle();
					for (const [from, to, title] of [[tabA, tabB, 'Note'], [tabB, tabA, 'Other']]) {
						from.wiki.addTiddler({ title, text: 'a paragraph' });
						await settle();
						to.wiki.addTiddler({ title, text: to.wiki.getTiddlerText(title) + ', a word' });
						await settle();
						assert.deepEqual([from, to].map(tab => tab.wiki.getTiddlerText(title)), ['a paragraph, a word', 'a paragraph, a word'], how + ', ' + finds);
					}
				}
			}
		});

		test('a tab brought back without an edit that the other one made since, to what it had edited: the edits go both ways', async () => {
			for (const how of ['back', 'setting']) {
				const { tabA, tabB } = await twoTabs([{ title: 'Kept', text: 'k' }, { title: 'Note', text: 'first' }, { title: 'Other', text: 'first' }]);
				const sync = value => tabB.wiki.addTiddler({ ...tabB.wiki.getTiddler(SETTINGS).getFieldStrings(), 'sync-tabs?': value });
				tabB.wiki.addTiddler({ title: 'Note', text: 'from B' });
				await settle();
				how === 'back' ? tabB.browser.pageEvent('pagehide') : sync('no');
				await settle();
				tabA.wiki.addTiddler({ title: 'Note', text: 'from B, then A' });
				await settle();
				how === 'back' ? tabB.browser.pageEvent('pageshow') : sync('yes');
				await settle();
				assert.deepEqual([tabA, tabB].map(tab => tab.wiki.getTiddlerText('Note')), ['from B, then A', 'from B, then A'], how);
				tabB.wiki.addTiddler({ title: 'Other', text: 'a paragraph' });
				await settle();
				assert.equal(tabA.wiki.getTiddlerText('Other'), 'a paragraph', how);
				assert.equal((await saveContent(tabB, 'r2')).error, null);
				assert.equal(await backInView(tabA), 'ready', how);
			}
		});

		test('a tab with code that is not saved, and one that is opened or comes back: the edits go both ways, and the save of the code asks the other to reload', async () => {
			const code = { title: '$:/config/Plugins/Disabled/$:/plugins/x', text: 'yes' };
			const initial = [{ title: 'Kept', text: 'k' }, { title: 'Note', text: 'first' }, { title: 'Other', text: 'first' }];
			for (const conflict of [false, true]) {
				for (const [what, comes] of [
					['the other tab comes back', async (world, tabA, tabB) => {
						tabB.browser.pageEvent('pagehide');
						await settle();
						tabA.wiki.addTiddler(code);
						await settle();
						tabB.browser.pageEvent('pageshow');
					}],
					['the other tab comes back, to a tiddler it edited that was edited since', async (world, tabA, tabB) => {
						tabB.wiki.addTiddler({ title: 'Note', text: 'from B' });
						await settle();
						tabB.browser.pageEvent('pagehide');
						await settle();
						tabA.wiki.addTiddler(code);
						tabA.wiki.addTiddler({ title: 'Note', text: 'from B, then A' });
						await settle();
						tabB.browser.pageEvent('pageshow');
					}],
					['the tab with the code comes back', async (world, tabA) => {
						tabA.wiki.addTiddler(code);
						await settle();
						tabA.browser.pageEvent('pagehide');
						await settle();
						tabA.browser.pageEvent('pageshow');
					}],
					['a third tab is opened', async (world, tabA) => {
						tabA.wiki.addTiddler(code);
						await settle();
						await openTab({ world, initialTiddlers: initial }).saver.ready;
					}],
					['the other tab is reloaded', async (world, tabA, tabB) => {
						tabA.wiki.addTiddler(code);
						await settle();
						tabB.browser.closePage();
						const reloaded = openTab({ world, initialTiddlers: initial });
						await reloaded.saver.ready;
						return reloaded;
					}]
				]) {
					if (conflict && what === 'the other tab is reloaded') {
						continue; // it has the file's version, then
					}
					const name = what + (conflict ? ', in a conflict' : '');
					const { world, tabA, tabB } = await twoTabs(initial);
					if (conflict) {
						world.writeFile('notes/notes.html', storePage([...contentOf(tabA.wiki), { title: 'External', text: 'from the phone' }], 'x1'));
						assert.deepEqual([await backInView(tabA), await backInView(tabB)], ['conflict', 'conflict']);
					}
					const other = await comes(world, tabA, tabB) || tabB;
					await settle();
					for (const [from, to, title] of [[tabA, other, 'Other'], [other, tabA, 'Kept']]) {
						from.wiki.addTiddler({ title, text: 'a paragraph' });
						await settle();
						to.wiki.addTiddler({ title, text: to.wiki.getTiddlerText(title) + ', a word' });
						await settle();
						assert.deepEqual([from, to].map(tab => tab.wiki.getTiddlerText(title)), ['a paragraph, a word', 'a paragraph, a word'], name);
					}
					assert.equal(other.wiki.tiddlerExists(code.title), false, 'the code stays in its tab');
					if (!conflict) {
						assert.equal((await saveContent(tabA, 'r2')).error, null);
						await settle();
						assert.equal(other.wiki.getTiddlerText(RELOAD_NEEDED), 'yes', name);
					}
				}
			}
		});

		test('during a conflict in both tabs, an edit made in one while its sync was disabled comes to the other: the edits go both ways', async () => {
			for (const field of ['sync-tabs?', 'enable-saver?']) {
				const { world, tabA, tabB } = await twoTabs([{ title: 'Kept', text: 'k' }, { title: 'Other', text: 'first' }]);
				const set = value => tabB.wiki.addTiddler({ ...tabB.wiki.getTiddler(SETTINGS).getFieldStrings(), [field]: value });
				world.writeFile('notes/notes.html', storePage([...contentOf(tabA.wiki), { title: 'External', text: 'from the phone' }], 'x1'));
				assert.deepEqual([await backInView(tabA), await backInView(tabB)], ['conflict', 'conflict']);
				set('no');
				await settle();
				tabB.wiki.addTiddler({ title: 'Meanwhile', text: 'typed' });
				await settle();
				set('yes');
				await settle();
				assert.equal(tabA.wiki.getTiddlerText('Meanwhile'), 'typed', field);
				tabB.wiki.addTiddler({ title: 'Other', text: 'a paragraph' });
				await settle();
				tabA.wiki.addTiddler({ title: 'Other', text: tabA.wiki.getTiddlerText('Other') + ', a word' });
				await settle();
				assert.deepEqual([tabA, tabB].map(tab => tab.wiki.getTiddlerText('Other')), ['a paragraph, a word', 'a paragraph, a word'], field);
			}
		});

		test('once a third tab opens, two tabs with different versions of the file: no edit of one replaces an edit of the other', async () => {
			const disabled = { title: '$:/config/Plugins/Disabled/$:/plugins/x', text: 'yes' };
			const plugin = { title: '$:/plugins/x', type: 'application/json', 'plugin-type': 'plugin', text: '{"tiddlers":{}}' };
			for (const [what, third, differ] of [
				['code that is not saved in one, and a save of the other', true, async (world, tabA, tabB) => {
					tabB.wiki.addTiddler(disabled);
					await settle();
					tabA.wiki.addTiddler({ title: 'Kept', text: 'edited' });
					await settle();
					assert.equal((await saveContent(tabA, 'r2')).error, null);
				}],
				['code that is not saved in one, and "Combine and save" in the other, without a third tab', false, async (world, tabA, tabB) => {
					world.writeFile('notes/notes.html', storePage([...contentOf(tabA.wiki), { title: 'External', text: 'from the phone' }], 'x1'));
					tabB.wiki.addTiddler(disabled);
					await settle();
					assert.equal(await backInView(tabA), 'conflict');
					await until(() => tabA.shown()['can-combine'] === 'yes', 'the lists');
					await tabA.saver.combine();
					assert.equal((await saveContent(tabA, 'r2')).error, null);
				}],
				['code that one saved, and the other did not reload', true, async (world, tabA, tabB) => {
					tabA.wiki.addTiddler(plugin);
					await settle();
					assert.equal((await saveContent(tabA, 'r2')).error, null);
					assert.equal(tabB.wiki.getTiddlerText(RELOAD_NEEDED), 'yes');
				}],
				['a conflict that one combined, and the other left', true, async (world, tabA, tabB) => {
					world.writeFile('notes/notes.html', storePage([...contentOf(tabA.wiki), { title: 'External', text: 'from the phone' }], 'x1'));
					assert.deepEqual([await backInView(tabA), await backInView(tabB)], ['conflict', 'conflict']);
					await until(() => tabA.shown()['can-combine'] === 'yes', 'the lists');
					await tabA.saver.combine();
					assert.equal((await saveContent(tabA, 'r2')).error, null);
				}]
			]) {
				for (const typedIn of ['the newer', 'the older', ...(third ? ['the third'] : [])]) {
					const { world, tabA, tabB } = await twoTabs([{ title: 'Kept', text: 'k' }, { title: 'Note', text: 'first' }]);
					await differ(world, tabA, tabB);
					let opened = null;
					if (third) {
						opened = openTab({ world, revision: 'r2', initialTiddlers: contentOf(tabA.wiki).filter(fields => fields.title !== SETTINGS) });
						await opened.saver.ready;
						await settle();
					}
					const from = { 'the newer': tabA, 'the older': tabB, 'the third': opened }[typedIn], to = from === tabB ? tabA : tabB;
					from.wiki.addTiddler({ title: 'Note', text: 'first, and a paragraph' });
					await settle();
					if (from !== tabB) {
						assert.equal((await saveContent(from, 'r3')).error, null);
					}
					to.wiki.addTiddler({ title: 'Note', text: to.wiki.getTiddlerText('Note') + ', a word' });
					await settle();
					const name = what + ': typed in ' + typedIn;
					assert.match(from.wiki.getTiddlerText('Note'), /a paragraph/, name);
					if (from !== tabB) {
						tabA.wiki.addTiddler({ title: 'Other', text: 'typed' });
						await settle();
						assert.equal((await saveContent(tabA, 'r4')).error, null);
						assert.match(world.content('notes/notes.html'), /a paragraph/, name + ', in the file');
						assert.equal(await backInView(tabB), 'conflict', name);
					}
				}
			}
		});

		test('a tab opened just as another one ends a save: the tab that takes the save is still followed', async () => {
			const { world, tabA, tabB } = await twoTabs([{ title: 'Kept', text: 'k' }, { title: 'Note', text: 'first' }]);
			const [channel] = [...world.channels.values()][0];
			const opened = new tabA.browser.window.BroadcastChannel(channel.name);
			// Tab A reads the "hello" once it has told of its save, tab B before it hears of that.
			const post = channel.postMessage.bind(channel);
			channel.postMessage = message => {
				if (message.type === 'saved') {
					channel.postMessage = post;
					opened.postMessage({ type: 'hello', sender: 'opened' });
				}
				post(message);
			};
			tabA.wiki.addTiddler({ title: 'Kept', text: 'edited' });
			await settle();
			assert.equal((await saveContent(tabA, 'r2')).error, null);
			tabB.wiki.addTiddler({ title: 'Note', text: 'a paragraph' });
			await settle();
			tabA.wiki.addTiddler({ title: 'Note', text: tabA.wiki.getTiddlerText('Note') + ', a word' });
			await settle();
			assert.deepEqual([tabA, tabB].map(tab => tab.wiki.getTiddlerText('Note')), ['a paragraph, a word', 'a paragraph, a word']);
			assert.equal((await saveContent(tabA, 'r3')).error, null);
			assert.equal(await backInView(tabB), 'ready');
		});

		test('two saves that overlap after "Combine and save": a tab opened during the conflict takes both', async () => {
			const { world, tabA, tabB } = await twoTabs();
			const external = [...contentOf(tabA.wiki), { title: 'External', text: 'from the phone' }];
			world.writeFile('notes/notes.html', storePage(external, 'x1'));
			assert.equal(await backInView(tabA), 'conflict');
			tabB.browser.closePage();
			const reloaded = openTab({ world, revision: 'x1', initialTiddlers: external });
			await reloaded.saver.ready;
			await settle();
			await until(() => tabA.shown()['can-combine'] === 'yes', 'the lists');
			await tabA.saver.combine();
			world.answerDelayMs = 30;
			const first = saveContent(tabA, 'r2');
			await sleep(5);
			tabA.wiki.addTiddler({ title: 'Meanwhile', text: 'typed' });
			await sleep(5);
			const second = saveContent(tabA, 'r3');
			assert.deepEqual([(await first).error, (await second).error], [null, null]);
			world.answerDelayMs = 0;
			await settle();
			assert.equal(await backInView(reloaded), 'ready');
			reloaded.wiki.addTiddler({ title: 'Later', text: 'l' });
			await settle();
			assert.equal(tabA.wiki.getTiddlerText('Later'), 'l');
		});

		test('a setting of the saver that another tab changed and saved is a change of the file, not of this page', async () => {
			const { world, tabA, tabB } = await twoTabs();
			tabA.wiki.addTiddler({ ...tabA.wiki.getTiddler(SETTINGS).getFieldStrings(), 'show-startup?': 'changed' });
			tabA.wiki.addTiddler({ title: 'FromA', text: 'a' });
			await settle();
			assert.equal((await saveContent(tabA, 'r2')).error, null);
			world.writeFile('notes/notes.html', storePage([...contentOf(tabA.wiki), { title: 'External', text: 'from the phone' }], 'x1'));
			assert.equal(await backInView(tabB), 'conflict');
			await until(() => tabB.shown().changes === 'read', 'the lists');
			assert.deepEqual([tabB.shown()['changed-on-page'], tabB.shown()['changed-on-both']], ['', '']);
			assert.ok(tabB.shown()['changed-in-file'].includes(SETTINGS), tabB.shown()['changed-in-file']);
		});

		test('an edit that a reloaded tab had from this one, and saved, is the file\'s here, whichever tab made it', async () => {
			for (const change of ['deleted', 'edited']) {
				const { world, tabA: gone, tabB } = await twoTabs();
				gone.wiki.addTiddler({ title: 'Todo', text: 'from the tab that closes' });
				await settle();
				gone.browser.closePage();
				await settle();
				const reloaded = openTab({ world });
				await reloaded.saver.ready;
				await settle();
				assert.equal((await saveContent(reloaded, 'r2')).error, null);
				assert.match(world.content('notes/notes.html'), /from the tab that closes/);
				// Another device then changes it.
				const others = contentOf(reloaded.wiki).filter(({ title }) => title !== 'Todo');
				world.writeFile('notes/notes.html', storePage(change === 'deleted' ? others : [...others, { title: 'Todo', text: 'from the phone' }], 'x1'));
				assert.equal(await backInView(tabB), 'conflict');
				await until(() => tabB.shown().changes === 'read', 'the lists');
				assert.deepEqual([tabB.shown()['changed-in-file'], tabB.shown()['changed-on-page'], tabB.shown()['changed-on-both']], ['Todo', '', ''], change);
				await tabB.saver.combine();
				assert.equal(tabB.wiki.getTiddlerText('Todo'), change === 'deleted' ? undefined : 'from the phone');
			}
		});

		test('a draft that this tab saved, and that the next save of another tab lacks, stays at "Combine and save"', async () => {
			const { world, tabA, tabB } = await twoTabs();
			const draft = { title: "Draft of 'Kept'", text: 'a long text', 'draft.of': 'Kept', 'draft.title': 'Kept' };
			tabB.wiki.addTiddler(draft);
			await settle();
			assert.equal((await saveContent(tabB, 'r2')).error, null);
			tabA.wiki.addTiddler({ title: 'FromA', text: 'a' });
			await settle();
			assert.equal((await saveContent(tabA, 'r3')).error, null);
			assert.doesNotMatch(world.content('notes/notes.html'), /a long text/);
			world.writeFile('notes/notes.html', storePage([...contentOf(tabA.wiki), { title: 'External', text: 'from the phone' }], 'x1'));
			assert.equal(await backInView(tabB), 'conflict');
			await until(() => tabB.shown().changes === 'read', 'the lists');
			assert.deepEqual([tabB.shown()['changed-in-file'], tabB.shown()['changed-on-page']], ['External', "[[Draft of 'Kept']]"]);
			await tabB.saver.combine();
			assert.equal(tabB.wiki.getTiddlerText(draft.title), 'a long text');
		});

		test('a switch to the other tab as a save reaches the server finds no conflict: the file has the save before the tab tells of it', async () => {
			const { world, tabA, tabB } = await twoTabs();
			assert.equal((await saveContent(tabB, 'r1b')).error, null);
			// As Apache and Tiddlyhost: a HEAD follows, for the ETag.
			world.putServer.putEtags = false;
			for (const { browser } of [tabA, tabB]) {
				const { fetch } = browser.window;
				browser.window.fetch = async (...request) => {
					await sleep(20);
					const answer = await fetch(...request);
					await sleep(20);
					return answer;
				};
			}
			tabA.wiki.addTiddler({ title: 'FromA', text: 'a' });
			await settle();
			const saving = saveContent(tabA, 'r2');
			await until(() => world.content('notes/notes.html').includes('FromA'), 'the server to have the file');
			assert.equal(await backInView(tabB), 'ready');
			assert.equal((await saving).error, null);
			assert.equal(await backInView(tabB), 'ready');
			assert.deepEqual(world.modals, []);
		});

		for (const draft of [false, true]) {
			test('what another tab saved is the file\'s, not a change of this page' + (draft ? ', also with a draft open here' : ''), async () => {
				const { world, tabA, tabB } = await twoTabs([{ title: 'Kept', text: 'k' }, { title: 'Note', text: 'first' }]);
				if (draft) {
					tabB.wiki.addTiddler({ title: "Draft of 'Kept'", text: 'typing', 'draft.of': 'Kept', 'draft.title': 'Kept' });
				}
				tabA.wiki.addTiddler({ title: 'Note', text: 'second' });
				tabA.wiki.addTiddler({ title: 'Temporary', text: 't' });
				await settle();
				assert.equal((await saveContent(tabA, 'r2')).error, null);
				// Another device then brings "Note" back to its first text, and deletes "Temporary".
				world.writeFile('notes/notes.html', storePage(contentOf(tabA.wiki).filter(({ title }) => title !== 'Temporary')
					.map(fields => fields.title === 'Note' ? { ...fields, text: 'first' } : fields), 'x1'));
				assert.equal(await backInView(tabB), 'conflict');
				await until(() => tabB.shown().changes === 'read', 'the lists');
				const { 'changed-in-file': inFile, 'changed-on-page': onPage, 'deleted-in-file': deleted } = tabB.shown();
				assert.deepEqual([inFile, onPage, deleted], ['Note Temporary', draft ? "[[Draft of 'Kept']]" : '', 'Temporary']);
				await tabB.saver.combine();
				assert.equal(tabB.wiki.getTiddlerText('Note'), 'first');
				assert.equal(tabB.wiki.getTiddler('Temporary'), undefined);
			});
		}

		for (const [whose, pick] of [['this page', (tabB, tabC) => tabB], ['a third tab', (tabB, tabC) => tabC]]) {
			test('an edit of ' + whose + ' that another tab\'s save lacks stays a change of the page', async () => {
				const tiddlers = [{ title: 'Kept', text: 'k' }, { title: 'Note', text: 'first' }];
				const { world, tabA, tabB } = await twoTabs(tiddlers);
				const tabC = openTab({ world, initialTiddlers: tiddlers });
				await tabC.saver.ready;
				await settle();
				tabA.wiki.addTiddler({ title: 'FromA', text: 'a' });
				await settle();
				world.answerDelayMs = 30;
				const saving = saveContent(tabA, 'r2');
				await settle(1);
				pick(tabB, tabC).wiki.addTiddler({ title: 'Note', text: 'edited while tab A saves' });
				await saving;
				world.answerDelayMs = 0;
				await settle();
				world.writeFile('notes/notes.html', storePage([...contentOf(tabA.wiki).map(fields => fields.title === 'Note' ? { ...fields, text: 'first' } : fields),
					{ title: 'External', text: 'x' }], 'x1'));
				assert.equal(await backInView(tabB), 'conflict');
				await until(() => tabB.shown().changes === 'read', 'the lists');
				assert.deepEqual([tabB.shown()['changed-in-file'], tabB.shown()['changed-on-page']], ['External', 'Note']);
			});
		}

		test('a tab that was reloaded takes the saves of the other tab: an edit of the page it replaced does not hold it back', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world });
			const tabB = openTab({ world });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			await settle();
			tabA.wiki.addTiddler({ title: 'FromA', text: '1' });
			await settle();
			assert.equal((await save(tabA.saver, wikiPage('with FromA', 'r2'))).error, null);
			await settle();
			// Reloaded: a new page, opened from the file as saved.
			tabA.browser.closePage();
			await settle();
			const reloaded = openTab({ world, revision: 'r2', initialTiddlers: [{ title: 'Kept', text: 'k' }, { title: 'FromA', text: '1' }] });
			await reloaded.saver.ready;
			await settle();
			// Each later save of the other tab, not the first alone.
			for (const [text, revision] of [['2', 'r3'], ['3', 'r4']]) {
				tabB.wiki.addTiddler({ title: 'FromB', text });
				await settle();
				assert.equal(reloaded.wiki.getTiddlerText('FromB'), text);
				assert.equal((await save(tabB.saver, wikiPage('with FromB ' + text, revision))).error, null);
				await settle();
				assert.equal(await backInView(reloaded), 'ready', 'no conflict: the tab has every change');
				assert.deepEqual(world.modals, []);
			}
			reloaded.wiki.addTiddler({ title: 'More', text: '4' });
			await settle();
			assert.equal((await save(reloaded.saver, wikiPage('with More', 'r5'), 'autosave')).error, null);
			assert.equal(world.content('notes/notes.html'), wikiPage('with More', 'r5'));
		});

		test('a tab opened after another was closed takes the saves that hold that tab\'s edits, saved or not when it closed', async () => {
			for (const savedFirst of [true, false]) {
				const world = openServerWorld();
				const tabA = openTab({ world });
				const gone = openTab({ world });
				await Promise.all([tabA.saver.ready, gone.saver.ready]);
				await settle();
				gone.wiki.addTiddler({ title: 'FromGone', text: 'g' });
				await settle();
				assert.equal(tabA.wiki.getTiddlerText('FromGone'), 'g');
				if (savedFirst) {
					assert.equal((await save(gone.saver, wikiPage('with FromGone', 'r2'))).error, null);
					await settle();
				}
				gone.browser.closePage();
				await settle();
				const fromFile = savedFirst ? [{ title: 'Kept', text: 'k' }, { title: 'FromGone', text: 'g' }] : [{ title: 'Kept', text: 'k' }];
				const opened = openTab({ world, revision: savedFirst ? 'r2' : 'r1', initialTiddlers: fromFile });
				await opened.saver.ready;
				await settle();
				assert.equal(opened.wiki.getTiddlerText('FromGone'), 'g', 'from the file, or from the tab that has it');
				tabA.wiki.addTiddler({ title: 'FromA', text: 'a' });
				await settle();
				assert.equal((await save(tabA.saver, wikiPage('with FromGone and FromA', 'r3'))).error, null);
				await settle();
				assert.equal(await backInView(opened), 'ready', savedFirst ? 'saved before it closed' : 'not saved when it closed');
				assert.deepEqual(world.modals, []);
			}
		});

		test('a tab does not take a save that holds an edit it lacks, from a third tab it never followed: the conflict is real', async () => {
			const world = openServerWorld();
			const tabB = openTab({ world });
			await tabB.saver.ready;
			await settle();
			// A third tab that the test drives: slow, it does not answer the tab that opens next.
			const name = [...world.channels.values()][0].values().next().value.name;
			const third = new tabB.browser.window.BroadcastChannel(name);
			const heard = [];
			third.onmessage = event => heard.push(event.data);
			third.postMessage({ type: 'hello', sender: 'third' });
			await settle();
			const { revision } = heard.find(message => message.type === 'sync');
			third.postMessage({ type: 'sync', sender: 'third', seq: 0, revision, upserts: [], deletes: [], drafts: [] });
			await settle();
			const opened = openTab({ world });
			await opened.saver.ready;
			await settle();
			third.postMessage({ type: 'changes', sender: 'third', prevSeq: 0, seq: 1, upserts: [{ title: 'Late', text: 'l' }], deletes: [] });
			await settle();
			assert.equal(tabB.wiki.getTiddlerText('Late'), 'l');
			assert.equal(opened.wiki.getTiddler('Late'), undefined, 'not from a tab it does not follow');
			third.close();
			assert.equal((await save(tabB.saver, wikiPage('with Late', 'r2'))).error, null);
			await settle();
			assert.equal(await backInView(opened), 'conflict', 'the file has Late, this tab does not');
		});

		test('two saves of one tab that overlap: the other tab takes both, on a server and with a file', async () => {
			for (const onServer of [true, false]) {
				const world = onServer ? openServerWorld() : new World();
				const url = onServer ? ADDRESS : 'https://example.com/wiki.html';
				const tabA = openTab({ world, url });
				if (!onServer) {
					assert.equal((await save(tabA.saver, wikiPage('v1', 'r1'))).error, null);
				}
				await tabA.saver.ready;
				const tabB = openTab({ world, url, indexedDB: tabA.browser.indexedDB, revision: 'r1' });
				await tabB.saver.ready;
				await settle();
				tabA.wiki.addTiddler({ title: 'One', text: '1' });
				await settle();
				// The second is rendered before the first is written.
				world[onServer ? 'answerDelayMs' : 'writeDelayMs'] = 20;
				const first = save(tabA.saver, wikiPage('with One', 'r2'), 'autosave');
				tabA.wiki.addTiddler({ title: 'Two', text: '2' });
				const second = save(tabA.saver, wikiPage('with One and Two', 'r3'), 'autosave');
				assert.deepEqual((await Promise.all([first, second])).map(result => result.error), [null, null]);
				world[onServer ? 'answerDelayMs' : 'writeDelayMs'] = 0;
				await settle();
				assert.equal(tabB.wiki.getTiddlerText('Two'), '2');
				assert.equal(await backInView(tabB), 'ready', onServer ? 'on a server' : 'with a file');
				assert.deepEqual(world.modals, []);
			}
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

		test('with tiddler files, a tab that opens is not sent what the files had before it opened: it has read them itself', async () => {
			const world = openServerWorld();
			const asSaved = [{ title: 'Kept', text: 'k' }, { title: 'InFile', text: 'as saved' }, { title: 'Gone', text: 'as saved' }, { title: 'ToDelete', text: 'bye' }];
			const tabA = openTab({ world, initialTiddlers: asSaved });
			await tabA.saver.ready;
			await settle();
			// Tab A's tiddler files plugin: the files have its version of these two, the second one deleted.
			const written = new Set(['InFile', 'Gone']);
			const asked = [];
			const stop = tabA.folderMod.registerTiddlerFiles({
				isActive: () => true,
				snapshotIntervalMs: () => 0,
				writtenBefore: (title, tiddler, time) => {
					asked.push([title, tiddler.fields.text, time]);
					return written.has(title);
				}
			});

			tabA.wiki.addTiddler({ title: 'InFile', text: 'written by Tab A' });
			tabA.wiki.deleteTiddler('Gone');
			tabA.wiki.addTiddler({ title: 'Pending', text: 'not written yet' });
			tabA.wiki.deleteTiddler('ToDelete');
			await settle();

			// Tab C opens from the wiki file and the tiddler files, where another program has since
			// changed the first file and written the second one again.
			const earliest = Date.now();
			const tabC = openTab({ world, initialTiddlers: [
				{ title: 'Kept', text: 'k' }, { title: 'InFile', text: 'changed elsewhere' },
				{ title: 'Gone', text: 'written again elsewhere' }, { title: 'ToDelete', text: 'bye' }
			] });
			// Its page started to load a quarter of a second before it joins the others.
			tabC.browser.window.performance.now = () => 250;
			await tabC.saver.ready;
			await settle();

			assert.equal(tabC.wiki.getTiddlerText('InFile'), 'changed elsewhere');
			assert.equal(tabC.wiki.getTiddlerText('Gone'), 'written again elsewhere');
			// What Tab A has not written yet still comes.
			assert.equal(tabC.wiki.getTiddlerText('Pending'), 'not written yet');
			assert.equal(tabC.wiki.getTiddler('ToDelete'), undefined);
			// The plugin is asked about a tiddler as the page has it, and about a deleted one as it
			// was saved, with the time Tab C's page started to load.
			const about = asked.filter(([title]) => title === 'InFile' || title === 'Gone').sort();
			assert.deepEqual(about.map(([title, text]) => [title, text]), [['Gone', 'as saved'], ['InFile', 'written by Tab A']]);
			for (const [, , time] of asked) {
				assert.ok(time >= earliest - 250 && time <= Date.now() - 250, `${time} is when Tab C opened`);
			}

			// Without the plugin, or while its files cannot be written, everything not saved comes, as before.
			stop();
			const tabD = openTab({ world, initialTiddlers: asSaved });
			await tabD.saver.ready;
			await settle();
			assert.equal(tabD.wiki.getTiddlerText('InFile'), 'written by Tab A');
			assert.equal(tabD.wiki.getTiddler('Gone'), undefined);
		});

		test('with tiddler files, a tab where "Keep open tabs in sync" is enabled later sends the others all it has not saved, in its files or not', async () => {
			const world = openServerWorld();
			const asSaved = [{ title: 'Kept', text: 'k' }, { title: 'InFile', text: 'as saved' }];
			const tabA = openTab({ world, initialTiddlers: asSaved, settings: { 'sync-tabs?': 'no' } });
			const tabB = openTab({ world, initialTiddlers: asSaved });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			await settle();
			tabA.folderMod.registerTiddlerFiles({ isActive: () => true, snapshotIntervalMs: () => 0, writtenBefore: () => true });
			tabA.wiki.addTiddler({ title: 'InFile', text: 'written by Tab A' });
			await settle();
			assert.equal(tabB.wiki.getTiddlerText('InFile'), 'as saved');

			// Tab B has been open all along: it did not read the file Tab A wrote.
			tabA.wiki.addTiddler({ title: SETTINGS, ...tabA.wiki.getTiddler(SETTINGS).fields, 'sync-tabs?': 'yes' });
			await settle();
			assert.equal(tabB.wiki.getTiddlerText('InFile'), 'written by Tab A');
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

		test('a tab that saves with a password tells a tab without it to reload: that tab does not take the save, and its own save stops', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world });
			const tabB = openTab({ world });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			await settle();
			tabA.crypto.setPassword('the password');
			tabA.wiki.addTiddler({ title: 'NoteA', text: 'a' });
			await settle();
			assert.equal(tabB.wiki.getTiddler(RELOAD_NEEDED), undefined, 'nothing before the save');
			assert.equal((await save(tabA.saver, wikiPage('with the password', 'r2'))).error, null);
			await settle();
			const notice = tabB.wiki.getTiddler(RELOAD_NEEDED)?.fields;
			assert.deepEqual({ text: notice?.text, reason: notice?.reason, reload: notice?.['can-reload'] }, { text: 'yes', reason: 'password', reload: 'yes' });
			// Tab B has no password: its save would write the wiki without one.
			const blocked = await save(tabB.saver, wikiPage('without the password', 'r3'));
			assert.equal(blocked.reported, false);
			assert.equal(tabB.shown().state, 'conflict');
			assert.equal(world.content('notes/notes.html'), wikiPage('with the password', 'r2'));
		});

		test('tabs with the same password take each other\'s saves; a tab that saves without it, or with another, tells the others to reload', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world, password: 'one' });
			const tabB = openTab({ world, password: 'one' });
			const tabC = openTab({ world, password: 'one' });
			await Promise.all([tabA.saver.ready, tabB.saver.ready, tabC.saver.ready]);
			await settle();
			tabA.wiki.addTiddler({ title: 'NoteA', text: 'a' });
			await settle();
			assert.equal((await save(tabA.saver, wikiPage('from A', 'r2'))).error, null);
			await settle();
			assert.equal(tabB.wiki.getTiddler(RELOAD_NEEDED), undefined);
			assert.equal(tabB.saverHandler.numChanges, 0, 'saved, as tab A');
			tabB.wiki.addTiddler({ title: 'NoteB', text: 'b' });
			await settle();
			assert.equal((await save(tabB.saver, wikiPage('from B', 'r3'))).error, null, 'no conflict: tab B had tab A\'s save');
			await settle();
			assert.equal(tabA.wiki.getTiddler(RELOAD_NEEDED), undefined);
			// Another password in tab A: cleared, then set, as TiddlyWiki's buttons do.
			tabA.crypto.setPassword(null);
			tabA.crypto.setPassword('two');
			assert.equal((await save(tabA.saver, wikiPage('from A, another password', 'r4'))).error, null);
			await settle();
			assert.equal(tabB.wiki.getTiddler(RELOAD_NEEDED)?.fields.reason, 'password');
			assert.equal(tabC.wiki.getTiddler(RELOAD_NEEDED)?.fields.reason, 'password');
		});

		test('a tab that clears the password and saves tells a tab that has it to reload', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world, password: 'one' });
			const tabB = openTab({ world, password: 'one' });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			await settle();
			tabA.crypto.setPassword(null);
			assert.equal((await save(tabA.saver, wikiPage('from A, no password', 'r2'))).error, null);
			await settle();
			assert.equal(tabB.wiki.getTiddler(RELOAD_NEEDED)?.fields.reason, 'password');
		});

		test('a tab whose own password change is not saved yet is not told to reload by a save from a tab that still has the file\'s', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world });
			const tabB = openTab({ world });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			await settle();
			// Set in tab A, not saved. Tab B saves an edit meanwhile: the file has no password still.
			tabA.crypto.setPassword('the password');
			tabB.wiki.addTiddler({ title: 'NoteB', text: 'b' });
			await settle();
			assert.equal((await save(tabB.saver, wikiPage('from B', 'r2'))).error, null);
			await settle();
			assert.equal(tabA.wiki.getTiddler(RELOAD_NEEDED), undefined, 'reloading would drop the password set here');
			// Tab A took that save, and its own save writes the wiki with the password: tab B is told.
			tabA.wiki.addTiddler({ title: 'NoteA', text: 'a' });
			await settle();
			assert.equal((await save(tabA.saver, wikiPage('from A, with the password', 'r3'))).error, null);
			await settle();
			assert.equal(tabB.wiki.getTiddler(RELOAD_NEEDED)?.fields.reason, 'password');
		});

		test('a tab stays unsaved while a draft of its own is in no file: another tab\'s save does not mark it saved', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world });
			const tabB = openTab({ world });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			await settle();
			tabA.saverHandler.numChanges = 0;
			tabB.saverHandler.numChanges = 0;
			const draft = { title: "Draft of 'Kept'", 'draft.of': 'Kept', 'draft.title': 'Kept' };

			// Typed in tab B, not confirmed: drafts are sent to no other tab.
			tabB.wiki.addTiddler({ ...draft, text: 'typed in tab B' });
			tabB.wiki.addTiddler({ title: 'NoteB', text: 'b' });
			await settle();
			assert.equal(tabB.saverHandler.numChanges, 2);
			tabA.wiki.addTiddler({ title: 'NoteA', text: 'a' });
			await settle();
			assert.equal((await save(tabA.saver, wikiPage('from A: NoteA and NoteB, no draft', 'r2'))).error, null);
			await settle();
			assert.ok(tabB.saverHandler.numChanges > 0, 'the draft of tab B is in no file');
			assert.equal(tabB.shown().state, 'ready');

			// Tab B saves: the file has its draft. Tab A, without a draft, is marked saved by it.
			tabA.wiki.addTiddler({ title: 'NoteA', text: 'a2' });
			await settle();
			assert.equal(tabA.saverHandler.numChanges, 2);
			assert.equal((await save(tabB.saver, wikiPage('from B, with its draft', 'r3'))).error, null);
			tabB.saverHandler.numChanges = 0;
			await settle();
			assert.equal(tabA.saverHandler.numChanges, 0, 'all of tab A is in the file');

			// Tab A saves again, over the file that had the draft: tab B is unsaved again.
			tabA.wiki.addTiddler({ title: 'NoteA', text: 'a3' });
			await settle();
			assert.equal((await save(tabA.saver, wikiPage('from A again, no draft', 'r4'))).error, null);
			tabA.saverHandler.numChanges = 0;
			await settle();
			assert.ok(tabB.saverHandler.numChanges > 0, 'the file lost the draft of tab B');

			// The draft is confirmed: nothing of tab B is missing from the next file of tab A.
			tabB.wiki.deleteTiddler(draft.title);
			tabB.wiki.addTiddler({ title: 'Kept', text: 'typed in tab B' });
			await settle();
			assert.equal(tabA.wiki.getTiddlerText('Kept'), 'typed in tab B');
			assert.equal((await save(tabA.saver, wikiPage('from A, with Kept', 'r5'))).error, null);
			await settle();
			assert.equal(tabB.saverHandler.numChanges, 0);
		});

		test('a draft both tabs have from the file does not keep a tab unsaved, until that tab changes it', async () => {
			const world = openServerWorld();
			const draft = { title: "Draft of 'Kept'", text: 'as in the file', 'draft.of': 'Kept', 'draft.title': 'Kept' };
			const initialTiddlers = [{ title: 'Kept', text: 'k' }, draft];
			const tabA = openTab({ world, initialTiddlers });
			const tabB = openTab({ world, initialTiddlers });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			await settle();
			tabA.saverHandler.numChanges = 0;
			tabB.saverHandler.numChanges = 0;

			tabB.wiki.addTiddler({ title: 'NoteB', text: 'b' });
			await settle();
			assert.equal((await save(tabA.saver, wikiPage('from A, with NoteB', 'r2'))).error, null);
			await settle();
			assert.equal(tabB.saverHandler.numChanges, 0, 'the file has the draft as tab B has it');

			// Changed in tab B: the next file of tab A has the draft as it was.
			tabB.wiki.addTiddler({ ...draft, text: 'changed in tab B' });
			await settle();
			assert.equal(tabB.saverHandler.numChanges, 1);
			assert.equal((await save(tabA.saver, wikiPage('from A again', 'r3'))).error, null);
			await settle();
			assert.ok(tabB.saverHandler.numChanges > 0);

			// Cancelled in tab B: a draft that is gone is nothing to lose.
			tabB.wiki.deleteTiddler(draft.title);
			await settle();
			assert.equal((await save(tabA.saver, wikiPage('from A, a third time', 'r4'))).error, null);
			await settle();
			assert.equal(tabB.saverHandler.numChanges, 0);
		});

		test('a tab stays unsaved while a setting of the saver it changed is in no file', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world });
			const tabB = openTab({ world });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			await settle();
			tabA.saverHandler.numChanges = 0;
			tabB.saverHandler.numChanges = 0;

			// The saver's settings are sent to no other tab.
			tabB.wiki.addTiddler({ title: SETTINGS, ...tabB.wiki.getTiddler(SETTINGS).fields, 'backups-to-keep': '5' });
			await settle();
			assert.equal(tabB.saverHandler.numChanges, 1);
			assert.notEqual(tabA.wiki.getTiddler(SETTINGS).fields['backups-to-keep'], '5');
			tabA.wiki.addTiddler({ title: 'NoteA', text: 'a' });
			await settle();
			assert.equal((await save(tabA.saver, wikiPage('from A, with its own settings', 'r2'))).error, null);
			await settle();
			assert.ok(tabB.saverHandler.numChanges > 0, 'the setting of tab B is in no file');

			// Tab B saves: tab A, which changed no setting, is not unsaved for it.
			assert.equal((await save(tabB.saver, wikiPage('from B, with its settings', 'r3'))).error, null);
			tabA.saverHandler.numChanges = 0;
			tabB.saverHandler.numChanges = 0;
			await settle();
			assert.equal(tabA.saverHandler.numChanges, 0);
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

		for (const [what, events] of [
			['the user starts to close, then keeps', ['beforeunload']],
			['the browser brings back, with its Back button', ['beforeunload', 'pagehide', 'pageshow']]
		]) {
			test('a tab that ' + what + ', is still in sync', async () => {
				const world = openServerWorld();
				const tabA = openTab({ world });
				const tabB = openTab({ world });
				await Promise.all([tabA.saver.ready, tabB.saver.ready]);
				await settle();
				events.forEach(tabB.browser.pageEvent);
				await settle();
				tabB.wiki.addTiddler({ title: 'FromB', text: 'b' });
				tabA.wiki.addTiddler({ title: 'FromA', text: 'a' });
				await settle();
				assert.deepEqual([tabA.wiki.getTiddlerText('FromB'), tabB.wiki.getTiddlerText('FromA')], ['b', 'a']);
				assert.equal((await save(tabB.saver, wikiPage('with both', 'r2'))).error, null);
				await settle();
				assert.equal(await backInView(tabA), 'ready');
			});
		}

		test('flushes same-tick tiddler and code edits when a save runs synchronously before TiddlyWiki fires its change event', async () => {
			const world = openServerWorld();
			const tabA = openTab({ world });
			const tabB = openTab({ world });
			await Promise.all([tabA.saver.ready, tabB.saver.ready]);
			await settle();

			tabA.wiki.addTiddler({ title: "Draft of 'Kept'", text: 'd', 'draft.of': 'Kept', 'draft.title': 'Kept' });
			await settle();
			assert.deepEqual(Array.from(tabB.wiki.getTiddler(EDITING)?.fields.list || []), ['Kept']);

			// Edit + delete draft + save in the same synchronous turn (before $tw.utils.nextTick).
			tabA.wiki.addTiddler({ title: 'SameTick', text: 'saved at once' });
			tabA.wiki.deleteTiddler("Draft of 'Kept'");
			const firstSave = await save(tabA.saver, wikiPage('with SameTick', 'r2'));
			assert.equal(firstSave.error, null);
			await settle();

			assert.equal(tabB.wiki.getTiddlerText('SameTick'), 'saved at once');
			assert.deepEqual(Array.from(tabB.wiki.getTiddler(EDITING)?.fields.list || []), []);
			tabB.wiki.addTiddler({ title: 'ReplyFromB', text: 'ok' });
			assert.equal((await save(tabB.saver, wikiPage('with ReplyFromB', 'r3'))).error, null);
			await settle();

			// Same-tick code edit + save: notifies Tab B once, and does not leave Tab A stuck flagging later normal saves as code saves.
			const codeTiddler = { title: '$:/custom/sync-macro.js', type: 'application/javascript', 'module-type': 'macro', text: 'exports.name = "sync";' };
			tabA.wiki.addTiddler(codeTiddler);
			assert.equal((await save(tabA.saver, wikiPage('with macro', 'r4'))).error, null);
			await settle();
			assert.equal(tabB.wiki.getTiddler(RELOAD_NEEDED)?.fields['can-reload'], 'yes');
			tabB.browser.closePage();

			// A fresh tab opened on r4 (which already includes the macro) stays in sync when Tab A later saves a normal tiddler.
			const tabC = openTab({
				world,
				revision: 'r4',
				initialTiddlers: [{ title: 'Kept', text: 'k' }, { title: 'SameTick', text: 'saved at once' }, { title: 'ReplyFromB', text: 'ok' }, codeTiddler]
			});
			await tabC.saver.ready;
			await settle();

			tabA.wiki.addTiddler({ title: 'PlainAfterCode', text: 'just text' });
			assert.equal((await save(tabA.saver, wikiPage('with PlainAfterCode', 'r5'))).error, null);
			await settle();
			assert.equal(tabC.wiki.getTiddler(RELOAD_NEEDED), undefined, 'later non-code save must not trigger reload');
			assert.equal(tabC.wiki.getTiddlerText('PlainAfterCode'), 'just text');
			assert.equal((await save(tabC.saver, wikiPage('from C', 'r6'))).error, null);
		});

		test('refuses to adopt saves from a diverged file revision or a different local file, and omits Reload on a static website wiki', async () => {
			// 1. Diverged revision: Tab B opens a stale website copy (r1) after Tab A already saved r2 to wiki.html.
			const world = new World();
			const siteUrl = 'https://example.com/demo.html';
			const tabA = openTab({ world, url: siteUrl, revision: 'r1' });
			await tabA.saver.ready;
			tabA.wiki.addTiddler({ title: 'Important', text: '50 notes' });
			assert.equal((await save(tabA.saver, wikiPage('with Important', 'r2'))).error, null);
			await settle();

			const tabStale = openTab({ world, url: siteUrl, revision: 'r1', indexedDB: tabA.browser.indexedDB });
			await tabStale.saver.ready;
			await settle();
			assert.equal(tabStale.shown().state, 'conflict');

			// Another edit + save in Tab A must NOT trick tabStale into adopting r3 without Important.
			tabA.wiki.addTiddler({ title: 'OneMore', text: '51' });
			assert.equal((await save(tabA.saver, wikiPage('with Important and OneMore', 'r3'))).error, null);
			await settle();
			assert.equal(tabStale.wiki.getTiddler('OneMore'), undefined);
			const refused = await save(tabStale.saver, wikiPage('stale overwrite attempt', 'r4'), 'autosave');
			assert.equal(refused.reported, false);
			assert.equal(world.content('wiki.html'), wikiPage('with Important and OneMore', 'r3'));

			// 2. Website wiki sharing wiki.html: a saved code change tells the peer to open wiki.html rather than offering Reload.
			tabStale.browser.closePage();
			const tabSameFile = openTab({
				world,
				url: siteUrl,
				revision: 'r3',
				indexedDB: tabA.browser.indexedDB,
				initialTiddlers: [{ title: 'Kept', text: 'k' }, { title: 'Important', text: '50 notes' }, { title: 'OneMore', text: '51' }]
			});
			// Another tab at the same URL that chose a different local file (other.html).
			const tabOtherFile = openTab({
				world,
				url: siteUrl,
				revision: 'r3',
				initialTiddlers: [{ title: 'Kept', text: 'k' }, { title: 'Important', text: '50 notes' }, { title: 'OneMore', text: '51' }]
			});
			await Promise.all([tabSameFile.saver.ready, tabOtherFile.saver.ready]);
			await settle();
			world.nextPicks.push('other.html');
			assert.equal((await save(tabOtherFile.saver, wikiPage('other file', 'r3'))).error, null);
			await settle();

			tabOtherFile.saverHandler.numChanges = 0;
			tabOtherFile.wiki.addTiddler({ title: 'ForOther', text: 'keep dirty' });
			await settle();
			assert.equal(tabOtherFile.saverHandler.numChanges, 1);

			// Tab A saves a normal edit to wiki.html: tabOtherFile keeps its own dirty count and stamp for other.html.
			tabA.wiki.addTiddler({ title: 'ForWiki', text: 'in wiki.html' });
			assert.equal((await save(tabA.saver, wikiPage('wiki r4', 'r4'))).error, null);
			await settle();
			assert.equal(tabOtherFile.saverHandler.numChanges, 1, 'saving wiki.html must not clear other.html dirty state');
			assert.equal((await save(tabOtherFile.saver, wikiPage('other r4', 'r4b'))).error, null);

			// Tab A saves a script to wiki.html: tabSameFile gets can-reload=no for wiki.html; tabOtherFile gets no reload notice.
			tabA.wiki.addTiddler({ title: '$:/custom/site-script.js', type: 'application/javascript', 'module-type': 'macro', text: 'exports.name = "s";' });
			assert.equal((await save(tabA.saver, wikiPage('wiki r5', 'r5'))).error, null);
			await settle();
			assert.equal(tabSameFile.wiki.getTiddler(RELOAD_NEEDED)?.fields['can-reload'], 'no');
			assert.equal(tabSameFile.wiki.getTiddler(RELOAD_NEEDED)?.fields.file, 'wiki.html');
			assert.equal(tabOtherFile.wiki.getTiddler(RELOAD_NEEDED), undefined);
		});

		test('with a sync adaptor attached, peer-tab edits report isPeerChange(title) in change listeners and do not queue duplicate adaptor saves or deletes', async () => {
			const adaptorCalls = [];
			const peerWorld = openServerWorld();
			const sender = openTab({ world: peerWorld });
			const receiverBrowser = createBrowser({ world: peerWorld, url: ADDRESS, revision: 'r1' });
			const receiverWiki = new coreTw.Wiki();
			receiverWiki.addTiddler({ title: SETTINGS, ...createWiki().settings, 'sync-tabs?': 'yes' });
			receiverWiki.addTiddler({ title: '$:/config/SyncFilter', text: '[is[tiddler]] -[prefix[$:/status/]] -[prefix[$:/state/]] -[prefix[$:/temp/]]' });
			receiverWiki.addTiddler({ title: 'Kept', text: 'k' });
			receiverWiki.clearTiddlerEventQueue();
			Object.assign(receiverBrowser.window.$tw, { Tiddler: coreTw.Tiddler, wiki: receiverWiki });
			receiverBrowser.window.$tw.utils.stringifyList = coreTw.utils.stringifyList;
			receiverBrowser.window.$tw.utils.parseStringArray = coreTw.utils.parseStringArray;

			const { saver: receiverSaver, load: receiverLoad } = startSaver(receiverBrowser, receiverWiki);
			const folder = receiverLoad('folder.js');
			const syncadaptor = {
				name: 'test-tiddler-files',
				isReady: () => true,
				getTiddlerInfo: () => ({}),
				saveTiddler(tiddler, callback) {
					adaptorCalls.push(['save', tiddler.fields.title]);
					callback(null, {}, 1);
				},
				deleteTiddler(title, callback) {
					adaptorCalls.push(['delete', title]);
					callback(null);
				}
			};
			const syncer = new coreTw.Syncer({
				wiki: receiverWiki,
				syncadaptor,
				throttleInterval: 10,
				taskTimerInterval: 10,
				pollTimerInterval: 60000,
				logging: false,
				disableUI: true
			});
			receiverBrowser.window.$tw.syncer = syncer;

			// Registered AFTER the saver and the syncer, just like another plugin's change listener:
			// TiddlyWiki fires this asynchronously on nextTick.
			const seenInChangeListener = [];
			receiverWiki.addEventListener('change', changes => {
				for (const title of Object.keys(changes)) {
					if (title === 'FromPeer' || title === 'Kept' || title === 'LocalInReceiver') {
						seenInChangeListener.push([title, folder.isPeerChange(title)]);
					}
				}
			});

			await Promise.all([sender.saver.ready, receiverSaver.ready]);
			await settle();
			assert.equal(folder.isPeerChange('FromPeer'), false);

			// Peer tab adds FromPeer and deletes Kept: change listener sees isPeerChange === true,
			// and receiver's syncer stays clean without calling saveTiddler/deleteTiddler.
			sender.wiki.addTiddler({ title: 'FromPeer', text: 'shared' });
			await settle(8);
			assert.equal(receiverWiki.getTiddlerText('FromPeer'), 'shared');
			assert.equal(folder.isPeerChange('FromPeer'), false, 'cleared after the change event went out');
			assert.equal(syncer.isDirty(), false);
			assert.deepEqual(adaptorCalls, []);

			sender.wiki.deleteTiddler('Kept');
			await settle(8);
			assert.equal(receiverWiki.getTiddler('Kept'), undefined);
			assert.equal(syncer.isDirty(), false);
			assert.deepEqual(adaptorCalls, []);

			// A local edit in the receiver tab reports isPeerChange === false and DOES trigger saveTiddler,
			// even if it happens to write the same text to FromPeer later.
			receiverWiki.addTiddler({ title: 'LocalInReceiver', text: 'mine' });
			await settle(8);
			assert.deepEqual(seenInChangeListener, [
				['FromPeer', true],
				['Kept', true],
				['LocalInReceiver', false]
			]);
			assert.deepEqual(adaptorCalls, [['save', 'LocalInReceiver']]);
			clearTimeout(syncer.taskTimerId);
			clearTimeout(syncer.pollTimerId);
		});
	});
}
