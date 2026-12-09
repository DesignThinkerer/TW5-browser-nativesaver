// What changed between this page and the wiki file (src/merge.ts), with a real TiddlyWiki: the
// oldest the plugin supports, booted in this test's own process.
import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrowser, createWiki, moduleLoader, save, SETTINGS, startSaver, STATUS, wikiPage, World } from './harness.mjs';

let $tw, merge;

before(async () => {
	const folder = mkdtempSync(join(tmpdir(), 'nativesaver-merge-'));
	writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: [] }));
	$tw = createRequire(import.meta.url)('tiddlywiki-oldest').TiddlyWiki();
	$tw.boot.argv = [folder];
	await new Promise(resolve => $tw.boot.boot(resolve));
	merge = moduleLoader({ $tw })('merge.js');
});

// A wiki file whose store holds `tiddlers`, as TiddlyWiki writes it: "<" escaped.
const store = tiddlers => '<script class="tiddlywiki-tiddler-store" type="application/json">'
	+ JSON.stringify(tiddlers).replace(/</g, '\\u003C') + '</script>';
const file = (...stores) => `<!doctype html><html><head></head><body>${stores.join('\n')}</body></html>`;
// The fields of a tiddler as a save writes them: strings.
const saved = tiddler => tiddler.getFieldStrings();

describe('the tiddlers of a wiki file', () => {
	test('are read from its stores, a later one replacing an earlier one, as TiddlyWiki reads them', () => {
		const tiddlers = merge.fileTiddlers(file(
			store([{ title: 'A', text: 'first <b>' }, { title: 'B', text: 'kept' }]),
			store([{ title: 'A', text: 'second', tags: '[[a tag]] other' }])
		));
		assert.deepEqual([...tiddlers.keys()].sort(), ['A', 'B']);
		assert.equal(tiddlers.get('A').fields.text, 'second');
		assert.deepEqual(tiddlers.get('A').fields.tags, ['a tag', 'other']);
		assert.equal(merge.fileTiddlers(file(store([{ title: 'C', text: '<script> in a tiddler' }]))).get('C').fields.text, '<script> in a tiddler');
	});

	test('cannot be read from a file without a store', () => {
		assert.equal(merge.fileTiddlers('<html>not a wiki</html>'), null);
	});

	test('are read from an encrypted wiki with this page\'s password, and not with another one', () => {
		// As TiddlyWiki's encrypt widget writes the store.
		const encrypted = tiddlers => '<pre id="encryptedStoreArea" type="text/plain" style="display:none;">'
			+ $tw.utils.htmlEncode($tw.crypto.encrypt(JSON.stringify(Object.fromEntries(tiddlers.map(fields => [fields.title, fields])))))
			+ '</pre>';
		try {
			$tw.crypto.setPassword('the password');
			const html = `<html><body>${encrypted([{ title: 'Secret', text: 's' }])}</body></html>`;
			assert.equal(merge.fileTiddlers(html).get('Secret').fields.text, 's');
			$tw.crypto.setPassword('another one');
			assert.equal(merge.fileTiddlers(html), null);
		} finally {
			$tw.crypto.setPassword(null);
		}
	});
});

