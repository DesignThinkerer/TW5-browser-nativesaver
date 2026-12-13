// The tiddler files plugin in a real Chrome, saving through the handle of the wiki's folder, as
// from disk: a wiki that just got the plugin asks for its folder, writes every tiddler there, and
// goes back to one file when the setting is cleared. The loader's side is in loader.test.mjs.
//
// Chrome's folder picker cannot be automated, and a page opened from disk has no private file
// system. So the wiki is served by a web server from its folder, "notes" in the origin private
// file system, which the page's showDirectoryPicker() gives: the server answers HEAD with the
// size and time of the file there, as one run in that folder. The rest is real.
//
// The last tests run TiddlyWiki on Node.js as a server, which syncs each tiddler itself: the
// plugin leaves the wiki to it.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pluginFileText, TIDDLERS } from '../scripts/plugin-files.mjs';
import { skipWithoutChrome, launchChrome } from './chrome.mjs';

const require = createRequire(import.meta.url);
const SAVER_SETTINGS = '$:/plugins/slaymaker1907/browser-nativesaver/settings-data';
const STATE = '$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state';
const ENABLED = '$:/config/nativesaver-tiddlers/enabled';

const OWN = [
	{ title: 'Kept', text: 'in the wiki before the plugin' },
	{ title: 'With/a slash', text: 'its file has another name' },
	{ title: "Draft of 'Kept'", text: 'a draft', 'draft.of': 'Kept', 'draft.title': 'Kept' }
];

// A single-file wiki with the saver, the tiddler files plugin with its setting selected, and
// tiddlers of its own.
function buildWiki() {
	const folder = mkdtempSync(join(tmpdir(), 'nativesaver-tiddlers-browser-'));
	mkdirSync(join(folder, 'tiddlers'));
	writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: ['tiddlywiki/vanilla'] }));
	writeFileSync(join(folder, 'tiddlers', 'plugin.json'), pluginFileText());
	writeFileSync(join(folder, 'tiddlers', 'tiddler-files.json'), pluginFileText(TIDDLERS));
	writeFileSync(join(folder, 'tiddlers', 'own.json'), JSON.stringify([...OWN, { title: ENABLED, text: 'yes' }]));
	execFileSync(process.execPath, [
		require.resolve('tiddlywiki/tiddlywiki.js'), folder,
		'--output', join(folder, 'output'),
		'--render', '$:/core/save/all', '[[wiki.html]]', 'text/plain'
	], { stdio: 'pipe' });
	return readFileSync(join(folder, 'output', 'wiki.html'), 'utf8');
}

const PICKER_STUB = `
	window.showDirectoryPicker = async () => {
		window.__folderPicks = (window.__folderPicks || 0) + 1;
		const root = await navigator.storage.getDirectory();
		return root.getDirectoryHandle('notes', { create: true });
	};
`;

