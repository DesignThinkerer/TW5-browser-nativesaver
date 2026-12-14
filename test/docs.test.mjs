// The GitHub Pages site: the landing page and the plugin download in docs/, the demo wiki built
// with them, and the loader.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSite, pluginFileText, FILES, TIDDLERS } from '../scripts/plugin-files.mjs';
import { serveSite, SITE_PATH } from '../scripts/serve-site.mjs';
import { skipWithoutChrome, launchChrome, canRestoreHandles } from './chrome.mjs';

const docsDir = fileURLToPath(new URL('../docs/', import.meta.url));
const docs = name => join(docsDir, name);
const info = JSON.parse(readFileSync(new URL('../src/plugin.info', import.meta.url), 'utf8'));
const indexHtml = () => readFileSync(docs('index.html'), 'utf8');

// The site as it is deployed, built once: docs/ and the demo wiki.
let siteDir;
const site = () => siteDir || (buildSite(siteDir = mkdtempSync(join(tmpdir(), 'nativesaver-site-'))), siteDir);

describe('docs/ files', () => {
	test('browser-nativesaver.json is the current plugin file', () => {
		assert.equal(readFileSync(docs('browser-nativesaver.json'), 'utf8'), pluginFileText());
	});

	test('nativesaver-files.json is the current file of the companion plugin', () => {
		assert.equal(readFileSync(docs('nativesaver-files.json'), 'utf8'), pluginFileText(FILES));
	});

	test('nativesaver-tiddlers.json is the current file of the tiddler files plugin', () => {
		assert.equal(readFileSync(docs('nativesaver-tiddlers.json'), 'utf8'), pluginFileText(TIDDLERS));
	});

	test('index.html gives the tiddler files plugin a section of its own, after the companion\'s, and names it at the top', () => {
		const html = indexHtml();
		// In the plugin's choice, at the top, after the companion, with a link to its section.
		const plugin = html.slice(html.indexOf('<h2 id="plugin">'), html.indexOf('href="browser-nativesaver.json"'));
		assert.match(plugin, /moves images out of the wiki file\. <a href="#tiddlers">Native Saver Tiddlers<\/a> saves each tiddler to a file\./);
		const at = section => html.indexOf(`<section aria-labelledby="${section}">`);
		assert.ok(at('files') < at('tiddlers') && at('tiddlers') < at('browsers'), 'after the companion\'s section');
		assert.doesNotMatch(html.slice(at('files'), at('tiddlers')), /nativesaver-tiddlers/, 'no longer a line of the companion\'s section');
		const section = html.slice(at('tiddlers'), at('browsers'));
		assert.match(section, /<h2 id="tiddlers">A file for each tiddler<\/h2>/);
		assert.match(section, /An optional plugin, <a href="nativesaver-tiddlers\.json" download>Native Saver Tiddlers<\/a>, saves each tiddler to a file of its own beside the wiki\./);
		// Not for every wiki: for those who need the files. It no longer presents its saves as a gain.
		assert.match(section, /beside the wiki\. Use it only if you need separate files, e\.g\. for Git or sync tools\. It is experimental/);
		assert.doesNotMatch(section, /A save writes only what changed/);
		// What a user must know before installing it: experimental, and off until selected.
		assert.match(section, /It is experimental, and off until you select it in its settings\./);
		assert.match(section, /"Get more plugins" offers it; the <a href="demo\.html">demo<\/a> has it\./);
		assert.equal(html.split('nativesaver-tiddlers.json').length - 1, 1, 'one download link');
	});

	test('index.html offers the companion, with no version of its own to set', () => {
		const html = indexHtml();
		assert.match(html, /<a href="nativesaver-files\.json" download>/);
		// It is named in the plugin's choice, at the top, with a link to its section, which comes
		// right after what the plugin does.
		const plugin = html.slice(html.indexOf('<h2 id="plugin">'), html.indexOf('href="browser-nativesaver.json"'));
		assert.match(plugin, /<a href="#files">Native Saver Companion<\/a> moves images out of the wiki file\./);
		const at = section => html.indexOf(`<section aria-labelledby="${section}">`);
		assert.ok(at('features') < at('files') && at('files') < at('browsers'), 'the companion\'s section, after what the plugin does');
		assert.equal(html.split(info.version).length - 1, 3, 'the download\'s name and two "Version"');
	});

	test('the site has the loader at loader/, and its 404.html at the root, the only one GitHub Pages uses', () => {
		const loader = name => readFileSync(new URL('../loader/' + name, import.meta.url), 'utf8');
		for (const name of ['index.html', 'sw.js', 'icon.svg']) {
			assert.equal(readFileSync(join(site(), 'loader', name), 'utf8'), loader(name), name);
		}
		assert.equal(existsSync(join(site(), 'loader', '404.html')), false);
		assert.match(readFileSync(join(site(), '404.html'), 'utf8'), /<title>Wiki loader<\/title>/);
	});

	test('the three pages of the loader share one stylesheet, with the site\'s colours and fonts', () => {
		const loader = name => readFileSync(new URL('../loader/' + name, import.meta.url), 'utf8');
		const styles = html => [...html.matchAll(/<style>\n([\s\S]*?)<\/style>/g)].map(match => match[1]);
		const [shared] = styles(loader('404.html'));
		assert.match(shared, /--link: #2f50c2;/);
		assert.match(shared, /"Atkinson Hyperlegible Next", system-ui/);
		// index.html: the font, the shared stylesheet, then its own rules.
		const [font, index] = styles(loader('index.html'));
		assert.match(font, /@font-face[\s\S]*url\("\.\.\/fonts\/atkinson-hyperlegible-next-latin-wght-normal\.woff2"\)/);
		assert.ok(index.startsWith(shared), 'index.html starts with the shared stylesheet');
		// The service worker's pages, e.g. "Not found" and the access page: the same.
		const [workerFont, worker] = styles(loader('sw.js'));
		assert.match(workerFont, /@font-face[\s\S]*\.\.\/fonts\//);
		assert.equal(worker, shared);
	});

	test('index.html offers the loader first, then the plugin, each with what sets it apart', () => {
		const html = indexHtml();
		const start = html.indexOf('<section class="hero"');
		const hero = html.slice(start, html.indexOf('</section>', start));
		const loader = hero.indexOf('href="loader/"');
		const plugin = hero.indexOf('href="browser-nativesaver.json"');
		assert.ok(loader > 0 && plugin > loader, 'the loader, then the plugin, at the top of the page');
		assert.match(hero, /<h2 id="loader">Wiki loader <small>Nothing to install<\/small><\/h2>/);
		assert.match(hero, /<h2 id="plugin">Plugin <small>Inside your wiki<\/small><\/h2>/);
		// The loader's warning, beside its button.
		assert.match(hero.slice(loader, plugin), /Install only plugins you trust/);
		// A visitor without a wiki starts there too: the loader creates one.
		assert.match(hero, /<p>Select a folder, for your wiki or a new one: it opens at an address of its own, with lasting access\.<\/p>/);
	});

	test('index.html gives the loader its steps beside the plugin\'s, and says which of the two has each feature', () => {
		const html = indexHtml();
		const start = html.slice(html.indexOf('<section aria-labelledby="start">'), html.indexOf('<section aria-labelledby="features">'));
		assert.match(start, /<h3 id="use">Use the loader<\/h3>\s*<ol class="steps">/);
		assert.ok(start.indexOf('id="use"') < start.indexOf('id="install"'), 'the loader\'s steps first');
		assert.match(start, /<h3 id="install">Install the plugin<\/h3>\s*<ol class="steps">/);
		const features = html.slice(html.indexOf('<section aria-labelledby="features">'), html.indexOf('<section aria-labelledby="conflicts">'));
		assert.match(features, /<h2 id="features">What they do<\/h2>/);
		const who = [...features.matchAll(/<dt>[^<]+<small>([^<]+)<\/small><\/dt>/g)].map(match => match[1]);
		assert.deepEqual(who, ['both', 'loader; plugin over http(s)', 'both', 'plugin over http(s)', 'plugin', 'plugin']);
		// What the plugin does by default, and the page did not say: tabs in sync, backups compressed.
		assert.match(features, /<dt>Keep open tabs in sync <small>plugin over http\(s\)<\/small><\/dt>\s*<dd>An edit shows in the other tabs\.<\/dd>/);
		assert.match(features, /<dd>If you want them, in the loader too: one every 10 minutes at most, 20 kept, compressed\.<\/dd>/);
	});

	test('index.html shows what the plugin does with changes made elsewhere, with its dialog', () => {
		const html = indexHtml();
		const start = html.indexOf('<section aria-labelledby="conflicts">');
		assert.ok(start > html.indexOf('<section aria-labelledby="features">') && start < html.indexOf('<section aria-labelledby="files">'), 'after what they do');
		const section = html.slice(start, html.indexOf('</section>', start));
		assert.match(section, /<h2 id="conflicts">Changes made elsewhere<\/h2>/);
		assert.match(section, /"Combine and save"/);
		assert.match(section, /"Replace"/);
		// The screenshot that scripts/screenshot.mjs takes, described for those who do not see it.
		const [, alt] = section.match(/<img src="conflict\.webp" width="640" height="370" loading="lazy" alt="([^"]+)">/);
		assert.match(alt, /Changed in the file: Meeting notes \(new\), Reading list\. Changed on this page: Ideas\./);
	});

	test('index.html stays short, since people read about a fifth of a page: under 60% of its 948 words of 0.39.0', () => {
		const text = indexHtml().replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ');
		const words = text.split(/\s+/).filter(Boolean).length;
		// 560 words, and for the tiddler files plugin the 9 that name it at the top and the 59 of
		// its section.
		assert.ok(words <= 628, `${words} words`);
	});

	test('Jekyll is turned off, so GitHub Pages serves every file as is', () => {
		assert.ok(existsSync(docs('.nojekyll')));
	});

	test('index.html has the metadata a project page needs', () => {
		const html = indexHtml();
		assert.match(html, /^<!doctype html>/i);
		assert.match(html, /<html lang="en">/);
		assert.match(html, /<title>[^<]{10,}<\/title>/);
		assert.match(html, /<meta name="description" content="[^"]{40,}">/);
		assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
		assert.match(html, /<meta name="color-scheme" content="light dark">/);
	});

	test('index.html shows the current plugin version', () => {
		assert.ok(indexHtml().includes(info.version), 'version ' + info.version + ' not on the page');
	});

	test('every local link, image and font in index.html exists', () => {
		const refs = [...indexHtml().matchAll(/(?:href|src|srcset)="([^"#?]+)[^"]*"|url\(["']?([^"')]+)["']?\)/g)]
			.map(match => match[1] || match[2])
			.filter(ref => !/^(?:https?:|mailto:|data:)/.test(ref))
			.flatMap(ref => ref.split(',').map(part => part.trim().split(/\s+/)[0]));
		assert.ok(refs.length >= 4, 'expected local links to the demo, the plugin, fonts and images');
		assert.ok(refs.includes('demo.html'), 'no link to the demo');
		assert.ok(refs.includes('loader/'), 'no link to the loader');
		for (const ref of refs) {
			assert.ok(existsSync(join(site(), ref)), ref + ' is not on the site');
		}
	});
});

// The site's path, as GitHub Pages serves this repository's site: /TW5-browser-nativesaver/.
const BASE = SITE_PATH;

describe('scripts/serve-site.mjs', () => {
	test('serves the site as GitHub Pages does: under its path, a folder at its address, 404.html elsewhere, and a part of a file', async () => {
		const server = await serveSite({ folder: site() });
		const at = path => `http://127.0.0.1:${server.address().port}${path}`;
		try {
			const home = await fetch(at(BASE));
			assert.equal(home.status, 200);
			assert.equal(await home.text(), readFileSync(join(site(), 'index.html'), 'utf8'));
			assert.equal((await fetch(at(BASE.slice(0, -1)), { redirect: 'manual' })).headers.get('location'), BASE);
			assert.equal((await fetch(at(BASE + 'loader'), { redirect: 'manual' })).headers.get('location'), BASE + 'loader/');
			const missing = await fetch(at(BASE + 'loader/w/notes/notes.html'));
			assert.equal(missing.status, 404);
			assert.equal(await missing.text(), readFileSync(join(site(), '404.html'), 'utf8'));
			assert.equal((await fetch(at('/elsewhere/'))).status, 404);
			// A part, as "Get more plugins" reads the library.
			const demo = readFileSync(join(site(), 'demo.html'));
			const part = await fetch(at(BASE + 'demo.html'), { headers: { range: 'bytes=10-19' } });
			assert.equal(part.status, 206);
			assert.equal(part.headers.get('content-range'), `bytes 10-19/${demo.length}`);
			assert.deepEqual(Buffer.from(await part.arrayBuffer()), demo.subarray(10, 20));
			assert.equal((await fetch(at(BASE + 'demo.html'), { headers: { range: `bytes=${demo.length}-` } })).status, 416);
			assert.equal((await fetch(at(BASE + 'demo.html'), { headers: { range: 'bytes=0-1,5-6' } })).status, 200, 'several parts: the whole file');
		} finally {
			server.close();
		}
	});
});

describe('the site in Chrome', { skip: skipWithoutChrome }, () => {
	let server, origin, siteAddress, browser;
	const requests = [];

	before(async () => {
		// As GitHub Pages serves it.
		server = await serveSite({ folder: site(), onRequest: (method, path) => requests.push(method + ' ' + path) });
		origin = `http://127.0.0.1:${server.address().port}`;
		siteAddress = origin + BASE;
		browser = await launchChrome();
	}, { timeout: 120000 });

	after(async () => {
		await browser?.close();
		server?.close();
	});

	const open = async width => {
		const page = await browser.newPage({ viewport: { width, height: 900 } });
		const problems = [];
		page.on('pageerror', error => problems.push(error.message));
		page.on('console', message => message.type() === 'error' && problems.push(message.text()));
		page.on('requestfailed', request => problems.push('failed: ' + request.url()));
		page.on('response', response => response.status() >= 400 && problems.push(response.status() + ': ' + response.url()));
		await page.goto(siteAddress);
		await page.evaluate(() => document.fonts.ready);
		return { page, problems };
	};

	test('loads without errors and uses its own fonts', async () => {
		const { page, problems } = await open(1280);
		assert.deepEqual(problems, []);
		const fonts = await page.evaluate(() => [...document.fonts].filter(font => font.status === 'loaded').map(font => font.family));
		assert.ok(fonts.some(family => /Atkinson Hyperlegible Next/.test(family)), 'body font not loaded: ' + fonts);
		await page.close();
	});

	test('fits a 320 px wide screen without scrolling sideways', async () => {
		const { page } = await open(320);
		const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
		assert.equal(overflow, 0);
		await page.close();
	});

	test('the hero save button adds a copy with the download saver and updates the file with the plugin', async () => {
		const { page } = await open(1280);
		const count = side => page.locator(`[data-folder="${side}"] li`).count();
		const before = { downloads: await count('downloads'), plugin: await count('plugin') };
		await page.getByRole('button', { name: 'Save changes' }).click();
		assert.equal(await count('downloads'), before.downloads + 1);
		assert.equal(await count('plugin'), before.plugin);
		assert.match(await page.locator('[data-folder="plugin"]').innerText(), /just now/);
		assert.match(await page.locator('[role="status"]').innerText(), /\S/, 'the change is announced');
		await page.close();
	});

	test('the download link gets the plugin file and the demo opens a wiki with the plugin', async () => {
		const { page } = await open(1280);
		const href = await page.getByRole('link', { name: /Download the plugin/ }).first().getAttribute('href');
		const plugin = await page.evaluate(async href => (await fetch(href)).json(), href);
		assert.equal(plugin[0].version, info.version);
		await page.getByRole('link', { name: /Try it/ }).first().click();
		await page.waitForFunction(() => window.$tw && $tw.wiki && $tw.wiki.getTiddler('$:/plugins/slaymaker1907/browser-nativesaver'));
		await page.close();
	});

	test('the companion\'s link gets its plugin file, of the same version', async () => {
		const { page } = await open(1280);
		const section = page.locator('section', { has: page.getByRole('heading', { name: 'Images outside the wiki' }) });
		const href = await section.getByRole('link', { name: 'Native Saver Companion' }).getAttribute('href');
		const plugin = await page.evaluate(async href => (await fetch(href)).json(), href);
		assert.equal(plugin[0].title, '$:/plugins/theophile.dev/nativesaver-files');
		assert.equal(plugin[0].version, info.version);
		await page.close();
	});

	test('the link of the tiddler files plugin gets its plugin file, of the same version', async () => {
		const { page } = await open(1280);
		// The link at the top goes to the section, whose link is the plugin file.
		assert.equal(await page.locator('.hero').getByRole('link', { name: 'Native Saver Tiddlers' }).getAttribute('href'), '#tiddlers');
		const section = page.locator('section', { has: page.getByRole('heading', { name: 'A file for each tiddler' }) });
		const href = await section.getByRole('link', { name: 'Native Saver Tiddlers' }).getAttribute('href');
		const plugin = await page.evaluate(async href => (await fetch(href)).json(), href);
		assert.equal(plugin[0].title, '$:/plugins/theophile.dev/nativesaver-tiddlers');
		assert.equal(plugin[0].version, info.version);
		assert.equal(plugin[0].stability, 'STABILITY_1_EXPERIMENTAL');
		await page.close();
	});

	test('the first screen shows "Open the loader", "Download the plugin", the companion and the tiddler files plugin, on a laptop and on a phone', async () => {
		for (const [width, height] of [[1366, 768], [390, 844]]) {
			const page = await browser.newPage({ viewport: { width, height } });
			await page.goto(siteAddress);
			await page.evaluate(() => document.fonts.ready);
			for (const name of ['Open the loader', 'Download the plugin', 'Native Saver Companion', 'Native Saver Tiddlers']) {
				const bottom = await page.locator('.hero').getByRole('link', { name }).evaluate(link => link.getBoundingClientRect().bottom);
				assert.ok(bottom <= height, `"${name}" ends at ${Math.round(bottom)} px, below the first screen of ${width}×${height}`);
			}
			await page.close();
		}
	});

	test('"Open the loader" opens the loader', async () => {
		const { page, problems } = await open(1280);
		await page.getByRole('link', { name: 'Open the loader' }).click();
		await page.waitForURL(siteAddress + 'loader/');
		assert.equal(await page.title(), 'Wiki loader');
		assert.deepEqual(problems, []);
		await page.close();
	});

	test('an address with no page gets the loader\'s 404.html, which links to the loader', async () => {
		const page = await browser.newPage();
		const response = await page.goto(siteAddress + 'nothing.html');
		assert.equal(response.status(), 404);
		await page.waitForFunction(() => document.getElementById('title').textContent === 'Not found');
		assert.equal(await page.textContent('#text'), 'The site has no page at this address');
		assert.equal(await page.$eval('#loader', link => link.href), siteAddress + 'loader/');
		await page.close();
	});

	test('the loader at loader/ opens a wiki, which comes back after a hard reload, and its service worker stays in loader/', async t => {
		if (!await canRestoreHandles(launchChrome, origin)) {
			t.skip('this Chrome closes the page when reading a file handle from IndexedDB');
			return;
		}
		const page = await browser.newPage();
		assert.equal((await page.goto(siteAddress + 'loader/')).status(), 200);
		await page.evaluate(() => Promise.race([
			navigator.serviceWorker.ready,
			new Promise((resolve, reject) => setTimeout(() => reject(new Error('the service worker did not start')), 10000))
		]).then(() => true));
		// The folder picker gives a folder of the private file system.
		await page.evaluate(async () => {
			const notes = await (await navigator.storage.getDirectory()).getDirectoryHandle('notes', { create: true });
			const writable = await (await notes.getFileHandle('notes.html', { create: true })).createWritable();
			await writable.write('<!doctype html><title>Notes</title><p id="note">From the folder</p>');
			await writable.close();
			window.showDirectoryPicker = async () => notes;
		});
		await page.click('button:has-text("Select a folder")');
		await page.waitForSelector('#add', { state: 'visible' });
		assert.equal(await page.inputValue('#name'), 'notes');
		await page.click('#add button[type="submit"]');
		await page.waitForSelector('#wikis li a');
		const wiki = siteAddress + 'loader/w/notes/notes.html';
		assert.equal(await page.$eval('#wikis li a', link => link.href), wiki);

		await page.goto(wiki);
		assert.equal(await page.textContent('#note'), 'From the folder');
		requests.length = 0;
		const session = await page.context().newCDPSession(page);
		await session.send('Page.reload', { ignoreCache: true });
		await session.detach();
		await page.waitForFunction(() => document.getElementById('note'));
		assert.equal(page.url(), wiki);
		assert.deepEqual(requests.filter(line => line.includes('/w/')), ['GET ' + new URL(wiki).pathname], 'the host answered once, with 404.html');

		await page.goto(siteAddress);
		assert.deepEqual(await page.evaluate(async () => [navigator.serviceWorker.controller, (await navigator.serviceWorker.getRegistration()) || null]), [null, null]);
		await page.close();
	});
});
