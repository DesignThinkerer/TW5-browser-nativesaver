// Saves a real single-file wiki in a real Chrome (via playwright-core).
//
// Chrome's file picker cannot be automated, so the page's showSaveFilePicker() is replaced
// with one that returns a file from the origin private file system. Everything else is
// real: the TiddlyWiki save flow, createWritable(), storing the handle in IndexedDB, and
// reusing it after a reload. Permission prompts are not covered (private files are always
// writable).
//
// Uses the Chrome found by test/chrome.mjs, and is skipped without one.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { buildDemo, pluginFileText } from '../scripts/plugin-files.mjs';
import { skipWithoutChrome, launchChrome, canRestoreHandles } from './chrome.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const P = '$:/plugins/slaymaker1907/browser-nativesaver';


// Render an empty single-file wiki with the plugin, from build/ as `npm test` compiled it.
function buildWiki() {
	const folder = mkdtempSync(join(tmpdir(), 'nativesaver-browser-'));
	mkdirSync(join(folder, 'tiddlers'));
	writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: ['tiddlywiki/vanilla'] }));
	writeFileSync(join(folder, 'tiddlers', 'plugin.json'), pluginFileText());
	execFileSync(process.execPath, [
		require.resolve('tiddlywiki/tiddlywiki.js'), folder,
		'--output', join(folder, 'output'),
		'--render', '$:/core/save/all', '[[wiki.html]]', 'text/plain'
	], { stdio: 'pipe' });
	return readFileSync(join(folder, 'output', 'wiki.html'), 'utf8');
}

// Replaces the file picker before the page's own scripts run. It picks wiki.html, or the
// name set in window.__nextPick for the next pick. With window.__strictPicker set, it refuses to
// open without a recent click, like the real one.
const PICKER_STUB = `
	window.showSaveFilePicker = async options => {
		// As in Chrome: the picker only opens within a few seconds of a click or a key press.
		if (window.__strictPicker && !navigator.userActivation.isActive) {
			throw new DOMException('Must be handling a user gesture to show a file picker.', 'SecurityError');
		}
		await window.__recordPick(options || {});
		const name = window.__nextPick || 'wiki.html';
		window.__nextPick = null;
		const root = await navigator.storage.getDirectory();
		return root.getFileHandle(name, { create: true });
	};
	// The folder picker gives a folder of the private file system, "notes". With
	// window.__cancelFolderPick set, the next one is cancelled.
	window.showDirectoryPicker = async () => {
		if (window.__cancelFolderPick) {
			window.__cancelFolderPick = false;
			throw new DOMException('The user aborted a request.', 'AbortError');
		}
		const root = await navigator.storage.getDirectory();
		return root.getDirectoryHandle('notes', { create: true });
	};
`;

