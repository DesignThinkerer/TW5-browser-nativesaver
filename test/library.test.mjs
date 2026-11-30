// The demo wiki on the project site, which is also the plugin library: TiddlyWiki asks it for
// new versions of the plugin and of its companion. It is built with the single-file-library
// plugin, and does not hold it.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPlugin, buildDemo, buildSite, pluginFileText, SAVER, FILES } from '../scripts/plugin-files.mjs';
import { PLUGIN } from './harness.mjs';
import { skipWithoutChrome, launchChrome } from './chrome.mjs';

const SITE = 'https://designthinkerer.github.io/TW5-browser-nativesaver/';
const COMPANION = '$:/plugins/theophile.dev/nativesaver-files';
// The plugins the library offers, by title.
const OFFERED = { [PLUGIN]: SAVER, [COMPANION]: FILES };
const root = name => new URL('../' + name, import.meta.url);
const tempFolder = () => mkdtempSync(join(tmpdir(), 'nativesaver-library-'));

// What single-file-library wrote at the top of the file: the plugins, and where each one is.
function readIndex(file) {
	const html = file.toString('utf8');
	const index = JSON.parse(/<script type="application\/json" id="twplib-index">\n([\s\S]*?)\n<\/script>/.exec(html)[1]);
	const shift = Number(/<script data-shift="(\d+)">/.exec(html)[1]);
	return index.data.map(row => {
		const plugin = Object.fromEntries(index.keys.map((key, i) => [key, row[i]]));
		return { ...plugin, start: plugin.start + shift, end: plugin.end + shift };
	});
}

// The tiddlers saved in a single-file wiki.
const storeOf = file => JSON.parse(/<script class="tiddlywiki-tiddler-store" type="application\/json">([\s\S]*?)<\/script>/.exec(file.toString('utf8'))[1]);

describe('the demo wiki, which is the plugin library', () => {
	let library;

	before(() => {
		const file = join(tempFolder(), 'demo.html');
		buildDemo(file);
		library = readFileSync(file);
	}, { timeout: 120000 });

	test('is on the oldest supported TiddlyWiki, with the plugin and a note on installing it', () => {
		const tiddlers = storeOf(library);
		const oldest = JSON.parse(readFileSync(root('node_modules/tiddlywiki-oldest/package.json'), 'utf8')).version;
		assert.equal(tiddlers.find(tiddler => tiddler.title === '$:/core').version, oldest);
		assert.equal(tiddlers.find(tiddler => tiddler.title === PLUGIN).version, buildPlugin().fields.version);
		assert.equal(tiddlers.find(tiddler => tiddler.title === '$:/DefaultTiddlers').text.trim(), 'InstallingPlugin');
		assert.match(tiddlers.find(tiddler => tiddler.title === 'InstallingPlugin').text, /drag and drop/);
	});

	test('does not hold the plugin that makes it a library, so a copy saved from it is a plain wiki', () => {
		const titles = storeOf(library).map(tiddler => tiddler.title);
		assert.deepEqual(titles.filter(title => /single-file-library/.test(title)), []);
		assert.deepEqual(titles.filter(title => title.startsWith('$:/plugins/')).sort(), [PLUGIN, COMPANION].sort());
	});

	test('the plugin points TiddlyWiki at the library on the project site', () => {
		const tiddler = buildPlugin().tiddlers[PLUGIN + '/library'];
		assert.ok(tiddler, 'no library tiddler in the plugin');
		assert.equal(tiddler.tags, '$:/tags/PluginLibrary');
		assert.equal(tiddler.caption, 'HTML Native File System Saver');
		assert.equal(tiddler.url, SITE + 'demo.html?twplib');
		assert.equal(JSON.parse(readFileSync(root('package.json'), 'utf8')).homepage.toLowerCase().includes('designthinkerer/tw5-browser-nativesaver'), true);
	});

	test('lists the plugin and its companion only, with their version', () => {
		const plugins = readIndex(library);
		assert.deepEqual(plugins.map(plugin => plugin.title).sort(), Object.keys(OFFERED).sort());
		for (const plugin of plugins) {
			const { fields } = buildPlugin(OFFERED[plugin.title]);
			assert.equal(plugin.version, fields.version, plugin.title);
			assert.equal(plugin['core-version'], fields['core-version'], plugin.title);
			assert.equal(plugin.text, undefined, 'the index has no plugin text');
		}
	});

	test('the bytes the index names are each plugin, whole', () => {
		for (const { title, start, end } of readIndex(library)) {
			const served = JSON.parse(library.subarray(start, end + 1).toString('utf8'));
			const { fields, tiddlers } = buildPlugin(OFFERED[title]);
			for (const [name, value] of Object.entries(fields)) {
				assert.equal(served[name], value, title + ': ' + name);
			}
			assert.deepEqual(JSON.parse(served.text).tiddlers, tiddlers, title);
			assert.ok(end - start < 200000, 'only the plugin: ' + (end - start) + ' bytes of ' + library.length);
		}
	});

	test('the site that is deployed has the pages of docs/ and the demo, which is built, not committed', () => {
		const site = tempFolder();
		buildSite(site);
		for (const name of ['index.html', 'demo.html', 'browser-nativesaver.json', 'nativesaver-files.json', '.nojekyll']) {
			assert.ok(existsSync(join(site, name)), name + ' is missing');
		}
		assert.deepEqual(readIndex(readFileSync(join(site, 'demo.html'))).map(plugin => plugin.title).sort(), Object.keys(OFFERED).sort());
		assert.ok(!existsSync(root('docs/demo.html')), 'docs/demo.html is committed');
		assert.ok(!existsSync(join(site, 'library.html')), 'one wiki only');
	});

	test('the Pages workflow builds that site on main and deploys it', () => {
		const workflow = readFileSync(root('.github/workflows/pages.yml'), 'utf8');
		assert.match(workflow, /branches: \[main\]/);
		assert.match(workflow, /run: npm run build-site\n/);
		assert.match(workflow, /path: dist\/site\n/);
		assert.match(workflow, /uses: actions\/deploy-pages@/);
		assert.match(JSON.parse(readFileSync(root('package.json'), 'utf8')).scripts['build-site'], /plugin-files\.mjs build-site$/);
	});
});

