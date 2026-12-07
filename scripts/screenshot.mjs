// Retake docs/settings.webp, the site's screenshot of the settings, from the compiled plugin
// (`npm run screenshot` compiles first). The settings are shown in a tiddler named after the
// plugin, on the oldest TiddlyWiki, 708px wide, saving to wiki.html, last saved 2026-11-29 09:15.
// The text is in this computer's fonts: Claude's cloud sessions have Inter, as the current one.
//
// Usage: node scripts/screenshot.mjs [FILE]   FILE: docs/settings.webp by default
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
const WIDTH = 708, HEIGHT = 526; // as docs/index.html shows it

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

async function takeScreenshot(file) {
	const html = buildWiki();
	const server = createServer((req, res) => {
		res.writeHead(200, { 'content-type': 'text/html' });
		res.end(req.method === 'HEAD' ? undefined : html);
	}).listen(0, '127.0.0.1');
	await new Promise(resolve => server.once('listening', resolve));
	const browser = await launchChrome();
	try {
		const page = await browser.newPage({ viewport: { width: 1100, height: 1000 }, deviceScaleFactor: 2 });
		// The file picker cannot be automated: it gives a file of the browser's private storage.
		await page.addInitScript(() => {
			window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('wiki.html', { create: true });
		});
		await page.goto(`http://127.0.0.1:${server.address().port}/wiki.html`);
		await page.getByRole('button', { name: 'Choose the wiki file' }).click();
		await page.waitForFunction(status => $tw.wiki.getTiddler(status)?.fields.state === 'ready', STATUS);
		await page.waitForFunction(() => !document.querySelector('.tc-modal-wrapper'));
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
		const png = await page.screenshot({ clip: { x: box.x, y: box.y, width: WIDTH, height: HEIGHT } });
		// Chrome encodes the WebP, so that nothing else needs installing.
		const webp = await page.evaluate(async png => {
			const image = new Image();
			image.src = 'data:image/png;base64,' + png;
			await image.decode();
			const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
			canvas.getContext('2d').drawImage(image, 0, 0);
			return canvas.toDataURL('image/webp', 0.85).split(',')[1];
		}, png.toString('base64'));
		writeFileSync(file, Buffer.from(webp, 'base64'));
	} finally {
		await browser.close();
		server.close();
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const file = process.argv[2] || fileURLToPath(new URL('../docs/settings.webp', import.meta.url));
	await takeScreenshot(file);
	console.log('Wrote ' + file);
}
