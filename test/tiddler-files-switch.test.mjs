// Turning tiddler files on and off (#286 Step 3): the first time, when every tiddler of the wiki
// goes to a file, in a folder that is empty or already has tiddler files; turning them off, when
// the wiki is one file again; and turning them on again. On current TiddlyWiki and 5.2.2, over a
// folder handle and a PUT server.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { SETTINGS } from './harness.mjs';
import { BACKENDS, bootCore, CORES, ENABLED_CONFIG, rigFor, until } from './tiddler-files-rig.mjs';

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
			revision: /<meta name="tw-nativesaver-revision" content="([^"]*)">/.exec(html)[1],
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
				// A second file for one tiddler, as a sync tool leaves after a conflict.
				w.writeFile('folder/tiddlers/Synced.tid', tid('Synced', '20260101000000000', 'on this device'));
				w.writeFile('folder/tiddlers/Synced (conflicted copy 2026-01-02).tid', tid('Synced', '20260102000000000', 'on another device'));
				w.writeFile('folder/tiddlers/code.json', JSON.stringify([{ title: '$:/from-file.js', type: 'application/javascript', 'module-type': 'startup', text: 'throw 1' }]));
			});
			const tab = open({
				world, url, autoPick: onDisk,
				tiddlers: [
					{ title: 'Same', text: 'one text', modified: '20260201000000000' },
					{ title: 'FileNewer', text: 'from the wiki', modified: '20260201000000000' },
					{ title: 'WikiNewer', text: 'from the wiki', modified: '20260201000000000' },
					{ title: 'Undated', text: 'from the wiki' },
					{ title: 'Synced', text: 'on this device', modified: '20260101000000000' },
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

				assert.equal(tab.wiki.getTiddlerText('Synced'), 'on this device');
				assert.equal(copies('Synced').length, 1, 'the sync tool\'s copy becomes a copy of the tiddler');
				assert.equal(tab.wiki.getTiddlerText(copies('Synced')[0]), 'on another device');
				assert.equal(world.files.has('folder/tiddlers/Synced (conflicted copy 2026-01-02).tid'), false, 'under the name of that tiddler');
				assert.equal(tiddlerFile(tab, world, copies('Synced')[0].replace(/:/g, '_') + '.tid').fields.text, 'on another device');

				assert.equal(tab.wiki.getTiddlerText('FileOnly'), 'only in the folder', 'a file the wiki does not have comes in');
				assert.equal(tiddlerFile(tab, world, 'WikiOnly.tid').fields.text, 'only in the wiki');
				assert.equal(tab.wiki.tiddlerExists('$:/from-file.js'), false, 'code never comes from a file');
				assert.ok(world.files.has('folder/tiddlers/code.json'), 'and no file is deleted');

				// Each copy has its file too, and the wiki file is saved with them all.
				const manifest = tab.formatMod.extractManifest(world.content('folder/wiki.html'));
				assert.deepEqual(Object.values(manifest.tiddlers).map(entry => entry[0]).sort(),
					['FileNewer', 'FileOnly', 'Same', 'Synced', 'Undated', 'WikiNewer', 'WikiOnly', ...copies('FileNewer'), ...copies('WikiNewer'), ...copies('Undated'), ...copies('Synced')].sort());
				assert.ok(manifest.snapshot);

				const messages = tab.alerts().map(alert => alert.fields.message).sort();
				assert.equal(messages.length, 2, 'one alert for the tiddlers that differed, and one for the sync tool\'s copy');
				assert.equal(messages[0],
					'3 tiddlers differed from their files. The newer version is kept. The other one is a tiddler with "(conflict" and the date after its title.');
				assert.equal(messages[1], `Sync conflict on "Synced" (Synced (conflicted copy 2026-01-02).tid); kept copy as "${copies('Synced')[0]}".`);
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

		test('turned off, the edits not yet written go to their files, and the wiki is saved at once as one file with its manifest', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const tab = open({ world, url, autoPick: onDisk, tiddlers: [{ title: 'Alpha', text: 'first' }, { title: 'Beta', text: 'second' }] });
			try {
				await tab.flushAndWait();
				const before = tab.formatMod.extractManifest(world.content('folder/wiki.html'));
				assert.ok(before.snapshot);

				tab.wiki.addTiddler({ title: 'Alpha', text: 'edited' });
				tab.wiki.deleteTiddler('Beta');
				tab.wiki.addTiddler({ title: 'New', text: 'just written' });
				tab.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'no' });
				await tab.flushAndWait();

				assert.equal(tab.adaptor.isActive(), false);
				assert.equal(tab.wiki.getTiddlerText(STATE), 'off');
				// These last writes are the adaptor's own: the syncer does not wait for them.
				await until(() => !world.files.has('folder/tiddlers/Beta.tid') && world.files.has('folder/tiddlers/New.tid')
					&& tiddlerFile(tab, world, 'Alpha.tid').fields.text === 'edited', 'the last edits are in their files');
				assert.equal(tiddlerFile(tab, world, 'Alpha.tid').fields.text, 'edited');
				assert.equal(tiddlerFile(tab, world, 'New.tid').fields.text, 'just written');
				assert.equal(world.files.has('folder/tiddlers/Beta.tid'), false);

				const html = world.content('folder/wiki.html');
				const saved = Object.fromEntries(storeOf(html).map(tiddler => [tiddler.title, tiddler.text]));
				assert.equal(saved.Alpha, 'edited', 'the wiki file has every tiddler');
				assert.equal(saved.New, 'just written');
				assert.equal(saved[ENABLED_CONFIG], 'no');
				assert.equal('Beta' in saved, false);
				const manifest = tab.formatMod.extractManifest(html);
				assert.deepEqual(Object.keys(manifest.tiddlers).sort(), Object.keys(before.tiddlers).sort(), 'the manifest is the one of the last time the files and the wiki agreed');
				assert.equal(manifest.snapshot, undefined, 'and does not say they agree');
				assert.equal(html.includes('id="nativesaver-tiddlers-open"'), false, 'no opening script');

				// From then on, the wiki is saved as one file, and the files are left as they are.
				tab.wiki.addTiddler({ title: 'Gamma', text: 'while off' });
				tab.wiki.addTiddler({ title: 'Alpha', text: 'edited while off' });
				await tab.flushAndWait();
				assert.equal(world.files.has('folder/tiddlers/Gamma.tid'), false);
				assert.equal(tiddlerFile(tab, world, 'Alpha.tid').fields.text, 'edited');
				const later = Object.fromEntries(storeOf(world.content('folder/wiki.html')).map(tiddler => [tiddler.title, tiddler.text]));
				assert.equal(later.Gamma, 'while off');
				assert.equal(later.Alpha, 'edited while off');

				// Turned on again in the same page: it waits for the wiki to be opened again.
				tab.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'yes' });
				tab.wiki.addTiddler({ title: 'Delta', text: 'after the box is checked again' });
				await tab.flushAndWait();
				assert.equal(tab.adaptor.isActive(), false);
				assert.equal(tab.wiki.getTiddlerText(STATE), 'off');
				assert.equal(world.files.has('folder/tiddlers/Delta.tid'), false);
				const again = world.content('folder/wiki.html');
				assert.equal(tab.formatMod.extractManifest(again).snapshot, undefined);
				assert.ok(again.includes('id="nativesaver-tiddlers-open"'), 'the opening script is back for the next opening');
			} finally {
				tab.close();
			}
		});

		test('opened turned off, the wiki is a plain single file that keeps its manifest; turned on again, edits go to the files and files changed meanwhile come in', async () => {
			const { world, url, onDisk } = backend.makeWorld();
			const first = open({
				world, url, autoPick: onDisk,
				tiddlers: [{ title: 'Alpha', text: 'first' }, { title: 'Beta', text: 'second' }, { title: 'Both', text: 'base' }, { title: 'Gone', text: 'to delete' }]
			});
			await first.flushAndWait();
			first.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'no' });
			await first.flushAndWait();
			first.close();

			// Opened turned off: no sync adaptor, so TiddlyWiki saves the wiki as it does without the plugin.
			const off = reopen(backend, world, url);
			try {
				assert.equal(off.adaptor, null);
				assert.equal(off.wiki.getTiddlerText(STATE), undefined);
				if (off.saver) {
					await off.flushAndWait();
				}
				off.wiki.addTiddler({ title: 'Alpha', text: 'edited while off' });
				off.wiki.addTiddler({ title: 'Both', text: 'edited in the wiki' });
				off.wiki.addTiddler({ title: 'Added', text: 'new while off' });
				off.wiki.deleteTiddler('Gone');
				off.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'yes' });
				const html = off.renderHtml();
				const manifest = off.formatMod.extractManifest(html);
				assert.deepEqual(Object.values(manifest.tiddlers).map(entry => entry[0]).sort(), ['Alpha', 'Beta', 'Both', 'Gone']);
				assert.equal(manifest.snapshot, undefined);
				world.writeFile('folder/wiki.html', html);
			} finally {
				off.close();
			}
			assert.equal(tiddlerFile(off, world, 'Alpha.tid').fields.text, 'first', 'the files were left as they were');
			assert.ok(world.files.has('folder/tiddlers/Gone.tid'));

			// Meanwhile, elsewhere: a file edited, one added, and one edited that the wiki edited too.
			world.writeFile('folder/tiddlers/Beta.tid', 'title: Beta\n\nedited in its file');
			world.writeFile('folder/tiddlers/Elsewhere.tid', 'title: Elsewhere\n\nadded in the folder');
			world.writeFile('folder/tiddlers/Both.tid', 'title: Both\n\nedited in its file');

			const on = reopen(backend, world, url);
			try {
				await on.flushAndWait();
				assert.equal(on.adaptor.isActive(), true);
				assert.equal(on.wiki.getTiddlerText(STATE), 'yes');
				assert.equal(tiddlerFile(on, world, 'Alpha.tid').fields.text, 'edited while off');
				assert.equal(tiddlerFile(on, world, 'Added.tid').fields.text, 'new while off');
				assert.equal(world.files.has('folder/tiddlers/Gone.tid'), false, 'a tiddler deleted while off loses its file');
				assert.equal(on.wiki.getTiddlerText('Beta'), 'edited in its file');
				assert.equal(on.wiki.getTiddlerText('Elsewhere'), 'added in the folder');
				assert.equal(on.wiki.getTiddlerText('Both'), 'edited in its file', 'changed on both sides: the file is loaded');
				const copy = on.wiki.allTitles().find(title => title.startsWith('Both (conflict '));
				assert.equal(on.wiki.getTiddlerText(copy), 'edited in the wiki', 'and the wiki\'s version is kept as a copy');

				// The next save of the wiki says that it and the files agree again.
				on.tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
				await on.flushAndWait();
				assert.ok(on.formatMod.extractManifest(world.content('folder/wiki.html')).snapshot, 'the files and the wiki file agree again');
			} finally {
				on.close();
			}
		});
	});

	test('the first time, "Save to" is set to the folder, so that the dialog asks for it', async () => {
		const tab = open({ url: 'file:///home/me/folder/wiki.html', settings: { 'save-style': 'single-file', 'allow-indexedDB?': 'yes' } });
		try {
			await tab.saver.ready;
			assert.equal(tab.wiki.getTiddler(SETTINGS).fields['save-style'], 'single-file-folder');
			assert.equal(tab.wiki.getTiddler(SETTINGS).fields['allow-indexedDB?'], 'yes', 'the other settings are kept');
			assert.equal(tab.wiki.getTiddler(tab.conflictsMod.SAVER_STATUS).fields.state, 'choose');
			assert.equal(tab.adaptor.isActive(), true);
			assert.equal(tab.adaptor.isReady(), false);
			await until(() => tab.wiki.getTiddlerText(STATE) === 'wait', 'the settings say that the folder is not reached yet');
		} finally {
			tab.close();
		}

		// Not where the browser has no folder picker, nor with the saver disabled.
		for (const options of [{ pickers: false }, { settings: { 'save-style': 'single-file', 'enable-saver?': 'no' } }]) {
			const other = open({ url: 'https://example.com/wiki.html', settings: { 'save-style': 'single-file' }, ...options });
			try {
				assert.equal(other.wiki.getTiddler(SETTINGS).fields['save-style'], 'single-file');
			} finally {
				other.close();
			}
		}
	});

	test('edits made while the wiki has a password go to their files once the password is cleared', async () => {
		const { world, url } = BACKENDS[0].makeWorld();
		const tab = open({ world, url, autoPick: true, tiddlers: [{ title: 'Alpha', text: 'first' }] });
		try {
			await tab.flushAndWait();
			tab.tw.crypto.setPassword('secret');
			await tab.flushAndWait();
			assert.equal(tab.wiki.getTiddlerText(STATE), 'password');
			tab.wiki.addTiddler({ title: 'Alpha', text: 'edited with a password' });
			tab.wiki.addTiddler({ title: 'Secret', text: 'written with a password' });
			await tab.flushAndWait();
			assert.equal(tiddlerFile(tab, world, 'Alpha.tid').fields.text, 'first', 'nothing is written with a password');
			assert.equal(world.files.has('folder/tiddlers/Secret.tid'), false);

			tab.tw.crypto.clearPassword();
			await tab.flushAndWait();
			assert.equal(tab.wiki.getTiddlerText(STATE), 'yes');
			assert.equal(tiddlerFile(tab, world, 'Alpha.tid').fields.text, 'edited with a password');
			assert.equal(tiddlerFile(tab, world, 'Secret.tid').fields.text, 'written with a password');
			assert.deepEqual(tab.alerts(), []);
		} finally {
			tab.close();
		}
	});
});
