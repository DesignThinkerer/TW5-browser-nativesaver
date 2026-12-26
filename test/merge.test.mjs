// What changed between this page and the wiki file (src/merge.ts), with a real TiddlyWiki: the
// oldest the plugin supports, booted in this test's own process.
import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asBackup, createBrowser, createWiki, moduleLoader, save, SETTINGS, startSaver, STATUS, wikiPage, World } from './harness.mjs';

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
// The store of an encrypted wiki, as TiddlyWiki's encrypt widget writes it, with the password set.
const encrypted = tiddlers => '<pre id="encryptedStoreArea" type="text/plain" style="display:none;">'
	+ $tw.utils.htmlEncode($tw.crypto.encrypt(JSON.stringify(Object.fromEntries(tiddlers.map(fields => [fields.title, fields])))))
	+ '</pre>';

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
		for (const title of ['A', 'B', 'C', 'D', 'E', 'I', 'J', 'Same', '$:/StoryList', '$:/state/x']) {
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
		// Changed on both sides: added on both, edited in the file and deleted here, the reverse.
		theirs.set('H', { title: 'H', text: 'added in the file' });
		theirs.set('I', { ...theirs.get('I'), text: 'I changed in the file' });
		theirs.delete('J');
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
		wiki.addTiddler({ title: 'H', text: 'added here' });
		wiki.deleteTiddler('I');
		wiki.addTiddler(new $tw.Tiddler(wiki.getTiddler('J'), { text: 'J changed here' }));
		wiki.addTiddler({ title: '$:/StoryList', list: 'F B' });
		wiki.addTiddler({ title: '$:/temp/plugins/x', text: 'not saved' });
		const changes = merge.changesSince(baseline, wiki, merge.fileTiddlers(file(store([...theirs.values()]))));
		assert.deepEqual(changes, {
			file: ['A', 'D', 'G'], page: ['B', 'C', 'F'], both: ['E', 'H', 'I', 'J'],
			// How: new since the base, deleted in the file, deleted on this page.
			added: ['F', 'G', 'H'], deletedInFile: ['D', 'J'], deletedOnPage: ['C', 'I']
		});
	});

	test('$:/isEncrypted is no change on either side: TiddlyWiki keeps it in step with the password, and leaves it out of the tiddlers it decrypts', () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'A', text: 'a' });
		wiki.addTiddler({ title: '$:/isEncrypted', text: 'yes' });
		const baseline = new merge.Baseline();
		baseline.take(wiki);
		const none = { file: [], page: [], both: [], added: [], deletedInFile: [], deletedOnPage: [] };
		try {
			$tw.crypto.setPassword('the password');
			// The file as another tab saved it, with the password.
			const theirs = merge.fileTiddlers(file(encrypted([saved(wiki.getTiddler('A')), { title: '$:/isEncrypted', text: 'yes' }, { title: 'G', text: 'added in the file' }])));
			assert.equal(theirs.has('$:/isEncrypted'), false, 'as TiddlyWiki decrypts a store');
			assert.deepEqual(merge.changesSince(baseline, wiki, theirs), { ...none, file: ['G'], added: ['G'] });
		} finally {
			$tw.crypto.setPassword(null);
		}
		// The password cleared on this page, and a file saved without one that still says yes.
		wiki.addTiddler({ title: '$:/isEncrypted', text: 'no' });
		const plain = merge.fileTiddlers(file(store([saved(wiki.getTiddler('A')), { title: '$:/isEncrypted', text: 'yes' }])));
		assert.deepEqual(merge.changesSince(baseline, wiki, plain), none);
	});

	test('a tiddler as the file saved it, with its dates and lists as text, is the same tiddler', () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'A', text: 'x', tags: '[[two words]] one', list: 'p q', modified: '20260102030405006', created: '20250101000000000', color: 'red' });
		const baseline = new merge.Baseline();
		baseline.take(wiki);
		const theirs = merge.fileTiddlers(file(store([saved(wiki.getTiddler('A'))])));
		assert.deepEqual(merge.changesSince(baseline, wiki, theirs), { file: [], page: [], both: [], added: [], deletedInFile: [], deletedOnPage: [] });
	});

	test('fields are compared as a save writes them: a number, or a date that does not parse, is the same in the file', () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'Count', text: 'c', count: 3 });
		wiki.addTiddler({ title: 'No date', text: 'd', created: '' });
		const baseline = new merge.Baseline();
		baseline.take(wiki);
		const theirs = merge.fileTiddlers(file(store([saved(wiki.getTiddler('Count')), { title: 'No date', text: 'd', created: '' }])));
		assert.deepEqual(merge.changesSince(baseline, wiki, theirs), { file: [], page: [], both: [], added: [], deletedInFile: [], deletedOnPage: [] });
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
		assert.deepEqual(merge.changesSince(baseline, wiki, theirs), { file: [], page: [], both: [], added: [], deletedInFile: [], deletedOnPage: [] });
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
		assert.deepEqual(merge.changesSince(baseline, wiki, theirs), { file: [], page: ['A'], both: [], added: [], deletedInFile: [], deletedOnPage: [] });
	});

});

