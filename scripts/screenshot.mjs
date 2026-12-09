// Retake the site's screenshots from the compiled plugin (`npm run screenshot` compiles first), on
// the oldest TiddlyWiki, saving to wiki.html:
// - settings.webp: the settings, in a tiddler named after the plugin, 708px wide, last saved
//   2026-11-29 09:15;
// - conflict.webp: the dialog, after another tab changed "Reading list" and added "Meeting notes"
//   while this page changed "Ideas".
// The text is in this computer's fonts: Claude's cloud sessions have Inter, as the current one.
//
// Usage: node scripts/screenshot.mjs [FOLDER]   FOLDER: docs by default
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlugin, pluginFileText } from './plugin-files.mjs';
import { launchChrome } from '../test/chrome.mjs';

const require = createRequire(import.meta.url);
const STATUS = '$:/temp/plugins/slaymaker1907/browser-nativesaver/status';
const SETTINGS = '$:/plugins/slaymaker1907/browser-nativesaver/settings';
const WIDTH = 708, HEIGHT = 526; // as docs/index.html shows the settings
// The dialog: half the window wide, as TiddlyWiki's theme has it, and as high as it is in Inter.
const CONFLICT_WIDTH = 640, CONFLICT_HEIGHT = 370;

// An empty wiki with the plugin, on the oldest TiddlyWiki it supports.
function buildWiki() {
	const folder = mkdtempSync(join(tmpdir(), 'nativesaver-screenshot-'));
	mkdirSync(join(folder, 'tiddlers'));
	writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: ['tiddlywiki/vanilla'] }));
	writeFileSync(join(folder, 'tiddlers', 'plugin.json'), pluginFileText());
	execFileSync(process.execPath, [
		require.resolve('tiddlywiki-oldest/tiddlywiki.js'), folder,
		'--output', join(folder, 'output'),
		'--render', '$:/core/save/all', '[[wiki.html]]', 'text/plain'
	], { stdio: 'pipe' });
	return readFileSync(join(folder, 'output', 'wiki.html'), 'utf8');
}

// The wiki at `url` in a new page of `browser`, with `tiddlers`, once it has saved them to its file.
async function savedWiki(browser, url, width, tiddlers) {
	const page = await browser.newPage({ viewport: { width, height: 1000 }, deviceScaleFactor: 2 });
	// The file picker cannot be automated: it gives a file of the browser's private storage.
	await page.addInitScript(() => {
		window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('wiki.html', { create: true });
	});
	await page.goto(url);
	const choose = page.getByRole('button', { name: 'Choose the wiki file' });
	await choose.waitFor();
	await page.evaluate(tiddlers => tiddlers.forEach(fields => $tw.wiki.addTiddler(fields)), tiddlers);
	await choose.click();
	await page.waitForFunction(status => $tw.wiki.getTiddler(status)?.fields.state === 'ready', STATUS);
	await page.waitForFunction(() => !document.querySelector('.tc-modal-wrapper'));
	return page;
}

// A part of the page as WebP. Chrome encodes it, so that nothing else needs installing.
async function webp(page, clip) {
	const png = await page.screenshot({ clip });
	const data = await page.evaluate(async png => {
		const image = new Image();
		image.src = 'data:image/png;base64,' + png;
		await image.decode();
		const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
		canvas.getContext('2d').drawImage(image, 0, 0);
		return canvas.toDataURL('image/webp', 0.85).split(',')[1];
	}, png.toString('base64'));
	return Buffer.from(data, 'base64');
}

