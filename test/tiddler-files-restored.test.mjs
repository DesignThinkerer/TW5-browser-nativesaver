// A backup put back in place of the wiki file, with tiddler files: its tiddlers are older than
// their files. The plugin asks which ones to keep. On current TiddlyWiki and 5.2.2, over a folder
// handle and a PUT server.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { asBackup, STATUS } from './harness.mjs';
import { BACKENDS, bootCore, CORES, ENABLED_CONFIG, LOAD_FILES_STATE, reopenFor, rigFor, sleep, storeOf, until } from './tiddler-files-rig.mjs';

const STATE = '$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state';
const MARK = '<meta name="tw-nativesaver-backup" content="yes">';
const ASKS = /^The wiki file is a backup\. (\d+) tiddlers? (?:has|have) changed since\. See the settings of Native Saver Tiddlers\.$/;
const KEPT = /^folder\/backups\/replaced-tiddlers\.\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z(-\d)?\.json$/;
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
	// What one file in backups/ keeps, and the alert that names it.
	const editedHere = (tab, world) => {
		const [kept] = keptFiles(world).filter(path => messages(tab).join().includes(path.slice('folder/'.length)));
		const found = JSON.parse(world.content(kept));
		const tiddlers = found.length === 1 ? '1 tiddler edited here is' : `${found.length} tiddlers edited here are`;
		assert.deepEqual(messages(tab), [`The newer tiddlers are loaded. ${tiddlers} in "${kept.slice('folder/'.length)}". Import that file to get ${found.length === 1 ? 'it' : 'one'} back.`]);
		return Object.fromEntries(found.map(({ title, text }) => [title, text]));
	};
	const keptFiles = world => world.filesUnder('folder/backups/').filter(path => KEPT.test(path));
	const wikiFile = world => world.content('folder/wiki.html');
	const open = options => rigFor($tw)({ settings, autoPick: true, ownRevisions: true, ...options });
	const reopen = (world, url, options = {}) => reopenFor($tw)(world, url, { settings, ownRevisions: true, ...options });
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
		const tab = open({ world, url, tiddlers: good });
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
				assert.deepEqual(asking(again).map(message => ASKS.exec(message)[1]), ['3'], 'the edit is not a change of the files');
				click(again, 'nst-keep-wiki');
				await says(again, 'yes');
				await again.flushAndWait();
				assert.deepEqual(contentOf(again, world), { Gone: 'deleted later', Other: 'edited meanwhile', Plan: 'the good version' });
			} finally {
				again.close();
			}
		});

		test('a tiddler edited before the newer ones are loaded is kept in a file, or written where its file did not change', async () => {
			const { world, url } = await putBack(backend, { change: later });
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				tab.wiki.addTiddler({ title: 'Other', text: 'edited meanwhile' });
				tab.wiki.addTiddler({ title: 'Plan', text: 'edited in the backup' });
				tab.wiki.addTiddler({ title: 'Gone', text: 'edited too' });
				tab.wiki.addTiddler({ title: 'Mine', text: 'created in the backup' });
				await tab.flushAndWait();
				click(tab, 'nst-load-files');
				await says(tab, 'yes');
				await tab.flushAndWait();
				assert.deepEqual(contentOf(tab, world), { Later: 'added since', Mine: 'created in the backup', Other: 'edited meanwhile', Plan: 'ruined by mistake' });
				assert.deepEqual(editedHere(tab, world), { Gone: 'edited too', Plan: 'edited in the backup' });
				assert.equal(tab.wiki.getTiddlerText('Plan'), 'ruined by mistake');
				assert.equal(tab.wiki.tiddlerExists('Gone'), false);
				assert.equal(tab.wiki.getTiddlerText('Other'), 'edited meanwhile');
			} finally {
				tab.close();
			}
		});

		test('a tiddler deleted before the newer ones are loaded is deleted where its file did not change', async () => {
			const { world, url } = await putBack(backend, { change: later });
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				tab.wiki.deleteTiddler('Other');
				tab.wiki.deleteTiddler('Plan');
				await tab.flushAndWait();
				click(tab, 'nst-load-files');
				await says(tab, 'yes');
				await tab.flushAndWait();
				assert.deepEqual(contentOf(tab, world), { Later: 'added since', Plan: 'ruined by mistake' });
				assert.equal(tab.wiki.tiddlerExists('Other'), false);
				assert.equal(tab.wiki.getTiddlerText('Plan'), 'ruined by mistake');
				assert.deepEqual(messages(tab), []);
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
			const tab = open({ world, url, tiddlers: [{ title: 'Plan', text: 'the good version' }] });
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

		test('...nor a tab opened with the very version of the backup, which has not saved since', async () => {
			const { world, url } = await putBack(backend, { change: () => {} });
			// The wiki file as it was, then the backup of that same save.
			const backup = wikiFile(world);
			world.writeFile('folder/wiki.html', world.content('folder/wiki.html').replace(MARK, '').replace(' backup">', '">'));
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'yes');
				tab.wiki.addTiddler({ title: 'Plan', text: 'ruined by mistake' });
				await tab.flushAndWait();
				assert.equal(contentOf(tab, world).Plan, 'ruined by mistake');
				world.writeFile('folder/wiki.html', backup);
				await saveAll(tab);
				assert.ok(wikiFile(world) === backup, 'the backup stays');
				assert.equal(tab.wiki.getTiddler(STATUS).fields.state, 'conflict');
			} finally {
				tab.close();
			}
		});

		// The files as they are, and the wiki file once an edit is saved in it after a failure.
		const failThenSave = async (tab, world, type, fail, method = 'put', isStillBackup = true) => {
			const storage = await tab.folderMod.wikiStorage();
			const working = storage[method];
			storage[method] = fail(working.bind(storage));
			click(tab, type);
			await says(tab, 'refused');
			storage[method] = working;
			tab.wiki.addTiddler({ title: 'After', text: 'an edit after the failure' });
			await until(() => storeOf(wikiFile(world)).some(t => t.title === 'After'), 'the edit saved in the wiki file');
			assert.equal(wikiFile(world).includes(MARK), isStillBackup);
		};

		test('when the newer tiddlers cannot be loaded, the page stays the backup, and the next opening asks again', async () => {
			const { world, url } = await putBack(backend, { change: later });
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				tab.wiki.addTiddler({ title: 'Plan', text: 'edited in the backup' });
				await tab.flushAndWait();
				const before = contentOf(tab, world);
				await failThenSave(tab, world, 'nst-load-files', () => () => Promise.reject(new Error('the disk is full')), 'write');
				assert.deepEqual(contentOf(tab, world), before);
				assert.equal(tab.wiki.getTiddlerText('Plan'), 'edited in the backup');
				assert.equal(tab.wiki.getTiddlerText('Gone'), 'deleted later');
				assert.equal(tab.wiki.tiddlerExists('Later'), false);
				assert.deepEqual(messages(tab), ['The newer tiddlers were not loaded: the disk is full. Reload the wiki to choose again.']);
			} finally {
				tab.close();
			}
			const again = reopen(world, url);
			try {
				await again.flushAndWait();
				await says(again, 'ask');
				click(again, 'nst-keep-wiki');
				await says(again, 'yes');
				await again.flushAndWait();
				const { Plan, Later, Gone } = contentOf(again, world);
				assert.deepEqual([Plan, Later, Gone], ['edited in the backup', undefined, 'deleted later']);
			} finally {
				again.close();
			}
		});

		test('when an edit cannot be written after the newer tiddlers are loaded, the next opening writes it', async () => {
			const { world, url } = await putBack(backend, { change: later });
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				tab.wiki.addTiddler({ title: 'Other', text: 'edited meanwhile' });
				await tab.flushAndWait();
				await failThenSave(tab, world, 'nst-load-files', () => () => Promise.reject(new Error('the disk is full')), 'put', false);
				assert.equal(tab.wiki.getTiddlerText('Plan'), 'ruined by mistake');
			} finally {
				tab.close();
			}
			const again = reopen(world, url);
			try {
				await again.flushAndWait();
				await says(again, 'yes');
				await again.flushAndWait();
				assert.deepEqual(contentOf(again, world), { After: 'an edit after the failure', Later: 'added since', Other: 'edited meanwhile', Plan: 'ruined by mistake' });
				assert.deepEqual(messages(again), []);
			} finally {
				again.close();
			}
		});

		test('when going back stops halfway, an alert names the file that keeps what was replaced, and the rest can still be loaded', async () => {
			const { world, url } = await putBack(backend, {
				good: [{ title: 'Alpha', text: 'alpha' }, { title: 'Beta', text: 'beta' }],
				change: wiki => {
					wiki.addTiddler({ title: 'Alpha', text: 'alpha, newer' });
					wiki.addTiddler({ title: 'Beta', text: 'beta, newer' });
				}
			});
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				await failThenSave(tab, world, 'nst-keep-wiki', put => (path, ...rest) => /Beta/.test(path) ? Promise.reject(new Error('the disk is full')) : put(path, ...rest));
				const { Alpha, Beta } = contentOf(tab, world);
				assert.deepEqual([Alpha, Beta], ['alpha', 'beta, newer']);
				const [kept] = keptFiles(world);
				assert.deepEqual(messages(tab), [`Not every file went back to the backup: the disk is full. What they had is in "${kept.slice('folder/'.length)}". Reload the wiki to choose again.`]);
			} finally {
				tab.close();
			}
			const again = reopen(world, url);
			try {
				await again.flushAndWait();
				await says(again, 'ask');
				click(again, 'nst-load-files');
				await says(again, 'yes');
				await again.flushAndWait();
				assert.equal(contentOf(again, world).Beta, 'beta, newer');
				assert.equal(again.wiki.getTiddlerText('Beta'), 'beta, newer');
			} finally {
				again.close();
			}
		});

		test('a file changed elsewhere while the files go back is left as it is', async () => {
			const { world, url } = await putBack(backend, { change: wiki => wiki.addTiddler({ title: 'Plan', text: 'ruined by mistake' }) });
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				const storage = await tab.folderMod.wikiStorage();
				const { write } = storage;
				storage.write = async (path, ...rest) => {
					const written = await write.call(storage, path, ...rest);
					if (/replaced-tiddlers/.test(path)) {
						world.writeFile('folder/tiddlers/Plan.tid', 'title: Plan\n\nwritten just now on another device');
					}
					return written;
				};
				click(tab, 'nst-keep-wiki');
				await says(tab, 'refused');
				assert.equal(contentOf(tab, world).Plan, 'written just now on another device');
				assert.match(messages(tab).join(), /^Not every file went back to the backup: /);
			} finally {
				tab.close();
			}
		});

		const PLAN_DRAFT = "Draft of 'Plan'";
		for (const [when, wait] of [['before the click', true], ['up to the click', false]]) {
			test(`a draft typed in while the plugin asks, ${when}, is kept in a file when a newer one replaces it`, async () => {
				const { world, url } = await putBack(backend, {
					good: [{ title: 'Plan', text: 'the good version' }, draftOf('Plan', 'a first try')],
					change: wiki => wiki.addTiddler(draftOf('Plan', 'a second try'))
				});
				const tab = reopen(world, url);
				try {
					await tab.flushAndWait();
					await says(tab, 'ask');
					tab.wiki.addTiddler(draftOf('Plan', 'typed while it asked'));
					if (wait) {
						await tab.flushAndWait();
					}
					click(tab, 'nst-load-files');
					await says(tab, 'yes');
					await tab.flushAndWait();
					assert.deepEqual(contentOf(tab, world, 'drafts'), { [PLAN_DRAFT]: 'a second try' });
					assert.equal(tab.wiki.getTiddlerText(PLAN_DRAFT), 'a second try');
					assert.deepEqual(editedHere(tab, world), { [PLAN_DRAFT]: 'typed while it asked' });
				} finally {
					tab.close();
				}
			});
		}

		test('...or when it was saved since, so that the newer tiddler stays', async () => {
			const { world, url } = await putBack(backend, {
				good: [{ title: 'Plan', text: 'the good version' }, draftOf('Plan', 'a first try')],
				change: wiki => {
					wiki.deleteTiddler(PLAN_DRAFT);
					wiki.addTiddler({ title: 'Plan', text: 'newer' });
				}
			});
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				tab.wiki.addTiddler(draftOf('Plan', 'typed while it asked'));
				await tab.flushAndWait();
				click(tab, 'nst-load-files');
				await says(tab, 'yes');
				await tab.flushAndWait();
				assert.equal(tab.wiki.tiddlerExists(PLAN_DRAFT), false);
				assert.deepEqual(contentOf(tab, world, 'drafts'), {});
				assert.deepEqual(contentOf(tab, world), { Plan: 'newer' });
				assert.deepEqual(editedHere(tab, world), { [PLAN_DRAFT]: 'typed while it asked' });
			} finally {
				tab.close();
			}
		});

		test('typed while the file that keeps the edits is written, the last text is the one kept', async () => {
			const { world, url } = await putBack(backend, {
				good: [{ title: 'Plan', text: 'the good version' }, draftOf('Plan', 'a first try')],
				change: wiki => wiki.addTiddler(draftOf('Plan', 'a second try'))
			});
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				tab.wiki.addTiddler(draftOf('Plan', 'typed'));
				const storage = await tab.folderMod.wikiStorage();
				const { write } = storage;
				storage.write = async (path, ...rest) => {
					await write.call(storage, path, ...rest);
					if (/replaced-tiddlers/.test(path) && tab.wiki.getTiddlerText(PLAN_DRAFT) === 'typed') {
						tab.wiki.addTiddler(draftOf('Plan', 'typed to the end'));
					}
				};
				click(tab, 'nst-load-files');
				await says(tab, 'yes');
				await tab.flushAndWait();
				assert.equal(tab.wiki.getTiddlerText(PLAN_DRAFT), 'a second try');
				assert.deepEqual(editedHere(tab, world), { [PLAN_DRAFT]: 'typed to the end' });
			} finally {
				tab.close();
			}
		});

		test('a tiddler saved from its draft just before the newer ones are loaded is kept, and leaves no conflict behind', async () => {
			const { world, url } = await putBack(backend, { change: later });
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				tab.wiki.addTiddler(draftOf('Plan', 'edited here'));
				await tab.flushAndWait();
				tab.wiki.deleteTiddler(PLAN_DRAFT);
				tab.wiki.addTiddler({ title: 'Plan', text: 'edited here' });
				await sleep(0);
				click(tab, 'nst-load-files');
				await says(tab, 'yes');
				assert.deepEqual(editedHere(tab, world), { Plan: 'edited here' });
				tab.wiki.addTiddler({ title: 'Plan', text: 'newest' });
				await tab.flushAndWait();
				assert.deepEqual(contentOf(tab, world), { Later: 'added since', Other: 'as it was', Plan: 'newest' });
			} finally {
				tab.close();
			}
		});

		test('a draft of a tiddler that the backup does not have, and the newer files do, does not replace it', async () => {
			for (const target of ['Later', 'Another']) {
				const { world, url } = await putBack(backend, { change: later });
				const tab = reopen(world, url);
				try {
					await tab.flushAndWait();
					await says(tab, 'ask');
					tab.wiki.addTiddler({ ...draftOf('Later', 'typed while it asked'), 'draft.of': target });
					await tab.flushAndWait();
					click(tab, 'nst-load-files');
					await says(tab, 'yes');
					await tab.flushAndWait();
					assert.equal(tab.wiki.getTiddlerText('Later'), 'added since');
					assert.equal(contentOf(tab, world).Later, 'added since');
					assert.equal(tab.wiki.tiddlerExists("Draft of 'Later'"), false);
					assert.deepEqual(contentOf(tab, world, 'drafts'), {});
					assert.deepEqual(editedHere(tab, world), { "Draft of 'Later'": 'typed while it asked' });
				} finally {
					tab.close();
				}
			}
		});

		test('the newer tiddlers are loaded also where the backup has a draft of theirs, which then finds the change', async () => {
			for (const draftSince of [false, true]) {
				const { world, url } = await putBack(backend, {
					good: [{ title: 'Plan', text: 'the good version' }, draftOf('Plan', 'being edited')],
					change: wiki => {
						if (!draftSince) {
							wiki.deleteTiddler("Draft of 'Plan'");
						}
						wiki.addTiddler({ title: 'Plan', text: 'newer' });
					}
				});
				const tab = reopen(world, url);
				try {
					await tab.flushAndWait();
					await says(tab, 'ask');
					click(tab, 'nst-load-files');
					await says(tab, 'yes');
					await tab.flushAndWait();
					assert.equal(tab.wiki.getTiddlerText('Plan'), 'newer');
					assert.equal(tab.wiki.tiddlerExists("Draft of 'Plan'"), draftSince);
					assert.deepEqual(keptFiles(world), []);
					if (draftSince) {
						// Confirmed, the draft was made from the older version: neither is lost.
						tab.wiki.deleteTiddler("Draft of 'Plan'");
						tab.wiki.addTiddler({ title: 'Plan', text: 'being edited' });
						await tab.flushAndWait();
						const texts = Object.values(contentOf(tab, world)).sort();
						assert.deepEqual(texts, ['being edited', 'newer']);
					} else {
						// Edited again, from the newer version: there is no conflict.
						tab.wiki.addTiddler(draftOf('Plan', 'newest'));
						await tab.flushAndWait();
						tab.wiki.addTiddler({ title: 'Plan', text: 'newest' });
						tab.wiki.deleteTiddler(PLAN_DRAFT);
						await tab.flushAndWait();
						assert.deepEqual(contentOf(tab, world), { Plan: 'newest' });
						assert.deepEqual(messages(tab), []);
					}
				} finally {
					tab.close();
				}
			}
		});

		test('a backup made before the wiki had tiddler files is the wiki once its files are written', async () => {
			const { world, url } = await putBack(backend, { change: () => {} });
			// As the save makes it that follows selecting the setting: no manifest yet.
			world.writeFile('folder/wiki.html', wikiFile(world).replace(/<script id="nativesaver-tiddlers-[\s\S]*?<\/script>\n?/g, ''));
			assert.ok(wikiFile(world).includes(MARK) && !wikiFile(world).includes('nativesaver-tiddlers-manifest"'));
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'yes');
				await until(() => /"snapshot":/.test(wikiFile(world)), 'the wiki file saved with its files');
				assert.ok(!wikiFile(world).includes(MARK), 'saved without the mark');
			} finally {
				tab.close();
			}
		});

		// Saves edits in `tab` with the setting cleared, as one file, and closes it. Then selects the
		// setting in the wiki opened again, and saves.
		const saveCleared = async (tab, world, url, edits) => {
			tab.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'no' });
			edits.forEach(edit => tab.wiki.addTiddler(edit));
			await tab.flushAndWait();
			tab.tw.saverHandler.saveWiki();
			await until(() => edits.every(edit => storeOf(wikiFile(world)).some(t => t.text === edit.text)), 'the edits saved in the wiki file');
			assert.ok(!wikiFile(world).includes('nativesaver-tiddlers-open'), 'the setting is cleared');
			await tab.flushAndWait();
			tab.close();
			const next = reopen(world, url, { enabled: false });
			try {
				await next.flushAndWait();
				next.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'yes' });
				next.tw.saverHandler.saveWiki();
				await until(() => wikiFile(world).includes('nativesaver-tiddlers-open'), 'saved with the setting selected');
				await next.flushAndWait();
			} finally {
				next.close();
			}
		};

		test('with the setting cleared, the edits made in a backup go to their files once it is selected, without a question', async () => {
			const { world, url } = await putBack(backend, {
				good: [{ title: 'Plan', text: 'the good version' }, { title: 'Other', text: 'as it was' }, draftOf('Other', 'a first try')],
				change: () => {}
			});
			const cleared = reopen(world, url, { enabled: false });
			try {
				await cleared.flushAndWait();
				await saveCleared(cleared, world, url, [{ title: 'Plan', text: 'edited as one file' }, draftOf('Other', 'typed for an hour')]);
			} finally {
				cleared.close();
			}
			const again = reopen(world, url);
			try {
				await again.flushAndWait();
				await says(again, 'yes');
				await again.flushAndWait();
				assert.deepEqual(contentOf(again, world), { Other: 'as it was', Plan: 'edited as one file' });
				assert.deepEqual(contentOf(again, world, 'drafts'), { "Draft of 'Other'": 'typed for an hour' });
				assert.equal(again.wiki.getTiddlerText("Draft of 'Other'"), 'typed for an hour');
				assert.deepEqual(messages(again), []);
				await until(() => !wikiFile(world).includes(MARK), 'the wiki file saved without the mark');
			} finally {
				again.close();
			}
		});

		for (const what of ['from the start', 'while the plugin asks']) {
			test(`with the setting cleared ${what}, a backup older than the files asks once it is selected`, async () => {
				const { world, url } = await putBack(backend, {
					good: [{ title: 'Plan', text: 'the good version' }, { title: 'Other', text: 'as it was' }, draftOf('Other', 'a first try')],
					change: wiki => wiki.addTiddler({ title: 'Plan', text: 'newer' })
				});
				const files = () => ['tiddlers', 'drafts'].flatMap(folder => world.filesUnder(`folder/${folder}/`)).map(path => [path, world.content(path)]);
				const before = files();
				const tab = reopen(world, url, { enabled: what !== 'from the start' });
				try {
					await tab.flushAndWait();
					if (what !== 'from the start') {
						await says(tab, 'ask');
					}
					await saveCleared(tab, world, url, [{ title: 'Plan', text: 'edited as one file' }, draftOf('Other', 'typed for an hour')]);
				} finally {
					tab.close();
				}
				const again = reopen(world, url);
				try {
					await again.flushAndWait();
					await says(again, 'ask');
					assert.deepEqual(asking(again).map(message => ASKS.exec(message)[1]), ['1'], 'only Plan is newer in the files');
					assert.deepEqual(files(), before);
					click(again, 'nst-load-files');
					await says(again, 'yes');
					await again.flushAndWait();
					assert.deepEqual(contentOf(again, world), { Other: 'as it was', Plan: 'newer' });
					assert.deepEqual(contentOf(again, world, 'drafts'), { "Draft of 'Other'": 'typed for an hour' });
					assert.deepEqual(editedHere(again, world), { Plan: 'edited as one file' });
				} finally {
					again.close();
				}
			});
		}

		test('a backup made before the first files, once it has them, is as any wiki when the setting is cleared', async () => {
			const { world, url } = await putBack(backend, { good: [{ title: 'Plan', text: 'the good version' }, draftOf('Plan', 'a first try')], change: () => {} });
			world.writeFile('folder/wiki.html', wikiFile(world).replace(/<script id="nativesaver-tiddlers-[\s\S]*?<\/script>\n?/g, ''));
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'yes');
				await saveCleared(tab, world, url, [draftOf('Plan', 'typed for an hour')]);
			} finally {
				tab.close();
			}
			const again = reopen(world, url);
			try {
				await again.flushAndWait();
				await says(again, 'yes');
				await again.flushAndWait();
				assert.deepEqual(contentOf(again, world, 'drafts'), { [PLAN_DRAFT]: 'typed for an hour' });
				assert.deepEqual(messages(again), []);
			} finally {
				again.close();
			}
		});

		test('a tiddler goes back to the format it had, in one file', async () => {
			const { world, url } = await putBack(backend, {
				good: [{ title: 'Plan', text: 'the good version' }, { title: 'Other', text: 'as it was' }],
				// A field name that a .tid file cannot hold.
				change: wiki => wiki.addTiddler({ title: 'Plan', text: 'ruined', 'a:b': 'x' })
			});
			assert.deepEqual(world.filesUnder('folder/tiddlers/').sort(), ['folder/tiddlers/Other.tid', 'folder/tiddlers/Plan.json']);
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				click(tab, 'nst-keep-wiki');
				await says(tab, 'yes');
				await tab.flushAndWait();
				assert.deepEqual(world.filesUnder('folder/tiddlers/').sort(), ['folder/tiddlers/Other.tid', 'folder/tiddlers/Plan.tid']);
				const [kept] = keptFiles(world);
				assert.deepEqual(messages(tab), [`The wiki is back at the backup's version. The tiddler that this replaced is in "${kept.slice('folder/'.length)}". Import that file to get it back.`]);
			} finally {
				tab.close();
			}
		});

		for (const type of ['nst-keep-wiki', 'nst-load-files']) {
			const answer = type === 'nst-keep-wiki' ? 'the files go back' : 'the newer tiddlers are loaded';

			test(`an edit of a tiddler whose file cannot be read is in a file of its own once ${answer}`, async () => {
				const { world, url } = await putBack(backend, { change: later });
				world.writeFile('folder/tiddlers/Other.tid', '');
				const tab = reopen(world, url);
				try {
					await tab.flushAndWait();
					await says(tab, 'ask');
					tab.wiki.addTiddler({ title: 'Other', text: 'edited meanwhile' });
					await tab.flushAndWait();
					click(tab, type);
					await says(tab, 'yes');
					await saveAll(tab);
					assert.equal(world.content('folder/tiddlers/Other.tid'), '', 'the file is left as it is');
				} finally {
					tab.close();
				}
				await sleep(3);
				world.writeFile('folder/tiddlers/Other.tid', 'title: Other\n\nfrom another device');
				const again = reopen(world, url);
				try {
					await again.flushAndWait();
					await says(again, 'yes');
					await again.flushAndWait();
					assert.ok(Object.values(contentOf(again, world)).includes('edited meanwhile'));
				} finally {
					again.close();
				}
			});

			test(`a tiddler edited, then opened as a draft while the plugin asks, is saved without a conflict once ${answer}`, async () => {
				for (const how of ['edited', 'deleted']) {
					const { world, url } = await putBack(backend, { change: later });
					const tab = reopen(world, url);
					try {
						await tab.flushAndWait();
						await says(tab, 'ask');
						if (how === 'edited') {
							tab.wiki.addTiddler({ title: 'Other', text: 'edited meanwhile' });
						} else {
							tab.wiki.deleteTiddler('Other');
						}
						await tab.flushAndWait();
						tab.wiki.addTiddler(draftOf('Other', 'edited once more'));
						await tab.flushAndWait();
						click(tab, type);
						await says(tab, 'yes');
						await tab.flushAndWait();
						const before = messages(tab);
						tab.wiki.deleteTiddler("Draft of 'Other'");
						tab.wiki.addTiddler({ title: 'Other', text: 'edited once more' });
						await tab.flushAndWait();
						assert.equal(tab.wiki.getTiddlerText('Other'), 'edited once more', how);
						assert.equal(contentOf(tab, world).Other, 'edited once more', how);
						assert.deepEqual(messages(tab), before, how);
					} finally {
						tab.close();
					}
				}
			});
		}

		test('a tiddler saved from its draft while the newer files are read is kept, and leaves no conflict behind', async () => {
			const { world, url } = await putBack(backend, { change: later });
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				tab.wiki.addTiddler(draftOf('Plan', 'edited here'));
				await tab.flushAndWait();
				const storage = await tab.folderMod.wikiStorage();
				const { read } = storage;
				let reading;
				const started = new Promise(resolve => { reading = resolve; });
				storage.read = async (...args) => {
					reading();
					await sleep(40);
					return read.apply(storage, args);
				};
				click(tab, 'nst-load-files');
				await started;
				tab.wiki.deleteTiddler(PLAN_DRAFT);
				tab.wiki.addTiddler({ title: 'Plan', text: 'edited here' });
				await says(tab, 'yes');
				storage.read = read;
				await tab.flushAndWait();
				assert.deepEqual(editedHere(tab, world), { Plan: 'edited here' });
				tab.wiki.addTiddler({ title: 'Plan', text: 'newest' });
				await tab.flushAndWait();
				assert.deepEqual(contentOf(tab, world), { Later: 'added since', Other: 'as it was', Plan: 'newest' });
			} finally {
				tab.close();
			}
		});

		test('a file written by hand before the backup is no edit of the wiki', async () => {
			const { world, url } = backend.makeWorld();
			let tab = open({ world, url, tiddlers: [{ title: 'Plan', text: 'x' }, { title: 'Other', text: 'as it was' }] });
			await saveAll(tab);
			tab.close();
			world.writeFile('folder/tiddlers/Plan.tid', 'title: Plan\r\ntags: one\r\n\r\nby hand');
			tab = reopen(world, url);
			await saveAll(tab);
			assert.equal(tab.wiki.getTiddlerText('Plan'), 'by hand');
			await until(() => /"snapshot":/.test(wikiFile(world)), 'the wiki file saved with its files');
			const backup = asBackup(wikiFile(world));
			tab.wiki.addTiddler({ title: 'Plan', text: 'newer' });
			await saveAll(tab);
			tab.close();
			world.writeFile('folder/wiki.html', backup);
			tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				click(tab, 'nst-load-files');
				await says(tab, 'yes');
				await tab.flushAndWait();
				assert.equal(tab.wiki.getTiddlerText('Plan'), 'newer');
				assert.deepEqual(messages(tab), []);
				assert.deepEqual(keptFiles(world), []);
			} finally {
				tab.close();
			}
		});

		test('a backup whose tiddlers were all deleted since asks as a folder with other files, and a draft typed meanwhile is kept', async () => {
			const { world, url } = await putBack(backend, {
				good: [{ title: 'Plan', text: 'the good version' }, draftOf('Plan', 'a first try')],
				change: wiki => {
					wiki.deleteTiddler('Plan');
					wiki.addTiddler({ title: 'New', text: 'newer' });
				}
			});
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'ask');
				tab.wiki.addTiddler(draftOf('Plan', 'typed while it asked'));
				await tab.flushAndWait();
				click(tab, 'nst-load-files');
				await says(tab, 'yes');
				await tab.flushAndWait();
				const [kept] = keptFiles(world);
				assert.deepEqual(JSON.parse(world.content(kept)).map(t => t.text), ['typed while it asked']);
				assert.ok(messages(tab).some(message => message.includes(kept.slice('folder/'.length))));
			} finally {
				tab.close();
			}
		});

		test('a file that cannot be read is no change', async () => {
			const { world, url } = await putBack(backend, { change: () => {} });
			world.writeFile('folder/tiddlers/Other.tid', '');
			const tab = reopen(world, url);
			try {
				await tab.flushAndWait();
				await says(tab, 'yes');
				assert.equal(tab.wiki.getTiddlerText('Other'), 'as it was');
				assert.deepEqual(keptFiles(world), []);
			} finally {
				tab.close();
			}
		});

		if (!backend.makeWorld().onDisk) {
			test('a page that asks is not in sync with the other tabs, until its answer is saved', async () => {
				const { world, url } = await putBack(backend, { change: () => {} });
				const backup = wikiFile(world);
				world.writeFile('folder/wiki.html', backup.replace(MARK, '').replace(' backup">', '">'));
				const before = reopen(world, url);
				const tabs = [before];
				try {
					await before.flushAndWait();
					later(before.wiki);
					await before.flushAndWait();
					world.writeFile('folder/wiki.html', backup);
					const [first, second] = [reopen(world, url), reopen(world, url)];
					tabs.push(first, second);
					for (const tab of [first, second]) {
						await tab.flushAndWait();
						await says(tab, 'ask');
					}
					before.wiki.addTiddler({ title: 'Plan', text: 'ruined twice' });
					first.wiki.addTiddler({ title: 'Mine', text: 'edited while it asks' });
					await sleep(30);
					assert.equal(first.wiki.getTiddlerText('Plan'), 'the good version');
					assert.equal(before.wiki.getTiddlerText('Mine'), undefined);
					assert.equal(second.wiki.getTiddlerText('Mine'), undefined);
					await before.flushAndWait();
					click(first, 'nst-keep-wiki');
					await says(first, 'yes');
					await first.flushAndWait();
					assert.equal(contentOf(first, world).Plan, 'the good version');
					await until(() => !wikiFile(world).includes(MARK), 'the wiki file saved without the mark');
					const saved = wikiFile(world);
					// The other page that asked has an older version now.
					second.wiki.addTiddler({ title: 'Other', text: 'an edit in the other page' });
					await saveAll(second);
					assert.ok(wikiFile(world) === saved, 'it does not make it a backup again');
					assert.equal(second.wiki.getTiddler(STATUS).fields.state, 'conflict');
					// Answered, the page follows the tabs opened since.
					const third = reopen(world, url);
					tabs.push(third);
					await third.flushAndWait();
					third.wiki.addTiddler({ title: 'Other', text: 'from the tab opened since' });
					await until(() => first.wiki.getTiddlerText('Other') === 'from the tab opened since', 'the two tabs in sync');
				} finally {
					for (const tab of tabs) {
						tab.close();
					}
				}
			});

			test('a page that will not ask is in sync with the other tabs: on a WebDAV server, or with the setting cleared', async () => {
				for (const reason of ['WebDAV', 'cleared']) {
					const { world, url } = await putBack(backend, { change: later });
					if (reason === 'WebDAV') {
						world.putServer = { webDav: true, etags: true };
					}
					const options = reason === 'cleared' ? { enabled: false } : {};
					const tabs = [reopen(world, url, options), reopen(world, url, options)];
					try {
						for (const tab of tabs) {
							await tab.flushAndWait();
							if (reason === 'WebDAV') {
								await says(tab, 'refused');
							}
						}
						tabs[0].wiki.addTiddler({ title: 'Other', text: 'edited in the first' });
						await until(() => tabs[1].wiki.getTiddlerText('Other') === 'edited in the first', `the tabs in sync: ${reason}`);
						tabs[1].wiki.addTiddler({ title: 'Plan', text: 'edited in the second' });
						await until(() => tabs[0].wiki.getTiddlerText('Plan') === 'edited in the second', `both ways: ${reason}`);
					} finally {
						tabs.forEach(tab => tab.close());
					}
				}
			});
		} else {
			test('after going back, another folder with other tiddler files asks', async () => {
				const { world, url } = await putBack(backend, { change: later });
				const tab = reopen(world, url);
				try {
					await tab.flushAndWait();
					await says(tab, 'ask');
					click(tab, 'nst-keep-wiki');
					await says(tab, 'yes');
					await tab.flushAndWait();
					world.dirs.add('other').add('other/tiddlers');
					world.writeFile('other/tiddlers/Plan.tid', 'title: Plan\n\nof another wiki');
					world.nextPicks = ['other'];
					world.activation = true;
					await tab.saver.chooseFile();
					await tab.flushAndWait();
					await says(tab, 'ask');
					assert.equal(world.content('other/tiddlers/Plan.tid'), 'title: Plan\n\nof another wiki');
				} finally {
					tab.close();
				}
			});
		}

		test('an older wiki file that is not a backup, e.g. from Git, takes the newer files in without a question', async () => {
			const { world, url, backup } = await putBack(backend, { change: later });
			world.writeFile('folder/wiki.html', backup.replace(MARK, '').replace(' backup">', '">'));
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
