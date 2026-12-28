// The tiddler files plugin in a real Chrome, saving through the handle of the wiki's folder, as
// from disk: a wiki that just got the plugin asks for its folder, writes every tiddler there, and
// goes back to one file when the setting is cleared. The loader's side is in loader.test.mjs.
//
// Chrome's folder picker cannot be automated, and a page opened from disk has no private file
// system. So the wiki is served by a web server from its folder, "notes" in the origin private
// file system, which the page's showDirectoryPicker() gives: the server answers HEAD with the
// size and time of the file there, as one run in that folder. The rest is real.
//
// Then TiddlyWiki on Node.js runs as a server, which syncs each tiddler itself: the plugin
// leaves the wiki to it. Last, that wiki as one file, opened beside the tiddlers its server
// wrote: the plugin writes nothing there.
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
// tiddlers of its own, or those of a folder of tiddler files.
function buildWiki(own = OWN, loadFrom = null) {
	const folder = mkdtempSync(join(tmpdir(), 'nativesaver-tiddlers-browser-'));
	mkdirSync(join(folder, 'tiddlers'));
	writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: ['tiddlywiki/vanilla'] }));
	writeFileSync(join(folder, 'tiddlers', 'plugin.json'), pluginFileText());
	writeFileSync(join(folder, 'tiddlers', 'tiddler-files.json'), pluginFileText(TIDDLERS));
	writeFileSync(join(folder, 'tiddlers', 'own.json'), JSON.stringify([...own, { title: ENABLED, text: 'yes' }]));
	execFileSync(process.execPath, [
		require.resolve('tiddlywiki/tiddlywiki.js'), folder,
		...(loadFrom ? ['--load', loadFrom] : []),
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

// The web server of the wiki, as one run in its folder: see above. `page` gives the wiki's page.
async function serveWiki(html, page) {
	const server = createServer(async (req, res) => {
		if (req.method === 'HEAD' && req.url === '/wiki.html') {
			const stats = await page().evaluate(async () => {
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
	return server;
}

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

describe('tiddler files in Chrome, through the handle of the wiki\'s folder', { skip: skipWithoutChrome }, () => {
	let server, url, browser, page;
	const browserDialogs = [];

	before(async () => {
		const html = buildWiki();
		server = await serveWiki(html, () => page);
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

	test('with a password, an alert says that these files are not encrypted, and the wiki is saved as one encrypted file', async () => {
		await page.evaluate(() => $tw.crypto.setPassword('secret'));
		const alert = page.locator('.tc-alert', { hasText: 'are not encrypted' });
		await alert.waitFor({ state: 'visible' });
		assert.match(await alert.innerText(), /The files already in "tiddlers" and "drafts" are not encrypted: they open without it\./);
		assert.equal(await alert.count(), 1);
		assert.equal(await text(STATE), 'password');
		await page.evaluate(() => $tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' }));
		const saved = await file('wiki.html', text => text.includes('encryptedStoreArea') && !text.includes('edited as one file'), 'the wiki saved encrypted');
		assert.doesNotMatch(saved, /<script id="nativesaver-tiddlers-/);
		assert.match(await readFile('tiddlers/Kept.tid'), /edited as one file/, 'its file stays, not encrypted');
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

describe('tiddler files in Chrome, beside the tiddlers of a wiki of TiddlyWiki on Node.js', { skip: skipWithoutChrome }, () => {
	const NODE_TIDDLERS = [
		{ title: 'Note', text: 'written by the server' },
		{ title: 'photo.png', type: 'image/png', text: 'iVBORw0KGgo=' }
	];
	const SETTINGS = '$:/plugins/theophile.dev/nativesaver-tiddlers/settings';
	const folders = [];
	const browserDialogs = [];
	const problems = [];
	let server, url, browser, page, written;

	before(async () => {
		// TiddlyWiki on Node.js serves a wiki, and writes the note and the image sent to it.
		const nodeFolder = mkdtempSync(join(tmpdir(), 'nativesaver-tiddlers-nodefolder-'));
		folders.push(nodeFolder);
		const nodeTiddlers = join(nodeFolder, 'tiddlers');
		mkdirSync(nodeTiddlers);
		writeFileSync(join(nodeFolder, 'tiddlywiki.info'), JSON.stringify({ plugins: ['tiddlywiki/tiddlyweb', 'tiddlywiki/filesystem'], themes: ['tiddlywiki/vanilla'] }));
		const port = await freePort();
		const api = `http://127.0.0.1:${port}`;
		const node = spawn(process.execPath, [require.resolve('tiddlywiki/tiddlywiki.js'), nodeFolder, '--listen', 'port=' + port, 'host=127.0.0.1'], { stdio: 'ignore' });
		try {
			await waitFor(() => fetch(api + '/status').then(response => response.ok, () => false), 'TiddlyWiki on Node.js to listen');
			for (const tiddler of NODE_TIDDLERS) {
				const sent = await fetch(api + '/recipes/default/tiddlers/' + encodeURIComponent(tiddler.title), {
					method: 'PUT', headers: { 'content-type': 'application/json', 'x-requested-with': 'TiddlyWiki' }, body: JSON.stringify(tiddler)
				});
				assert.equal(sent.status, 204, tiddler.title);
			}
			// The .meta file is written last: with its content there, the three files are whole.
			const holds = (name, text) => existsSync(join(nodeTiddlers, name)) && readFileSync(join(nodeTiddlers, name), 'utf8').includes(text);
			await waitFor(() => holds('Note.tid', 'written by the server') && existsSync(join(nodeTiddlers, 'photo.png')) && holds('photo.png.meta', 'type: image/png'), 'the server to write the tiddlers');
		} finally {
			const exited = new Promise(resolve => node.once('exit', resolve));
			node.kill();
			await exited;
		}
		written = Object.fromEntries(readdirSync(nodeTiddlers).sort().map(name => [name, readFileSync(join(nodeTiddlers, name)).toString('base64')]));

		// The same wiki as one file, with the two plugins, in a folder with a copy of those files.
		const html = buildWiki([], nodeTiddlers);
		server = await serveWiki(html, () => page);
		const origin = `http://127.0.0.1:${server.address().port}`;
		url = origin + '/wiki.html';
		browser = await launchChrome();
		page = await (await browser.newContext()).newPage();
		page.on('dialog', dialog => {
			browserDialogs.push(dialog.message());
			dialog.dismiss().catch(() => {});
		});
		page.on('pageerror', error => problems.push(error.message));
		await page.addInitScript(PICKER_STUB);
		await page.goto(origin + '/probe');
		await page.evaluate(async ({ html, written }) => {
			const write = async (dir, name, data) => {
				const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
				await writable.write(data);
				await writable.close();
			};
			const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes', { create: true });
			await write(folder, 'wiki.html', html);
			const tiddlers = await folder.getDirectoryHandle('tiddlers', { create: true });
			for (const [name, base64] of Object.entries(written)) {
				await write(tiddlers, name, Uint8Array.from(atob(base64), char => char.charCodeAt(0)));
			}
		}, { html, written });
	}, { timeout: 180000 });

	after(async () => {
		await browser?.close();
		server?.close();
		folders.forEach(folder => rmSync(folder, { recursive: true, force: true }));
	});

	// What the wiki's folder holds: each file's path, with its content in base64.
	const folderFiles = () => page.evaluate(async () => {
		const files = {};
		const walk = async (dir, prefix) => {
			for await (const [name, handle] of dir.entries()) {
				if (handle.kind === 'directory') {
					await walk(handle, prefix + name + '/');
				} else {
					const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
					files[prefix + name] = btoa(String.fromCharCode(...bytes));
				}
			}
		};
		const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
		await walk(await folder.getDirectoryHandle('tiddlers'), 'tiddlers/');
		for await (const name of folder.keys()) {
			if (name !== 'tiddlers' && name !== 'wiki.html') {
				files[name] = '';
			}
		}
		return files;
	});
	const wikiFile = () => page.evaluate(async () => {
		const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes');
		return (await (await folder.getFileHandle('wiki.html')).getFile()).text();
	});
	const state = () => page.evaluate(STATE => {
		const tiddler = $tw.wiki.getTiddler(STATE);
		return tiddler ? [tiddler.fields.text, tiddler.fields.file] : [];
	}, STATE);

	test('the server wrote the image beside a .meta file, and the wiki file holds its tiddlers', async () => {
		// The server writes a tiddler of its own too, $:/StoryList, as it starts.
		assert.deepEqual(Object.keys(written).filter(name => !name.startsWith('$')), ['Note.tid', 'photo.png', 'photo.png.meta']);
		await page.goto(url);
		await page.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.saverHandler);
		assert.equal(await page.evaluate(() => $tw.syncadaptor && $tw.syncadaptor.name), 'nativesaver-tiddlers');
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddlerText('Note')), 'written by the server');
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddler('photo.png').fields.type), 'image/png');
		// The plugin says so once the saver has told it that no folder is chosen yet.
		await waitFor(async () => (await state()).length > 0, 'the plugin\'s state');
		assert.deepEqual(await state(), ['wait', undefined]);
	});

	test('once the folder is chosen, the plugin writes nothing in tiddlers, and its settings name a file it cannot read', async () => {
		await page.waitForSelector('.tc-modal .tc-nativesaver-dialog', { state: 'visible' });
		await page.click('.tc-modal button:has-text("Choose the wiki folder")');
		await waitFor(async () => (await state())[0] !== 'wait', 'the folder to be reached');
		assert.deepEqual(await state(), ['node', 'photo.png.meta']);
		await page.waitForSelector('.tc-modal-wrapper', { state: 'detached' });
		await page.evaluate(SETTINGS => $tw.wiki.addTiddler({ title: '$:/StoryList', list: [SETTINGS] }), SETTINGS);
		const body = page.locator(`.tc-tiddler-frame[data-tiddler-title="${SETTINGS}"] .tc-tiddler-body`);
		await waitFor(async () => /The folder tiddlers has files of TiddlyWiki on Node\.js, e\.g\. photo\.png\.meta\. This plugin is not compatible with it: nothing is read or written there, and the wiki is saved as one file\./.test(await body.innerText()), 'the settings to say why');
		const expected = Object.fromEntries(Object.entries(written).map(([name, base64]) => ['tiddlers/' + name, base64]));
		assert.deepEqual(await folderFiles(), expected, 'the folder is as the server left it');
	});

	test('an edit is then saved in the wiki file, and the folder stays as the server left it', async () => {
		await page.evaluate(() => {
			$tw.wiki.addTiddler({ title: 'Note', text: 'edited in the page' });
			$tw.wiki.addTiddler({ title: 'photo.png', type: 'image/png', text: 'iVBORw0KGgoAAAAN' });
		});
		const saved = await waitFor(async () => {
			const text = await wikiFile();
			return text.includes('edited in the page') && text.includes('iVBORw0KGgoAAAAN') ? text : null;
		}, 'the edits in the wiki file');
		assert.doesNotMatch(saved, /id="nativesaver-tiddlers-(manifest|open)"/);
		const expected = Object.fromEntries(Object.entries(written).map(([name, base64]) => ['tiddlers/' + name, base64]));
		assert.deepEqual(await folderFiles(), expected);
		assert.deepEqual(await state(), ['node', 'photo.png.meta']);
		assert.deepEqual(browserDialogs, []);
		assert.deepEqual(problems, []);
	});
});