describe('what each side changed since the page last had the file\'s version', () => {
	test('in the file, on this page, and on both sides differently; one change made on both sides is no difference', () => {
		const wiki = new $tw.Wiki();
		for (const title of ['A', 'B', 'C', 'D', 'E', 'Same', '$:/StoryList', '$:/state/x']) {
			wiki.addTiddler({ title, text: title + ' as opened', tags: 'one [[two words]]', modified: '20260101000000000' });
		}
		const baseline = new merge.Baseline();
		baseline.take(wiki);
		// The file, saved meanwhile from another tab.
		const theirs = new Map([...baseline.tiddlers].map(([title, tiddler]) => [title, saved(tiddler)]));
		theirs.set('A', { ...theirs.get('A'), text: 'A changed in the file' });
		theirs.delete('D');
		theirs.set('G', { title: 'G', text: 'added in the file' });
		theirs.set('E', { ...theirs.get('E'), text: 'E changed in the file' });
		theirs.set('Same', { ...theirs.get('Same'), text: 'the same change' });
		theirs.set('$:/StoryList', { title: '$:/StoryList', list: 'G A' });
		// The code a save writes beside the tiddlers.
		theirs.set('$:/boot/boot.js', { title: '$:/boot/boot.js', type: 'application/javascript', text: 'boot' });
		theirs.set('$:/library/x.js', { title: '$:/library/x.js', type: 'application/javascript', library: 'yes', text: 'lib' });
		// This page.
		wiki.addTiddler(new $tw.Tiddler(wiki.getTiddler('B'), { text: 'B changed here' }));
		wiki.deleteTiddler('C');
		wiki.addTiddler({ title: 'F', text: 'added here' });
		wiki.addTiddler(new $tw.Tiddler(wiki.getTiddler('E'), { text: 'E changed here' }));
		wiki.addTiddler(new $tw.Tiddler(wiki.getTiddler('Same'), { text: 'the same change' }));
		wiki.addTiddler({ title: '$:/StoryList', list: 'F B' });
		wiki.addTiddler({ title: '$:/temp/plugins/x', text: 'not saved' });
		const changes = merge.changesSince(baseline, wiki, merge.fileTiddlers(file(store([...theirs.values()]))));
		assert.deepEqual(changes, { file: ['A', 'D', 'G'], page: ['B', 'C', 'F'], both: ['E'] });
	});

	test('a tiddler as the file saved it, with its dates and lists as text, is the same tiddler', () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'A', text: 'x', tags: '[[two words]] one', list: 'p q', modified: '20260102030405006', created: '20250101000000000', color: 'red' });
		const baseline = new merge.Baseline();
		baseline.take(wiki);
		const theirs = merge.fileTiddlers(file(store([saved(wiki.getTiddler('A'))])));
		assert.deepEqual(merge.changesSince(baseline, wiki, theirs), { file: [], page: [], both: [] });
	});

	test('fields are compared as a save writes them: a number, or a date that does not parse, is the same in the file', () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'Count', text: 'c', count: 3 });
		wiki.addTiddler({ title: 'No date', text: 'd', created: '' });
		const baseline = new merge.Baseline();
		baseline.take(wiki);
		const theirs = merge.fileTiddlers(file(store([saved(wiki.getTiddler('Count')), { title: 'No date', text: 'd', created: '' }])));
		assert.deepEqual(merge.changesSince(baseline, wiki, theirs), { file: [], page: [], both: [] });
	});

	test('only the tiddlers the save template writes: without the core, for the template that loads it from a file of its own', () => {
		// A wiki with the core's shadow tiddlers, as a page has them: its save templates.
		const wiki = new $tw.Wiki();
		wiki.addTiddler($tw.wiki.getTiddler('$:/core'));
		wiki.readPluginInfo();
		wiki.registerPluginTiddlers('plugin');
		wiki.unpackPluginTiddlers();
		wiki.addTiddler({ title: 'A', text: 'a' });
		const baseline = new merge.Baseline();
		assert.ok(baseline.snapshot(wiki).has('$:/core'), 'TiddlyWiki\'s own template writes the core');
		wiki.addTiddler({ title: '$:/config/SaveWikiButton/Template', text: '$:/core/save/offline-external-js' });
		baseline.take(wiki);
		assert.ok(!baseline.tiddlers.has('$:/core'));
		const theirs = merge.fileTiddlers(file(store(['A', '$:/config/SaveWikiButton/Template'].map(title => saved(wiki.getTiddler(title))))));
		assert.deepEqual(merge.changesSince(baseline, wiki, theirs), { file: [], page: [], both: [] });
	});

	test('the base is what the page had when it took it: a later save takes it again', () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'A', text: 'v1' });
		const baseline = new merge.Baseline();
		baseline.take(wiki);
		const atSave = baseline.snapshot(wiki);
		wiki.addTiddler({ title: 'A', text: 'v2' });
		// The save of v1 ends after the edit: the base is v1, as written.
		baseline.use(atSave);
		const theirs = merge.fileTiddlers(file(store([{ title: 'A', text: 'v1' }])));
		assert.deepEqual(merge.changesSince(baseline, wiki, theirs), { file: [], page: ['A'], both: [] });
	});

});

// Lets the reads of the file, and TiddlyWiki's change events, go through.
const settled = () => new Promise(resolve => setTimeout(resolve, 10));
const lists = status => [status['changed-in-file'], status['changed-on-page'], status['changed-on-both']];

