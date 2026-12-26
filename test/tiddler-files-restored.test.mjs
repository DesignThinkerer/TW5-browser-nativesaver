// A backup put back in place of the wiki file, with tiddler files: its tiddlers are older than
// their files. The plugin asks which ones to keep. On current TiddlyWiki and 5.2.2, over a folder
// handle and a PUT server.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { STATUS } from './harness.mjs';
import { BACKENDS, bootCore, CORES, LOAD_FILES_STATE, reopenFor, rigFor, sleep, storeOf, until } from './tiddler-files-rig.mjs';

const STATE = '$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state';
const MARK = '<meta name="tw-nativesaver-backup" content="yes">';
const ASKS = /^The wiki file is a backup\. (\d+) tiddlers? (?:has|have) changed since\. See the settings of Native Saver Tiddlers\.$/;
const KEPT = /^folder\/backups\/replaced-tiddlers\.\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.json$/;
const settings = {
	'save-style': 'single-file-version-backup', 'minutes-between-backups': '0', 'compress-backups?': 'no',
	'allow-indexedDB?': 'yes', 'sync-tabs?': 'yes'
};
const draftOf = (target, text) => ({ title: `Draft of '${target}'`, text, 'draft.of': target, 'draft.title': target });

for (const core of CORES) describe('a backup put back, with tiddler files, on ' + core.label, () => {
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

	const state = tab => tab.wiki.getTiddlerText(STATE);
	const says = (tab, wanted) => until(() => state(tab) === wanted, 'the state "' + wanted + '", not "' + state(tab) + '"');
	const messages = tab => tab.alerts().map(alert => alert.fields.message);
	const asking = tab => messages(tab).filter(message => ASKS.test(message));
	const contentOf = (tab, world, folder = 'tiddlers') => Object.fromEntries(world.filesUnder(`folder/${folder}/`).sort().map(path => {
		const { title, text } = tab.formatMod.deserializeTiddlerFile(path.split('/').pop(), world.content(path)).fields;
		return [title, text];
	}));
	const keptFiles = world => world.filesUnder('folder/backups/').filter(path => KEPT.test(path));
	const wikiFile = world => world.content('folder/wiki.html');
	const reopen = (world, url) => reopenFor($tw)(world, url, { settings });
	const click = (tab, type) => tab.tw.rootWidget.dispatchEvent({ type });
	const saveAll = async tab => {
		await tab.flushAndWait();
		await tab.folderMod.saveSnapshot();
		await tab.flushAndWait();
	};

	// A wiki with its tiddler files, saved with the notes in `good`, then changed as `change` does
	// and saved. Gives the world with the backup of the first save in place of the wiki file.
	const putBack = async (backend, { good = [{ title: 'Plan', text: 'the good version' }, { title: 'Other', text: 'as it was' }, { title: 'Gone', text: 'deleted later' }], change }) => {
		const { world, url } = backend.makeWorld();
		const tab = rigFor($tw)({ world, url, settings, autoPick: true, tiddlers: good });
		let backup;
		try {
			await saveAll(tab);
			await until(() => /"snapshot":/.test(wikiFile(world)), 'the wiki file saved with its files');
			backup = world.filesUnder('folder/backups/wiki/').at(-1);
			await change(tab.wiki, tab);
			await saveAll(tab);
		} finally {
			tab.close();
		}
		const text = world.content(backup);
		world.writeFile('folder/wiki.html', text);
		return { world, url, backup: text };
	};

	const later = wiki => {
		wiki.addTiddler({ title: 'Plan', text: 'ruined by mistake' });
		wiki.addTiddler({ title: 'Later', text: 'added since' });
		wiki.deleteTiddler('Gone');
	};

	for (const backend of BACKENDS) describe('over ' + backend.name, () => {
		test('the plugin asks before the newer files change the wiki, and writes no tiddler file until then', async () => {
			const { world, url } = await putBack(backend, { change: later });
			const files = () => ['tiddlers', 'drafts'].flatMap(folder => world.filesUnder(`folder/${folder}/`)).map(path => [path, world.content(path)]);
			const before = files();
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				assert.equal(tab.wiki.getTiddlerText('Plan'), 'the good version', 'the wiki shows the backup');
				assert.equal(tab.wiki.getTiddlerText('Gone'), 'deleted later');
				assert.equal(tab.wiki.tiddlerExists('Later'), false);
				assert.deepEqual(asking(tab).map(message => ASKS.exec(message)[1]), ['3'], 'one alert: changed, added and deleted');
				assert.deepEqual(messages(tab).length, 1);
				const { count, backup: isBackup } = tab.wiki.getTiddler(LOAD_FILES_STATE).fields;
				assert.deepEqual([count, isBackup], ['3', 'yes']);
				assert.deepEqual(files(), before);
				assert.ok(wikiFile(world).includes(MARK));
			} finally {
				tab.close();
			}
		});

		test('"Keep the backup\'s tiddlers": the files become the backup\'s, and one file keeps what they had', async () => {
			const { world, url } = await putBack(backend, { change: later });
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				click(tab, 'nst-keep-wiki');
				await says(tab, 'yes');
				await tab.flushAndWait();
				assert.deepEqual(contentOf(tab, world), { Gone: 'deleted later', Other: 'as it was', Plan: 'the good version' });
				assert.deepEqual(tab.wiki.allTitles().filter(title => /conflict/.test(title)), [], 'no conflict copy');
				const kept = keptFiles(world);
				assert.equal(kept.length, 1);
				assert.deepEqual(JSON.parse(world.content(kept[0])).map(({ title, text }) => [title, text]).sort(),
					[['Later', 'added since'], ['Plan', 'ruined by mistake']]);
				assert.deepEqual(messages(tab), [`The wiki is back at the backup's version. The 2 tiddlers that this replaced are in "${kept[0].slice('folder/'.length)}". Import that file to get one back.`]);
				await until(() => !wikiFile(world).includes(MARK), 'the wiki file saved without the mark');
			} finally {
				tab.close();
			}
			// Opened again, the wiki is as any other.
			const again = reopen(world, url);
			try {
				await again.flushAndWait();
				await says(again, 'yes');
				assert.deepEqual(messages(again), []);
				assert.equal(again.wiki.getTiddlerText('Plan'), 'the good version');
				assert.equal(again.wiki.tiddlerExists('Later'), false);
				again.wiki.addTiddler({ title: 'Plan', text: 'edited after' });
				await again.flushAndWait();
				assert.equal(contentOf(again, world).Plan, 'edited after');
				assert.deepEqual(messages(again), []);
			} finally {
				again.close();
			}
		});

		test('"Load the newer tiddlers": the wiki takes the files in, as it does as any wiki opens', async () => {
			const { world, url } = await putBack(backend, { change: later });
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				click(tab, 'nst-load-files');
				await says(tab, 'yes');
				await tab.flushAndWait();
				assert.equal(tab.wiki.getTiddlerText('Plan'), 'ruined by mistake');
				assert.equal(tab.wiki.getTiddlerText('Later'), 'added since');
				assert.equal(tab.wiki.tiddlerExists('Gone'), false);
				assert.deepEqual(contentOf(tab, world), { Later: 'added since', Other: 'as it was', Plan: 'ruined by mistake' });
				assert.deepEqual(messages(tab), []);
				assert.deepEqual(keptFiles(world), []);
				await until(() => !wikiFile(world).includes(MARK), 'the wiki file saved without the mark');
			} finally {
				tab.close();
			}
		});

		test('a backup with the tiddlers of the files needs no question, and is saved as the wiki', async () => {
			const { world, url } = await putBack(backend, { change: () => {} });
			assert.ok(wikiFile(world).includes(MARK));
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'yes');
				assert.deepEqual(messages(tab), []);
				await until(() => !wikiFile(world).includes(MARK), 'the wiki file saved without the mark');
				assert.deepEqual(keptFiles(world), []);
			} finally {
				tab.close();
			}
		});

		test('without an answer, an edit goes to the wiki file, which asks again; the edit is then the wiki\'s', async () => {
			const { world, url } = await putBack(backend, { change: later });
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				tab.wiki.addTiddler({ title: 'Other', text: 'edited meanwhile' });
				await until(() => storeOf(wikiFile(world)).some(t => t.text === 'edited meanwhile'), 'the edit saved in the wiki file');
				assert.ok(wikiFile(world).includes(MARK), 'still a backup');
				assert.equal(contentOf(tab, world).Other, 'as it was');
			} finally {
				tab.close();
			}
			const again = reopen(world, url);
			try {
				await again.flushAndWait();
				await says(again, 'ask');
				assert.deepEqual(asking(again).map(message => ASKS.exec(message)[1]), ['4']);
				click(again, 'nst-keep-wiki');
				await says(again, 'yes');
				await again.flushAndWait();
				assert.deepEqual(contentOf(again, world), { Gone: 'deleted later', Other: 'edited meanwhile', Plan: 'the good version' });
			} finally {
				again.close();
			}
		});

		test('a tiddler edited before the newer ones are loaded is kept as a conflict copy, or written where its file did not change', async () => {
			const { world, url } = await putBack(backend, { change: later });
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				tab.wiki.addTiddler({ title: 'Other', text: 'edited meanwhile' });
				tab.wiki.addTiddler({ title: 'Plan', text: 'edited in the backup' });
				await tab.flushAndWait();
				click(tab, 'nst-load-files');
				await says(tab, 'yes');
				await tab.flushAndWait();
				const { Plan, Other, ...rest } = contentOf(tab, world);
				assert.deepEqual([Plan, Other], ['ruined by mistake', 'edited meanwhile']);
				assert.deepEqual(Object.entries(rest).map(([title, text]) => [title.replace(/ \(conflict .*/, ' (conflict'), text]).sort(),
					[['Later', 'added since'], ['Plan (conflict', 'edited in the backup']]);
			} finally {
				tab.close();
			}
		});

		test('drafts go back too, and the drafts since are in the file that keeps what was replaced', async () => {
			const { world, url } = await putBack(backend, {
				good: [{ title: 'Plan', text: 'the good version' }, draftOf('Plan', 'a first try')],
				change: wiki => {
					wiki.addTiddler(draftOf('Plan', 'a second try'));
					wiki.addTiddler(draftOf('New', 'only since'));
				}
			});
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				assert.deepEqual(asking(tab).map(message => ASKS.exec(message)[1]), ['2']);
				click(tab, 'nst-keep-wiki');
				await says(tab, 'yes');
				await tab.flushAndWait();
				assert.deepEqual(contentOf(tab, world, 'drafts'), { "Draft of 'Plan'": 'a first try' });
				assert.equal(tab.wiki.tiddlerExists("Draft of 'New'"), false);
				assert.deepEqual(JSON.parse(world.content(keptFiles(world)[0])).map(t => t.text).sort(), ['a second try', 'only since']);
			} finally {
				tab.close();
			}
		});

		test('when the file that keeps them cannot be written, no tiddler file changes', async () => {
			const { world, url } = await putBack(backend, { change: later });
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				const before = contentOf(tab, world);
				const storage = await tab.folderMod.wikiStorage();
				storage.write = () => Promise.reject(new Error('the disk is full'));
				click(tab, 'nst-keep-wiki');
				await says(tab, 'refused');
				await tab.flushAndWait();
				assert.deepEqual(contentOf(tab, world), before);
				assert.ok(wikiFile(world).includes(MARK), 'the next opening asks again');
				assert.equal(tab.wiki.getTiddlerText('Plan'), 'the good version');
			} finally {
				tab.close();
			}
		});

		test('a backup put back in a folder without the tiddler files keeps its tiddlers, and writes them there', async () => {
			const { world, url } = await putBack(backend, { change: later });
			for (const path of world.filesUnder('folder/tiddlers/')) {
				world.files.delete(path);
			}
			world.dirs.delete('folder/tiddlers');
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'yes');
				assert.deepEqual(contentOf(tab, world), { Gone: 'deleted later', Other: 'as it was', Plan: 'the good version' });
				assert.deepEqual(messages(tab), []);
				await until(() => !wikiFile(world).includes(MARK), 'the wiki file saved without the mark');
			} finally {
				tab.close();
			}
		});

		test('a tab that is still open on the newer version does not save over the backup', async () => {
			const { world, url } = backend.makeWorld();
			const tab = rigFor($tw)({ world, url, settings, autoPick: true, tiddlers: [{ title: 'Plan', text: 'the good version' }] });
			try {
				await saveAll(tab);
				await until(() => /"snapshot":/.test(wikiFile(world)), 'the wiki file saved with its files');
				const backup = world.content(world.filesUnder('folder/backups/wiki/').at(-1));
				tab.wiki.addTiddler({ title: 'Plan', text: 'ruined by mistake' });
				await saveAll(tab);
				await sleep(5);
				world.writeFile('folder/wiki.html', backup);
				tab.wiki.addTiddler({ title: 'Other', text: 'an edit' });
				await saveAll(tab);
				assert.ok(wikiFile(world) === backup, 'the backup stays');
				assert.equal(tab.wiki.getTiddler(STATUS).fields.state, 'conflict');
			} finally {
				tab.close();
			}
		});

		test('an older wiki file that is not a backup, e.g. from Git, takes the newer files in without a question', async () => {
			const { world, url, backup } = await putBack(backend, { change: later });
			world.writeFile('folder/wiki.html', backup.replace(MARK, ''));
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'yes');
				assert.equal(tab.wiki.getTiddlerText('Plan'), 'ruined by mistake');
				assert.deepEqual(messages(tab), []);
			} finally {
				tab.close();
			}
		});
	});
});