async function settingsShot(browser, url) {
	const page = await savedWiki(browser, url, 1100, []);
	const title = buildPlugin().fields.name;
	await page.evaluate(({ status, settings, title, width }) => {
		$tw.wiki.addTiddler({ title: '$:/config/AnimationDuration', text: '0' }); // the tiddler it closes leaves at once
		$tw.wiki.addTiddler(new $tw.Tiddler($tw.wiki.getTiddler(status), { 'last-saved': new Date(2026, 10, 29, 9, 15) }));
		$tw.wiki.addTiddler({ title, text: `{{${settings}}}` });
		$tw.wiki.addTiddler({ title: '$:/themes/tiddlywiki/vanilla/metrics/tiddlerwidth', text: width + 'px' });
		$tw.wiki.addTiddler({ title: '$:/StoryList', list: $tw.utils.stringifyList([title]) });
	}, { status: STATUS, settings: SETTINGS, title, width: WIDTH });
	const frame = page.locator('.tc-tiddler-frame').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
	await frame.waitFor();
	await page.evaluate(() => document.fonts.ready);
	const box = await frame.boundingBox();
	if (Math.round(box.width) !== WIDTH) {
		throw new Error(`The tiddler is ${box.width}px wide, not ${WIDTH}px`);
	}
	return webp(page, { x: box.x, y: box.y, width: WIDTH, height: HEIGHT });
}

async function conflictShot(browser, url) {
	const page = await savedWiki(browser, url, 2 * CONFLICT_WIDTH, [
		{ title: '$:/config/AnimationDuration', text: '0' }, // the dialog shows at once
		{ title: 'Ideas', text: 'A garden by the river.' },
		{ title: 'Reading list', text: 'The Left Hand of Darkness' }
	]);
	// Another tab saves its changes to the file: TiddlyWiki reads a later store after the others.
	await page.evaluate(async () => {
		const handle = await (await navigator.storage.getDirectory()).getFileHandle('wiki.html');
		const text = await (await handle.getFile()).text();
		const store = JSON.stringify([
			{ title: 'Meeting notes', text: 'Monday: the garden.' },
			{ title: 'Reading list', text: 'The Left Hand of Darkness\nThe Dispossessed' }
		]);
		const writable = await handle.createWritable();
		await writable.write(text.replace('</body>', `<script class="tiddlywiki-tiddler-store" type="application/json">${store}</script></body>`));
		await writable.close();
	});
	// This page changes another tiddler, and saves as after an edit: the dialog shows.
	await page.evaluate(() => {
		$tw.wiki.addTiddler(new $tw.Tiddler($tw.wiki.getTiddler('Ideas'), { text: 'A garden by the river, with a bench.' }));
		$tw.rootWidget.dispatchEvent({ type: 'tm-auto-save-wiki' });
	});
	const dialog = page.locator('.tc-modal');
	await dialog.filter({ hasText: 'Changed in the file:' }).locator('button', { hasText: 'Combine and save' }).waitFor();
	await page.evaluate(() => document.fonts.ready);
	const box = await dialog.boundingBox();
	if (Math.round(box.width) !== CONFLICT_WIDTH) {
		throw new Error(`The dialog is ${box.width}px wide, not ${CONFLICT_WIDTH}px`);
	}
	if (Math.ceil(box.height) !== CONFLICT_HEIGHT) {
		console.warn(`The dialog is ${box.height}px high in these fonts: conflict.webp shows ${CONFLICT_HEIGHT}px of it and below`);
	}
	return webp(page, { x: box.x, y: box.y, width: CONFLICT_WIDTH, height: CONFLICT_HEIGHT });
}

async function takeScreenshots(folder) {
	const html = buildWiki();
	const server = createServer((req, res) => {
		res.writeHead(200, { 'content-type': 'text/html' });
		res.end(req.method === 'HEAD' ? undefined : html);
	}).listen(0, '127.0.0.1');
	await new Promise(resolve => server.once('listening', resolve));
	const browser = await launchChrome();
	try {
		const url = `http://127.0.0.1:${server.address().port}/wiki.html`;
		writeFileSync(join(folder, 'settings.webp'), await settingsShot(browser, url));
		writeFileSync(join(folder, 'conflict.webp'), await conflictShot(browser, url));
	} finally {
		await browser.close();
		server.close();
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const folder = process.argv[2] || fileURLToPath(new URL('../docs/', import.meta.url));
	await takeScreenshots(folder);
	console.log('Wrote settings.webp and conflict.webp in ' + folder);
}