describe('the lists in the status, for a conflict', () => {
	// The report of a page in a conflict over wiki.html, as the saver makes it; `help.file` gives
	// the file as `html()` has it, and counts the reads.
	const inConflict = (wiki, html) => {
		const status = { state: 'conflict', file: 'wiki.html', 'changed-in-file': '', 'changed-on-page': '', 'changed-on-both': '' };
		const report = new merge.ChangeReport(wiki, () => status, changes => Object.assign(status, changes));
		report.opened();
		const help = { reload: true, website: false, reads: 0 };
		help.file = async () => {
			help.reads++;
			return new Blob([html()]);
		};
		return { status, report, help };
	};

	test('follow the edits made on this page after the conflict began, without reading the file again; a save the user starts reads it again', async () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'Kept', text: 'k' });
		wiki.addTiddler({ title: 'Here', text: 'h' });
		let html = file(store([{ title: 'Kept', text: 'k' }, { title: 'Here', text: 'h' }, { title: 'New one', text: 'in the file' }]));
		const { status, report, help } = inConflict(wiki, () => html);
		// As the tab comes back into view, before any edit.
		report.describe(help);
		await settled();
		assert.deepEqual(lists(status), ['[[New one]]', '', '']);
		wiki.addTiddler({ title: 'Here', text: 'changed here' });
		await settled();
		assert.deepEqual(lists(status), ['[[New one]]', 'Here', '']);
		// An autosave.
		report.describe(help);
		await settled();
		assert.equal(help.reads, 1);
		html = file(store([{ title: 'Kept', text: 'k again' }, { title: 'Here', text: 'h' }, { title: 'New one', text: 'in the file' }]));
		report.describe(help, true);
		await settled();
		assert.equal(help.reads, 2);
		assert.deepEqual(lists(status), ['Kept [[New one]]', 'Here', '']);
	});

	test('after "Forget the file", the next conflict over the same file reads it again', async () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'Kept', text: 'k' });
		const { status, report, help } = inConflict(wiki, () => file(store([{ title: 'Kept', text: 'k' }, { title: 'New one', text: 'n' }])));
		report.describe(help);
		await settled();
		// As the saver's reset() leaves the status.
		Object.assign(status, { state: 'choose', file: '', 'changed-in-file': '', 'changed-on-page': '', 'changed-on-both': '' });
		report.forget();
		Object.assign(status, { state: 'conflict', file: 'wiki.html' });
		report.describe(help);
		await settled();
		assert.equal(help.reads, 2);
		assert.deepEqual(lists(status), ['[[New one]]', '', '']);
	});

	test('a read of the file that ends after a newer one is not used', async () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'Kept', text: 'k' });
		const { status, report } = inConflict(wiki, () => '');
		let endFirst;
		report.describe({ reload: true, website: false, file: () => new Promise(resolve => { endFirst = resolve; }) });
		// "Replace" saves meanwhile; then another tab changes the file again.
		report.saved(report.rendered());
		report.describe({ reload: true, website: false, file: async () => new Blob([file(store([{ title: 'Kept', text: 'k' }, { title: 'New', text: 'n' }]))]) });
		await settled();
		endFirst(new Blob([file(store([{ title: 'Old', text: 'o' }]))]));
		await settled();
		assert.deepEqual(lists(status), ['New', '', '']);
	});

	test('none for a file that cannot be read', async () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'Kept', text: 'k' });
		for (const read of [async () => null, async () => new Blob(['<html>not a wiki</html>']), async () => { throw new Error('gone'); }]) {
			const { status, report } = inConflict(wiki, () => '');
			report.describe({ reload: true, website: false, file: read });
			await settled();
			assert.deepEqual(lists(status), ['', '', '']);
		}
	});
});

describe('the saver, on a real wiki', () => {
	test('a conflict told as the tab comes back into view lists the file\'s changes, then the edits made here afterwards', async () => {
		const world = new World();
		const browser = createBrowser({ world });
		// What the saver uses of TiddlyWiki beyond the harness's stand-in.
		Object.assign(browser.window.$tw, { Tiddler: $tw.Tiddler, wiki: $tw.wiki });
		browser.window.$tw.utils.stringifyList = $tw.utils.stringifyList;
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: SETTINGS, ...createWiki().settings });
		wiki.addTiddler({ title: 'Kept', text: 'k' });
		const { saver } = startSaver(browser, wiki);
		assert.equal((await save(saver, wikiPage('v1', 'r1'))).error, null);
		await saver.ready;
		world.hidden = true;
		world.writeFile('wiki.html', wikiPage(store([SETTINGS, 'Kept'].map(title => saved(wiki.getTiddler(title))).concat({ title: 'Added elsewhere', text: 'x' })), 'r2'));
		browser.showPage();
		await saver.idle();
		await settled();
		const shown = () => wiki.getTiddler(STATUS).fields;
		assert.equal(shown().state, 'conflict');
		assert.deepEqual(lists(shown()), ['[[Added elsewhere]]', '', '']);
		wiki.addTiddler({ title: 'Edited here', text: 'y' });
		await save(saver, wikiPage('v2', 'r3'), 'autosave');
		await settled();
		assert.deepEqual(lists(shown()), ['[[Added elsewhere]]', '[[Edited here]]', '']);
		assert.equal(world.textReads, 1, 'the file, once');
	});
});