describe('tiddler files in Chrome, through the handle of the wiki\'s folder', { skip: skipWithoutChrome }, () => {
	let server, url, browser, page;
	const browserDialogs = [];

	before(async () => {
		const html = buildWiki();
		server = createServer(async (req, res) => {
			if (req.method === 'HEAD' && req.url === '/wiki.html') {
				const stats = await page.evaluate(async () => {
					const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
					const file = await (await folder.getFileHandle('wiki.html')).getFile();
					return { size: file.size, modified: file.lastModified };
				});
				res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': stats.size, 'last-modified': new Date(stats.modified).toUTCString() });
				res.end();
				return;
			}
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
			res.end(req.url === '/probe' ? '<!doctype html><title>probe</title>' : html);
		});
		await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
		const origin = `http://127.0.0.1:${server.address().port}`;
		url = origin + '/wiki.html';
		browser = await launchChrome();
		page = await (await browser.newContext()).newPage();
		page.on('dialog', dialog => {
			browserDialogs.push(dialog.message());
			dialog.dismiss().catch(() => {});
		});
		await page.addInitScript(PICKER_STUB);
		// The wiki file, in its folder.
		await page.goto(origin + '/probe');
		await page.evaluate(async html => {
			const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes', { create: true });
			const writable = await (await folder.getFileHandle('wiki.html', { create: true })).createWritable();
			await writable.write(html);
			await writable.close();
		}, html);
	}, { timeout: 180000 });

	after(async () => {
		await browser?.close();
		server?.close();
	});

	// A file of the chosen folder, or null while there is none.
	const readFile = path => page.evaluate(async path => {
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

	const file = (path, found, what) => waitFor(async () => {
		const text = await readFile(path);
		return text !== null && found(text) ? text : null;
	}, what);

	const text = title => page.evaluate(title => $tw.wiki.getTiddlerText(title), title);

	test('a wiki whose setting was just selected asks for its folder as it opens, not for its file', async () => {
		await page.goto(url);
		await page.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.saverHandler);
		assert.ok(await page.evaluate(() => $tw.syncadaptor && $tw.syncadaptor.name === 'nativesaver-tiddlers'), 'the sync adaptor is this plugin\'s');
		const dialog = await page.waitForSelector('.tc-modal .tc-nativesaver-dialog', { state: 'visible' });
		await waitFor(async () => /Choose a folder for wiki\.html/.test(await dialog.innerText()), 'the dialog to ask for the folder');
		assert.equal(await page.evaluate(SAVER_SETTINGS => $tw.wiki.getTiddler(SAVER_SETTINGS).fields['save-style'], SAVER_SETTINGS), 'single-file-folder');
		assert.equal(await page.locator('.tc-modal button:has-text("Choose the wiki folder")').count(), 1);
		assert.equal(await page.locator('.tc-modal button:has-text("Choose the wiki file")').count(), 0);
		assert.equal(await text(STATE), 'wait');
		assert.equal(await readFile('tiddlers/Kept.tid'), null, 'nothing is written before the folder is chosen');
		assert.doesNotMatch(await readFile('wiki.html'), /id="nativesaver-tiddlers-manifest"/);
	});

	test('once the folder is chosen, every tiddler and draft is written to its file, then the wiki file with its manifest', async () => {
		await page.click('.tc-modal button:has-text("Choose the wiki folder")');
		const saved = await file('wiki.html', text => /"snapshot":"[0-9a-f]{16}"/.test(text), 'the wiki file with its manifest');
		assert.equal(await page.evaluate(() => window.__folderPicks), 1);
		assert.match(saved, /id="nativesaver-tiddlers-open"/);
		assert.match(await readFile('tiddlers/Kept.tid'), /^title: Kept\n\nin the wiki before the plugin$/m);
		assert.match(await readFile('tiddlers/With_a slash.tid'), /^title: With\/a slash$/m);
		assert.match(await readFile("drafts/Draft of 'Kept'.tid"), /^draft\.of: Kept$/m);
		for (const name of ['Kept.tid', 'With_a slash.tid']) {
			assert.ok(saved.includes(JSON.stringify(name) + ':['), name + ' is in the manifest');
		}
		await waitFor(async () => (await text(STATE)) === 'yes', 'the settings to know');
		await page.waitForSelector('.tc-modal-wrapper', { state: 'detached' });
	});

	test('an edit then writes its tiddler\'s file only', async () => {
		const before = await readFile('wiki.html');
		await page.evaluate(() => $tw.wiki.addTiddler({ title: 'Kept', text: 'edited in the page' }));
		await file('tiddlers/Kept.tid', text => text.includes('edited in the page'), 'the edit in its file');
		assert.equal(await readFile('wiki.html'), before, 'the wiki file is saved later');
	});

	test('with the setting cleared, the wiki is saved at once as one file, and an edit goes to the wiki file', async () => {
		await page.evaluate(ENABLED => $tw.wiki.addTiddler({ title: ENABLED, text: 'no' }), ENABLED);
		const one = await file('wiki.html', text => text.includes('edited in the page') && !text.includes('id="nativesaver-tiddlers-open"'), 'the wiki saved as one file');
		assert.match(one, /id="nativesaver-tiddlers-manifest"/);
		assert.doesNotMatch(one, /"snapshot":"/);
		await page.evaluate(() => $tw.wiki.addTiddler({ title: 'Kept', text: 'edited as one file' }));
		await file('wiki.html', text => text.includes('edited as one file'), 'the edit in the wiki file');
		assert.match(await readFile('tiddlers/Kept.tid'), /edited in the page/, 'its file stays as it was');
		assert.deepEqual(browserDialogs, []);
	});

	test('with the setting selected again, the edit made meanwhile goes to its file', async () => {
		await page.evaluate(ENABLED => $tw.wiki.addTiddler({ title: ENABLED, text: 'yes' }), ENABLED);
		await file('tiddlers/Kept.tid', text => text.includes('edited as one file'), 'the edit in its file');
		assert.equal(await text(STATE), 'yes');
		assert.equal(await page.evaluate(() => $tw.wiki.filterTiddlers('[prefix[Kept (conflict]]').length), 0);
		assert.deepEqual(browserDialogs, []);
	});
});

// A port nothing listens on, for a server that takes its port as an argument.
const freePort = () => new Promise(resolve => {
	const probe = createServer();
	probe.listen(0, '127.0.0.1', () => {
		const { port } = probe.address();
		probe.close(() => resolve(port));
	});
});

describe('tiddler files in Chrome, in a wiki that TiddlyWiki on Node.js serves', { skip: skipWithoutChrome }, () => {
	let browser;
	before(async () => {
		browser = await launchChrome();
	});
	after(async () => {
		await browser?.close();
	});

	for (const tiddlywiki of ['tiddlywiki', 'tiddlywiki-oldest']) {
		test(`on ${tiddlywiki}, the server's sync adaptor keeps the wiki, with the plugin's setting selected, and its settings say so`, async () => {
			// A wiki folder with the two plugins, and the setting selected.
			const folder = mkdtempSync(join(tmpdir(), 'nativesaver-tiddlers-node-'));
			mkdirSync(join(folder, 'tiddlers'));
			writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: ['tiddlywiki/tiddlyweb', 'tiddlywiki/filesystem'], themes: ['tiddlywiki/vanilla'] }));
			writeFileSync(join(folder, 'tiddlers', 'plugin.json'), pluginFileText());
			writeFileSync(join(folder, 'tiddlers', 'tiddler-files.json'), pluginFileText(TIDDLERS));
			writeFileSync(join(folder, 'tiddlers', 'own.json'), JSON.stringify([{ title: ENABLED, text: 'yes' }, { title: 'Kept', text: 'on the server' }]));
			const port = await freePort();
			const origin = `http://127.0.0.1:${port}`;
			const server = spawn(process.execPath, [require.resolve(tiddlywiki + '/tiddlywiki.js'), folder, '--listen', 'port=' + port, 'host=127.0.0.1'], { stdio: 'ignore' });
			const waitFor = async (check, what, timeout = 20000) => {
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
			const page = await (await browser.newContext()).newPage();
			const problems = [];
			page.on('pageerror', error => problems.push(error.message));
			try {
				await waitFor(() => fetch(origin + '/status').then(response => response.ok, () => false), 'TiddlyWiki on Node.js to listen');
				await page.goto(origin + '/');
				await page.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.syncer);
				assert.equal(await page.evaluate(() => $tw.syncadaptor.name), 'tiddlyweb');
				assert.equal(await page.evaluate(ENABLED => $tw.wiki.getTiddlerText(ENABLED), ENABLED), 'yes');
				assert.equal(await page.evaluate(STATE => $tw.wiki.getTiddlerText(STATE), STATE), 'server');
				// The plugin's settings, as the user reads them.
				const SETTINGS = '$:/plugins/theophile.dev/nativesaver-tiddlers/settings';
				await page.evaluate(SETTINGS => $tw.wiki.addTiddler({ title: '$:/StoryList', list: [SETTINGS] }), SETTINGS);
				const body = page.locator(`.tc-tiddler-frame[data-tiddler-title="${SETTINGS}"] .tc-tiddler-body`);
				await waitFor(async () => /The wiki syncs its tiddlers with a server, e\.g\. TiddlyWiki on Node\.js: this plugin does nothing here/.test(await body.innerText()), 'the settings to say why');
				assert.doesNotMatch(await body.innerText(), /Save and reload the wiki to start|The wiki is saved as one file/);
				// An edit goes to the server, which writes the tiddler's file itself.
				await page.evaluate(() => $tw.wiki.addTiddler({ title: 'New note', text: 'from the browser' }));
				const file = join(folder, 'tiddlers', 'New note.tid');
				await waitFor(() => existsSync(file) && /from the browser/.test(readFileSync(file, 'utf8')), 'the server to write the tiddler');
				// What the plugin tells its settings stays in the page.
				assert.deepEqual(readdirSync(join(folder, 'tiddlers')).filter(name => /nativesaver-tiddlers_state/.test(name)), []);
				assert.deepEqual(problems, []);
			} finally {
				await page.context().close();
				const exited = new Promise(resolve => server.once('exit', resolve));
				server.kill();
				await exited;
				rmSync(folder, { recursive: true, force: true });
			}
		});
	}
});
