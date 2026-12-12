// Tiddler files in two tabs of one wiki over http(s) (#286): each tab tells the other the files it
// wrote. A tab takes that revision only when its page has had that version, which tab sync gives it.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { wikiPage, World } from './harness.mjs';
import { bootCore, CORES, rigFor, sleep, until } from './tiddler-files-rig.mjs';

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

	// Two tabs on a wiki whose tiddler "Shared" is in its file, as both pages have it. The second
	// opens once the first has saved the wiki file with its manifest, from that file.
	async function twoTabs(settings) {
		const world = new World();
		world.dirs.add('folder');
		world.dirs.add('folder/tiddlers');
		world.served = 'folder';
		world.putServer = { tiddlers: true, etags: true, listing: true };
		world.writeFile('folder/wiki.html', wikiPage('init', 'r1'));
		world.writeFile('folder/tiddlers/Shared.tid', 'title: Shared\n\nv1');
		const options = { world, url: ADDRESS, settings, tiddlers: [{ title: 'Shared', text: 'v1' }] };
		const tabA = rigFor($tw)(options);
		await tabA.flushAndWait();
		await until(() => /id="nativesaver-tiddlers-manifest"/.test(world.content('folder/wiki.html')), 'the first tab saves the wiki file with its manifest');
		await tabA.flushAndWait();
		const html = world.content('folder/wiki.html');
		const tabB = rigFor($tw)({ ...options, manifestHtml: html, revision: /<meta name="tw-nativesaver-revision" content="([^"]*)">/.exec(html)[1] });
		await tabB.flushAndWait();
		return {
			world, tabA, tabB,
			file: () => world.content('folder/tiddlers/Shared.tid'),
			close: () => {
				tabA.close();
				tabB.close();
			}
		};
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
});
