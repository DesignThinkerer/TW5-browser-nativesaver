// Tiddler files in two tabs of one wiki over http(s) (#286): each tab tells the other the files it
// wrote. A tab takes that revision only when its page has had that version, which tab sync gives it.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { wikiPage, World } from './harness.mjs';
import { bootCore, CORES, reopenFor, rigFor, sleep, storeOf, until } from './tiddler-files-rig.mjs';

const ADDRESS = 'https://me.github.io/loader/w/folder/wiki.html';
const SYNCED = { 'save-style': 'single-file-folder', 'allow-indexedDB?': 'yes', 'sync-tabs?': 'yes' };
// "Keep open tabs in sync" cleared: neither page gets the other's edits.
const APART = { ...SYNCED, 'sync-tabs?': 'no' };

for (const core of CORES) describe('tiddler files in two tabs, on ' + core.label, () => {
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

	// A tab on a wiki whose tiddler "Shared" is in its file, as the page has it, once the tab has
	// saved the wiki file with its manifest. `open()` opens another tab from that file.
	async function oneTab(settings) {
		const world = new World();
		world.dirs.add('folder');
		world.dirs.add('folder/tiddlers');
		world.served = 'folder';
		world.putServer = { tiddlers: true, etags: true, listing: true };
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		world.writeFile('folder/tiddlers/Shared.tid', 'title: Shared\n\nv1');
		const options = { world, url: ADDRESS, settings, tiddlers: [{ title: 'Shared', text: 'v1' }] };
		const tabA = rigFor($tw)(options);
		const tabs = [tabA];
		await tabA.flushAndWait();
		await until(() => /id="nativesaver-tiddlers-manifest"/.test(world.content('folder/wiki.html')), 'the first tab saves the wiki file with its manifest');
		await tabA.flushAndWait();
		const html = world.content('folder/wiki.html');
		return {
			world, tabA,
			// `page`: the wiki file it gets.
			open: (page = html) => {
				const tab = rigFor($tw)({ ...options, ...(page === html ? {} : { tiddlers: storeOf(page).filter(({ title }) => title === 'Shared') }), manifestHtml: page, revision: /<meta name="tw-nativesaver-revision" content="([^"]*)">/.exec(page)[1] });
				tabs.push(tab);
				return tab;
			},
			file: () => world.content('folder/tiddlers/Shared.tid'),
			close: () => tabs.forEach(tab => tab.close())
		};
	}

	// Two tabs of that wiki: the second opens from the wiki file the first one saved.
	async function twoTabs(settings) {
		const first = await oneTab(settings);
		const tabB = first.open();
		await tabB.flushAndWait();
		return { ...first, tabB };
	}

	const copiesOf = (tab, title) => tab.wiki.allTitles().filter(t => t.startsWith(title + ' (conflict '));
	const revision = (tab, title) => tab.storeMod.getStore(tab.wiki).getHash('tiddlers', title);

	test('apart: an edit of a tiddler the other tab wrote is kept as a conflict copy, and its file is not replaced', async () => {
		const { tabA, tabB, file, close } = await twoTabs(APART);
		try {
			const before = revision(tabB, 'Shared');
			tabA.wiki.addTiddler({ title: 'Shared', text: 'from A' });
			await tabA.flushAndWait();
			await sleep(25);
			assert.equal(tabB.wiki.getTiddlerText('Shared'), 'v1');
			// So that the wiki file this tab saves does not say it has the file's version.
			assert.equal(revision(tabB, 'Shared'), before, 'tab B keeps the revision its page has');

			tabB.wiki.addTiddler({ title: 'Shared', text: 'from B' });
			await tabB.flushAndWait();
			assert.ok(file().endsWith('\n\nfrom A'), 'the file tab A wrote stays: ' + file());
			assert.equal(tabB.wiki.getTiddlerText('Shared'), 'from A');
			const copies = copiesOf(tabB, 'Shared');
			assert.equal(copies.length, 1);
			assert.equal(tabB.wiki.getTiddlerText(copies[0]), 'from B');
			assert.equal(tabB.alerts().length, 1);

			// Tab A has the version in the file: its next edit is saved.
			await sleep(25);
			tabA.wiki.addTiddler({ title: 'Shared', text: 'A again' });
			await tabA.flushAndWait();
			assert.ok(file().endsWith('\n\nA again'), file());
			assert.equal(tabA.alerts().length, 0);
			assert.equal(copiesOf(tabA, 'Shared').length, 0);
		} finally {
			close();
		}
	});

	test('apart: a file changed elsewhere, which one tab took in, is not replaced by an edit in the other', async () => {
		const { world, tabA, tabB, file, close } = await twoTabs(APART);
		try {
			world.writeFile('folder/tiddlers/Shared.tid', 'title: Shared\n\nexternal v2');
			tabA.wiki.addTiddler({ title: 'Shared', text: 'local A edit' });
			await tabA.flushAndWait();
			assert.equal(tabA.wiki.getTiddlerText('Shared'), 'external v2');
			assert.equal(copiesOf(tabA, 'Shared').length, 1);

			await sleep(25);
			tabB.wiki.addTiddler({ title: 'Shared', text: 'B edit' });
			await tabB.flushAndWait();
			assert.ok(file().endsWith('\n\nexternal v2'), file());
			assert.equal(tabB.wiki.getTiddlerText('Shared'), 'external v2');
			const copies = copiesOf(tabB, 'Shared');
			assert.equal(copies.length, 1);
			assert.equal(tabB.wiki.getTiddlerText(copies[0]), 'B edit');
			assert.equal(tabB.alerts().length, 1);
		} finally {
			close();
		}
	});

	test('apart: an edit of a tiddler the other tab deleted is kept as a conflict copy, and its file is not written again', async () => {
		const { tabA, tabB, file, close } = await twoTabs(APART);
		try {
			tabA.wiki.deleteTiddler('Shared');
			await tabA.flushAndWait();
			assert.equal(file(), undefined);
			await sleep(25);

			tabB.wiki.addTiddler({ title: 'Shared', text: 'from B' });
			await tabB.flushAndWait();
			assert.equal(file(), undefined, 'the file tab A deleted is not written again');
			const copies = copiesOf(tabB, 'Shared');
			assert.equal(copies.length, 1);
			assert.equal(tabB.wiki.getTiddlerText(copies[0]), 'from B');
			assert.equal(tabB.wiki.tiddlerExists('Shared'), false);
			assert.equal(tabB.alerts().length, 1);
		} finally {
			close();
		}
	});

	test('apart: a tiddler both tabs created is kept as a conflict copy in the second, and the first one\'s file is not replaced', async () => {
		const { world, tabA, tabB, close } = await twoTabs(APART);
		try {
			tabA.wiki.addTiddler({ title: 'Both', text: 'from A' });
			await tabA.flushAndWait();
			await sleep(25);

			tabB.wiki.addTiddler({ title: 'Both', text: 'from B' });
			await tabB.flushAndWait();
			assert.ok(world.content('folder/tiddlers/Both.tid').endsWith('\n\nfrom A'), world.content('folder/tiddlers/Both.tid'));
			assert.equal(tabB.wiki.getTiddlerText('Both'), 'from A');
			const copies = copiesOf(tabB, 'Both');
			assert.equal(copies.length, 1);
			assert.equal(tabB.wiki.getTiddlerText(copies[0]), 'from B');
			assert.equal(world.filesUnder('folder/tiddlers/').filter(path => path.includes('Both')).length, 2, 'one file for the tiddler, one for the copy');
		} finally {
			close();
		}
	});

	test('apart: a tab does not take the filename of a tiddler that only the other tab has', async () => {
		const { world, tabA, tabB, close } = await twoTabs(APART);
		try {
			tabA.wiki.addTiddler({ title: 'New/Note', text: 'from A' });
			await tabA.flushAndWait();
			await sleep(25);
			assert.ok(world.content('folder/tiddlers/New_Note.tid').endsWith('\n\nfrom A'));

			// The same filename by the rules: it gets the next one.
			tabB.wiki.addTiddler({ title: 'New:Note', text: 'from B' });
			await tabB.flushAndWait();
			assert.ok(world.content('folder/tiddlers/New_Note.tid').endsWith('\n\nfrom A'));
			assert.ok(world.content('folder/tiddlers/New_Note_1.tid').endsWith('\n\nfrom B'));
			assert.equal(tabB.alerts().length, 0);
		} finally {
			close();
		}
	});

	test('in sync: a tab takes the revision the other wrote, and its next edit is saved without a conflict', async () => {
		const { tabA, tabB, file, close } = await twoTabs(SYNCED);
		try {
			tabA.wiki.addTiddler({ title: 'Shared', text: 'from A' });
			await tabA.flushAndWait();
			await until(() => tabB.wiki.getTiddlerText('Shared') === 'from A', 'tab B gets the edit of tab A');
			await until(() => revision(tabB, 'Shared') === revision(tabA, 'Shared'), 'tab B takes the revision tab A wrote');

			tabB.wiki.addTiddler({ title: 'Shared', text: 'from B' });
			await tabB.flushAndWait();
			assert.ok(file().endsWith('\n\nfrom B'), file());
			assert.equal(tabB.alerts().length, 0);
			assert.equal(copiesOf(tabB, 'Shared').length, 0);

			await until(() => tabA.wiki.getTiddlerText('Shared') === 'from B', 'tab A gets the edit of tab B');
			tabA.wiki.deleteTiddler('Shared');
			await tabA.flushAndWait();
			assert.equal(file(), undefined);
			await until(() => !tabB.wiki.tiddlerExists('Shared'), 'tab B gets the deletion');
			await until(() => tabB.storeMod.getStore(tabB.wiki).get('tiddlers', 'Shared') === null, 'tab B forgets the file');
			assert.equal(tabA.alerts().length + tabB.alerts().length, 0);
		} finally {
			close();
		}
	});

	test('in sync: a file changed elsewhere, which one tab took in, comes to the other, whose next edit is saved without a conflict', async () => {
		const { world, tabA, tabB, file, close } = await twoTabs(SYNCED);
		try {
			world.writeFile('folder/tiddlers/Shared.tid', 'title: Shared\n\nexternal v2');
			tabA.wiki.addTiddler({ title: 'Shared', text: 'local A edit' });
			await tabA.flushAndWait();
			assert.equal(tabA.wiki.getTiddlerText('Shared'), 'external v2');
			assert.equal(copiesOf(tabA, 'Shared').length, 1);

			// Tab sync brings the file's version and tab A's copy, and tab B takes the file's revision.
			await until(() => tabB.wiki.getTiddlerText('Shared') === 'external v2', 'tab B gets the version tab A took in');
			await until(() => revision(tabB, 'Shared') === revision(tabA, 'Shared'), 'tab B takes the revision of the file');
			tabB.wiki.addTiddler({ title: 'Shared', text: 'follow-up B edit' });
			await tabB.flushAndWait();
			assert.ok(file().endsWith('\n\nfollow-up B edit'), file());
			assert.equal(tabB.alerts().length, 0);
			assert.equal(copiesOf(tabB, 'Shared').length, 1, "only tab A's copy");
		} finally {
			close();
		}
	});

	test('in sync: an edit on top of the other tab\'s, made before that tab told of its file, is saved without a conflict', async () => {
		const { world, tabA, tabB, file, close } = await twoTabs(SYNCED);
		try {
			// What tab A's store tells tab B waits, as while tab A is still writing.
			const [, stores] = [...world.channels].find(([name]) => name.includes('tw-nativesaver-tiddlers:'));
			const channelB = [...stores][1];
			const deliver = channelB.onmessage;
			const held = [];
			channelB.onmessage = event => held.push(event);

			tabA.wiki.addTiddler({ title: 'Shared', text: 'from A' });
			await tabA.flushAndWait();
			await until(() => tabB.wiki.getTiddlerText('Shared') === 'from A', 'tab B gets the edit of tab A');
			await until(() => held.length > 0, 'tab A told of its file');

			// Tab B's own write waits too, as TiddlyWiki's syncer does for a second after an edit.
			tabB.adaptor.isReady = () => false;
			tabB.wiki.addTiddler({ title: 'Shared', text: 'B on top' });
			await sleep(25);
			channelB.onmessage = deliver;
			held.forEach(event => deliver(event));
			await sleep(25);
			delete tabB.adaptor.isReady;
			tabB.syncer.processTaskQueue();
			await tabB.flushAndWait();
			await tabA.flushAndWait();

			assert.ok(file().endsWith('\n\nB on top'), file());
			assert.equal(tabA.alerts().length + tabB.alerts().length, 0);
			assert.equal(copiesOf(tabA, 'Shared').length + copiesOf(tabB, 'Shared').length, 0);
		} finally {
			close();
		}
	});

	test('in sync: a tab told of the other\'s file before it gets its edit takes the revision once it has the edit', async () => {
		const { world, tabA, tabB, file, close } = await twoTabs(SYNCED);
		try {
			// Tab sync's own messages to tab B wait.
			const [, tabs] = [...world.channels].find(([name]) => name.includes('browser-nativesaver-tabs:'));
			const channelB = [...tabs][1];
			const deliver = channelB.onmessage;
			const held = [];
			channelB.onmessage = event => held.push(event);

			tabA.wiki.addTiddler({ title: 'Shared', text: 'from A' });
			await tabA.flushAndWait();
			await sleep(25);
			assert.equal(tabB.wiki.getTiddlerText('Shared'), 'v1');
			assert.notEqual(revision(tabB, 'Shared'), revision(tabA, 'Shared'), 'not before its page has the edit');

			channelB.onmessage = deliver;
			held.forEach(event => deliver(event));
			await until(() => tabB.wiki.getTiddlerText('Shared') === 'from A', 'tab B gets the edit of tab A');
			await until(() => revision(tabB, 'Shared') === revision(tabA, 'Shared'), 'tab B takes the revision tab A wrote');

			tabB.wiki.addTiddler({ title: 'Shared', text: 'from B' });
			await tabB.flushAndWait();
			assert.ok(file().endsWith('\n\nfrom B'), file());
			assert.equal(tabB.alerts().length, 0);
			assert.equal(copiesOf(tabB, 'Shared').length, 0);
		} finally {
			close();
		}
	});

	// "Done" in a draft, opened before the other tab's edit came in, whose first request fails.
	for (const [name, target] of [['saves', 'Shared'], ['renames', 'Renamed']]) {
		test(`in sync: a draft that ${name} the tiddler keeps the other tab's version, also when the first try fails`, async () => {
			const DRAFT = { title: "Draft of 'Shared'", 'draft.of': 'Shared', 'draft.title': target, text: 'v1 and a line of A' };
			const { world, tabA, tabB, file, close } = await twoTabs(SYNCED);
			try {
				tabA.wiki.addTiddler(DRAFT);
				await tabA.flushAndWait();
				tabB.wiki.addTiddler({ title: 'Shared', text: 'v2 of B' });
				await tabB.flushAndWait();
				await until(() => tabA.wiki.getTiddlerText('Shared') === 'v2 of B' && revision(tabA, 'Shared') === revision(tabB, 'Shared'), 'tab A gets the edit of tab B, and its revision');
				await tabA.flushAndWait();

				// The server fails for the tiddler's file, as when it cannot be reached for a moment.
				world.answerWith = (method, path) => (path === 'tiddlers/Shared.tid' ? { status: 503, headers: {} } : null);
				const task = target === 'Shared' ? 'saveTiddler' : 'deleteTiddler';
				const run = tabA.adaptor[task].bind(tabA.adaptor);
				let failed = 0;
				tabA.adaptor[task] = (what, callback, ...rest) => run(what, (err, ...results) => {
					failed += err ? 1 : 0;
					callback(err, ...results);
				}, ...rest);
				tabA.wiki.addTiddler({ title: target, text: DRAFT.text });
				if (target !== 'Shared') {
					tabA.wiki.deleteTiddler('Shared');
				}
				tabA.wiki.deleteTiddler(DRAFT.title);
				await until(() => failed > 0, 'the first try fails');
				world.answerWith = null;
				await tabA.flushAndWait();

				assert.ok(file()?.endsWith('\n\nv2 of B'), 'the file has the version of tab B: ' + file());
				assert.equal(tabA.wiki.getTiddlerText('Shared'), 'v2 of B');
				const kept = target === 'Shared' ? copiesOf(tabA, 'Shared') : ['Renamed'];
				assert.deepEqual(kept.map(title => tabA.wiki.getTiddlerText(title)), [DRAFT.text], 'and what tab A wrote is kept');
				assert.equal(tabA.alerts().length, 1);
			} finally {
				close();
			}
		});
	}

	// While the server cannot be reached, the user goes on: another "Done" before the first is saved.
	test('in sync: a draft opened before the other tab\'s edit came in keeps that edit, also when the tiddler is edited again before its first save goes through', async () => {
		const DRAFT = { title: "Draft of 'Shared'", 'draft.of': 'Shared', 'draft.title': 'Shared' };
		const { world, tabA, tabB, file, close } = await twoTabs(SYNCED);
		const gets = (tab, other, text) => until(() => tab.wiki.getTiddlerText('Shared') === text && revision(tab, 'Shared') === revision(other, 'Shared'), 'the tab gets ' + text);
		const failOnce = async edit => {
			let failed = 0;
			const run = tabA.adaptor.saveTiddler;
			tabA.adaptor.saveTiddler = function(what, callback, ...rest) {
				return run.call(this, what, (err, ...results) => {
					failed += err ? 1 : 0;
					callback(err, ...results);
				}, ...rest);
			};
			world.answerWith = (method, path) => (/^(tiddlers|drafts)\/./.test(path) ? { status: 503, headers: {} } : null);
			edit();
			await until(() => failed > 0, 'the first try fails');
			tabA.adaptor.saveTiddler = run;
		};
		const done = text => {
			tabA.wiki.addTiddler({ title: 'Shared', text });
			tabA.wiki.deleteTiddler(DRAFT.title);
		};
		try {
			tabA.wiki.addTiddler({ ...DRAFT, text: 'v1 and a line of A' });
			await tabA.flushAndWait();
			tabB.wiki.addTiddler({ title: 'Shared', text: 'v2 of B' });
			await tabB.flushAndWait();
			await gets(tabA, tabB, 'v2 of B');
			await tabA.flushAndWait();

			await failOnce(() => done('v1 and a line of A'));
			for (const text of ['v1 and a line of A', 'v1 and a line of A, longer']) {
				tabA.wiki.addTiddler({ ...DRAFT, text });
				await sleep(15);
			}
			done('v1 and a line of A, longer');
			await sleep(15);
			world.answerWith = null;
			await tabA.flushAndWait();
			assert.ok(file()?.endsWith('\n\nv2 of B'), 'the file has the version of tab B: ' + file());
			assert.deepEqual(copiesOf(tabA, 'Shared').map(title => tabA.wiki.getTiddlerText(title)), ['v1 and a line of A, longer']);

			// An edit that fails, and that the other tab's next one replaces: a draft of that one is saved over it.
			await failOnce(() => tabA.wiki.addTiddler({ ...DRAFT, text: 'v2 of B' }));
			await sleep(15);
			world.answerWith = null;
			await tabA.flushAndWait();
			await failOnce(() => done('v2 of B and A'));
			world.answerWith = null;
			tabB.wiki.addTiddler({ title: 'Shared', text: 'v3 of B' });
			await tabB.flushAndWait();
			await gets(tabA, tabB, 'v3 of B');
			await tabA.flushAndWait();
			const copies = copiesOf(tabA, 'Shared').length;
			tabA.wiki.addTiddler({ ...DRAFT, text: 'v3 of B' });
			await tabA.flushAndWait();
			done('v3 of B and A');
			await tabA.flushAndWait();
			assert.ok(file()?.endsWith('\n\nv3 of B and A'), file());
			assert.equal(copiesOf(tabA, 'Shared').length, copies, 'no conflict');
		} finally {
			close();
		}
	});

	test('in sync: a draft open in two tabs, which one goes on with, comes back as that tab left it', async () => {
		const DRAFT = { title: "Draft of 'Shared'", 'draft.of': 'Shared', 'draft.title': 'Shared' };
		const { world, tabA, open, close } = await oneTab(SYNCED);
		let next = null;
		try {
			tabA.wiki.addTiddler({ ...DRAFT, text: 'first line' });
			await tabA.flushAndWait();
			// It reads the draft in its file.
			const tabB = open();
			await tabB.flushAndWait();
			assert.equal(tabB.wiki.getTiddlerText(DRAFT.title), 'first line');
			tabA.wiki.addTiddler({ ...DRAFT, text: 'first line, second line' });
			await tabA.flushAndWait();
			await sleep(25);
			assert.equal(tabA.runUnloadTasks().messages.length, 0, 'the draft has its file: tab A closes without a question');
			tabA.close();
			tabB.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			await tabB.flushAndWait();
			tabB.close();

			next = reopenFor($tw)(world, ADDRESS, { settings: SYNCED });
			await next.flushAndWait();
			assert.equal(next.wiki.getTiddlerText(DRAFT.title), 'first line, second line');
		} finally {
			next?.close();
			close();
		}
	});

	// Tab sync sends no draft: a tab knows of the other's draft by the file alone.
	test('in sync: a draft that only the other tab has is not in the manifest a tab saves, and comes back at the next opening', async () => {
		const DRAFT = { title: "Draft of 'Shared'", 'draft.of': 'Shared', 'draft.title': 'Shared' };
		const { world, tabA, tabB, close } = await twoTabs(SYNCED);
		const drafts = () => world.filesUnder('folder/drafts/');
		let next = null;
		try {
			tabA.wiki.addTiddler({ ...DRAFT, text: 'v1 and a new line' });
			await tabA.flushAndWait();
			await sleep(25);
			assert.deepEqual(drafts(), ["folder/drafts/Draft of 'Shared'.tid"]);
			assert.equal(tabA.runUnloadTasks().messages.length, 0, 'the draft has its file: tab A closes without a question');
			assert.equal(tabB.wiki.tiddlerExists(DRAFT.title), false);
			tabA.close();

			tabB.wiki.addTiddler({ title: 'Other', text: 'from B' });
			await tabB.flushAndWait();
			tabB.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			await tabB.flushAndWait();
			tabB.close();
			const manifest = tabB.formatMod.extractManifest(world.content('folder/wiki.html'));
			assert.ok(manifest.tiddlers['Other.tid']);

			next = reopenFor($tw)(world, ADDRESS, { settings: SYNCED });
			await next.flushAndWait();
			assert.equal(next.wiki.getTiddlerText(DRAFT.title), 'v1 and a new line');
			assert.deepEqual(drafts(), ["folder/drafts/Draft of 'Shared'.tid"]);
			assert.deepEqual(manifest.drafts, {});
		} finally {
			next?.close();
			close();
		}
	});

	test('in sync: a draft of the same tiddler in both tabs has one file', async () => {
		const DRAFT = { title: "Draft of 'Shared'", 'draft.of': 'Shared', 'draft.title': 'Shared' };
		const { world, tabA, tabB, close } = await twoTabs(SYNCED);
		try {
			tabA.wiki.addTiddler({ ...DRAFT, text: 'from A' });
			await tabA.flushAndWait();
			await sleep(25);
			tabB.wiki.addTiddler({ ...DRAFT, text: 'from B' });
			await tabB.flushAndWait();
			assert.deepEqual(world.filesUnder('folder/drafts/'), ["folder/drafts/Draft of 'Shared'.tid"]);
			tabB.wiki.deleteTiddler(DRAFT.title);
			await tabB.flushAndWait();
			assert.deepEqual(world.filesUnder('folder/drafts/'), []);
		} finally {
			close();
		}
	});

	// A tab that opens is told by the others what they have not saved. With tiddler files, that is
	// what is not in its file yet: the tab reads the files itself.
	test('in sync: a tab that opens keeps the version of a file changed elsewhere, not the one the other tab wrote before', async () => {
		const { world, tabA, open, file, close } = await oneTab(SYNCED);
		try {
			tabA.wiki.addTiddler({ title: 'Shared', text: 'from A' });
			await tabA.flushAndWait();
			assert.ok(file().endsWith('\n\nfrom A'), file());
			world.writeFile('folder/tiddlers/Shared.tid', 'title: Shared\n\nchanged by Git');

			const tabC = open();
			await tabC.flushAndWait();
			// Tab sync is at work between the two: an edit made now arrives.
			tabA.wiki.addTiddler({ title: 'Ping', text: 'pong' });
			await until(() => tabC.wiki.getTiddlerText('Ping') === 'pong', 'the new tab gets an edit of the first tab');
			await tabC.flushAndWait();

			assert.equal(tabC.wiki.getTiddlerText('Shared'), 'changed by Git');
			assert.deepEqual(copiesOf(tabC, 'Shared'), [], 'and the first tab\'s older version is not a conflict');
			assert.equal(tabC.alerts().length, 0);
			assert.equal(file(), 'title: Shared\n\nchanged by Git');

			// Its edit of that tiddler is on top of the file's version, and is saved.
			tabC.wiki.addTiddler({ title: 'Shared', text: 'C on top of Git' });
			await tabC.flushAndWait();
			assert.ok(file().endsWith('\n\nC on top of Git'), file());
			assert.equal(tabC.alerts().length, 0);
		} finally {
			close();
		}
	});

	test('in sync: a tab that opens is not sent that older version by a third tab either, which had it from the one that wrote it', async () => {
		const { world, tabA, open, file, close } = await oneTab(SYNCED);
		try {
			const tabB = open();
			await tabB.flushAndWait();
			tabA.wiki.addTiddler({ title: 'Shared', text: 'from A' });
			await tabA.flushAndWait();
			await until(() => tabB.wiki.getTiddlerText('Shared') === 'from A' && revision(tabB, 'Shared') === revision(tabA, 'Shared'), 'the second tab has the edit and the revision of its file');
			world.writeFile('folder/tiddlers/Shared.tid', 'title: Shared\n\nchanged by Git');

			const tabC = open();
			await tabC.flushAndWait();
			tabB.wiki.addTiddler({ title: 'Ping', text: 'pong' });
			await until(() => tabC.wiki.getTiddlerText('Ping') === 'pong', 'the new tab gets an edit of the second tab');
			await tabC.flushAndWait();

			assert.equal(tabC.wiki.getTiddlerText('Shared'), 'changed by Git');
			assert.equal(tabC.alerts().length, 0);
			assert.equal(file(), 'title: Shared\n\nchanged by Git');
		} finally {
			close();
		}
	});

	test('in sync: a tab that opens is sent an edit by the tab that had it from another, which closed before writing it', async () => {
		const { tabA, open, file, close } = await oneTab(SYNCED);
		try {
			const tabB = open();
			await tabB.flushAndWait();
			tabA.adaptor.isReady = () => false;
			tabA.wiki.addTiddler({ title: 'Shared', text: 'only in the pages' });
			await until(() => tabB.wiki.getTiddlerText('Shared') === 'only in the pages', 'the second tab gets the edit');
			await tabB.flushAndWait();
			// The first tab is closed: its page is gone, and nothing of it runs any more.
			tabA.browser.closePage();
			tabA.adaptor.destroy();
			delete tabA.adaptor.isReady;
			tabA.syncer.processTaskQueue();
			await tabA.flushAndWait();
			assert.ok(file().endsWith('\n\nv1'), file());

			const tabC = open();
			await tabC.flushAndWait();
			await until(() => tabC.wiki.getTiddlerText('Shared') === 'only in the pages', 'the new tab gets the edit from the second tab');
		} finally {
			close();
		}
	});

	test('in sync: a tab that opens keeps a file written again elsewhere, which the other tab had deleted', async () => {
		const { world, tabA, open, file, close } = await oneTab(SYNCED);
		try {
			tabA.wiki.deleteTiddler('Shared');
			await tabA.flushAndWait();
			assert.equal(file(), undefined);
			world.writeFile('folder/tiddlers/Shared.tid', 'title: Shared\n\nwritten again by Git');

			const tabC = open();
			await tabC.flushAndWait();
			tabA.wiki.addTiddler({ title: 'Ping', text: 'pong' });
			await until(() => tabC.wiki.getTiddlerText('Ping') === 'pong', 'the new tab gets an edit of the first tab');
			await tabC.flushAndWait();

			assert.equal(tabC.wiki.getTiddlerText('Shared'), 'written again by Git');
			assert.equal(tabC.alerts().length, 0);
			assert.equal(file(), 'title: Shared\n\nwritten again by Git');
		} finally {
			close();
		}
	});

	// A tab reads the files as it opens. What is written after that, it is sent like any edit.
	test('in sync: what a tab wrote to a file, or deleted, counts as read by the tabs opened after that, not by those opened before', async () => {
		const { tabA, file, close } = await oneTab(SYNCED);
		try {
			const inFilesBefore = (tiddler, time) => tabA.folderMod.inFilesBefore('Shared', tiddler, time);
			const asOpened = tabA.wiki.getTiddler('Shared');
			assert.equal(inFilesBefore(asOpened, Date.now()), false, 'nothing is asked of a version that is not the page\'s');

			const beforeTheWrite = Date.now();
			await sleep(5);
			tabA.wiki.addTiddler({ title: 'Shared', text: 'from A' });
			await tabA.flushAndWait();
			assert.ok(file().endsWith('\n\nfrom A'), file());
			await sleep(5);
			const written = tabA.wiki.getTiddler('Shared');
			assert.equal(inFilesBefore(written, beforeTheWrite), false);
			assert.equal(inFilesBefore(written, Date.now()), true);
			assert.equal(inFilesBefore(written, undefined), false, 'a tab that does not say when it opened is sent everything');

			const beforeTheDeletion = Date.now();
			await sleep(5);
			tabA.wiki.deleteTiddler('Shared');
			await tabA.flushAndWait();
			assert.equal(file(), undefined);
			await sleep(5);
			assert.equal(inFilesBefore(written, beforeTheDeletion), false);
			assert.equal(inFilesBefore(written, Date.now()), true);
		} finally {
			close();
		}
	});

	// Tab B gets the wiki file as it was just before tab A, hidden by it, saves it: `typed` is an
	// edit that waits for its file then, as TiddlyWiki's syncer waits a second.
	for (const typed of [false, true]) test(`in sync: a tab opened while the other one, hidden, saves ${typed ? 'an edit that is not in its file yet does not put the older version back' : 'edits that are in their files follows it, and is followed'}`, async () => {
		const { world, tabA, open, file, close } = await oneTab(SYNCED);
		let saves = 0;
		// The rig gives each save the same revision mark.
		const { save } = tabA.saver;
		tabA.saver.save = function(text, ...rest) { return save.call(this, text.replace('content="rev-snap"', `content="rev-${++saves}"`), ...rest); };
		try {
			tabA.wiki.addTiddler({ title: 'Shared', text: 'v2' });
			await tabA.flushAndWait();
			tabA.syncer.throttleInterval = tabA.syncer.taskTimerInterval = 150;
			tabA.wiki.addTiddler({ title: 'Shared', text: 'v2, an' });
			await until(() => file().endsWith('\n\nv2, an'), 'the first words');
			if (typed) {
				tabA.wiki.addTiddler({ title: 'Shared', text: 'v2, an hour of work' });
				await sleep(5);
			}
			const written = typed ? 'v2, an hour of work' : 'v2, an';
			tabA.browser.hidePage();
			await until(() => saves === 1 && world.content('folder/wiki.html').includes('rev-1'), 'the save');
			world.hidden = false;
			world.longestWait = 400;
			const tabB = open();
			await tabB.flushAndWait();
			await tabA.flushAndWait();
			assert.ok(file().endsWith('\n\n' + written), file());
			tabB.browser.showPage();
			await tabB.flushAndWait();
			assert.equal(tabA.wiki.getTiddlerText('Shared'), written, 'tab A keeps its words');
			const tabC = open(world.content('folder/wiki.html'));
			await tabC.flushAndWait();
			assert.equal(tabC.wiki.getTiddlerText('Shared'), written, 'and a tab opened then has them');
			if (!typed) {
				for (const [from, to] of [[tabA, tabB], [tabB, tabA]]) {
					from.wiki.addTiddler({ title: 'Shared', text: from.wiki.getTiddlerText('Shared') + ', more' });
					await until(() => to.wiki.getTiddlerText('Shared') === from.wiki.getTiddlerText('Shared'), 'the edit comes to the other tab');
				}
			}
			assert.equal(tabA.alerts().length, 0);
		} finally {
			close();
		}
	});

	test('in sync: a tab that opens gets what the other tab has not written to its file yet', async () => {
		const { tabA, open, file, close } = await oneTab(SYNCED);
		try {
			// Tab A's write waits, as TiddlyWiki's syncer does for a second after an edit.
			tabA.adaptor.isReady = () => false;
			tabA.wiki.addTiddler({ title: 'Shared', text: 'not written yet' });
			tabA.wiki.addTiddler({ title: 'New', text: 'not written either' });
			await sleep(25);

			const tabC = open();
			await tabC.flushAndWait();
			await until(() => tabC.wiki.getTiddlerText('Shared') === 'not written yet', 'the new tab gets the edit');
			assert.equal(tabC.wiki.getTiddlerText('New'), 'not written either');

			delete tabA.adaptor.isReady;
			tabA.syncer.processTaskQueue();
			await tabA.flushAndWait();
			await tabC.flushAndWait();
			assert.ok(file().endsWith('\n\nnot written yet'), file());
			await until(() => revision(tabC, 'Shared') === revision(tabA, 'Shared'), 'the new tab takes the revision the first tab wrote');
			assert.equal(tabA.alerts().length + tabC.alerts().length, 0);
			assert.equal(copiesOf(tabA, 'Shared').length + copiesOf(tabC, 'Shared').length, 0);
		} finally {
			close();
		}
	});
});