describe('in Chrome', { skip: skipWithoutChrome }, () => {
	let server, url, browser, page, restoresHandles, wikiHtml;
	// Set by a test to make the server answer as one run in the wiki's folder: the wiki file's
	// size and time for the page (`path`, else /wiki.html), and the files under backups/.
	let servedFolder = null;
	const picks = [];
	const browserDialogs = []; // alert(), confirm() and prompt() boxes the page opened

	before(async () => {
		const html = wikiHtml = buildWiki();
		server = createServer(async (req, res) => {
			if (servedFolder && req.method === 'HEAD' && req.url === (servedFolder.path || '/wiki.html')) {
				if (servedFolder.live) {
					// The file in the folder as it is now, as a server run in the folder gives it.
					const stats = await page.evaluate(async name => {
						try {
							const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
							const file = await (await folder.getFileHandle(name)).getFile();
							return { size: file.size, modified: file.lastModified };
						} catch {
							return null;
						}
					}, (servedFolder.path || '/wiki.html').slice(1));
					if (!stats) {
						res.writeHead(404);
						res.end();
						return;
					}
					Object.assign(servedFolder, stats);
				}
				res.writeHead(200, {
					'content-type': 'text/html; charset=utf-8',
					'content-length': servedFolder.size,
					'last-modified': new Date(servedFolder.modified).toUTCString()
				});
				res.end();
				return;
			}
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
			if (servedFolder && req.url.startsWith('/backups/')) {
				res.end(await page.evaluate(async path => {
					const names = path.split('/').map(decodeURIComponent);
					let folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
					for (const name of names.slice(0, -1)) {
						folder = await folder.getDirectoryHandle(name);
					}
					return (await (await folder.getFileHandle(names.at(-1))).getFile()).text();
				}, req.url.slice(1)));
				return;
			}
			res.end(req.url === '/probe' ? '<!doctype html><title>probe</title>' : html);
		});
		await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
		url = `http://127.0.0.1:${server.address().port}/wiki.html`;
		restoresHandles = await canRestoreHandles(launchChrome, `http://127.0.0.1:${server.address().port}`);
		browser = await launchChrome();
		await newPage(browser);
	}, { timeout: 180000 });

	// A page with the picker stub, in a context of its own unless `context` is given.
	const newPage = async (from = null) => {
		page = await (from || await browser.newContext()).newPage();
		page.on('dialog', dialog => {
			browserDialogs.push(dialog.message());
			dialog.dismiss().catch(() => {});
		});
		await page.exposeFunction('__recordPick', options => { picks.push(options); });
		await page.addInitScript(PICKER_STUB);
	};

	after(async () => {
		await browser?.close();
		server?.close();
	});

	const openWiki = async () => {
		await page.goto(url);
		await page.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.saverHandler);
	};

	// Opens a tiddler in the story, at once: on a busy computer, TiddlyWiki's animation still scrolled
	// the page during a click, which then missed its button or link.
	const showTiddler = title => page.evaluate(title => {
		$tw.wiki.addTiddler({ title: '$:/config/AnimationDuration', text: '0' });
		new $tw.Story().navigateTiddler(title);
	}, title);

	// A saved file's text, or null while there is none.
	const readSavedFile = (name = 'wiki.html') => page.evaluate(async name => {
		try {
			const root = await navigator.storage.getDirectory();
			return await (await (await root.getFileHandle(name)).getFile()).text();
		} catch {
			return null;
		}
	}, name);

	// Polls until `check()` returns something truthy, and returns it.
	const waitFor = async (check, what, timeout = 15000) => {
		const deadline = Date.now() + timeout;
		for (;;) {
			const result = await check();
			if (result) {
				return result;
			}
			if (Date.now() > deadline) {
				throw new Error('Timed out waiting for ' + what);
			}
			await new Promise(resolve => setTimeout(resolve, 100));
		}
	};

	// Waits until the file on disk contains `text`.
	const fileContains = (text, name = 'wiki.html') => waitFor(async () => {
		const saved = await readSavedFile(name);
		return saved && saved.includes(text) ? saved : null;
	}, name + ' to contain: ' + text);

	// Adds a tiddler and asks TiddlyWiki to save.
	const startSave = text => page.evaluate(text => {
		$tw.wiki.addTiddler({ title: 'Browser test', text });
		$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
	}, text);

	// Adds a tiddler, asks TiddlyWiki to save, and waits until the file on disk has it.
	const saveWith = async text => {
		await startSave(text);
		return fileContains(text);
	};

	const saverState = () => page.evaluate(() => {
		const tiddler = $tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status');
		return tiddler ? tiddler.fields.state : '';
	});

	// Changes the wiki file as another tab would.
	const editFileElsewhere = text => page.evaluate(async text => {
		const root = await navigator.storage.getDirectory();
		const writable = await (await root.getFileHandle('wiki.html')).createWritable();
		await writable.write(text);
		await writable.close();
	}, text);

	// The plugin's dialog, once TiddlyWiki has shown it.
	const pluginDialog = () => page.waitForSelector('.tc-modal .tc-nativesaver-dialog', { state: 'visible' });

	// Clicks a button of the plugin's dialog (a real click, as Chrome needs for the pickers).
	const clickInDialog = label => page.click(`.tc-modal button:has-text("${label}")`);

	const dialogClosed = () => page.waitForSelector('.tc-modal-wrapper', { state: 'detached' });

	test('the first save asks for a file and writes the whole wiki to it', async () => {
		await openWiki();
		const saved = await saveWith('first save from Chrome');
		assert.equal(picks.length, 1);
		assert.ok(/^\s*<!doctype html>/i.test(saved), 'the saved file is an HTML page');
		assert.ok(saved.includes(P), 'the saved wiki contains the plugin');
		assert.ok(saved.length > 100000, 'the saved wiki looks complete');
		const status = await page.evaluate(() => {
			const tiddler = $tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status');
			return tiddler && tiddler.fields;
		});
		assert.equal(status.file, 'wiki.html');
		assert.equal(status.permission, 'granted');
		assert.equal(status.error, '');
	});

	// Over http(s), a reload gets whatever the server has: the saved file when the server serves
	// the wiki's folder, or the original page, like the demo on the project site.
	const NO_RESTORE = 'this Chrome closes the page when reading a private file handle from IndexedDB';

	test('after a reload from the saved file, the remembered file is reused without asking', async t => {
		if (!restoresHandles) {
			t.skip(NO_RESTORE);
			return;
		}
		const saved = await readSavedFile();
		await page.route(url, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: saved }));
		try {
			await openWiki();
			await saveWith('second save, after a reload');
			assert.equal(picks.length, 1, 'the picker should not open again');
		} finally {
			await page.unroute(url);
		}
	});

	test('after a reload of the original page, saving does not overwrite the file saved from it', async t => {
		if (!restoresHandles) {
			t.skip(NO_RESTORE);
			return;
		}
		const before = await readSavedFile();
		await openWiki(); // the page as the server first sent it
		browserDialogs.length = 0;
		await startSave('from the original page');
		await pluginDialog();
		assert.equal(await saverState(), 'conflict');
		assert.match(await page.textContent('.tc-modal-header'), /This page is the website's version/);
		assert.match(await page.textContent('.tc-modal-body'), /Your saved version is in wiki\.html\. To carry on from it/);
		assert.equal(await readSavedFile(), before, 'the saved file is untouched');
		assert.deepEqual(browserDialogs, []);
	});

	// The tests below start from a fresh browser profile: nothing remembered, no files.
	test('a file changed elsewhere opens the plugin dialog, not a browser alert, and "Replace" saves over it', async () => {
		await newPage();
		await openWiki();
		await pluginDialog(); // on opening: nothing chosen yet
		await clickInDialog('Not now');
		await dialogClosed();
		await saveWith('before the conflict');
		// Large enough that Chrome is still reading it for the download when the save replaces it.
		const changedStart = 'changed in another tab ';
		const changedSize = changedStart.length + 50e6;
		await page.evaluate(async start => {
			const writable = await (await (await navigator.storage.getDirectory()).getFileHandle('wiki.html')).createWritable();
			await writable.write(start + 'x'.repeat(50e6));
			await writable.close();
		}, changedStart);
		browserDialogs.length = 0;
		await startSave('after the conflict');
		await pluginDialog();
		assert.equal(await saverState(), 'conflict');
		assert.equal(await page.evaluate(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle('wiki.html')).getFile()).size), changedSize, 'not overwritten without asking');
		assert.match(await page.textContent('.tc-modal-header'), /changed elsewhere/);
		const downloading = page.waitForEvent('download');
		await clickInDialog('Replace wiki.html');
		const download = await downloading;
		assert.match(download.suggestedFilename(), /^wiki\.replaced-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.html$/);
		assert.equal(await download.failure(), null, 'the download is not cut off by the save');
		const downloaded = readFileSync(await download.path(), 'utf8');
		assert.ok(downloaded.length === changedSize && downloaded.startsWith(changedStart), "the file's version is downloaded first, whole");
		await fileContains('after the conflict');
		assert.equal(await saverState(), 'ready');
		assert.deepEqual(browserDialogs, []);
	});

	test('a conflict lists what the file and this page changed, and exports this page\'s changes', async () => {
		await newPage();
		await openWiki();
		await pluginDialog();
		await clickInDialog('Not now');
		await dialogClosed();
		const saved = await saveWith('before the conflict');
		// Another tab added a tiddler: here in a store of its own, which TiddlyWiki reads after the others.
		await editFileElsewhere(saved.replace('</body>', '<script class="tiddlywiki-tiddler-store" type="application/json">[{"title":"Added elsewhere","text":"x"}]</script></body>'));
		await page.evaluate(() => $tw.wiki.addTiddler({ title: 'Edited here', text: 'y' }));
		browserDialogs.length = 0;
		await startSave('after the conflict');
		await pluginDialog();
		await page.waitForSelector('.tc-modal :text("Changed in the file:")');
		const dialog = (await page.textContent('.tc-modal .tc-nativesaver-dialog')).replace(/\s+/g, ' ');
		assert.match(dialog, /Changed in the file: Added elsewhere/);
		assert.match(dialog, /Changed on this page: Browser test, Edited here/);
		assert.doesNotMatch(dialog, /Changed on both sides/);
		const downloading = page.waitForEvent('download');
		await clickInDialog("Export this page's changes");
		const download = await downloading;
		assert.equal(download.suggestedFilename(), 'wiki.changes.json');
		const exported = JSON.parse(readFileSync(await download.path(), 'utf8'));
		assert.deepEqual(exported.map(tiddler => [tiddler.title, tiddler.text]), [['Browser test', 'after the conflict'], ['Edited here', 'y']]);
		assert.equal(await saverState(), 'conflict');
		assert.ok((await readSavedFile('wiki.html')).includes('Added elsewhere'), 'nothing replaced');
		// A title opens its tiddler, in front: the dialog closes, and the conflict stays in the status.
		await page.click('.tc-modal .tc-nativesaver-dialog button:text-is("Edited here")');
		await dialogClosed();
		await page.waitForSelector('.tc-story-river [data-tiddler-title="Edited here"]', { state: 'visible' });
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddlerList('$:/StoryList')[0]), 'Edited here');
		assert.equal(await saverState(), 'conflict');
		assert.deepEqual(browserDialogs, []);
	});

	test('"Combine and save" takes the file\'s changes into this page, downloads the file\'s version, then saves both', async () => {
		await newPage();
		await openWiki();
		await pluginDialog();
		await clickInDialog('Not now');
		await dialogClosed();
		const saved = await saveWith('before the conflict');
		await editFileElsewhere(saved.replace('</body>', '<script class="tiddlywiki-tiddler-store" type="application/json">[{"title":"Added elsewhere","text":"x"}]</script></body>'));
		await page.evaluate(() => $tw.wiki.addTiddler({ title: 'Edited here', text: 'y' }));
		await startSave('after the conflict');
		await pluginDialog();
		await page.waitForSelector('.tc-modal button:has-text("Combine and save")');
		const downloading = page.waitForEvent('download');
		await clickInDialog('Combine and save');
		const download = await downloading;
		assert.match(download.suggestedFilename(), /^wiki\.replaced-.*\.html$/, 'the file\'s version, kept first');
		assert.match(readFileSync(await download.path(), 'utf8'), /Added elsewhere/);
		const combined = await fileContains('Edited here');
		assert.ok(combined.includes('Added elsewhere') && combined.includes('after the conflict'), 'both sides');
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddlerText('Added elsewhere')), 'x');
		await waitFor(async () => (await saverState()) === 'ready', 'the save');
		assert.deepEqual(browserDialogs, []);
	});

	test('selecting the folder in the dialog changes what it asks for, at once, and offers backups', async () => {
		await newPage();
		await openWiki();
		await pluginDialog();
		const mainButton = () => page.textContent('.tc-modal .tc-nativesaver-actions button');
		assert.equal((await mainButton()).trim(), 'Choose the wiki file');
		assert.equal(await page.getByLabel('Keep backups').count(), 0);
		await page.getByLabel('The folder that holds it').check();
		await waitFor(async () => (await mainButton()).trim() === 'Choose the wiki folder', 'the button to ask for the folder');
		assert.doesNotMatch(await page.textContent('.tc-modal-body'), /Backups go in/);
		await page.getByLabel('Keep backups').check();
		await waitFor(async () => /Backups go in its backups folder/.test(await page.textContent('.tc-modal-body')), 'the backups folder');
		assert.equal(await page.getByLabel('The folder that holds it').isChecked(), true);
		await page.getByLabel('The wiki file').check();
		await waitFor(async () => (await mainButton()).trim() === 'Choose the wiki file', 'the button to ask for the file again');
	});

	test('a save waits while another tab holds the lock shared by the tabs, then goes through', async () => {
		await newPage();
		await openWiki();
		await pluginDialog();
		await clickInDialog('Not now');
		await dialogClosed();
		// The name of the lock, from a first save.
		await page.evaluate(() => {
			const request = navigator.locks.request.bind(navigator.locks);
			window.__lockNames = [];
			navigator.locks.request = (name, ...rest) => {
				window.__lockNames.push(name);
				return request(name, ...rest);
			};
		});
		await saveWith('before the other tab');
		const names = await page.evaluate(() => window.__lockNames);
		assert.equal(names.length, 1, 'one lock for the save');
		const other = await page.context().newPage();
		try {
			await other.goto(new URL('/probe', url).href);
			await other.evaluate(name => {
				navigator.locks.request(name, () => new Promise(release => { window.__release = release; }));
			}, names[0]);
			await other.waitForFunction(() => window.__release);
			await startSave('while the other tab holds the lock');
			await new Promise(resolve => setTimeout(resolve, 1500));
			assert.ok(!(await readSavedFile()).includes('while the other tab holds the lock'), 'the save waits');
			await other.evaluate(() => window.__release());
			await fileContains('while the other tab holds the lock');
			assert.equal(await saverState(), 'ready');
		} finally {
			await other.close();
		}
	});

	test('on opening, the dialog chooses the file; later, "Choose a different file" in the settings saves to another one', async () => {
		await newPage();
		await openWiki();
		await pluginDialog();
		assert.equal((await page.textContent('.tc-modal-header')).trim(), 'Choose where to save this wiki');
		await clickInDialog('Choose the wiki file');
		await dialogClosed();
		await waitFor(async () => (await saverState()) === 'ready', 'the first save');
		assert.ok((await readSavedFile()).length > 100000, 'the whole wiki was saved');
		await saveWith('in wiki.html');
		await page.evaluate(() => $tw.wiki.addTiddler({
			title: 'Saver settings test', text: '{{$:/plugins/slaymaker1907/browser-nativesaver/settings}}'
		}));
		await showTiddler('Saver settings test');
		const settings = await page.waitForSelector('.tc-nativesaver-status-ready', { state: 'visible' });
		browserDialogs.length = 0;
		const before = picks.length;
		await page.evaluate(() => { window.__nextPick = 'notes.html'; });
		await page.evaluate(() => $tw.wiki.addTiddler({ title: 'Browser test', text: 'in notes.html' }));
		await (await settings.$('button:has-text("Choose a different file")')).click();
		await fileContains('in notes.html', 'notes.html');
		assert.equal(picks.length, before + 1);
		assert.ok(!(await readSavedFile()).includes('in notes.html'), 'wiki.html is left as it was');
		assert.match(await page.textContent('.tc-nativesaver-status .tc-nativesaver-headline'), /Saving to notes\.html/);
		assert.deepEqual(browserDialogs, []);
	});

	test('the saved file carries a revision mark in its <head>, and a wiki opened from it has the same', async () => {
		await newPage();
		await openWiki();
		await pluginDialog();
		await clickInDialog('Not now');
		await dialogClosed();
		const saved = await saveWith('marked by the saver');
		const revision = /<meta name="tw-nativesaver-revision" content="(\d{17})">/.exec(saved);
		assert.ok(revision, 'no revision mark');
		assert.ok(revision.index < 1024 && saved.search(/charset=/i) < revision.index, 'after the charset, in the first 1024 bytes');
		assert.ok(revision.index < saved.indexOf('</head>'));
		// Open the saved file as a page, the way a reload from that file would.
		await page.route('**/saved.html', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: saved }));
		await page.goto(url.replace('wiki.html', 'saved.html'));
		await page.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.saverHandler);
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddlerText('Browser test')), 'marked by the saver');
		assert.equal(await page.evaluate(() => document.querySelector('meta[name="tw-nativesaver-revision"]').content), revision[1]);
		assert.equal(await page.evaluate(() => document.characterSet), 'UTF-8');
	});

	// The demo on the project site runs the oldest TiddlyWiki the plugin supports. It is built
	// once, as the site is.
	let demo;
	const demoHtml = () => {
		if (!demo) {
			const file = join(mkdtempSync(join(tmpdir(), 'nativesaver-demo-')), 'demo.html');
			buildDemo(file);
			demo = readFileSync(file, 'utf8');
		}
		return demo;
	};
	const demoUrl = () => url.replace('wiki.html', 'demo.html');

	test('the demo (TiddlyWiki 5.2.2, the oldest supported) saves with a revision mark of its own', async () => {
		await newPage();
		const html = demoHtml();
		await page.route(demoUrl(), route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
		await page.goto(demoUrl());
		await page.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.saverHandler);
		assert.equal(await page.evaluate(() => $tw.version), '5.2.2');
		// The demo opens without the dialog: the file is chosen in the settings its first note shows.
		const choose = await page.waitForSelector('.tc-tiddler-frame .tc-nativesaver-status button:has-text("Choose the wiki file")');
		assert.equal(await page.locator('.tc-modal-wrapper').count(), 0, 'no dialog on opening');
		await page.evaluate(() => { window.__nextPick = 'demo.html'; });
		await choose.click();
		const saved = await waitFor(async () => {
			const text = await readSavedFile('demo.html');
			return text && text.length > 100000 ? text : null;
		}, 'the demo to be saved');
		const MARK = /<meta name="tw-nativesaver-revision" content="(\d{17})">/;
		const mark = MARK.exec(saved);
		assert.ok(mark, 'no revision mark in the saved demo');
		assert.notEqual(mark[1], MARK.exec(html)[1], 'TiddlyWiki writes a new mark at each save');
		assert.ok(saved.search(/charset=/i) < mark.index && mark.index < 1024, 'after the charset, in the first 1024 bytes');
		// The demo is also the plugin library; the copy saved from it is not.
		assert.ok(html.includes('id="twplib-index"'), 'the demo has the library index');
		assert.ok(!saved.includes('id="twplib-index"') && !saved.includes('single-file-library'), 'the saved copy is a library too');
	});

	// Continues on the page of the test before it, which saved the demo: no test goes between.
	test('the demo opened again from the website says so in its settings, a save warns, and the copy is untouched', async t => {
		if (!restoresHandles) {
			t.skip(NO_RESTORE);
			return;
		}
		const before = await readSavedFile('demo.html');
		browserDialogs.length = 0;
		await page.goto(demoUrl()); // the original demo, as the website serves it
		await page.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.saverHandler);
		// No dialog opens with the demo: the settings in its first note say what the page is.
		const status = '.tc-tiddler-frame .tc-nativesaver-status-conflict';
		await page.waitForSelector(status);
		assert.equal(await saverState(), 'conflict');
		assert.equal(await page.locator('.tc-modal-wrapper').count(), 0, 'no dialog on opening');
		assert.match(await page.textContent(status + ' .tc-nativesaver-headline'), /This page is the website's version/);
		assert.match(await page.textContent(status), /Your saved version is in demo\.html\. To carry on from it, open that file/);
		// A save stops, and then the dialog says it.
		await startSave('from the website');
		await pluginDialog();
		assert.equal(await saverState(), 'conflict');
		assert.match(await page.textContent('.tc-modal-header'), /This page is the website's version/);
		assert.match(await page.textContent('.tc-modal-body'), /Your saved version is in demo\.html\. To carry on from it, open that file/);
		assert.equal(await readSavedFile('demo.html'), before);
		assert.deepEqual(browserDialogs, []);
	});

	test('the demo, saved to its folder and then served from it, moves a large image beside the wiki', async () => {
		await newPage();
		const html = demoHtml();
		// The page is the demo; what the server says of the file is left to the server.
		await page.route(demoUrl(), route => route.request().method() === 'HEAD'
			? route.continue()
			: route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
		await page.goto(demoUrl());
		// The demo has File Uploads, with the companion's uploader selected.
		await page.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.saverHandler && $tw.uploadHandler);
		// What is in the chosen folder, and the wiki as saved there.
		const folder = () => page.evaluate(async () => {
			const list = async dir => {
				const names = [];
				for await (const [name, handle] of dir.entries()) {
					names.push(handle.kind === 'file' ? name + ' ' + (await handle.getFile()).size : name + '/');
				}
				return names.sort();
			};
			try {
				const notes = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
				const wiki = await (await notes.getFileHandle('demo.html')).getFile();
				let files = [];
				try {
					files = await list(await notes.getDirectoryHandle('files'));
				} catch {}
				const store = JSON.parse(/<script class="tiddlywiki-tiddler-store" type="application\/json">([\s\S]*?)<\/script>/.exec(await wiki.text())[1]);
				const photo = store.find(tiddler => tiddler.title === 'my photo.png');
				return { files, size: wiki.size, modified: wiki.lastModified, photo: photo ? { text: (photo.text || '').length, uri: photo._canonical_uri || null } : null };
			} catch {
				return null;
			}
		});
		const inWiki = () => page.evaluate(() => ({
			text: $tw.wiki.getTiddlerText('my photo.png').length,
			uri: $tw.wiki.getTiddler('my photo.png').fields._canonical_uri || null,
			alerts: $tw.wiki.filterTiddlers('[prefix[$:/temp/alerts/]get[text]]')
		}));
		// File Uploads is set up by the companion's shadows, with no setting changed by hand.
		assert.deepEqual(await page.evaluate(() => ['$:/config/fileUploader', '$:/config/fileUploads/uploadsEnabled'].map(title =>
			[$tw.wiki.tiddlerExists(title), $tw.wiki.getShadowSource(title), $tw.wiki.getTiddlerText(title)])),
		[[false, '$:/plugins/theophile.dev/nativesaver-files', 'nativesaver'], [false, '$:/plugins/theophile.dev/nativesaver-files', 'no']]);
		// As the demo's note says: "The folder that holds it" in the settings its first note shows,
		// then a folder.
		await page.getByLabel('The folder that holds it').first().check();
		// From the save on, the page is the copy in the folder, served from it as a server run in
		// the folder would: the saver's first question about the file gets that answer.
		servedFolder = { path: '/demo.html', live: true };
		try {
			await page.click('.tc-tiddler-frame .tc-nativesaver-status button:has-text("Choose the wiki folder")');
			await waitFor(async () => await saverState() === 'ready' && await folder(), 'the demo to be saved in the folder');
			// As an imported image: File Uploads' filter takes binary tiddlers of 100 kB and more.
			await page.evaluate(() => $tw.wiki.addTiddler({ title: 'my photo.png', type: 'image/png', text: 'iVBORw0KGgo' + 'A'.repeat(120000) }));
			await waitFor(async () => (await inWiki()).uri, 'the image to be moved out of the wiki');
			assert.deepEqual(await inWiki(), { text: 0, uri: 'files/my%20photo.png', alerts: [] });
			assert.deepEqual((await folder()).files, ['my photo.png 90008'], 'the whole image, beside the wiki');
			assert.equal(await page.evaluate(() => $tw.wiki.renderText('text/html', 'text/vnd.tiddlywiki', '{{my photo.png}}')), '<img src="files/my%20photo.png">');
			// The next save writes the wiki without the image.
			await startSave('after the image was moved');
			const smaller = await waitFor(async () => {
				const now = await folder();
				return now.photo && now.photo.uri ? now : null;
			}, 'the wiki to be saved without the image');
			assert.deepEqual(smaller.photo, { text: 0, uri: 'files/my%20photo.png' });
			assert.deepEqual(browserDialogs, []);

			// A file that cannot be written, here because a folder has its name, does not hold back the one after it.
			await page.evaluate(async () => {
				const notes = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
				await (await notes.getDirectoryHandle('files')).getDirectoryHandle('blocked.png', { create: true });
				$tw.wiki.addTiddler({ title: 'blocked.png', type: 'image/png', text: 'iVBORw0KGgo' + 'B'.repeat(120000) });
				$tw.wiki.addTiddler({ title: 'second.png', type: 'image/png', text: 'iVBORw0KGgo' + 'C'.repeat(120000) });
			});
			await page.waitForFunction(() => $tw.wiki.getTiddler('second.png').fields._canonical_uri === 'files/second.png');
			const NOT_MOVED = '$:/temp/plugins/theophile.dev/nativesaver-files/not-moved';
			await page.waitForFunction(title => $tw.wiki.getTiddler(title) && $tw.wiki.filterTiddlers('[prefix[$:/temp/alerts/]]').length === 1, NOT_MOVED);
			assert.ok(await page.evaluate(() => $tw.wiki.getTiddlerText('blocked.png').length > 100000), 'the tiddler keeps its content');
			assert.deepEqual(Object.keys(await page.evaluate(title => $tw.wiki.getTiddlerData(title), NOT_MOVED)), ['blocked.png']);
			// The alert links to the companion, and its settings say which file, and why.
			const alert = page.locator('.tc-alert').first();
			assert.match(await alert.textContent(), /A file could not be moved out of the wiki: the settings of Native Saver Companion say why/);
			assert.equal(await alert.locator('a.tc-tiddlylink').getAttribute('href'), '#' + encodeURIComponent('$:/plugins/theophile.dev/nativesaver-files'));
			const settings = await page.evaluate(() => $tw.wiki.renderTiddler('text/plain', '$:/plugins/theophile.dev/nativesaver-files/settings'));
			assert.match(settings, /These files could not be moved out of the wiki:\s*blocked\.png: \S[^\n]*\s*Try again/);
			// Two saves later it was not tried again: still one alert, shown once.
			await startSave('with a file that was not moved');
			await waitFor(async () => await saverState() === 'ready', 'the save');
			await page.waitForTimeout(600);
			// TiddlyWiki counts an alert that is shown again.
			assert.deepEqual(await page.evaluate(() => [$tw.wiki.filterTiddlers('[prefix[$:/temp/alerts/]]').length, $tw.wiki.filterTiddlers('[prefix[$:/temp/alerts/]has[count]]').length]), [1, 0]);
		} finally {
			servedFolder = null;
		}
	});

	test('the demo, with "Save each tiddler to a file of its own" selected, saved to its folder and then opened from it, writes each tiddler to its file', async () => {
		await newPage();
		let html = demoHtml();
		const serveDemo = () => page.route(demoUrl(), route => route.request().method() === 'HEAD'
			? route.continue()
			: route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
		await serveDemo();
		await page.goto(demoUrl());
		await page.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.saverHandler);
		assert.equal(await page.evaluate(() => Boolean($tw.syncadaptor)), false, 'not selected in the demo');
		// A file of the chosen folder, or null while there is none.
		const inFolder = path => page.evaluate(async path => {
			try {
				let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
				const parts = path.split('/');
				for (const part of parts.slice(0, -1)) {
					dir = await dir.getDirectoryHandle(part);
				}
				return await (await (await dir.getFileHandle(parts.at(-1))).getFile()).text();
			} catch {
				return null;
			}
		}, path);
		const chooseFolder = '.tc-tiddler-frame .tc-nativesaver-status button:has-text("Choose the wiki folder")';
		// As the demo's last note says: the setting, in the plugin's settings...
		const note = page.locator('.tc-tiddler-frame').nth(2);
		await note.locator('.tc-plugin-info .tc-btn-dropdown').click();
		await note.locator('.tc-plugin-info-dropdown .tc-tab-buttons button:has-text("settings")').click();
		await note.getByLabel('Save each tiddler to a file of its own').check();
		// ...then "The folder that holds it" in the settings the first note shows, and a folder.
		await page.getByLabel('The folder that holds it').first().check();
		servedFolder = { path: '/demo.html', live: true };
		try {
			await page.click(chooseFolder);
			const saved = await waitFor(async () => await saverState() === 'ready' && await inFolder('demo.html'), 'the demo to be saved in the folder');
			assert.doesNotMatch(saved, /id="nativesaver-tiddlers-(manifest|open)"/);
			assert.equal(await inFolder('tiddlers/Native Saver.tid'), null, 'one file, until the copy is opened');
			// The copy, opened from its folder where Chrome kept no access, as for a wiki opened from
			// disk: another browser, with the same file in the folder.
			await page.context().close();
			await newPage();
			html = saved;
			await serveDemo();
			await page.goto(url.replace('wiki.html', 'probe'));
			await page.evaluate(async saved => {
				const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes', { create: true });
				const writable = await (await folder.getFileHandle('demo.html', { create: true })).createWritable();
				await writable.write(saved);
				await writable.close();
			}, saved);
			await page.goto(demoUrl());
			await page.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.saverHandler && $tw.syncadaptor);
			const filesState = () => page.evaluate(() => $tw.wiki.getTiddlerText('$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state'));
			await waitFor(async () => await filesState() === 'wait', 'tiddler files to wait for the folder');
			assert.equal(await page.locator('.tc-modal-wrapper').count(), 0, 'no dialog on opening');
			// The note's last step.
			await page.click(chooseFolder);
			await waitFor(async () => await filesState() === 'yes', 'tiddler files to start');
			const titles = await page.evaluate(() => $tw.wiki.filterTiddlers('[[$:/DefaultTiddlers]get[text]enlist-input[]]'));
			assert.equal(titles.length, 3);
			for (const title of titles) {
				assert.match(await waitFor(() => inFolder('tiddlers/' + title + '.tid'), 'the file of ' + title), new RegExp('^title: ' + title + '$', 'm'));
			}
			const wiki = await waitFor(async () => {
				const text = await inFolder('demo.html');
				return text && /"snapshot":"[0-9a-f]{16}"/.test(text) ? text : null;
			}, 'the wiki file with its manifest');
			assert.match(wiki, /id="nativesaver-tiddlers-open"/);
			assert.deepEqual(browserDialogs, []);
		} finally {
			servedFolder = null;
		}
	});

	test('the saver\'s "Choose the wiki folder", shown by another plugin, turns to the folder and asks for it in the same click', async () => {
		await newPage();
		await openWiki();
		await pluginDialog();
		await clickInDialog('Not now');
		await dialogClosed();
		// As the settings of Native Saver Companion show it. Not a system tiddler: those show as code.
		const SHOWN = 'Browser test folder';
		await page.evaluate(title => $tw.wiki.addTiddler({ title, text: '{{$:/plugins/slaymaker1907/browser-nativesaver/ui/folder}}' }), SHOWN);
		await showTiddler(SHOWN);
		await page.click(`[data-tiddler-title="${SHOWN}"] button:has-text("Choose the wiki folder")`);
		await waitFor(async () => await saverState() === 'ready', 'the save in the folder');
		const after = await page.evaluate(title => ({
			style: $tw.wiki.getTiddler('$:/plugins/slaymaker1907/browser-nativesaver/settings-data').fields['save-style'],
			file: $tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields.file,
			shown: document.querySelector(`[data-tiddler-title="${title}"] .tc-nativesaver-headline`).textContent.trim()
		}), SHOWN);
		assert.deepEqual(after, { style: 'single-file-folder', file: 'notes/wiki.html', shown: 'Saving to notes/wiki.html' });
		assert.deepEqual(browserDialogs, []);
	});

	test('the saver\'s "Choose the wiki folder", cancelled, leaves the wiki saving to its file', async () => {
		await newPage();
		await openWiki();
		await pluginDialog();
		await clickInDialog('Not now');
		await dialogClosed();
		await saveWith('saved to the file first');
		const SHOWN = 'Browser test folder';
		await page.evaluate(title => {
			$tw.wiki.addTiddler({ title, text: '{{$:/plugins/slaymaker1907/browser-nativesaver/ui/folder}}' });
			window.__cancelFolderPick = true;
		}, SHOWN);
		await showTiddler(SHOWN);
		const button = `[data-tiddler-title="${SHOWN}"] button:has-text("Choose the wiki folder")`;
		await page.click(button);
		await waitFor(() => page.evaluate(() => window.__cancelFolderPick === false), 'the folder picker to open');
		await new Promise(resolve => setTimeout(resolve, 500));
		const after = await page.evaluate(() => {
			const settings = $tw.wiki.getTiddler('$:/plugins/slaymaker1907/browser-nativesaver/settings-data');
			const status = $tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields;
			return { style: (settings && settings.fields['save-style']) || 'single-file', state: status.state, file: status.file, error: status.error };
		});
		assert.deepEqual(after, { style: 'single-file', state: 'ready', file: 'wiki.html', error: '' });
		assert.equal(await page.locator(button).count(), 1, 'the button is still offered');
		await saveWith('saved to the file after the cancelled picker');
		assert.deepEqual(browserDialogs, []);
	});

	test('a wiki that takes longer to render than Chrome counts a click can still choose its file', async () => {
		await newPage();
		await openWiki();
		await pluginDialog();
		// Rendering the wiki for a save takes 5.5 s, as a big password-protected wiki does; Chrome
		// counts a click for about 5 s.
		await page.evaluate(() => {
			window.__strictPicker = true;
			const render = $tw.wiki.renderTiddler;
			$tw.wiki.renderTiddler = function(type, title) {
				if (title === '$:/core/save/all') {
					for (const end = Date.now() + 5500; Date.now() < end;) {}
				}
				return render.apply(this, arguments);
			};
		});
		const before = picks.length;
		await clickInDialog('Choose the wiki file');
		await waitFor(async () => (await saverState()) === 'ready', 'the save after the slow render', 30000);
		assert.equal(picks.length, before + 1);
		assert.ok((await readSavedFile()).length > 100000, 'the whole wiki was saved');
	});

	// What has the focus: a button's label, or "(the text)" for the dialog's text.
	const focused = () => page.evaluate(() => {
		const element = document.activeElement;
		return { label: element.matches('.tc-nativesaver-dialog') ? '(the text)' : element.textContent.trim(), inDialog: !!element.closest('.tc-modal-wrapper') };
	});

	test('the dialog works from the keyboard: focus moves into it, Tab stays in it, Esc closes it', async () => {
		await newPage();
		await openWiki();
		await pluginDialog();
		// It opened by itself, as the wiki opened: its text has the focus, not an action.
		assert.deepEqual(await focused(), { label: '(the text)', inDialog: true });
		// Announced as a dialog, by its title.
		assert.deepEqual(await page.evaluate(() => {
			const modal = document.querySelector('.tc-modal');
			const title = document.getElementById(modal.getAttribute('aria-labelledby'));
			return { role: modal.getAttribute('role'), modal: modal.getAttribute('aria-modal'), title: title && title.textContent.trim() };
		}), { role: 'dialog', modal: 'true', title: 'Choose where to save this wiki' });
		const seen = new Set();
		for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
			await page.keyboard.press(key);
			const now = await focused();
			assert.ok(now.inDialog, key + ' left the dialog for: ' + now.label);
			seen.add(now.label);
		}
		assert.ok(seen.has('Not now') && seen.has('Choose the wiki file'), [...seen].join(', '));
		await page.keyboard.press('Escape');
		await page.keyboard.press('Escape'); // a second press while it closes changes nothing
		await dialogClosed();
		assert.equal(await page.evaluate(() => $tw.modal.modalCount), 0);
		assert.equal(await page.evaluate(() => document.body.classList.contains('tc-modal-prevent-scroll')), false);
	});

	test('closing the dialog gives the focus back to where it was', async () => {
		await newPage();
		await openWiki();
		await pluginDialog();
		await clickInDialog('Choose the wiki file');
		await dialogClosed();
		await waitFor(async () => (await saverState()) === 'ready', 'the first save');
		await editFileElsewhere('changed in another tab');
		await page.evaluate(() => $tw.wiki.addTiddler({ title: 'Browser test', text: 'after the conflict' }));
		await page.focus('button[aria-label="save changes"]');
		await page.keyboard.press('Enter');
		await pluginDialog();
		assert.equal(await saverState(), 'conflict');
		// The user's own save opened it: the focus is on the first action.
		assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), 'Save to a different file');
		await page.keyboard.press('Escape');
		await dialogClosed();
		assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'save changes');
		assert.equal(await readSavedFile(), 'changed in another tab');
	});

	test('a dialog that an autosave opens takes the focus to its text: a key pressed meanwhile acts on nothing', async () => {
		await newPage();
		await openWiki();
		await pluginDialog();
		await clickInDialog('Choose the wiki file');
		await dialogClosed();
		await waitFor(async () => (await saverState()) === 'ready', 'the first save');
		await editFileElsewhere('changed in another tab');
		// The user types in the search box when an autosave finds the file changed.
		await page.focus('.tc-sidebar-search input');
		await page.keyboard.type('notes');
		await page.evaluate(() => {
			$tw.wiki.addTiddler({ title: 'Browser test', text: 'after the conflict' });
			$tw.rootWidget.dispatchEvent({ type: 'tm-auto-save-wiki' });
		});
		await pluginDialog();
		assert.equal(await saverState(), 'conflict');
		assert.deepEqual(await focused(), { label: '(the text)', inDialog: true });
		// Chrome would draw its focus ring around all the text, after typing.
		assert.deepEqual(await page.evaluate(() => ({ visible: document.activeElement.matches(':focus-visible'), outline: getComputedStyle(document.activeElement).outlineStyle })), { visible: true, outline: 'none' });
		// Enter and Space, typed on autopilot, press no button.
		const before = picks.length;
		await page.keyboard.press('Enter');
		await page.keyboard.press('Space');
		await new Promise(resolve => setTimeout(resolve, 500));
		assert.equal(await page.evaluate(() => $tw.modal.modalCount), 1, 'the dialog is still open');
		assert.equal(picks.length, before, 'no picker opened');
		assert.equal(await saverState(), 'conflict');
		assert.equal(await readSavedFile(), 'changed in another tab');
		// Tab reaches the first action, and Esc gives the focus back to the search box.
		await page.keyboard.press('Tab');
		assert.deepEqual(await focused(), { label: 'Save to a different file', inDialog: true });
		await page.keyboard.press('Escape');
		await dialogClosed();
		assert.equal(await page.evaluate(() => document.activeElement.matches('.tc-sidebar-search input')), true);
		assert.deepEqual(browserDialogs, []);
	});

	test('with backups, the settings list them, and a backup opens in a new tab as it was saved', async () => {
		await newPage();
		await openWiki();
		await pluginDialog();
		await clickInDialog('Not now');
		await dialogClosed();
		await page.evaluate(settings => {
			$tw.wiki.addTiddler(new $tw.Tiddler($tw.wiki.getTiddler(settings), { 'save-style': 'single-file-version-backup', 'backups-to-keep': '0', 'minutes-between-backups': '0' }));
		}, P + '/settings-data');
		const listed = () => page.evaluate(() => $tw.wiki.filterTiddlers('[prefix[$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/]]').length);
		await startSave('first version');
		await waitFor(async () => (await listed()) === 1, 'the first backup to be listed');
		await startSave('second version');
		await waitFor(async () => (await listed()) === 2, 'the second backup to be listed');
		// Each backup is a page that unzips the wiki as it opens.
		const sizes = await page.evaluate(async () => {
			const notes = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
			const folder = await (await notes.getDirectoryHandle('backups')).getDirectoryHandle('wiki');
			const backups = [];
			for await (const handle of folder.values()) {
				backups.push((await handle.getFile()).size);
			}
			return { wiki: (await (await notes.getFileHandle('wiki.html')).getFile()).size, backups };
		});
		assert.equal(sizes.backups.length, 2);
		for (const size of sizes.backups) {
			assert.ok(size < sizes.wiki / 3, `a backup of ${size} bytes for a wiki of ${sizes.wiki}`);
		}
		await page.evaluate(() => $tw.wiki.addTiddler({ title: 'Saver settings test', text: '{{$:/plugins/slaymaker1907/browser-nativesaver/settings}}' }));
		await showTiddler('Saver settings test');
		// A tree like TiddlyWiki's Explorer: the folders from the chosen one down, open, then the files.
		const tree = await page.waitForSelector('.tc-nativesaver .tc-tree', { state: 'visible' });
		assert.deepEqual(await tree.$$eval('button', buttons => buttons.map(button => button.textContent.trim())), ['notes/', 'backups/', 'wiki/']);
		assert.equal(await tree.$eval(':scope > span', label => getComputedStyle(label).display), 'none', 'where the list is kept is not shown');
		const links = await tree.$$('a[href^="blob:"]');
		assert.equal(links.length, 2);
		assert.match(await links[0].textContent(), /^wiki\.\d{4}-\d\d-\d\dT[\d-]+Z\.html$/);
		// Closing a folder hides the files; opening it shows them again.
		await tree.$eval('button:has-text("backups/")', button => button.click()).catch(async () => (await tree.$$('button'))[1].click());
		await page.waitForFunction(() => document.querySelectorAll('.tc-nativesaver .tc-tree a[href^="blob:"]').length === 0);
		await page.locator('.tc-nativesaver .tc-tree button').nth(1).click();
		await page.waitForFunction(() => document.querySelectorAll('.tc-nativesaver .tc-tree a[href^="blob:"]').length === 2);
		// By name, as in a file manager: the first file is the first save.
		const files = page.locator('.tc-nativesaver .tc-tree a[href^="blob:"]');
		for (const [i, text] of ['first version', 'second version'].entries()) {
			const [tab] = await Promise.all([page.context().waitForEvent('page'), files.nth(i).click()]);
			await tab.waitForFunction(() => window.$tw && $tw.wiki && $tw.rootWidget);
			assert.match(tab.url(), /^blob:/);
			assert.equal(await tab.evaluate(() => $tw.wiki.getTiddlerText('Browser test')), text);
			// A copy to look at: its own plugin stands down, without a dialog.
			await tab.waitForTimeout(300);
			assert.equal(await tab.evaluate(() => $tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields.state), 'copy');
			assert.equal(await tab.evaluate(() => document.querySelectorAll('.tc-modal-wrapper').length), 0);
			await tab.close();
		}
		assert.deepEqual(browserDialogs, []);
	});

	test('a wiki that its web server serves from the chosen folder links to the backups by their place', async () => {
		await newPage();
		await openWiki();
		await pluginDialog();
		await clickInDialog('Not now');
		await dialogClosed();
		await page.evaluate(settings => {
			$tw.wiki.addTiddler(new $tw.Tiddler($tw.wiki.getTiddler(settings), { 'save-style': 'single-file-version-backup', 'backups-to-keep': '0', 'minutes-between-backups': '0' }));
		}, P + '/settings-data');
		const addresses = () => page.evaluate(() => $tw.wiki.filterTiddlers('[prefix[$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/]get[url]]'));
		await startSave('first version');
		await waitFor(async () => (await addresses()).length === 1, 'the first backup to be listed');
		assert.match((await addresses())[0], /^blob:/, 'the server does not serve the folder');
		await waitFor(async () => (await saverState()) === 'ready', 'the first save to finish');
		try {
			// From now on the server answers as python3 -m http.server run in the folder would.
			servedFolder = { live: true };
			await startSave('second version');
			await waitFor(async () => (await addresses()).length === 2, 'the second backup to be listed');
			const listed = await addresses();
			for (const address of listed) {
				assert.match(address, /^backups\/wiki\/wiki\.[\dT-]+Z\.html$/, 'by its place, also the one listed before');
			}
			// Another plugin gets the folder from the module, by its title, and writes beside the wiki.
			const written = await page.evaluate(async () => {
				const { wikiFolder } = $tw.modules.execute('$:/plugins/slaymaker1907/browser-nativesaver/folder.js');
				const folder = await wikiFolder();
				if (!folder) {
					return null;
				}
				const files = await folder.getDirectoryHandle('files', { create: true });
				const writable = await (await files.getFileHandle('note.txt', { create: true })).createWritable();
				await writable.write('beside the wiki');
				await writable.close();
				const notes = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
				const stored = await (await notes.getDirectoryHandle('files')).getFileHandle('note.txt');
				return { folder: folder.name, text: await (await stored.getFile()).text() };
			});
			assert.deepEqual(written, { folder: 'notes', text: 'beside the wiki' });
			await page.evaluate(() => $tw.wiki.addTiddler({ title: 'Saver settings test', text: '{{$:/plugins/slaymaker1907/browser-nativesaver/settings}}' }));
			await showTiddler('Saver settings test');
			const [tab] = await Promise.all([page.context().waitForEvent('page'), page.locator('.tc-nativesaver .tc-tree a').first().click()]);
			await tab.waitForFunction(() => window.$tw && $tw.wiki && $tw.rootWidget);
			assert.equal(tab.url(), url.replace('wiki.html', listed.sort()[0]), 'the backup at its own address');
			assert.equal(await tab.evaluate(() => $tw.wiki.getTiddlerText('Browser test')), 'first version');
			await tab.waitForTimeout(300);
			assert.equal(await tab.evaluate(() => $tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields.state), 'copy');
			await tab.close();
		} finally {
			servedFolder = null;
		}
	});

	test('a wiki opened from disk links to the backup files themselves, and a backup opened from its file is a copy', async () => {
		// A wiki and one backup on a real disk, in a folder with a space in its name. Chrome's folder
		// picker cannot be automated, so the test lists the backup as the saver would, and the
		// backup is made by the plugin's module.
		const folder = mkdtempSync(join(tmpdir(), 'nativesaver my notes '));
		const backup = 'wiki.2026-11-29T08-18-18-664Z.html';
		mkdirSync(join(folder, 'backups', 'wiki'), { recursive: true });
		writeFileSync(join(folder, 'wiki.html'), wikiHtml);
		await newPage();
		await page.goto(pathToFileURL(join(folder, 'wiki.html')).href);
		await page.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.saverHandler);
		const compressed = await page.evaluate(({ html, backup }) => $tw.modules.execute('$:/plugins/slaymaker1907/browser-nativesaver/compressed.js').compressedPage(html, backup), { html: wikiHtml, backup });
		assert.ok(compressed.length < wikiHtml.length / 3, `a backup of ${compressed.length} bytes for a wiki of ${wikiHtml.length}`);
		writeFileSync(join(folder, 'backups', 'wiki', backup), compressed);
		await pluginDialog();
		await clickInDialog('Not now');
		await dialogClosed();
		// Backups enabled first: the saver hears the change after a moment, and sets the status.
		await page.evaluate(P => {
			$tw.wiki.addTiddler(new $tw.Tiddler($tw.wiki.getTiddler(P + '/settings-data'), { 'save-style': 'single-file-version-backup' }));
			return new Promise(resolve => setTimeout(resolve, 100));
		}, P);
		await page.evaluate(({ P, backup }) => {
			const LISTED = '$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/';
			const STATUS = '$:/temp/plugins/slaymaker1907/browser-nativesaver/status';
			$tw.wiki.addTiddler(new $tw.Tiddler($tw.wiki.getTiddler(STATUS), { state: 'ready', file: 'notes/wiki.html', 'backup-folder': 'notes/backups/wiki' }));
			$tw.wiki.addTiddler({ title: LISTED + 'notes/backups/wiki/' + backup, name: backup, saved: '20261129081818664', size: '2.4 MB', url: 'backups/wiki/' + backup });
			for (const path of ['notes/', 'notes/backups/', 'notes/backups/wiki/']) {
				$tw.wiki.addTiddler({ title: '$:/state/tree/' + LISTED + path, text: 'show' });
			}
			$tw.wiki.addTiddler({ title: 'Saver settings test', text: '{{' + P + '/settings}}' });
		}, { P, backup });
		await showTiddler('Saver settings test');
		const [tab] = await Promise.all([page.context().waitForEvent('page'), page.locator('.tc-nativesaver .tc-tree a').first().click()]);
		await tab.waitForFunction(() => window.$tw && $tw.wiki && $tw.rootWidget);
		assert.equal(tab.url(), pathToFileURL(join(folder, 'backups', 'wiki', backup)).href, 'the tab shows where the backup is');
		assert.equal(await tab.evaluate(() => document.getElementById('nativesaver-backup')), null, 'the wiki in place of the page');
		await tab.waitForTimeout(300);
		assert.equal(await tab.evaluate(() => $tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields.state), 'copy');
		assert.equal(await tab.evaluate(() => document.querySelectorAll('.tc-modal-wrapper').length), 0);
		await tab.close();
	});

	test('a backup of the demo, on the oldest supported TiddlyWiki, opens from disk too, as a copy', async () => {
		const folder = mkdtempSync(join(tmpdir(), 'nativesaver-demo-backup-'));
		const backup = join(folder, 'backups', 'demo', 'demo.2026-11-29T08-18-18-664Z.html');
		mkdirSync(join(folder, 'backups', 'demo'), { recursive: true });
		await newPage();
		// The backup is made by the plugin's module, in a wiki opened from the same folder.
		writeFileSync(join(folder, 'wiki.html'), wikiHtml);
		await page.goto(pathToFileURL(join(folder, 'wiki.html')).href);
		await page.waitForFunction(() => window.$tw && $tw.rootWidget);
		const compressed = await page.evaluate(html => $tw.modules.execute('$:/plugins/slaymaker1907/browser-nativesaver/compressed.js').compressedPage(html, 'demo.html'), demoHtml());
		assert.ok(compressed.length < demoHtml().length / 3, `a backup of ${compressed.length} bytes for a demo of ${demoHtml().length}`);
		writeFileSync(backup, compressed);
		await page.goto(pathToFileURL(backup).href);
		await page.waitForFunction(() => window.$tw && $tw.wiki && $tw.rootWidget);
		assert.equal(await page.evaluate(() => $tw.version), '5.2.2');
		assert.equal(page.url(), pathToFileURL(backup).href);
		await page.waitForTimeout(300);
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields.state), 'copy');
		assert.equal(await page.evaluate(() => document.querySelectorAll('.tc-modal-wrapper').length), 0);
	});

	test('the settings tab on the plugin page works like the settings in the Control Panel', async () => {
		await newPage();
		await openWiki();
		await pluginDialog();
		await clickInDialog('Not now');
		await dialogClosed();
		await showTiddler(P);
		const frame = await page.waitForSelector(`.tc-tiddler-frame[data-tiddler-title="${P}"]`, { state: 'visible' });
		await (await frame.$('.tc-tab-buttons button:has-text("settings")')).click();
		const status = await frame.waitForSelector('.tc-nativesaver-status-choose', { state: 'visible' });
		await (await status.$('button:has-text("Choose the wiki file")')).click();
		await waitFor(async () => (await saverState()) === 'ready', 'the save started from the tab');
		assert.ok((await readSavedFile()).length > 100000, 'the whole wiki was saved');
		await frame.waitForSelector('.tc-nativesaver-status-ready', { state: 'visible' });
	});

	test('two open tabs over http(s) share tiddler edits, show open drafts, save from either tab without conflict, stay unsaved with a draft the other tab saved without, and prompt to reload on code saves and on a password change', async () => {
		const context = await browser.newContext();
		let currentHtml = wikiHtml;
		let version = 1;
		const etag = () => `"v${version}"`;
		const syncedUrl = url.replace('wiki.html', 'synced.html');
		await context.route(syncedUrl, async route => {
			const req = route.request();
			const method = req.method();
			if (method === 'OPTIONS') {
				await route.fulfill({ status: 204, headers: { dav: '1', allow: 'OPTIONS, GET, HEAD, PUT' } });
				return;
			}
			if (method === 'HEAD' || method === 'GET') {
				const bytes = Buffer.byteLength(currentHtml);
				await route.fulfill({
					status: 200,
					headers: { 'content-type': 'text/html; charset=utf-8', etag: etag(), 'content-length': String(bytes) },
					body: method === 'HEAD' ? '' : currentHtml
				});
				return;
			}
			if (method === 'PUT') {
				const ifMatch = req.headers()['if-match'];
				if (ifMatch && ifMatch !== etag()) {
					await route.fulfill({ status: 412, body: 'Precondition Failed' });
					return;
				}
				currentHtml = req.postData() || '';
				version++;
				await route.fulfill({ status: 204, headers: { etag: etag() } });
				return;
			}
			await route.continue();
		});

		const tabA = await context.newPage();
		const tabB = await context.newPage();
		try {
			await Promise.all([tabA.goto(syncedUrl), tabB.goto(syncedUrl)]);
			const ready = tab => tab.waitForFunction(() =>
				window.$tw && $tw.rootWidget && $tw.saverHandler
				&& $tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status')?.fields.state === 'ready');
			await Promise.all([ready(tabA), ready(tabB)]);

			// Create and open a tiddler in Tab A, and open a different tiddler in Tab B: content syncs while StoryList stays separate.
			await tabA.evaluate(() => {
				$tw.wiki.addTiddler({ title: 'Shared note', text: 'written in tab A' });
				$tw.wiki.addTiddler({ title: 'Only open in A', text: 'story stays local' });
				new $tw.Story().navigateTiddler('Only open in A');
			});
			await tabB.waitForFunction(() => $tw.wiki.getTiddlerText('Shared note') === 'written in tab A');
			assert.equal(await tabB.evaluate(() => $tw.saverHandler.numChanges), 0, 'follower tab stays clean');
			assert.equal(await tabB.evaluate(() => $tw.wiki.getTiddlerList('$:/StoryList').includes('Only open in A')), false);

			// Open "Shared note" in Tab B, then begin editing it in Tab A: Tab B shows "Being edited in another tab".
			await tabB.evaluate(() => new $tw.Story().navigateTiddler('Shared note'));
			await tabB.waitForSelector('.tc-tiddler-frame[data-tiddler-title="Shared note"]', { state: 'visible' });
			await tabA.evaluate(() => {
				$tw.wiki.addTiddler({ title: "Draft of 'Shared note'", text: 'typing...', 'draft.of': 'Shared note', 'draft.title': 'Shared note' });
			});
			await tabB.waitForSelector('.tc-tiddler-frame[data-tiddler-title="Shared note"] .tc-nativesaver-tab-notice:has-text("Being edited in another tab")', { state: 'visible' });

			// Commit the edit and save from Tab A, then edit and save from Tab B: no conflict, and both edits are in the saved file.
			await tabA.evaluate(() => {
				$tw.wiki.addTiddler({ title: 'Shared note', text: 'committed in tab A' });
				$tw.wiki.deleteTiddler("Draft of 'Shared note'");
				$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			});
			await waitFor(async () => version === 2, 'Tab A PUT save');
			await tabB.waitForFunction(() => Boolean($tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status')?.fields['last-saved']));
			await tabB.waitForSelector('.tc-tiddler-frame[data-tiddler-title="Shared note"] .tc-nativesaver-tab-notice', { state: 'detached' });
			assert.match(await tabB.textContent('.tc-tiddler-frame[data-tiddler-title="Shared note"] .tc-tiddler-body'), /committed in tab A/);

			const savedAfterA = await tabA.evaluate(() => $tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status')?.fields['last-saved'] || '');
			await tabB.evaluate(() => {
				$tw.wiki.addTiddler({ title: 'Added in tab B', text: 'saved from tab B' });
				$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			});
			await waitFor(async () => version === 3, 'Tab B PUT save without 412 conflict');
			await tabA.waitForFunction(prev =>
				$tw.wiki.getTiddlerText('Added in tab B') === 'saved from tab B'
				&& Boolean($tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status')?.fields['last-saved'])
				&& $tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields['last-saved'] !== prev,
				savedAfterA);
			assert.equal(await tabB.evaluate(() => $tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields.state), 'ready');
			assert.ok(currentHtml.includes('committed in tab A') && currentHtml.includes('saved from tab B'));

			// A draft is sent to no other tab. Tab B saves with one, then Tab A saves without it: Tab B is unsaved again, until its draft is gone.
			await tabB.evaluate(() => {
				$tw.wiki.addTiddler({ title: "Draft of 'Added in tab B'", text: 'typing in tab B', 'draft.of': 'Added in tab B', 'draft.title': 'Added in tab B' });
				$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			});
			await waitFor(async () => version === 4, 'Tab B save with its draft');
			await tabB.waitForFunction(() => !$tw.saverHandler.isDirty());
			assert.ok(currentHtml.includes('typing in tab B'));
			await tabA.evaluate(() => {
				$tw.wiki.addTiddler({ title: 'Only open in A', text: 'saved while tab B has a draft' });
				$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			});
			await waitFor(async () => version === 5, 'Tab A save without the draft of Tab B');
			assert.ok(!currentHtml.includes('typing in tab B'));
			await tabB.waitForFunction(() => $tw.saverHandler.isDirty() && document.body.classList.contains('tc-dirty'));
			await tabB.evaluate(() => $tw.wiki.deleteTiddler("Draft of 'Added in tab B'"));
			await tabA.evaluate(() => {
				$tw.wiki.addTiddler({ title: 'Only open in A', text: 'saved once more' });
				$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			});
			await waitFor(async () => version === 6, 'Tab A save after the draft of Tab B is gone');
			await tabB.waitForFunction(() => !$tw.saverHandler.isDirty());

			// Tab A is reloaded: a new page, which Tab B's next save names the old one beside. It takes that save, and saves after it.
			await tabA.reload();
			await ready(tabA);
			await tabB.evaluate(() => {
				$tw.wiki.addTiddler({ title: 'Added in tab B', text: 'saved after tab A was reloaded' });
				$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			});
			await waitFor(async () => version === 7, 'Tab B save after Tab A was reloaded');
			await tabA.waitForFunction(() =>
				$tw.wiki.getTiddlerText('Added in tab B') === 'saved after tab A was reloaded'
				&& Boolean($tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status')?.fields['last-saved']));
			await tabA.evaluate(() => {
				$tw.wiki.addTiddler({ title: 'Only open in A', text: 'saved by the reloaded tab' });
				$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			});
			await waitFor(async () => version === 8, 'the reloaded Tab A saves without a conflict');
			assert.equal(await tabA.evaluate(() => $tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields.state), 'ready');
			await tabB.waitForFunction(() => $tw.wiki.getTiddlerText('Only open in A') === 'saved by the reloaded tab' && !$tw.saverHandler.isDirty());

			// Saving a script module in Tab A prompts Tab B to reload above the story.
			await tabA.evaluate(() => {
				$tw.wiki.addTiddler({ title: '$:/custom/macro.js', type: 'application/javascript', 'module-type': 'macro', text: 'exports.name = "demo";' });
				$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			});
			await waitFor(async () => version === 9, 'Tab A code save');
			const banner = await tabB.waitForSelector('.story-backdrop .tc-nativesaver-tab-reload', { state: 'visible' });
			assert.match(await banner.textContent(), /A plugin or script was saved in another tab\.\s*Reload/);

			// A password set in Tab A, and saved: Tab B, which has none, is told to reload for it.
			await tabA.evaluate(() => {
				$tw.crypto.setPassword('the password');
				$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			});
			await waitFor(async () => version === 10, 'Tab A save with a password');
			assert.ok(currentHtml.includes('encryptedStoreArea'), 'saved with the password');
			await tabB.waitForFunction(() => /The password was changed in another tab\.\s*Reload/.test(document.querySelector('.story-backdrop .tc-nativesaver-tab-reload')?.textContent || ''));
			assert.equal(await tabB.evaluate(() => $tw.wiki.getTiddlerText('$:/isEncrypted')), 'no', 'each tab keeps its own');
		} finally {
			await context.close();
		}
	});
});
