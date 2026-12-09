// What changed between this page and the wiki file (src/merge.ts), with a real TiddlyWiki: the
// oldest the plugin supports, booted in this test's own process.
import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { moduleLoader } from './harness.mjs';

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

	test('cannot be read from an encrypted wiki, or a file without a store', () => {
		assert.equal(merge.fileTiddlers('<html><pre id="encryptedStoreArea">{"iv":"x"}</pre></html>'), null);
		assert.equal(merge.fileTiddlers('<html>not a wiki</html>'), null);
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

	test('the status lists them; a file it cannot read gives no lists', async () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'Kept', text: 'k' });
		wiki.addTiddler({ title: 'Here', text: 'h' });
		const baseline = new merge.Baseline();
		baseline.take(wiki);
		wiki.addTiddler({ title: 'Here', text: 'changed here' });
		const html = file(store([{ title: 'Kept', text: 'k' }, { title: 'Here', text: 'h' }, { title: 'New one', text: 'in the file' }]));
		assert.deepEqual(await merge.describeChanges(baseline, wiki, async () => new Blob([html])), {
			'changed-in-file': '[[New one]]', 'changed-on-page': 'Here', 'changed-on-both': ''
		});
		assert.deepEqual(await merge.describeChanges(baseline, wiki, async () => new Blob(['<html><pre id="encryptedStoreArea">x</pre>'])), {});
		assert.deepEqual(await merge.describeChanges(baseline, wiki, async () => null), {});
	});
});
