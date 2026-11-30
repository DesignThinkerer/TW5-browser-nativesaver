// The demo wiki on the project site, which is also the plugin library: TiddlyWiki asks it for
// new versions of the plugin and of its companion. It is built with the single-file-library
// plugin, and does not hold it. It has the File Uploads plugin, so that moving files out of the
// wiki can be tried in a copy of it, and offers it: the companion is its sub-plugin.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPlugin, buildDemo, buildSite, pluginFileText, SAVER, FILES } from '../scripts/plugin-files.mjs';
import { PLUGIN } from './harness.mjs';
import { skipWithoutChrome, launchChrome } from './chrome.mjs';

const SITE = 'https://designthinkerer.github.io/TW5-browser-nativesaver/';
const COMPANION = '$:/plugins/theophile.dev/nativesaver-files';
const UPLOADS = '$:/plugins/commons/file-uploads';
// The plugins the library offers, by title, as TiddlyWiki has them: the two built here, and
// File Uploads as it is committed.
const uploadsFile = () => JSON.parse(readFileSync(root('demo/tiddlers/file-uploads.json'), 'utf8'))[0];
const OFFERED = {
	[PLUGIN]: () => buildPlugin(SAVER),
	[COMPANION]: () => buildPlugin(FILES),
	[UPLOADS]: () => {
		const { text, ...fields } = uploadsFile();
		return { fields, tiddlers: JSON.parse(text).tiddlers };
	}
};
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
		assert.deepEqual(tiddlers.find(tiddler => tiddler.title === '$:/DefaultTiddlers').text.trim().split('\n'), ['InstallingPlugin', '[[Files beside the wiki]]']);
		assert.match(tiddlers.find(tiddler => tiddler.title === 'InstallingPlugin').text, /drag and drop/);
	});

	test('has File Uploads as its author publishes it, set up for the companion', () => {
		// File Uploads 0.1.8 by Saq Imtiaz, from https://saqimtiaz.github.io/SQPL/: the same as
		// plugins/file-uploads in https://github.com/saqimtiaz/tw5-file-uploads (BSD-3-Clause).
		const file = readFileSync(root('demo/tiddlers/file-uploads.json'));
		assert.equal(createHash('sha256').update(file).digest('hex'), 'f12221b54d0db23c72940e7cb689fe237317aa48e7fb9e12225c9562e8ec3303', 'the copy was changed');
		const tiddlers = storeOf(library);
		const uploads = tiddlers.find(tiddler => tiddler.title === UPLOADS);
		assert.equal(uploads.version, '0.1.8');
		assert.equal(uploads.author, 'Saq Imtiaz');
		// Exactly: File Uploads' button compares the text as it is.
		const text = title => (tiddlers.find(tiddler => tiddler.title === title) || { text: '' }).text;
		// The companion's uploader, and no uploads on File Uploads' own initiative: see companion/startup.ts.
		assert.match(buildPlugin(FILES).tiddlers[COMPANION + '/uploader.js'].text, /exports\.name = "nativesaver";/);
		assert.equal(text('$:/config/fileUploader'), 'nativesaver');
		assert.equal(text('$:/config/fileUploads/uploadsEnabled'), 'no');
	});

	test('says how to try moving files out, in a copy opened from its folder', () => {
		const note = storeOf(library).find(tiddler => tiddler.title === 'Files beside the wiki').text;
		assert.match(note, /"Keep backups"/);
		assert.match(note, /`demo\.html`/);
		assert.match(note, /File Uploads is by Saq Imtiaz/);
		assert.match(note, /\[\[readme\|\$:\/plugins\/theophile\.dev\/nativesaver-files\]\]/);
		// It shows the two plugins as the note on installing shows the saver.
		const shown = title => storeOf(library).find(tiddler => tiddler.title === title).text;
		assert.match(shown('InstallingPlugin'), /\$:\/core\/ui\/Components\/plugin-info/);
		assert.match(note, /\$:\/core\/ui\/Components\/plugin-info/);
		assert.ok(note.includes('[[' + COMPANION + ']] [[' + UPLOADS + ']]'), 'the companion, then File Uploads');
	});

	test('does not hold the plugin that makes it a library, so a copy saved from it is a plain wiki', () => {
		const titles = storeOf(library).map(tiddler => tiddler.title);
		assert.deepEqual(titles.filter(title => /single-file-library/.test(title)), []);
		assert.deepEqual(titles.filter(title => title.startsWith('$:/plugins/')).sort(), [PLUGIN, COMPANION, UPLOADS].sort());
	});

	test('the plugin points TiddlyWiki at the library on the project site', () => {
		const tiddler = buildPlugin().tiddlers[PLUGIN + '/library'];
		assert.ok(tiddler, 'no library tiddler in the plugin');
		assert.equal(tiddler.tags, '$:/tags/PluginLibrary');
		assert.equal(tiddler.caption, 'HTML Native File System Saver');
		assert.equal(tiddler.url, SITE + 'demo.html?twplib');
		assert.equal(JSON.parse(readFileSync(root('package.json'), 'utf8')).homepage.toLowerCase().includes('designthinkerer/tw5-browser-nativesaver'), true);
	});

	test('lists the plugin, its companion and File Uploads only, with their version', () => {
		const plugins = readIndex(library);
		assert.deepEqual(plugins.map(plugin => plugin.title).sort(), Object.keys(OFFERED).sort());
		for (const plugin of plugins) {
			const { fields } = OFFERED[plugin.title]();
			assert.equal(plugin.version, fields.version, plugin.title);
			assert.equal(plugin['core-version'], fields['core-version'], plugin.title);
			assert.equal(plugin.text, undefined, 'the index has no plugin text');
		}
		assert.equal(plugins.find(plugin => plugin.title === UPLOADS).version, '0.1.8');
	});

	test('lists the companion as a sub-plugin of File Uploads, so that installing it installs the three', () => {
		const companion = readIndex(library).find(plugin => plugin.title === COMPANION);
		// TiddlyWiki installs a plugin's parent and its dependents with it, from the same library.
		assert.equal(companion['parent-plugin'], UPLOADS);
		assert.equal(companion.dependents, PLUGIN);
	});

	test('the bytes the index names are each plugin, whole', () => {
		for (const { title, start, end } of readIndex(library)) {
			const served = JSON.parse(library.subarray(start, end + 1).toString('utf8'));
			const { fields, tiddlers } = OFFERED[title]();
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
		// A wiki with no plugin, on the oldest supported TiddlyWiki.
		const tiddlywiki = createRequire(import.meta.url).resolve('tiddlywiki-oldest/tiddlywiki.js');
		execFileSync(process.execPath, [
			tiddlywiki, join(dirname(tiddlywiki), 'editions', 'empty'),
			'--output', folder, '--rendertiddler', '$:/core/save/all', 'empty.html', 'text/plain'
		], { stdio: 'pipe' });
		const demo = readFileSync(join(folder, 'demo.html'));
		const empty = readFileSync(join(folder, 'empty.html'));
		const library = readFileSync(join(folder, 'later.html'));
		server = createServer((req, res) => {
			const { pathname } = new URL(req.url, 'http://localhost');
			const type = { 'content-type': 'text/html; charset=utf-8' };
			if (pathname.endsWith('/empty.html')) {
				res.writeHead(200, type);
				res.end(empty);
				return;
			}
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

	test('opened from the website, the demo keeps a large image in the wiki, without an alert', async () => {
		const page = await (await browser.newContext()).newPage();
		const problems = [];
		page.on('pageerror', error => problems.push(error.message));
		await page.goto(origin + '/demo.html');
		await page.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.uploadHandler);
		// As an imported image: File Uploads' filter takes binary tiddlers of 100 kB and more.
		await page.evaluate(() => $tw.wiki.addTiddler({ title: 'photo.png', type: 'image/png', text: 'iVBORw0KGgo' + 'A'.repeat(120000) }));
		await page.waitForTimeout(1200);
		const after = await page.evaluate(() => ({
			text: $tw.wiki.getTiddlerText('photo.png').length,
			moved: $tw.wiki.getTiddler('photo.png').fields._canonical_uri || null,
			alerts: $tw.wiki.filterTiddlers('[prefix[$:/temp/alerts/]get[text]]'),
			uploader: $tw.wiki.getTiddlerText('$:/config/fileUploader'),
			busy: $tw.uploadHandler.isDirty()
		}));
		assert.deepEqual(after, { text: 120011, moved: null, alerts: [], uploader: 'nativesaver', busy: false });
		assert.deepEqual(problems, []);
		await page.context().close();
	});

	test('the note on moving files out shows its two plugins, as the note on installing shows the saver', async () => {
		const page = await (await browser.newContext()).newPage();
		await page.goto(origin + '/demo.html');
		await page.waitForFunction(() => window.$tw && $tw.rootWidget && document.querySelector('[data-tiddler-title="Files beside the wiki"] .tc-plugin-info'));
		// The plugins shown in a tiddler of the story: the line under each one's name is its title.
		const shown = title => page.evaluate(title => [...document.querySelectorAll('[data-tiddler-title="' + title + '"] .tc-plugin-info')]
			.map(plugin => plugin.querySelector('h2').textContent.trim()), title);
		assert.deepEqual(await shown('InstallingPlugin'), [PLUGIN]);
		assert.deepEqual(await shown('Files beside the wiki'), [COMPANION, UPLOADS]);
		// Each opens on its own.
		await page.evaluate(() => document.querySelectorAll('.tc-modal-wrapper, .tc-modal-backdrop').forEach(node => node.remove()));
		await page.click('[data-tiddler-title="Files beside the wiki"] .tc-plugin-info >> nth=0 >> .tc-btn-dropdown');
		await page.waitForSelector('[data-tiddler-title="Files beside the wiki"] .tc-plugin-info-dropdown');
		assert.equal(await page.locator('[data-tiddler-title="Files beside the wiki"] .tc-plugin-info-dropdown').count(), 1);
		assert.match(await page.locator('[data-tiddler-title="Files beside the wiki"] .tc-plugin-info-dropdown').innerText(), /Moves images and other files out of the wiki/);
		await page.context().close();
	});

	test('in a wiki without the plugins, "Get more plugins" lists the companion under File Uploads, and installing it installs the three', async () => {
		const page = await (await browser.newContext()).newPage();
		const problems = [];
		page.on('pageerror', error => problems.push(error.message));
		await page.goto(origin + '/empty.html');
		await page.waitForFunction(() => window.$tw && $tw.rootWidget);
		assert.equal(await page.evaluate(() => $tw.version), '5.2.2');
		const installed = () => page.evaluate(() => $tw.wiki.filterTiddlers('[plugin-type[plugin]] -[[$:/core]] +[sort[]]'));
		assert.deepEqual(await installed(), []);
		// The library, as the saver's own tiddler names it on the project site.
		await page.evaluate(url => {
			$tw.wiki.addTiddler({ title: 'Library', tags: '$:/tags/PluginLibrary', caption: 'Library under test', url });
			$tw.modal.display('$:/core/ui/ControlPanel/Modals/AddPlugins');
		}, origin + '/demo.html?twplib');
		await page.click('.tc-modal-body .tc-tab-buttons button:has-text("Library under test")');
		await page.click('.tc-modal-body .tc-btn-big-green:visible');
		const listing = '.tc-modal-body .tc-plugin-library-listing';
		await page.waitForSelector(listing + ' .tc-plugin-info');
		// At the top: File Uploads and the saver. The line under each name is the plugin's title.
		const titles = selector => page.evaluate(selector => [...document.querySelectorAll(selector)].map(plugin => plugin.querySelector('h2').textContent.trim()), selector);
		assert.deepEqual((await titles(listing + ' > .tc-plugin-info')).sort(), [UPLOADS, PLUGIN].sort());
		// Under File Uploads: its sub-plugin, the companion.
		assert.match(await page.textContent(listing + ' .tc-plugin-info-sub-plugin-indicator'), /With 1 sub-plugins available/);
		await page.click(listing + ' .tc-plugin-info-sub-plugin-indicator button');
		await page.waitForSelector(listing + ' .tc-plugin-info-sub-plugins .tc-plugin-info');
		assert.deepEqual(await titles(listing + ' .tc-plugin-info-sub-plugins .tc-plugin-info'), [COMPANION]);
		await page.click(listing + ' .tc-plugin-info-sub-plugins .tc-install-plugin');
		await page.waitForFunction(count => $tw.wiki.filterTiddlers('[plugin-type[plugin]] -[[$:/core]]').length === count, 3, { timeout: 20000 });
		assert.deepEqual(await installed(), [UPLOADS, PLUGIN, COMPANION].sort());
		assert.equal(await page.evaluate(title => $tw.wiki.getTiddler(title).fields.version, COMPANION), buildPlugin(FILES).fields.version);
		assert.deepEqual(problems, []);
		await page.context().close();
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
