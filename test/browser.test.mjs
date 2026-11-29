// Saves a real single-file wiki in a real Chrome (via playwright-core).
//
// Chrome's file picker cannot be automated, so the page's showSaveFilePicker() is replaced
// with one that returns a file from the origin private file system. Everything else is
// real: the TiddlyWiki save flow, createWritable(), storing the handle in IndexedDB, and
// reusing it after a reload. Permission prompts are not covered (private files are always
// writable).
//
// Uses the Chrome found at CHROME_PATH or a usual install location, and is skipped without one.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const P = '$:/plugins/slaymaker1907/browser-nativesaver';

const chromePath = [
	process.env.CHROME_PATH,
	'/usr/bin/google-chrome',
	'/usr/bin/google-chrome-stable',
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser',
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find(path => path && existsSync(path));

// Build the plugin, then render an empty single-file wiki that contains it.
function buildWiki() {
	execFileSync('npm', ['run', '-s', 'build'], { cwd: root, stdio: 'pipe' });
	const folder = mkdtempSync(join(tmpdir(), 'nativesaver-browser-'));
	mkdirSync(join(folder, 'tiddlers'));
	writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: ['tiddlywiki/vanilla'] }));
	copyFileSync(join(root, 'dist', '$__plugins_slaymaker1907_browser-nativesaver.json'), join(folder, 'tiddlers', 'plugin.json'));
	execFileSync(process.execPath, [
		require.resolve('tiddlywiki/tiddlywiki.js'), folder,
		'--output', join(folder, 'output'),
		'--render', '$:/core/save/all', '[[wiki.html]]', 'text/plain'
	], { stdio: 'pipe' });
	return readFileSync(join(folder, 'output', 'wiki.html'), 'utf8');
}

// Whether this Chrome can store a private file's handle in IndexedDB and read it back.
// Some headless builds crash when reading it, so the probe uses its own browser.
async function canRestoreHandles(launch, origin) {
	const browser = await launch();
	try {
		const page = await browser.newPage();
		await page.goto(origin + '/probe');
		const closed = new Promise(resolve => page.once('close', () => resolve(false)));
		const restored = page.evaluate(async () => {
			const db = await new Promise((resolve, reject) => {
				const request = indexedDB.open('probe', 1);
				request.onupgradeneeded = () => request.result.createObjectStore('handles');
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			const run = (mode, action) => new Promise((resolve, reject) => {
				const transaction = db.transaction('handles', mode);
				const request = action(transaction.objectStore('handles'));
				transaction.oncomplete = () => resolve(request.result);
				transaction.onerror = () => reject(transaction.error);
			});
			const handle = await (await navigator.storage.getDirectory()).getFileHandle('probe.html', { create: true });
			await run('readwrite', store => store.put(handle, 'probe'));
			return (await run('readonly', store => store.get('probe'))).kind === 'file';
		}).catch(() => false);
		return await Promise.race([restored, closed]);
	} finally {
		await browser.close().catch(() => {});
	}
}

// Replaces the file picker before the page's own scripts run.
const PICKER_STUB = `
	window.showSaveFilePicker = async options => {
		await window.__recordPick(options || {});
		const root = await navigator.storage.getDirectory();
		return root.getFileHandle('wiki.html', { create: true });
	};
`;

describe('in Chrome', { skip: chromePath ? false : 'Chrome not found (set CHROME_PATH)' }, () => {
	let server, url, browser, page, restoresHandles;
	const picks = [];

	before(async () => {
		const html = buildWiki();
		server = createServer((req, res) => {
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
			res.end(req.url === '/probe' ? '<!doctype html><title>probe</title>' : html);
		});
		await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
		url = `http://127.0.0.1:${server.address().port}/wiki.html`;
		const { chromium } = await import('playwright-core');
		const launch = () => chromium.launch({
			executablePath: chromePath,
			args: process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : []
		});
		restoresHandles = await canRestoreHandles(launch, `http://127.0.0.1:${server.address().port}`);
		browser = await launch();
		page = await browser.newPage();
		await page.exposeFunction('__recordPick', options => { picks.push(options); });
		await page.addInitScript(PICKER_STUB);
	}, { timeout: 180000 });

	after(async () => {
		await browser?.close();
		server?.close();
	});

	const openWiki = async () => {
		await page.goto(url);
		await page.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.saverHandler);
	};

	// The saved file's text, or null while there is none.
	const readSavedFile = () => page.evaluate(async () => {
		try {
			const root = await navigator.storage.getDirectory();
			return await (await (await root.getFileHandle('wiki.html')).getFile()).text();
		} catch {
			return null;
		}
	});

	// Adds a tiddler, asks TiddlyWiki to save, and waits until the file on disk has it.
	const saveWith = async text => {
		await page.evaluate(text => {
			$tw.wiki.addTiddler({ title: 'Browser test', text });
			$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
		}, text);
		const deadline = Date.now() + 15000;
		for (;;) {
			const saved = await readSavedFile();
			if (saved && saved.includes(text)) {
				return saved;
			}
			if (Date.now() > deadline) {
				throw new Error('The wiki file never contained: ' + text);
			}
			await new Promise(resolve => setTimeout(resolve, 100));
		}
	};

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

	test('after a reload, the remembered file is reused without asking', async t => {
		if (!restoresHandles) {
			t.skip('this Chrome closes the page when reading a private file handle from IndexedDB');
			return;
		}
		await openWiki();
		await saveWith('second save, after a reload');
		assert.equal(picks.length, 1, 'the picker should not open again');
	});
});
