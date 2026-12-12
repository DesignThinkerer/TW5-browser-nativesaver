// Turning tiddler files on and off (#286 Step 3): the first time, when every tiddler of the wiki
// goes to a file, in a folder that is empty or already has tiddler files; turning them off, when
// the wiki is one file again; and turning them on again. On current TiddlyWiki and 5.2.2, over a
// folder handle and a PUT server.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { SETTINGS } from './harness.mjs';
import { BACKENDS, bootCore, CORES, ENABLED_CONFIG, rigFor } from './tiddler-files-rig.mjs';

const STATE = '$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state';
const DRAFT = { title: "Draft of 'Beta'", text: 'being edited', 'draft.of': 'Beta', 'draft.title': 'Beta' };

// The tiddlers of a saved page, from its store.
function storeOf(html) {
	const match = /<script class="tiddlywiki-tiddler-store" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
	return JSON.parse(match[1]);
}

for (const core of CORES) describe('turning tiddler files on and off, on ' + core.label, () => {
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

	// Opens the wiki as its file was last saved: its tiddlers, and its manifest in <head>.
	function reopen(backend, world, url, options = {}) {
		const html = world.content('folder/wiki.html');
		const skip = new Set([SETTINGS, ENABLED_CONFIG, ...(options.without || [])]);
		const enabled = storeOf(html).find(t => t.title === ENABLED_CONFIG);
		return open({
			world, url, manifestHtml: html, autoPick: url.startsWith('file:'),
			enabled: !(enabled && enabled.text === 'no'),
			tiddlers: storeOf(html).filter(t => !skip.has(t.title)),
			...options
		});
	}

	const tiddlerFile = (tab, world, name) => tab.formatMod.deserializeTiddlerFile(name, world.content('folder/tiddlers/' + name));

	for (const backend of BACKENDS) describe('over ' + backend.name, () => {
		test('the first time, every content tiddler and draft of the wiki is written, then the wiki with its manifest', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = open({
				world, url, autoPick: onDisk,
				tiddlers: [
					{ title: 'Alpha', text: 'first', modified: '20260101000000000' },
					{ title: 'Beta', text: 'second', tags: 'Journal' },
					{ title: 'A/B', text: 'slash' },
					{ title: 'data', type: 'application/json', text: '{"k":1}' },
					{ title: '$:/SiteTitle', text: 'Notes' },
					{ title: '$:/custom/macro.js', type: 'application/javascript', 'module-type': 'macro', text: 'exports.name = "x";' },
					{ title: '$:/StoryList', list: 'Alpha' },
					DRAFT
				]
			});
			try {
				await tab.flushAndWait();
				assert.deepEqual(world.filesUnder('folder/tiddlers/').map(path => path.slice('folder/tiddlers/'.length)).sort(),
					['$__SiteTitle.tid', 'A_B.tid', 'Alpha.tid', 'Beta.tid', 'data.json']);
				assert.equal(tiddlerFile(tab, world, 'Beta.tid').fields.text, 'second');
				assert.deepEqual([...tiddlerFile(tab, world, 'Beta.tid').fields.tags], ['Journal']);
				assert.equal(world.filesUnder('folder/drafts/').length, 1);
				assert.deepEqual(tab.alerts(), [], 'nothing to tell');

				const manifest = tab.formatMod.extractManifest(world.content('folder/wiki.html'));
				assert.ok(manifest, 'the wiki file was saved with its manifest');
				assert.deepEqual(Object.keys(manifest.tiddlers).sort(), ['$__SiteTitle.tid', 'A_B.tid', 'Alpha.tid', 'Beta.tid', 'data.json']);
				assert.equal(Object.keys(manifest.drafts).length, 1);
				assert.ok(manifest.snapshot, 'and the manifest says the files and the wiki file agree');
				assert.equal(tab.wiki.getTiddlerText(STATE), 'yes');
			} finally {
				tab.close();
			}
		});

		test('in a folder that already has tiddler files, the newer version of a tiddler is kept, and the other as a copy', async () => {
			const tid = (title, modified, text) => `modified: ${modified}\ntitle: ${title}\n\n${text}`;
			const { world, url, onDisk } = backend.makeWorld(w => {
				w.dirs.add('folder/tiddlers');
				w.writeFile('folder/tiddlers/Same.tid', tid('Same', '20260101000000000', 'one text'));
				w.writeFile('folder/tiddlers/FileNewer.tid', tid('FileNewer', '20260301000000000', 'from the file'));
				w.writeFile('folder/tiddlers/WikiNewer.tid', tid('WikiNewer', '20260101000000000', 'from the file'));
				w.writeFile('folder/tiddlers/Undated.tid', 'title: Undated\n\nfrom the file');
				w.writeFile('folder/tiddlers/FileOnly.tid', tid('FileOnly', '20260101000000000', 'only in the folder'));
				w.writeFile('folder/tiddlers/code.json', JSON.stringify([{ title: '$:/from-file.js', type: 'application/javascript', 'module-type': 'startup', text: 'throw 1' }]));
			});
			const tab = open({
				world, url, autoPick: onDisk,
				tiddlers: [
					{ title: 'Same', text: 'one text', modified: '20260201000000000' },
					{ title: 'FileNewer', text: 'from the wiki', modified: '20260201000000000' },
					{ title: 'WikiNewer', text: 'from the wiki', modified: '20260201000000000' },
					{ title: 'Undated', text: 'from the wiki' },
					{ title: 'WikiOnly', text: 'only in the wiki' }
				]
			});
			try {
				await tab.flushAndWait();
				const copies = of => tab.wiki.allTitles().filter(title => title.startsWith(of + ' (conflict '));

				assert.equal(tab.wiki.getTiddlerText('Same'), 'one text');
				assert.deepEqual(copies('Same'), [], 'the same text is no conflict, whatever the dates');

				assert.equal(tab.wiki.getTiddlerText('FileNewer'), 'from the file');
				assert.equal(tiddlerFile(tab, world, 'FileNewer.tid').fields.text, 'from the file');
				assert.equal(copies('FileNewer').length, 1);
				assert.equal(tab.wiki.getTiddlerText(copies('FileNewer')[0]), 'from the wiki');
				assert.equal(tab.wiki.getTiddler(copies('FileNewer')[0]).fields['conflict-of'], 'FileNewer');

				assert.equal(tab.wiki.getTiddlerText('WikiNewer'), 'from the wiki');
				assert.equal(tiddlerFile(tab, world, 'WikiNewer.tid').fields.text, 'from the wiki', 'the file gets the newer version');
				assert.equal(copies('WikiNewer').length, 1);
				assert.equal(tab.wiki.getTiddlerText(copies('WikiNewer')[0]), 'from the file');

				assert.equal(tab.wiki.getTiddlerText('Undated'), 'from the file', 'without dates, the file is kept');
				assert.equal(tab.wiki.getTiddlerText(copies('Undated')[0]), 'from the wiki');

				assert.equal(tab.wiki.getTiddlerText('FileOnly'), 'only in the folder', 'a file the wiki does not have comes in');
				assert.equal(tiddlerFile(tab, world, 'WikiOnly.tid').fields.text, 'only in the wiki');
				assert.equal(tab.wiki.tiddlerExists('$:/from-file.js'), false, 'code never comes from a file');
				assert.ok(world.files.has('folder/tiddlers/code.json'), 'and no file is deleted');

				// Each copy has its file too, and the wiki file is saved with them all.
				const manifest = tab.formatMod.extractManifest(world.content('folder/wiki.html'));
				assert.deepEqual(Object.values(manifest.tiddlers).map(entry => entry[0]).sort(),
					['FileNewer', 'FileOnly', 'Same', 'Undated', 'WikiNewer', 'WikiOnly', ...copies('FileNewer'), ...copies('WikiNewer'), ...copies('Undated')].sort());
				assert.ok(manifest.snapshot);

				assert.equal(tab.alerts().length, 1, 'one alert for them all');
				assert.equal(tab.alerts()[0].fields.message,
					'3 tiddlers differed from their files. The newer version is kept. The other one is beside it, as a tiddler whose title ends with "(conflict …)".');
			} finally {
				tab.close();
			}
		});

		test('a wiki file opened in a folder without its tiddler files keeps its tiddlers, and writes them there', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const first = open({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Alpha', text: 'first' }, { title: 'Beta', text: 'second' }, DRAFT] });
			await first.flushAndWait();
			assert.ok(world.files.has('folder/tiddlers/Alpha.tid'));
			assert.ok(first.formatMod.extractManifest(world.content('folder/wiki.html')).snapshot);
			first.close();

			// The wiki file alone is copied to another folder: here, the files beside it are gone.
			for (const path of [...world.filesUnder('folder/tiddlers/'), ...world.filesUnder('folder/drafts/')]) {
				world.files.delete(path);
			}
			world.dirs.delete('folder/tiddlers');
			world.dirs.delete('folder/drafts');
			const tab = reopen(backend, world, url);
			try {
				await tab.flushAndWait();
				assert.equal(tab.wiki.getTiddlerText('Alpha'), 'first', 'no tiddler is deleted');
				assert.equal(tab.wiki.getTiddlerText('Beta'), 'second');
				assert.equal(tab.wiki.getTiddlerText(DRAFT.title), 'being edited');
				assert.equal(tiddlerFile(tab, world, 'Alpha.tid').fields.text, 'first', 'and each has its file again');
				assert.equal(tiddlerFile(tab, world, 'Beta.tid').fields.text, 'second');
				assert.equal(world.filesUnder('folder/drafts/').length, 1);
				assert.deepEqual(tab.alerts(), []);
			} finally {
				tab.close();
			}
		});
	});
});
