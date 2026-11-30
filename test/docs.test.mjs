// The GitHub Pages site: the landing page and the plugin download in docs/, and the demo wiki
// built with them.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSite, pluginFileText, FILES } from '../scripts/plugin-files.mjs';
import { skipWithoutChrome, launchChrome } from './chrome.mjs';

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

	test('index.html offers the companion, with no version of its own to set', () => {
		const html = indexHtml();
		assert.match(html, /<a href="nativesaver-files\.json" download>/);
		// It is named where the page says what the plugin does, with a link to its section.
		const features = html.slice(html.indexOf('<h2 id="features">'), html.indexOf('<section aria-labelledby="browsers">'));
		assert.match(features, /<dt>[^<]*companion plugin[^<]*<\/dt>/);
		assert.match(features, /Native Saver Files[^<]*<a href="#files">/);
		assert.equal(html.split(info.version).length - 1, 3, 'the download\'s name and two "Version"');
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
		for (const ref of refs) {
			assert.ok(existsSync(join(site(), ref)), ref + ' is not on the site');
		}
	});
});

const TYPES = {
	'.html': 'text/html; charset=utf-8', '.json': 'application/json', '.woff2': 'font/woff2',
	'.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain'
};

describe('the site in Chrome', { skip: skipWithoutChrome }, () => {
	let server, origin, browser;

	before(async () => {
		const folder = site();
		server = createServer((req, res) => {
			const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
			const file = join(folder, path.endsWith('/') ? path + 'index.html' : path);
			if (!file.startsWith(folder) || !existsSync(file)) {
				res.writeHead(404).end();
				return;
			}
			res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
			res.end(readFileSync(file));
		});
		await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
		origin = `http://127.0.0.1:${server.address().port}`;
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
		await page.goto(origin + '/');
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
		const href = await page.getByRole('link', { name: 'Native Saver Files' }).getAttribute('href');
		const plugin = await page.evaluate(async href => (await fetch(href)).json(), href);
		assert.equal(plugin[0].title, '$:/plugins/theophile.dev/nativesaver-files');
		assert.equal(plugin[0].version, info.version);
		await page.close();
	});
});