describe('in Chrome, a wiki on the oldest supported TiddlyWiki', { skip: skipWithoutChrome }, () => {
	let server, browser, origin;
	const requests = []; // what was asked of the library: { range, status, bytes }

	before(async () => {
		// The wiki, and the same as the site will have it once a later version is out.
		const later = plugin => {
			const file = JSON.parse(pluginFileText(plugin));
			file[0].version = '99.0.0';
			return JSON.stringify(file);
		};
		const folder = tempFolder();
		buildDemo(join(folder, 'demo.html'));
		buildDemo(join(folder, 'later.html'), later(SAVER), later(FILES));
		const demo = readFileSync(join(folder, 'demo.html'));
		const library = readFileSync(join(folder, 'later.html'));
		server = createServer((req, res) => {
			const { pathname } = new URL(req.url, 'http://localhost');
			const type = { 'content-type': 'text/html; charset=utf-8' };
			if (!pathname.endsWith('/later.html')) {
				res.writeHead(200, type);
				res.end(demo);
				return;
			}
			// Under /plain/, a server that sends the whole file whatever part is asked for.
			const range = pathname.startsWith('/plain/') ? null : /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
			const body = range ? library.subarray(Number(range[1]), Number(range[2]) + 1) : library;
			requests.push({ range: req.headers.range || '', status: range ? 206 : 200, bytes: body.length });
			res.writeHead(range ? 206 : 200, range
				? { ...type, 'content-range': `bytes ${range[1]}-${range[2]}/${library.length}`, 'content-length': body.length }
				: type);
			res.end(body);
		});
		await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
		origin = `http://127.0.0.1:${server.address().port}`;
		browser = await launchChrome();
	}, { timeout: 180000 });

	after(async () => {
		await browser?.close();
		server?.close();
	});

	// Opens the wiki, loads the library as Control Panel > Plugins does, and installs the plugin
	// called `wanted` from it.
	const updateFrom = async (url, wanted = PLUGIN) => {
		const page = await (await browser.newContext()).newPage();
		await page.goto(origin + '/demo.html');
		await page.waitForFunction(title => window.$tw && $tw.rootWidget && $tw.wiki.getTiddler(title), wanted);
		const before = await page.evaluate(title => $tw.wiki.getTiddler(title).fields.version, wanted);
		await page.evaluate(url => $tw.rootWidget.dispatchEvent({ type: 'tm-load-plugin-library', paramObject: { url, infoTitlePrefix: '$:/temp/RemoteAssetInfo/' } }), url);
		const listed = await page.waitForFunction(([url, title]) => {
			const info = $tw.wiki.getTiddler('$:/temp/RemoteAssetInfo/' + url + '/' + title);
			return info && info.fields.version;
		}, [url, wanted], { timeout: 20000 });
		await page.evaluate(([url, title]) => $tw.rootWidget.dispatchEvent({ type: 'tm-load-plugin-from-library', paramObject: { url, title } }), [url, wanted]);
		await page.waitForFunction(title => $tw.wiki.getTiddler(title).fields.version === '99.0.0', wanted, { timeout: 20000 });
		const result = {
			before,
			listed: await listed.jsonValue(),
			tiddlers: await page.evaluate(title => Object.keys(JSON.parse($tw.wiki.getTiddler(title).fields.text).tiddlers).length, wanted)
		};
		await page.context().close();
		return result;
	};

	test('finds the later version in the library and installs it, fetching only that part of the file', async () => {
		requests.length = 0;
		const result = await updateFrom(origin + '/later.html?twplib');
		assert.notEqual(result.before, '99.0.0');
		assert.equal(result.listed, '99.0.0', 'the version the library offers');
		assert.equal(result.tiddlers, Object.keys(buildPlugin().tiddlers).length);
		const parts = requests.filter(request => request.status === 206);
		assert.equal(parts.length, 1, JSON.stringify(requests));
		assert.ok(parts[0].bytes < 200000, 'only the plugin: ' + parts[0].bytes + ' bytes');
	});

	test('also from a server that does not send parts of a file', async () => {
		const result = await updateFrom(origin + '/plain/later.html?twplib');
		assert.equal(result.tiddlers, Object.keys(buildPlugin().tiddlers).length);
	});

	test('finds and installs the later version of the companion in the same way', async () => {
		requests.length = 0;
		const result = await updateFrom(origin + '/later.html?twplib', COMPANION);
		assert.notEqual(result.before, '99.0.0');
		assert.equal(result.listed, '99.0.0', 'the version the library offers');
		assert.equal(result.tiddlers, Object.keys(buildPlugin(FILES).tiddlers).length);
		const parts = requests.filter(request => request.status === 206);
		assert.equal(parts.length, 1, JSON.stringify(requests));
		assert.ok(parts[0].bytes < 30000, 'only the companion: ' + parts[0].bytes + ' bytes');
	});
});