// Lets the reads of the file, and TiddlyWiki's change events, go through.
const settled = () => new Promise(resolve => setTimeout(resolve, 10));
// Waits until `done`, rather than for a fixed time: a read of the file takes what it takes.
const until = async (done, what) => {
	for (let tries = 0; tries < 400 && !done(); tries++) {
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	assert.ok(done(), what);
};
const lists = status => [status['changed-in-file'], status['changed-on-page'], status['changed-on-both']];

describe('the lists in the status, for a conflict', () => {
	// The report of a page in a conflict over wiki.html, as the saver makes it; `help.file` gives
	// the file as `html()` has it, and counts the reads.
	const inConflict = (wiki, html) => {
		const status = { state: 'conflict', file: 'wiki.html', 'changed-in-file': '', 'changed-on-page': '', 'changed-on-both': '', added: '', 'deleted-in-file': '', 'deleted-on-page': '', 'can-combine': '', changes: '' };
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

	test('at each edit during a conflict, the wiki\'s tiddlers are taken once: a big wiki stays quick to type in', async () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'A', text: 'a' });
		const { status, report, help } = inConflict(wiki, () => file(store([{ title: 'A', text: 'elsewhere' }])));
		report.describe(help);
		await until(() => status.changes === 'read', 'the file read');
		let taken = 0;
		const snapshot = report.baseline.snapshot;
		report.baseline.snapshot = function(of) { taken++; return snapshot.call(this, of); };
		wiki.addTiddler({ title: 'B', text: 'typed' });
		await until(() => taken > 0, 'the lists made again');
		await settled();
		assert.equal(taken, 1);
	});

	test('say which listed tiddlers are new, and which side deleted them', async () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'Kept', text: 'k' });
		wiki.addTiddler({ title: 'Gone there', text: 'g' });
		wiki.addTiddler({ title: 'Gone here', text: 'h' });
		const { status, report, help } = inConflict(wiki, () => file(store([{ title: 'Kept', text: 'k' }, { title: 'Gone here', text: 'h' }, { title: 'New one', text: 'n' }])));
		wiki.deleteTiddler('Gone here');
		wiki.addTiddler({ title: 'Mine', text: 'm' });
		report.describe(help);
		await until(() => status['changed-in-file'], 'the lists');
		assert.deepEqual(lists(status), ['[[Gone there]] [[New one]]', '[[Gone here]] Mine', '']);
		assert.deepEqual([status.added, status['deleted-in-file'], status['deleted-on-page']], ['Mine [[New one]]', '[[Gone there]]', '[[Gone here]]']);
		report.forget();
		assert.deepEqual([status.added, status['deleted-in-file'], status['deleted-on-page']], ['', '', '']);
	});

	test('say that the file is being read until the lists are known; a read again keeps the lists shown', async () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'Kept', text: 'k' });
		let html = file(store([{ title: 'Kept', text: 'k' }, { title: 'New one', text: 'n' }]));
		const { status, report, help } = inConflict(wiki, () => html);
		report.describe(help);
		assert.equal(status.changes, 'reading');
		await until(() => status.changes === 'read', 'the lists');
		assert.deepEqual(lists(status), ['[[New one]]', '', '']);
		// A save the user starts reads the file again: the lists stay meanwhile.
		html = file(store([{ title: 'Kept', text: 'k' }, { title: 'New one', text: 'n' }, { title: 'Another', text: 'a' }]));
		report.describe(help, true);
		assert.equal(status.changes, 'read');
		assert.deepEqual(lists(status), ['[[New one]]', '', '']);
		await until(() => status['changed-in-file'] === 'Another [[New one]]', 'the new lists');
		// A file that is not a wiki gives no lists, and is not being read any more.
		const other = inConflict(wiki, () => '<html>not a wiki</html>');
		other.report.describe(other.help);
		assert.equal(other.status.changes, 'reading');
		await until(() => other.status.changes === '', 'the read');
		report.forget();
		assert.equal(status.changes, '');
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

	test('say whether the file\'s changes can be combined with this page\'s: none changed on both sides, none open in edit mode here, none to code or to the saver\'s settings', async () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: SETTINGS, ...createWiki().settings });
		wiki.addTiddler({ title: 'Here', text: 'h' });
		wiki.addTiddler({ title: 'There', text: 't' });
		wiki.addTiddler({ title: '$:/plugins/x', type: 'application/json', 'plugin-type': 'plugin', text: '{"tiddlers":{}}' });
		const unchanged = [SETTINGS, 'Here', 'There', '$:/plugins/x'].map(title => saved(wiki.getTiddler(title)));
		let tiddlers = unchanged;
		const { status, report, help } = inConflict(wiki, () => file(store(tiddlers)));
		wiki.addTiddler({ title: 'Here', text: 'changed here' });
		// The file as `changed` leaves it: the lists it gives, and whether it can be combined.
		const combinable = async (changed, expected) => {
			tiddlers = unchanged.map(fields => changed.find(other => other.title === fields.title) || fields).concat(changed.filter(fields => !unchanged.some(other => other.title === fields.title)));
			report.describe(help, true);
			await until(() => lists(status).join('|') === expected.join('|'), JSON.stringify(expected) + ', not ' + JSON.stringify(lists(status)));
			return status['can-combine'];
		};
		assert.equal(await combinable([{ title: 'There', text: 'changed there' }], ['There', 'Here', '']), 'yes');
		assert.equal(await combinable([], ['', 'Here', '']), 'yes', 'nothing in the file: the save replaces it');
		assert.equal(await combinable([{ title: 'Here', text: 'changed there too' }], ['', '', 'Here']), '', 'a tiddler changed on both sides');
		assert.equal(await combinable([{ ...unchanged[3], text: '{"tiddlers":{"a":{}}}' }], ['$:/plugins/x', 'Here', '']), '', 'a plugin changed in the file');
		assert.equal(await combinable([{ title: '$:/my/module.js', type: 'application/javascript', 'module-type': 'macro', text: '' }], ['$:/my/module.js', 'Here', '']), '', 'a module added in the file');
		assert.equal(await combinable([{ ...unchanged[0], 'save-style': 'single-file-folder' }], [SETTINGS, 'Here', '']), '', 'the saver\'s settings changed in the file: the save would follow them');
		// A tiddler open in edit mode here: saving it would replace the file's version, while only the draft itself changed on this page.
		wiki.addTiddler({ title: 'Draft of \'There\'', text: 't, being edited', 'draft.of': 'There', 'draft.title': 'Brand new' });
		assert.equal(await combinable([{ title: 'There', text: 'changed there' }, { title: 'Brand new', text: 'added there' }], ['', '[[Draft of \'There\']] Here', '[[Brand new]] There']), '', 'a tiddler the file changed, open in edit mode here');
		assert.equal(status['draft-only'], '[[Brand new]] There');
		wiki.deleteTiddler('Draft of \'There\'');
		assert.equal(await combinable([{ title: 'There', text: 'changed there' }], ['There', 'Here', '']), 'yes');
		assert.equal(status['draft-only'], '');
		// The lists follow the edits made here: once There itself is changed on this page, it is no longer draft-only.
		wiki.addTiddler({ title: 'There', text: 'changed here too' });
		wiki.addTiddler({ title: 'Draft of \'There\'', text: 'further draft', 'draft.of': 'There', 'draft.title': 'There' });
		await until(() => status['changed-on-both'] === 'There' && status['changed-on-page'].includes("Draft of 'There'"), 'an edit here to a tiddler the file changed');
		assert.equal(status['draft-only'], '');
		assert.equal(status['can-combine'], '');
	});

	test('"Combine and save" in an encrypted wiki leaves $:/isEncrypted on the page: the next save is encrypted', async () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'A', text: 'a' });
		wiki.addTiddler({ title: '$:/isEncrypted', text: 'yes' });
		try {
			$tw.crypto.setPassword('the password');
			const html = file(encrypted([{ title: 'A', text: 'a' }, { title: '$:/isEncrypted', text: 'yes' }, { title: 'G', text: 'added in the file' }]));
			const { status, report, help } = inConflict(wiki, () => html);
			report.describe(help);
			await until(() => status['can-combine'] === 'yes', 'the lists');
			assert.equal(status['changed-in-file'], 'G');
			assert.equal(status['deleted-in-file'], '');
			assert.ok(await report.combine(async () => {}));
			assert.equal(wiki.getTiddlerText('G'), 'added in the file');
			assert.equal(wiki.getTiddlerText('$:/isEncrypted'), 'yes');
		} finally {
			$tw.crypto.setPassword(null);
		}
	});

	test('"Combine and save" reads the file again, keeps its version, then takes its changes into this page, keeping this page\'s', async () => {
		const wiki = new $tw.Wiki();
		for (const title of ['A', 'D', 'Mine']) {
			wiki.addTiddler({ title, text: title });
		}
		let html = file(store([{ title: 'A', text: 'changed in the file' }, { title: 'G', text: 'added in the file' }, { title: 'Mine', text: 'Mine' }]));
		const { status, report, help } = inConflict(wiki, () => html);
		wiki.addTiddler({ title: 'Mine', text: 'changed here' });
		report.describe(help);
		await until(() => status['can-combine'] === 'yes', 'the lists');
		const kept = [];
		const combined = await report.combine(async version => {
			kept.push(await version.text());
			assert.equal(wiki.getTiddlerText('A'), 'A', 'nothing taken before the file\'s version is kept');
		});
		assert.equal(help.reads, 2, 'read again');
		assert.deepEqual(kept, [html]);
		assert.equal(await combined.text(), html, 'the file as read');
		assert.equal(wiki.getTiddlerText('A'), 'changed in the file');
		assert.equal(wiki.getTiddlerText('G'), 'added in the file');
		assert.equal(wiki.getTiddler('D'), undefined, 'deleted in the file');
		assert.equal(wiki.getTiddlerText('Mine'), 'changed here');
		// The file changed again meanwhile, now on a tiddler this page changed too: nothing is kept or taken.
		html = file(store([{ title: 'A', text: 'A' }, { title: 'Mine', text: 'changed there' }]));
		assert.equal(await report.combine(async () => assert.fail('nothing to keep')), null);
		assert.equal(wiki.getTiddlerText('A'), 'changed in the file', 'nothing taken');
		assert.equal(status['changed-on-both'], 'Mine');
		assert.equal(status['can-combine'], '');
	});

	test('"Combine and save" takes nothing when this page changed meanwhile, while the file\'s version was being kept', async () => {
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: 'A', text: 'a' });
		const { status, report, help } = inConflict(wiki, () => file(store([{ title: 'A', text: 'changed in the file' }, { title: 'G', text: 'added in the file' }])));
		report.describe(help);
		await until(() => status['can-combine'] === 'yes', 'the lists');
		assert.equal(await report.combine(async () => wiki.addTiddler({ title: 'A', text: 'edited meanwhile' })), null);
		assert.equal(wiki.getTiddler('G'), undefined);
		assert.equal(wiki.getTiddlerText('A'), 'edited meanwhile');
		assert.equal(status['changed-on-both'], 'A');
	});

	test('"Combine and save" says so when it cannot read the file', async () => {
		const html = file(store([{ title: 'A', text: 'changed in the file' }]));
		for (const [read, what] of [[async () => null, 'gone'], [async () => new Blob(['<html>not a wiki</html>']), 'not a wiki'], [async () => { throw new Error('unreadable'); }, 'unreadable']]) {
			const wiki = new $tw.Wiki();
			wiki.addTiddler({ title: 'A', text: 'a' });
			const { status, report } = inConflict(wiki, () => '');
			let reader = async () => new Blob([html]);
			report.describe({ reload: true, website: false, file: () => reader() });
			await until(() => status['can-combine'] === 'yes', 'the lists');
			reader = read;
			await assert.rejects(report.combine(async () => assert.fail('nothing to keep')), { name: 'SaveError', message: /^Not combined: the file could not be read/ }, what);
			assert.equal(wiki.getTiddlerText('A'), 'a');
		}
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
	// The saver of a real wiki with the tiddler "Kept", opened by `world` at `url`, whose page has
	// the mark `revision`.
	const realWiki = ({ world = new World(), settings = {}, url, revision, indexedDB } = {}) => {
		world.lastBrowser?.closePage();
		const browser = createBrowser({ world, url, revision, indexedDB });
		world.lastBrowser = browser;
		// What the saver uses of TiddlyWiki beyond the harness's stand-in.
		Object.assign(browser.window.$tw, { Tiddler: $tw.Tiddler, wiki: $tw.wiki });
		browser.window.$tw.utils.stringifyList = $tw.utils.stringifyList;
		const wiki = new $tw.Wiki();
		wiki.addTiddler({ title: SETTINGS, ...createWiki(settings).settings });
		wiki.addTiddler({ title: 'Kept', text: 'k' });
		const { saver } = startSaver(browser, wiki);
		const shown = () => wiki.getTiddler(STATUS).fields;
		// The wiki file as another tab saves it, with `tiddlers` added, under the mark `mark`.
		const savedElsewhere = (tiddlers, mark) => wikiPage(store([SETTINGS, 'Kept'].map(title => saved(wiki.getTiddler(title))).concat(tiddlers)), mark);
		return { world, browser, wiki, saver, shown, savedElsewhere };
	};
	// A save of this page that finds the file saved elsewhere with a tiddler added, after an edit
	// here: "Combine and save" is offered.
	const conflictAt = async ({ world, wiki, saver, shown, savedElsewhere }, path) => {
		const elsewhere = savedElsewhere([{ title: 'Added elsewhere', text: 'x' }], 'r2');
		world.writeFile(path, elsewhere);
		wiki.addTiddler({ title: 'Edited here', text: 'y' });
		await save(saver, wikiPage('v2', 'r3'));
		assert.equal(shown().state, 'conflict');
		await until(() => shown()['can-combine'] === 'yes', 'the lists');
		world.closedModals = world.modals.length; // the click closes the dialog
		world.events.length = 0;
		return elsewhere;
	};

	test('a conflict told as the tab comes back into view lists the file\'s changes, then the edits made here afterwards', async () => {
		const { world, browser, wiki, saver, shown } = realWiki();
		assert.equal((await save(saver, wikiPage('v1', 'r1'))).error, null);
		await saver.ready;
		world.hidden = true;
		world.writeFile('wiki.html', wikiPage(store([SETTINGS, 'Kept'].map(title => saved(wiki.getTiddler(title))).concat({ title: 'Added elsewhere', text: 'x' })), 'r2'));
		browser.showPage();
		await saver.idle();
		await settled();
		assert.equal(shown().state, 'conflict');
		assert.deepEqual(lists(shown()), ['[[Added elsewhere]]', '', '']);
		wiki.addTiddler({ title: 'Edited here', text: 'y' });
		await save(saver, wikiPage('v2', 'r3'), 'autosave');
		await settled();
		assert.deepEqual(lists(shown()), ['[[Added elsewhere]]', '[[Edited here]]', '']);
		assert.equal(world.textReads, 1, 'the file, once');
	});

	test('"Combine and save" downloads the file\'s version, takes its changes into this page, then saves over that version', async () => {
		const page = realWiki();
		const { world, wiki, saver, shown, savedElsewhere } = page;
		assert.equal((await save(saver, wikiPage('v1', 'r1'))).error, null);
		await saver.ready;
		const elsewhere = await conflictAt(page, 'wiki.html');
		await saver.combine();
		assert.deepEqual(world.downloads.map(download => download.content), [asBackup(elsewhere)], 'the file\'s version, first');
		assert.equal(wiki.getTiddlerText('Added elsewhere'), 'x');
		assert.equal(wiki.getTiddlerText('Edited here'), 'y');
		assert.deepEqual(world.events, ['tm-save-wiki']);
		// TiddlyWiki renders the wiki, and saves it.
		assert.equal((await save(saver, wikiPage('combined', 'r4'))).error, null);
		assert.equal(world.content('wiki.html'), wikiPage('combined', 'r4'));
		assert.equal(shown().state, 'ready');
		// The next conflict: a version saved elsewhere after "Combine and save" read the file is not replaced.
		const combined = [{ title: 'Added elsewhere', text: 'x' }, { title: 'Edited here', text: 'y' }];
		world.writeFile('wiki.html', savedElsewhere([...combined, { title: 'Again', text: 'z' }], 'r5'));
		wiki.addTiddler({ title: 'Edited here', text: 'y again' });
		await save(saver, wikiPage('v5', 'r6'));
		await until(() => shown()['can-combine'] === 'yes' && shown()['changed-in-file'] === 'Again', 'the lists');
		world.events.length = 0;
		await saver.combine();
		assert.deepEqual(world.events, ['tm-save-wiki']);
		const again = savedElsewhere([...combined, { title: 'Again', text: 'z' }, { title: 'Once more', text: 'm' }], 'r7');
		world.writeFile('wiki.html', again);
		await save(saver, wikiPage('combined again', 'r8'));
		assert.equal(shown().state, 'conflict');
		assert.equal(world.content('wiki.html'), again);
	});

	test('"Combine and save" on opening, for the remembered file, saves over the version it read only', async () => {
		const settings = { 'allow-indexedDB?': 'yes' };
		const first = realWiki({ settings });
		assert.equal((await save(first.saver, wikiPage('v1', 'r1'))).error, null);
		await first.saver.ready;
		const { world } = first;
		world.writeFile('wiki.html', first.savedElsewhere([{ title: 'Added elsewhere', text: 'x' }], 'r2'));
		// The wiki opened again from its first version: the remembered file has changes it does not have.
		const page = realWiki({ world, settings, revision: 'r1', indexedDB: first.browser.indexedDB });
		await page.saver.ready;
		assert.equal(page.shown().state, 'conflict');
		await until(() => page.shown()['can-combine'] === 'yes', 'the lists');
		await page.saver.combine();
		assert.equal(page.wiki.getTiddlerText('Added elsewhere'), 'x');
		assert.equal((await save(page.saver, wikiPage('combined', 'r3'))).error, null);
		assert.equal(world.content('wiki.html'), wikiPage('combined', 'r3'));
		// Again, with a version saved elsewhere after the read.
		world.writeFile('wiki.html', first.savedElsewhere([{ title: 'Added elsewhere', text: 'x' }], 'r4'));
		const other = realWiki({ world, settings, revision: 'r1', indexedDB: first.browser.indexedDB });
		await other.saver.ready;
		await until(() => other.shown()['can-combine'] === 'yes', 'the lists');
		await other.saver.combine();
		assert.deepEqual(world.events.slice(-1), ['tm-save-wiki']);
		world.writeFile('wiki.html', wikiPage('saved elsewhere meanwhile', 'r5'));
		await save(other.saver, wikiPage('combined', 'r6'));
		assert.equal(other.shown().state, 'conflict');
		assert.equal(world.content('wiki.html'), wikiPage('saved elsewhere meanwhile', 'r5'));
	});

	test('"Combine and save" that can no longer combine says why in the dialog, and saves nothing', async () => {
		const page = realWiki();
		const { world, saver, shown, savedElsewhere } = page;
		await save(saver, wikiPage('v1', 'r1'));
		await saver.ready;
		await conflictAt(page, 'wiki.html');
		// Another tab saved meanwhile, with the tiddler edited here.
		world.writeFile('wiki.html', savedElsewhere([{ title: 'Edited here', text: 'z' }], 'r5'));
		const dialogs = world.modals.length;
		await saver.combine();
		assert.equal(world.modals.length, dialogs + 1, 'the dialog again');
		assert.equal(shown()['changed-on-both'], '[[Edited here]]');
		assert.equal(shown()['can-combine'], '');
		assert.deepEqual(world.downloads, []);
		assert.deepEqual(world.events, [], 'no save');
	});

	test('"Combine and save" says so in the dialog when it cannot read the file', async () => {
		const page = realWiki();
		const { world, saver, shown } = page;
		await save(saver, wikiPage('v1', 'r1'));
		await saver.ready;
		await conflictAt(page, 'wiki.html');
		world.files.delete('wiki.html');
		const dialogs = world.modals.length;
		await saver.combine();
		assert.equal(shown().state, 'error');
		assert.match(shown().error, /^Not combined: the file could not be read/);
		assert.equal(world.modals.length, dialogs + 1);
		assert.deepEqual(world.events, []);
	});

	test('"Combine and save" runs once at a time: a second click while it reads the file does nothing', async () => {
		const page = realWiki();
		const { world, saver } = page;
		await save(saver, wikiPage('v1', 'r1'));
		await saver.ready;
		await conflictAt(page, 'wiki.html');
		await Promise.all([saver.combine(), saver.combine()]);
		assert.equal(world.downloads.length, 1);
		assert.deepEqual(world.events, ['tm-save-wiki']);
	});

	test('with backups, "Combine and save" keeps the file\'s version as a backup, and downloads nothing', async () => {
		const page = realWiki({ settings: { 'save-style': 'single-file-version-backup', 'backups-to-keep': '0', 'minutes-between-backups': '0' } });
		const { world, saver, shown } = page;
		assert.equal((await save(saver, wikiPage('v1', 'r1'))).error, null);
		await saver.ready;
		const path = [...world.files.keys()].find(file => /^folder\/[^/]+\.html$/.test(file));
		const elsewhere = await conflictAt(page, path);
		await saver.combine();
		assert.deepEqual(world.downloads, []);
		assert.equal((await save(saver, wikiPage('combined', 'r4'))).error, null);
		assert.equal(world.content(path), wikiPage('combined', 'r4'));
		assert.ok(world.filesUnder('folder/backups/').some(backup => world.content(backup) === asBackup(elsewhere)), 'the file\'s version, kept');
		assert.equal(shown().state, 'ready');
	});

	test('on a server that takes PUT, "Combine and save" saves over the version it read only, by its ETag', async () => {
		const world = new World();
		world.dirs.add('notes');
		world.served = 'notes';
		world.putServer = { etags: true, listing: true };
		world.writeFile('notes/notes.html', wikiPage('as opened', 'r1'));
		const page = realWiki({ world, url: 'https://me.github.io/loader/w/notes/notes.html', revision: 'r1' });
		const { wiki, saver, shown, savedElsewhere } = page;
		await saver.ready;
		const elsewhere = await conflictAt(page, 'notes/notes.html');
		const read = world.etagOf('notes/notes.html');
		await saver.combine();
		assert.deepEqual(world.downloads.map(download => download.content), [asBackup(elsewhere)]);
		assert.equal((await save(saver, wikiPage('combined', 'r4'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('combined', 'r4'));
		assert.equal(world.fetches.filter(request => request.method === 'PUT').at(-1).headers['if-match'], read, 'over the version read');
		// The next conflict: a version saved elsewhere after the read is not replaced.
		const combined = [{ title: 'Added elsewhere', text: 'x' }, { title: 'Edited here', text: 'y' }];
		world.writeFile('notes/notes.html', savedElsewhere([...combined, { title: 'Again', text: 'z' }], 'r5'));
		wiki.addTiddler({ title: 'Edited here', text: 'y again' });
		await save(saver, wikiPage('v5', 'r6'));
		await until(() => shown()['can-combine'] === 'yes' && shown()['changed-in-file'] === 'Again', 'the lists');
		world.events.length = 0;
		await saver.combine();
		assert.deepEqual(world.events, ['tm-save-wiki']);
		const again = savedElsewhere([...combined, { title: 'Again', text: 'z' }, { title: 'Once more', text: 'm' }], 'r7');
		world.writeFile('notes/notes.html', again);
		await save(saver, wikiPage('combined again', 'r8'));
		assert.equal(shown().state, 'conflict');
		assert.equal(world.content('notes/notes.html'), again);
	});

	test('before the first save of a visit, "Combine and save" adopts a remembered file that has no revision mark and was changed after the page opened', async () => {
		const world = new World();
		const initial = realWiki({ world, url: 'https://example.com/wiki.html' });
		assert.equal((await save(initial.saver, wikiPage('v1', 'r1'))).error, null);
		await initial.saver.ready;
		// Another program without Native Saver writes a new version (no revision mark); reopen so the conflict is found on opening while this.location is still null.
		world.clock += 5000;
		const plainWithoutMark = initial.savedElsewhere([{ title: 'From plain saver', text: 'hello' }], 'r9')
			.replace(/<meta name="tw-nativesaver-revision"[^>]*>/, '');
		world.writeFile('wiki.html', plainWithoutMark);
		const page = realWiki({ world, indexedDB: initial.browser.indexedDB, url: 'https://example.com/wiki.html', revision: 'r1' });
		// Move file mtime past pageOpenedAt + 2000 while tab was opening/in background, still without any save() setting this.location.
		world.clock += 5000;
		world.writeFile('wiki.html', plainWithoutMark);
		await page.saver.ready;
		page.wiki.addTiddler({ title: 'My note', text: 'here' });
		assert.equal(page.shown().state, 'conflict');
		await until(() => page.shown()['can-combine'] === 'yes', 'can combine');
		await page.saver.combine();
		assert.equal((await save(page.saver, wikiPage('combined', 'r3'))).error, null, 'no false conflict after adopting the un-marked file');
		assert.equal(page.shown().state, 'ready');
	});

	test('on a server whose GET adds markup without Content-Length (as the loader adds its manifest link), "Combine and save" does not trip a size conflict when the ETag is touched', async () => {
		const world = new World();
		world.dirs.add('notes');
		world.served = 'notes';
		world.putServer = { etags: true, listing: true };
		world.writeFile('notes/notes.html', wikiPage('as opened', 'r1'));
		const page = realWiki({ world, url: 'https://me.github.io/loader/w/notes/notes.html', revision: 'r1' });
		await page.saver.ready;
		const elsewhere = await conflictAt(page, 'notes/notes.html');
		// Simulate loader/sw.js: GET injects <link rel="manifest" href="manifest.webmanifest"> and omits Content-Length, while HEAD reports raw disk Content-Length.
		world.answerWith = (method, path) => {
			if (method === 'GET' && path === 'notes.html') {
				return {
					status: 200,
					headers: { 'content-type': 'text/html; charset=utf-8', etag: world.etagOf('notes/notes.html') },
					body: elsewhere.replace('<head>', '<head><link rel="manifest" href="manifest.webmanifest">')
				};
			}
			return null;
		};
		await page.saver.combine();
		// A sync tool touches mtime (changing ETag while keeping raw size & revision mark).
		world.touch('notes/notes.html');
		world.answerWith = null;
		assert.equal((await save(page.saver, wikiPage('combined', 'r4'))).error, null);
		assert.equal(page.shown().state, 'ready');
	});

	test('"Combine and save" is not offered when the file changed disabled-plugin state, raw markup or startup actions', async () => {
		for (const special of [
			{ title: '$:/config/Plugins/Disabled/$:/plugins/foo/bar', text: 'yes' },
			{ title: 'Head hook', tags: '$:/tags/RawMarkup', text: '<script>1</script>' },
			{ title: 'Wikified hook', tags: '$:/tags/RawMarkupWikified', text: '<script>2</script>' },
			{ title: 'Top head hook', tags: '$:/tags/RawMarkupWikified/TopHead', text: '<meta name="x">' },
			{ title: 'Boot action', tags: '$:/tags/StartupAction', text: '<$action-setfield/>' },
			{ title: 'Browser boot', tags: '$:/tags/StartupAction/Browser', text: '<$action-setfield/>' }
		]) {
			const page = realWiki();
			await save(page.saver, wikiPage('v1', 'r1'));
			await page.saver.ready;
			page.world.writeFile('wiki.html', page.savedElsewhere([special], 'r9'));
			page.wiki.addTiddler({ title: 'Local note', text: 'ok' });
			await save(page.saver, wikiPage('v2', 'r2'));
			await until(() => page.shown().changes === 'read', 'read changes for ' + special.title);
			assert.equal(page.shown()['can-combine'], '', special.title + ' must require reload');
		}
	});

	test('forgetting the file after "Combine and save" ran before a location existed clears the adopted stamp', async () => {
		const world = new World();
		const initial = realWiki({ world, url: 'https://example.com/wiki.html' });
		await save(initial.saver, wikiPage('v1', 'r1'));
		await initial.saver.ready;
		world.clock += 5000;
		const plainWithoutMark = initial.savedElsewhere([{ title: 'From plain saver', text: 'hello' }], 'r9')
			.replace(/<meta name="tw-nativesaver-revision"[^>]*>/, '');
		world.writeFile('wiki.html', plainWithoutMark);
		const page = realWiki({ world, indexedDB: initial.browser.indexedDB, url: 'https://example.com/wiki.html', revision: 'r1' });
		await page.saver.ready;
		page.wiki.addTiddler({ title: 'My note', text: 'here' });
		await until(() => page.shown()['can-combine'] === 'yes', 'can combine');
		// Make the automatic post-combine save fail before findLocation sets this.location, then reset() and save to a newly chosen folder.
		world.permission = 'prompt';
		world.answerToPrompt = 'denied';
		await page.saver.combine();
		world.permission = 'granted';
		world.answerToPrompt = 'granted';
		page.saver.reset();
		page.wiki.addTiddler({ title: '$:/plugins/slaymaker1907/browser-nativesaver/save-style', text: 'single-file-folder' });
		world.dirs.add('other');
		world.writeFile('other/wiki.html', wikiPage('v1', 'r9'));
		world.nextPicks = ['other'];
		assert.equal((await save(page.saver, wikiPage('fresh', 'r10'))).error, null, 'adopted stamp from forgotten file was cleared');
	});

	test('an edit made synchronously right after the saver is created (before startup setTimeout) counts as changed on this page', async () => {
		const world = new World();
		world.writeFile('wiki.html', wikiPage('v0', 'r1'));
		const first = realWiki({ world, url: 'https://example.com/wiki.html', revision: 'r1' });
		await save(first.saver, wikiPage('v1', 'r1'));
		await first.saver.ready;
		// Reopen against a file changed elsewhere, and mutate a tiddler synchronously before awaiting saver.ready!
		const page = realWiki({ world, indexedDB: first.browser.indexedDB, url: 'https://example.com/wiki.html', revision: 'r1' });
		page.wiki.addTiddler({ title: 'Startup edit', text: 'from startup action' });
		world.writeFile('wiki.html', page.savedElsewhere([{ title: 'Disk note', text: 'on disk' }], 'r9'));
		await page.saver.ready;
		await save(page.saver, wikiPage('v2', 'r2'));
		await until(() => page.shown().changes === 'read', 'read changes');
		assert.match(page.shown()['changed-on-page'], /Startup edit/);
	});

	test('when the wiki file is replaced externally by a compressed backup while a tab is open, the conflict lists its tiddlers and "Combine and save" works', async () => {
		const page = realWiki({ settings: { 'save-style': 'single-file-version-backup', 'minutes-between-backups': '0' } });
		const fullOther = page.savedElsewhere([{ title: 'In backup', text: 'kept from backup ' + 'x'.repeat(4000) }], 'r2');
		await save(page.saver, wikiPage('v1', 'r1'));
		await page.saver.ready;
		const compressed = await page.browser.window.$tw
			? await moduleLoader(page.browser.window)('compressed.js').compressedPage(fullOther, 'wiki.backup.html')
			: fullOther;
		assert.match(compressed, /id="nativesaver-backup"/);
		// Test even without an outer revision mark (as 0.45.0-0.48.0 wrote it).
		const legacyCompressed = compressed.replace(/<meta name="tw-nativesaver-revision"[^>]*>\n?/, '');
		page.world.writeFile('folder/wiki.html', legacyCompressed);
		page.wiki.addTiddler({ title: 'Edited here', text: 'mine' });
		await save(page.saver, wikiPage('v2', 'r3'));
		assert.equal(page.shown().state, 'conflict');
		await until(() => page.shown()['can-combine'] === 'yes', 'can combine with compressed backup');
		assert.equal(page.shown()['changed-in-file'], '[[In backup]]');
		assert.equal(page.shown()['changed-on-page'], '[[Edited here]]');
		await page.saver.combine();
		assert.equal(page.wiki.getTiddlerText('In backup'), 'kept from backup ' + 'x'.repeat(4000));
		assert.equal((await save(page.saver, wikiPage('combined', 'r4'))).error, null);
		assert.equal(page.shown().state, 'ready');
	});
});
