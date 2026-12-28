// The loader (loader/) in a real Chrome: its page adds wikis from folders, and its service
// worker serves each one at an address of its own, with the files beside it, and saves it for
// TiddlyWiki's own saver (PUT). A wiki with the plugin saves by PUT too, with the plugin's own
// check and dialog, and keeps its backups beside it by PUT.
//
// The loader is served as GitHub Pages serves it from a repository of its own, at /loader/ on
// 127.0.0.1, which Chrome treats as secure. Its folder picker cannot be automated, so the page's
// showDirectoryPicker() gives a folder of the origin private file system, which is always
// writable. One test drops a folder of the real disk on the page instead: Chrome then allows
// reading it, not writing.
//
// Uses the Chrome found by test/chrome.mjs. Skipped without one, and where it cannot read a
// file handle back from IndexedDB, as the service worker does for every request.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import { serveLoader } from '../scripts/serve-loader.mjs';
import { FILES, pluginFileText, SITE, TIDDLERS } from '../scripts/plugin-files.mjs';
import { skipWithoutChrome, launchChrome, canRestoreHandles } from './chrome.mjs';

const require = createRequire(import.meta.url);

// The files of a ZIP that stores them as they are, each [its name, its bytes], checked as an
// unzip tool reads them: from the end record, through the directory, to each local header, with
// the UTF-8 flag, the CRC and the sizes.
function unzipped(zip) {
	const end = zip.length - 22;
	assert.equal(zip.readUInt32LE(end), 0x06054B50, 'no end record');
	const count = zip.readUInt16LE(end + 10);
	let at = zip.readUInt32LE(end + 16);
	assert.equal(at + zip.readUInt32LE(end + 12), end, 'the directory does not end at the end record');
	const files = [];
	let local = 0;
	for (let i = 0; i < count; i++) {
		assert.equal(zip.readUInt32LE(at), 0x02014B50, 'no directory entry');
		const flags = zip.readUInt16LE(at + 8), method = zip.readUInt16LE(at + 10), crc = zip.readUInt32LE(at + 16);
		const stored = zip.readUInt32LE(at + 20), size = zip.readUInt32LE(at + 24), nameLength = zip.readUInt16LE(at + 28);
		const name = zip.subarray(at + 46, at + 46 + nameLength);
		assert.equal(zip.readUInt32LE(at + 42), local, 'the directory gives another offset');
		assert.equal(zip.readUInt32LE(local), 0x04034B50, 'no local header');
		assert.deepEqual(zip.subarray(local + 4, local + 30), zip.subarray(at + 6, at + 32), 'the local header differs');
		assert.deepEqual(zip.subarray(local + 30, local + 30 + nameLength), name);
		assert.deepEqual([flags & 0x0800, method, stored], [0x0800, 0, size]);
		const data = zip.subarray(local + 30 + nameLength, local + 30 + nameLength + size);
		assert.equal(zlib.crc32(data), crc, 'a CRC does not match');
		files.push([name.toString('utf8'), data]);
		local += 30 + nameLength + size;
		at += 46 + nameLength;
	}
	assert.equal(local, zip.readUInt32LE(end + 16), 'the directory is not after the files');
	return files;
}

// An empty wiki from the `tiddlywiki` package given (current or oldest), with the plugin from
// build/, as `npm test` compiled it, and its companion, or without any, and with `tiddlers` of
// its own.
function emptyWiki(tiddlywiki, { plugin = false, companion = false, favicon = null, tiddlers = [] } = {}) {
	const folder = mkdtempSync(join(tmpdir(), 'nativesaver-loader-'));
	writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: ['tiddlywiki/vanilla'] }));
	mkdirSync(join(folder, 'tiddlers'));
	if (plugin) {
		writeFileSync(join(folder, 'tiddlers', 'plugin.json'), pluginFileText());
	}
	if (companion) {
		writeFileSync(join(folder, 'tiddlers', 'companion.json'), pluginFileText(FILES));
	}
	if (favicon) {
		writeFileSync(join(folder, 'tiddlers', 'favicon.json'), JSON.stringify([{ title: '$:/favicon.ico', ...favicon }]));
	}
	if (tiddlers.length) {
		writeFileSync(join(folder, 'tiddlers', 'own.json'), JSON.stringify(tiddlers));
	}
	execFileSync(process.execPath, [
		require.resolve(tiddlywiki + '/tiddlywiki.js'), folder,
		'--output', join(folder, 'output'),
		'--render', '$:/core/save/all', '[[wiki.html]]', 'text/plain'
	], { stdio: 'pipe' });
	return readFileSync(join(folder, 'output', 'wiki.html'), 'utf8');
}

// The tiddler files plugin, as the build writes it.
const tiddlerFilesPlugin = () => JSON.parse(pluginFileText(TIDDLERS));
// ...with its setting selected: the plugin is off until then.
const TIDDLER_FILES_ENABLED = '$:/config/nativesaver-tiddlers/enabled';
const tiddlerFilesSelected = () => [...tiddlerFilesPlugin(), { title: TIDDLER_FILES_ENABLED, text: 'yes' }];

// A 1×1 PNG, as a file beside the wiki.
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PNG = [...Buffer.from(PNG_BASE64, 'base64')];

// An ICO with one image, that PNG, as a favicon.ico beside a wiki.
const ICO = (() => {
	const head = Buffer.from([0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0]);
	head.writeUInt32LE(PNG.length, 14);
	return [...head, ...PNG];
})();

const BACKUP = 'backups/notes/notes.2026-01-01T00-00-00-000Z.html';

// The File Uploads plugin, as the demo has it, and an uploader that sends what the PUT uploader
// of Saq Imtiaz's plugin library sends: a bare PUT of the file under files/, with no header; a
// 404 means to it that the upload folder does not exist. The wiki's settings select it, and
// upload every image, not only the large ones.
const FILE_UPLOADS = [].concat(JSON.parse(readFileSync(new URL('../demo/tiddlers/file-uploads.json', import.meta.url), 'utf8')));
const PUT_UPLOADER = [
	{
		title: '$:/plugins/test/put-uploader.js', type: 'application/javascript', 'module-type': 'uploader',
		text: `exports.name = "put";
exports.create = function() {
	return {
		initialize: function(callback) { callback(null); },
		uploadFile: function(item, callback) {
			var path = "files/" + encodeURIComponent(item.filename);
			fetch(path, { method: "PUT", body: item.getBlob() }).then(function(response) {
				(window.__puts = window.__puts || []).push(response.status);
				if(response.status === 404) { return callback(new Error("The upload directory does not exist")); }
				if(!response.ok) { return callback(new Error("PUT " + path + ": " + response.status)); }
				callback(null, { title: item.title, canonical_uri: path, uploadComplete: true });
			}, callback);
		},
		deinitialize: function(callback) { callback(null); }
	};
};`
	},
	{ title: '$:/config/fileUploader', text: 'put' },
	{ title: '$:/config/fileUploadFilter', text: '[all[tiddlers]is[binary]!is[draft]!has[_canonical_uri]]' }
];
// A video beside a wiki: 10 seconds of 32×32 WebM at one frame per second, made with
// `ffmpeg -f lavfi -i testsrc=duration=10:size=32x32:rate=1 -c:v libvpx -b:v 5k -an clip.webm`.
const CLIP = [...readFileSync(new URL('./clip.webm', import.meta.url))];

// The new empty wikis "Wiki file" offers last, by their address: TiddlyWiki's release, then its
// prerelease.
const EMPTY_WIKI = 'https://tiddlywiki.com/empty.html';
const PRERELEASE = 'https://tiddlywiki.com/prerelease/empty.html';
const NEW_WIKIS = [EMPTY_WIKI, PRERELEASE];
// Native Saver, as the project site offers it: a new empty wiki gets it, from beside the loader,
// else from there.
const SITE_PLUGIN = SITE + 'browser-nativesaver.json';
// The hint under "With the Native Saver plugin", which shows and hides with it.
const SAVER_HINT = 'text="Keeps backups, and asks before replacing a file changed elsewhere"';
// The empty wiki `html` as the loader writes it with Native Saver: a store of the plugin's own,
// right after the wiki's, "<" escaped as TiddlyWiki writes stores.
const withPlugin = html => {
	const store = /<script class="tiddlywiki-tiddler-store" type="application\/json">[\s\S]*?<\/script>/.exec(html);
	const at = store.index + store[0].length;
	return html.slice(0, at) + '\n<script class="tiddlywiki-tiddler-store" type="application/json">' + pluginFileText().replace(/</g, '\\u003C') + '</script>' + html.slice(at);
};

// The folder picker gives a folder of the private file system: "notes", or the name set in
// window.__nextFolder.
const PICKER_STUB = `
	window.showDirectoryPicker = async () => {
		const root = await navigator.storage.getDirectory();
		return root.getDirectoryHandle(window.__nextFolder || 'notes', { create: true });
	};
	// Chrome decides from how the site is used, so headless Chrome may refuse: the calls are counted.
	window.__persistCalls = 0;
	navigator.storage.persist = async () => { window.__persistCalls++; return false; };
`;

const hostRequests = []; // what reached the server, past the service worker
let hostFailure = null; // the error status the server answers with, as a site that is down
const server = skipWithoutChrome ? null : await serveLoader({ onRequest: (method, path) => hostRequests.push(method + ' ' + path), failWith: () => hostFailure });
const origin = server && `http://127.0.0.1:${server.address().port}`;
const skip = skipWithoutChrome || (!await canRestoreHandles(launchChrome, origin) && 'this Chrome closes the page when reading a file handle from IndexedDB');
if (skip) {
	server?.close();
}

describe('the loader, in Chrome', { skip }, () => {
	const loader = origin + '/loader/';
	let browser, context, page;
	const browserDialogs = [];
	// Dialogs are dismissed, e.g. "Cancel" in a confirmation, unless a test accepts them.
	let acceptDialogs = false;
	const wikis = {};
	// The requests for Native Saver that reached the project site, and how it answers: with the
	// plugin's file, else `body`, or with a network error when `offline`; after `hold`, if set.
	const pluginRequests = [];
	const pluginSite = { offline: false, body: null, hold: null };

	before(async () => {
		wikis.oldest = emptyWiki('tiddlywiki-oldest');
		wikis.current = emptyWiki('tiddlywiki');
		wikis.plugin = emptyWiki('tiddlywiki-oldest', { plugin: true });
		wikis.favicon = emptyWiki('tiddlywiki-oldest', { favicon: { type: 'image/png', text: PNG_BASE64 } });
		wikis.uploads = emptyWiki('tiddlywiki-oldest', { tiddlers: [...FILE_UPLOADS, ...PUT_UPLOADER] });
		// The three plugins, as "Get more plugins" installs them: File Uploads with its own settings.
		wikis.companion = emptyWiki('tiddlywiki-oldest', { plugin: true, companion: true, tiddlers: FILE_UPLOADS });
		browser = await launchChrome();
		context = await browser.newContext();
		await context.addInitScript(PICKER_STUB);
		pluginRequests.length = 0;
		await context.route(SITE_PLUGIN, async route => {
			pluginRequests.push(route.request().url());
			await pluginSite.hold;
			return pluginSite.offline ? route.abort('internetdisconnected') : route.fulfill({ headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: pluginSite.body ?? pluginFileText() });
		});
		page = await newPage();
	}, { timeout: 180000 });

	after(async () => {
		await browser?.close();
		server?.close();
	});

	const newPage = async () => {
		const opened = await context.newPage();
		opened.on('dialog', dialog => {
			// A wiki with changes not saved asks before the page is left: it may be left.
			if (dialog.type() === 'beforeunload') {
				dialog.accept().catch(() => {});
				return;
			}
			browserDialogs.push(dialog.message());
			(acceptDialogs ? dialog.accept() : dialog.dismiss()).catch(() => {});
		});
		return opened;
	};

	// Writes a file of the private file system, e.g. "notes/files/photo.png", from text or bytes.
	const writeFile = (path, content) => page.evaluate(async ({ path, content }) => {
		let dir = await navigator.storage.getDirectory();
		const parts = path.split('/');
		for (const part of parts.slice(0, -1)) {
			dir = await dir.getDirectoryHandle(part, { create: true });
		}
		const writable = await (await dir.getFileHandle(parts.at(-1), { create: true })).createWritable();
		await writable.write(typeof content === 'string' ? content : new Uint8Array(content));
		await writable.close();
	}, { path, content });

	const readFile = path => page.evaluate(async path => {
		let dir = await navigator.storage.getDirectory();
		const parts = path.split('/');
		for (const part of parts.slice(0, -1)) {
			dir = await dir.getDirectoryHandle(part);
		}
		const handle = await dir.getFileHandle(parts.at(-1));
		for (;;) {
			const file = await handle.getFile();
			try {
				return await file.text();
			} catch (err) {
				// Written between the two: Chrome cannot read that version any more.
				if (err.name !== 'NotReadableError') {
					throw err;
				}
			}
		}
	}, path);

	// Polls until `check()` gives something truthy, and gives it.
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

	// Adds a wiki on the loader page, with the folder picker giving `folder`.
	const addWiki = async (folder, file, name) => {
		await page.goto(loader);
		await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
		await page.evaluate(folder => { window.__nextFolder = folder; }, folder);
		await page.click('button:has-text("Select a folder")');
		await page.selectOption('select#file', file);
		await page.fill('input#name', name);
		await page.click('button:text-is("Add")');
		await page.waitForSelector(`#wikis a[href="w/${name}/${file}"]`);
	};

	const openWiki = async address => {
		const response = await page.goto(address);
		await page.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.saverHandler);
		return response;
	};

	// Whether TiddlyWiki's own saver for http(s) found that the page's address takes PUT.
	const putSaverReady = () => page.waitForFunction(() => {
		const put = $tw.saverHandler.savers.find(saver => saver.info.name === 'put');
		return put && put.serverAcceptsPuts && put.etag;
	});

	const save = text => page.evaluate(text => {
		$tw.wiki.addTiddler({ title: 'Loader test', text });
		$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
	}, text);

	// A read while a save replaces the file can fail (NotReadableError, or NotFoundError when
	// Chrome is busy): it is read again.
	const fileContains = (path, text) => waitFor(async () => {
		const saved = await readFile(path).catch(error => {
			if (!/NotReadableError|NotFoundError/.test(error.message)) {
				throw error;
			}
			return '';
		});
		return saved.includes(text) ? saved : null;
	}, path + ' to contain: ' + text);

	// A request from the page, and what came back.
	const request = (path, init = {}) => page.evaluate(async ({ path, init }) => {
		const response = await fetch(path, init);
		const body = new Uint8Array(await response.arrayBuffer());
		return {
			status: response.status,
			type: response.headers.get('content-type'),
			dav: response.headers.get('dav'),
			etag: response.headers.get('etag'),
			cache: response.headers.get('cache-control'),
			range: response.headers.get('content-range'),
			accepts: response.headers.get('accept-ranges'),
			text: new TextDecoder().decode(body),
			bytes: [...body]
		};
	}, { path, init });

	test('the loader page adds a wiki from a folder, under a name of its own', async () => {
		await page.goto(loader);
		await writeFile('notes/notes.html', wikis.oldest);
		await writeFile('notes/files/photo.png', PNG);
		await writeFile('notes/index.html', '<!doctype html><title>An index</title><p>An index of my own');
		await writeFile('notes/' + BACKUP, wikis.oldest);
		await page.reload();
		await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
		await page.waitForSelector('text=No wiki yet');
		// With no wiki, the loader has nothing to keep.
		assert.equal(await page.evaluate(() => window.__persistCalls), 0);
		await page.click('button:has-text("Select a folder")');
		await page.waitForSelector('#add', { state: 'visible' });
		// The form names the folder first, as Chrome gives it, with "Change" beside it in place of
		// "Select a folder". "Change" has the focus, and says which folder it changes.
		assert.deepEqual(await page.$$eval('#add :is(label, .label)', labels => labels.filter(label => !label.hidden).map(label => label.textContent)), ['Folder', 'Wiki file', 'Name']);
		assert.equal(await page.textContent('#folder'), 'notes');
		assert.equal(await page.isHidden('button:has-text("Select a folder")'), true);
		const change = page.getByRole('button', { name: 'Change the folder' });
		assert.equal(await change.textContent(), 'Change');
		assert.equal(await change.evaluate(button => button === document.activeElement), true, 'the focus is on "Change"');
		assert.equal(await change.evaluate(button => document.getElementById(button.getAttribute('aria-describedby')).textContent), 'notes');
		// Without a revision mark in any, the largest HTML file of the folder is offered first,
		// and names the wiki. A new empty wiki comes last.
		assert.deepEqual(await page.$$eval('select#file option', options => options.map(option => option.value)), ['index.html', 'notes.html', ...NEW_WIKIS]);
		assert.equal(await page.inputValue('select#file'), 'notes.html');
		assert.equal(await page.inputValue('input#name'), 'notes');
		await page.click('button:text-is("Add")');
		const link = await page.waitForSelector('#wikis a[href="w/notes/notes.html"]');
		assert.equal(await link.evaluate(a => a.href), loader + 'w/notes/notes.html');
		assert.equal(await page.textContent('#message'), '"notes" is in the loader. Open it, then bookmark its address.');
		// The form is gone, and "Select a folder" is back, with the focus.
		assert.equal(await page.isHidden('#add'), true);
		assert.equal(await page.locator('button:has-text("Select a folder")').evaluate(button => button === document.activeElement), true);
		assert.equal(await page.textContent('.warning'), 'Every wiki opened in the loader can read and change the folders of the others, and so can any page of its site. Install only plugins you trust.');
		// The headline says what the loader does; the buttons come before the explanations, with
		// the warning beside them. A TiddlyWiki saves without a plugin; the plugins add backups and
		// files out of the wiki: at the end.
		assert.equal(await page.textContent('h1 + p'), 'Opens wikis from folders on this computer, or keeps them in the browser. Each wiki has an address of its own: bookmark it, or install it as an app.');
		const order = await page.$$eval('h2, .actions, .warning, #from-folder, .about p', elements => elements.map(element => element.textContent.split(/[.:]/)[0]));
		assert.deepEqual(order, ['Wikis', 'Add a wiki', 'Select a folderKeep it in this browser', 'Every wiki opened in the loader can read and change the folders of the others, and so can any page of its site', 'Select the folder of the wiki file, or a folder for a new wiki, or drop one anywhere on this page', 'A single-file TiddlyWiki saves to its file as it is, with no plugin to install', 'With the Native Saver plugin, the wiki also keeps backups in its folder']);
		const about = await page.$$eval('.about p', paragraphs => paragraphs.map(p => p.textContent));
		assert.equal(about[0], 'A single-file TiddlyWiki saves to its file as it is, with no plugin to install. The files beside it open from it too, e.g. images.');
		assert.equal(about[1], 'With the Native Saver plugin, the wiki also keeps backups in its folder. The plugin needs version 0.41.0 or later in the loader. Native Saver Companion moves images out of the wiki file, into a folder beside it.');
		assert.equal(await page.getByRole('link', { name: 'Native Saver', exact: true }).getAttribute('href'), SITE);
		// The companion links to its section of the site, which says what it needs and has its file.
		assert.equal(await page.getByRole('link', { name: 'Native Saver Companion' }).getAttribute('href'), SITE + '#files');
		assert.match(readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8'), /<h2 id="files">[^<]*<\/h2>\s*<p>An optional plugin, <a href="nativesaver-files\.json" download>Native Saver Companion<\/a>/);
		// The loader asks Chrome to keep its storage when a wiki is added, and once per visit while
		// it has one, as Chrome may grant it later, from how the site is used.
		assert.equal(await page.evaluate(() => window.__persistCalls), 1);
		await page.reload();
		await page.waitForSelector('#wikis a[href="w/notes/notes.html"]');
		assert.equal(await page.evaluate(() => window.__persistCalls), 1);
	});

	test('a wiki saved by the plugin is offered first, from its revision mark', async () => {
		const mark = time => `<!doctype html>\n<html lang="en">\n<head>\n<meta name="tw-nativesaver-revision" content="${time}">\n<title>A wiki</title>`;
		await writeFile('marked/older.html', mark('20261129101500000'));
		await writeFile('marked/journal.html', mark('20261130090000000'));
		await writeFile('marked/export.html', '<!doctype html><title>An export</title>' + 'x'.repeat(200000));
		await page.goto(loader);
		await page.evaluate(() => { window.__nextFolder = 'marked'; });
		await page.click('button:has-text("Select a folder")');
		await page.waitForSelector('#add', { state: 'visible' });
		// Of the two with a mark, the one saved last.
		assert.equal(await page.inputValue('select#file'), 'journal.html');
		assert.equal(await page.inputValue('input#name'), 'journal');
		assert.deepEqual(await page.$$eval('select#file option', options => options.map(option => option.value)), ['export.html', 'journal.html', 'older.html', ...NEW_WIKIS]);
	});

	test('...and not a copy of one of its backups, put beside it', async () => {
		const mark = time => `<!doctype html>\n<html lang="en">\n<head>\n<meta name="tw-nativesaver-revision" content="${time}">\n<title>A wiki</title>`;
		await writeFile('restored/a copy.html', mark('20261130090000000 backup'));
		await writeFile('restored/journal.html', mark('20261130090000000'));
		await writeFile('restored/older copy.html', mark('20261129101500000 backup'));
		await page.goto(loader);
		await page.evaluate(() => { window.__nextFolder = 'restored'; });
		await page.click('button:has-text("Select a folder")');
		await page.waitForSelector('#add', { state: 'visible' });
		assert.equal(await page.inputValue('select#file'), 'journal.html');
	});

	test('"Change" beside the folder selects another one, and a cancelled picker keeps the first', async () => {
		await writeFile('first/one.html', wikis.oldest);
		await writeFile('second/two.html', wikis.oldest);
		await page.goto(loader);
		await page.evaluate(() => { window.__nextFolder = 'first'; });
		await page.click('button:has-text("Select a folder")');
		await page.waitForSelector('#add', { state: 'visible' });
		const form = () => page.evaluate(() => ({
			folder: document.getElementById('folder').textContent,
			files: [...document.querySelectorAll('select#file option')].map(option => option.value),
			name: document.getElementById('name').value
		}));
		assert.deepEqual(await form(), { folder: 'first', files: ['one.html', ...NEW_WIKIS], name: 'one' });
		await page.evaluate(() => { window.__nextFolder = 'second'; });
		await page.click('button:text-is("Change")');
		await waitFor(async () => (await form()).folder === 'second', 'the second folder');
		assert.deepEqual(await form(), { folder: 'second', files: ['two.html', ...NEW_WIKIS], name: 'two' });
		await page.evaluate(() => {
			window.showDirectoryPicker = async () => {
				window.__cancelled = true;
				throw new DOMException('The user aborted a request.', 'AbortError');
			};
		});
		await page.click('button:text-is("Change")');
		await page.waitForFunction(() => window.__cancelled);
		assert.deepEqual(await form(), { folder: 'second', files: ['two.html', ...NEW_WIKIS], name: 'two' });
		assert.equal(await page.isVisible('#add'), true);
		assert.equal(await page.textContent('#message'), '');
	});

	test('the page\'s access to IndexedDB rejects with the error of a failed request, and when the transaction aborts', async () => {
		await page.goto(loader);
		await page.waitForSelector('#wikis a[href="w/notes/notes.html"]');
		// Settled with the name of the error, or not within 2 s.
		const outcome = action => page.evaluate(action => Promise.race([
			// eslint-disable-next-line no-new-func
			withWikis('readwrite', new Function('store', 'return ' + action)).then(() => 'resolved', error => error ? error.name + ': ' + error.message : String(error)),
			new Promise(resolve => setTimeout(() => resolve('not settled'), 2000))
		]), action);
		// A request that fails: a name in use.
		assert.match(await outcome('store.add({ name: "notes", folder: null, file: "x.html" })'), /^ConstraintError: /);
		// A transaction that aborts without a failed request: an exception in a request's handler.
		assert.match(await outcome('(() => { const get = store.get("notes"); get.onsuccess = () => { throw new Error("boom"); }; return get; })()'), /^AbortError: /);
		assert.equal(await outcome('store.get("notes")'), 'resolved');
	});

	test('an HTML file Chrome cannot read is left out, and a folder it cannot list shows the error', async () => {
		await writeFile('scan/wiki.html', wikis.oldest);
		await writeFile('scan/broken.html', wikis.oldest);
		await writeFile('scan/other.html', wikis.oldest);
		await page.goto(loader);
		await page.evaluate(() => {
			window.__nextFolder = 'scan';
			// As for a file the system does not let Chrome read.
			const getFile = FileSystemFileHandle.prototype.getFile;
			FileSystemFileHandle.prototype.getFile = function () {
				if (this.name === 'broken.html') {
					throw new DOMException('The requested file could not be read', 'NotReadableError');
				}
				return getFile.call(this);
			};
		});
		await page.click('button:has-text("Select a folder")');
		await page.waitForSelector('#add', { state: 'visible' });
		assert.deepEqual(await page.$$eval('select#file option', options => options.map(option => option.value)), ['other.html', 'wiki.html', ...NEW_WIKIS]);
		assert.equal(await page.textContent('#message'), 'Chrome cannot read "broken.html": it is left out');
		// A folder that cannot be listed, e.g. one removed meanwhile: the form stays as it was.
		await page.evaluate(() => {
			FileSystemDirectoryHandle.prototype.entries = () => { throw new DOMException('A requested file or directory could not be found', 'NotFoundError'); };
		});
		await page.click('button:text-is("Change")');
		await page.waitForSelector('#message:text-is("A requested file or directory could not be found")');
		assert.equal(await page.textContent('#folder'), 'scan');
		assert.equal(await page.isVisible('#add'), true);
		await page.reload();
	});

	test('a wiki file already in the loader is refused under another name; another file of its folder is added', async () => {
		await page.goto(loader);
		await page.evaluate(() => { window.__nextFolder = 'notes'; });
		await page.click('button:has-text("Select a folder")');
		await page.waitForSelector('#add', { state: 'visible' });
		await page.selectOption('select#file', 'notes.html');
		await page.fill('input#name', 'again');
		await page.click('button:text-is("Add")');
		// At two addresses, saves at the same moment would not wait for each other.
		await page.waitForSelector('#message:text-is("The loader has this file already, as \\"notes\\"")');
		assert.equal(await page.$('#wikis a[href="w/again/notes.html"]'), null);
		assert.equal(await page.isVisible('#add'), true);
		await page.selectOption('select#file', 'index.html');
		await page.fill('input#name', 'index');
		await page.click('button:text-is("Add")');
		await page.waitForSelector('#wikis a[href="w/index/index.html"]');
	});

	// The loader downloads a new empty wiki from tiddlywiki.com, at `address`, which the tests
	// replace with `wiki`, or with a network error for null. `hold`, if given, delays the answer
	// until it resolves. Gives the number of requests made so far.
	const serveEmptyWiki = async (wiki, hold = Promise.resolve(), address = EMPTY_WIKI) => {
		const counted = { downloads: 0 };
		await context.route(address, async route => {
			counted.downloads++;
			await hold;
			return wiki === null
				? route.abort('internetdisconnected')
				: route.fulfill({ headers: { 'content-type': 'text/html; charset=utf-8', 'access-control-allow-origin': '*' }, body: wiki });
		});
		return counted;
	};

	const filesIn = folder => page.evaluate(async folder => {
		const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder);
		const names = [];
		for await (const name of dir.keys()) {
			names.push(name);
		}
		return names.sort();
	}, folder);

	test('in a folder with no HTML file, "New empty wiki" downloads TiddlyWiki from tiddlywiki.com, as a file named after the wiki', async () => {
		let release;
		const counted = await serveEmptyWiki(wikis.current, new Promise(resolve => { release = resolve; }));
		try {
			await page.goto(loader);
			await page.evaluate(() => { window.__nextFolder = 'Trip 2027'; });
			await page.click('button:has-text("Select a folder")');
			await page.waitForSelector('#add', { state: 'visible' });
			// The only choices: the release, selected, then the prerelease. The wiki is named after
			// the folder.
			assert.deepEqual(await page.$$eval('select#file option', options => options.map(option => [option.value, option.textContent])), [
				[EMPTY_WIKI, 'New empty wiki, from tiddlywiki.com'],
				[PRERELEASE, 'New empty wiki, prerelease from tiddlywiki.com']
			]);
			assert.equal(await page.inputValue('select#file'), EMPTY_WIKI);
			assert.equal(await page.inputValue('input#name'), 'Trip-2027');
			assert.equal(await page.textContent('#address'), 'Its address: w/Trip-2027/Trip-2027.html');
			await page.fill('input#name', 'trip');
			assert.equal(await page.textContent('#address'), 'Its address: w/trip/trip.html');
			assert.equal(counted.downloads, 0);
			// Without the plugin: TiddlyWiki as tiddlywiki.com gives it.
			assert.equal(await page.isChecked('input#with-saver'), true);
			await page.uncheck('input#with-saver');
			await page.click('button:text-is("Add")');
			// While it downloads, "Add" waits, so that a second click adds nothing.
			await page.waitForSelector('#message:text-is("Downloading the empty wiki from tiddlywiki.com")');
			assert.equal(await page.isDisabled('button:text-is("Add")'), true);
			release();
			await page.waitForSelector('#wikis a[href="w/trip/trip.html"]');
			assert.equal(await page.textContent('#message'), '"trip" is in the loader. Open it, then bookmark its address.');
			assert.equal(counted.downloads, 1);
			assert.deepEqual(await filesIn('Trip 2027'), ['trip.html']);
			assert.equal(await readFile('Trip 2027/trip.html'), wikis.current);
		} finally {
			await context.unroute(EMPTY_WIKI);
		}
		// It saves with TiddlyWiki's own saver, as any wiki without the plugin.
		await openWiki(loader + 'w/trip/trip.html');
		await putSaverReady();
		await save('A first note');
		await fileContains('Trip 2027/trip.html', 'A first note');
	});

	test('a new empty wiki has Native Saver, unless unticked: it opens with the plugin, and saves by PUT', async () => {
		try {
			await page.goto(loader);
			await page.evaluate(() => { window.__nextFolder = 'With saver'; });
			await page.click('button:has-text("Select a folder")');
			await page.waitForSelector('#add', { state: 'visible' });
			assert.equal(await page.isVisible('label:has-text("With the Native Saver plugin")'), true);
			assert.equal(await page.isChecked('input#with-saver'), true);
			// A hint under the checkbox says what the plugin gives, and describes it.
			const checkbox = page.getByRole('checkbox', { name: 'With the Native Saver plugin' });
			assert.equal(await checkbox.evaluate(input => document.getElementById(input.getAttribute('aria-describedby'))?.textContent), 'Keeps backups, and asks before replacing a file changed elsewhere');
			assert.equal(await page.isVisible(SAVER_HINT), true);
			// When the empty wiki has no store to add the plugin to, or the plugin cannot be had,
			// nothing is written. The page gives the reason, and the way to add the wiki anyway.
			const untick = 'untick "With the Native Saver plugin" to add the wiki without it.';
			await serveEmptyWiki('<!doctype html><title>Not a wiki</title>');
			try {
				await page.click('button:text-is("Add")');
				await waitFor(async () => (await page.textContent('#message')).startsWith('The loader cannot'), 'the message');
				assert.equal(await page.textContent('#message'), 'The loader cannot add Native Saver (the empty wiki has no tiddler store). Untick "With the Native Saver plugin" to add the wiki without it.');
			} finally {
				await context.unroute(EMPTY_WIKI);
			}
			const counted = await serveEmptyWiki(wikis.current);
			try {
				pluginSite.offline = true;
				await page.$eval('#message', message => { message.textContent = ''; });
				await page.click('button:text-is("Add")');
				await waitFor(async () => (await page.textContent('#message')).startsWith('The loader cannot'), 'the message');
				assert.equal(await page.textContent('#message'), `The loader cannot download Native Saver (Failed to fetch). Check your connection, or ${untick}`);
				pluginSite.offline = false;
				// Only a list of tiddlers is taken: not the plugin's tiddler alone.
				pluginSite.body = JSON.stringify(JSON.parse(pluginFileText())[0]);
				await page.$eval('#message', message => { message.textContent = ''; });
				await page.click('button:text-is("Add")');
				await waitFor(async () => (await page.textContent('#message')).startsWith('The loader cannot'), 'the message');
				assert.equal(await page.textContent('#message'), `The loader cannot download Native Saver (not the plugin). Check your connection, or ${untick}`);
				pluginSite.body = null;
				assert.deepEqual(await filesIn('With saver'), []);
				// While the plugin downloads, the page says so.
				let release;
				pluginSite.hold = new Promise(resolve => { release = resolve; });
				pluginRequests.length = 0;
				await page.click('button:text-is("Add")');
				await page.waitForSelector('#message:text-is("Downloading Native Saver")');
				release();
				await page.waitForSelector('#wikis a[href="w/With-saver/With-saver.html"]');
				assert.equal(counted.downloads, 3);
				// From the project site, whatever site the loader is on.
				assert.deepEqual(pluginRequests, [SITE_PLUGIN]);
				assert.deepEqual(hostRequests.filter(request => request.endsWith('/browser-nativesaver.json')), []);
				assert.equal(await readFile('With saver/With-saver.html'), withPlugin(wikis.current));
			} finally {
				await context.unroute(EMPTY_WIKI);
			}
		} finally {
			Object.assign(pluginSite, { offline: false, body: null, hold: null });
		}
		await openWiki(loader + 'w/With-saver/With-saver.html');
		const STATUS = '$:/temp/plugins/slaymaker1907/browser-nativesaver/status';
		await page.waitForFunction(STATUS => ($tw.wiki.getTiddler(STATUS) || { fields: {} }).fields.state === 'ready', STATUS);
		assert.equal(await page.evaluate(STATUS => $tw.wiki.getTiddler(STATUS).fields.server, STATUS), 'checks');
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddler('$:/plugins/slaymaker1907/browser-nativesaver').fields.version), JSON.parse(pluginFileText())[0].version);
		await save('Saved by the plugin');
		const saved = await fileContains('With saver/With-saver.html', 'Saved by the plugin');
		assert.match(saved, /<meta name="tw-nativesaver-revision"/, 'saved by the plugin');
		// The checkbox is for a new empty wiki only, with its hint, and each new form has it ticked
		// again.
		const shown = async () => [await page.isVisible('label:has-text("With the Native Saver plugin")'), await page.isVisible(SAVER_HINT)];
		await page.goto(loader);
		await page.click('button:has-text("Keep it in this browser")');
		assert.deepEqual(await shown(), [false, false]);
		await page.selectOption('select#file', EMPTY_WIKI);
		assert.deepEqual(await shown(), [true, true]);
		await page.uncheck('input#with-saver');
		await page.click('#change');
		await page.click('button:has-text("Keep it in this browser")');
		await page.selectOption('select#file', EMPTY_WIKI);
		assert.equal(await page.isChecked('input#with-saver'), true);
		await page.click('#change');
		await page.evaluate(() => { window.__nextFolder = 'With saver'; });
		await page.click('button:has-text("Select a folder")');
		await page.waitForSelector('#add', { state: 'visible' });
		assert.equal(await page.inputValue('select#file'), 'With-saver.html');
		assert.deepEqual(await shown(), [false, false]);
		await page.selectOption('select#file', EMPTY_WIKI);
		assert.deepEqual(await shown(), [true, true]);
		await page.uncheck('input#with-saver');
		await page.click('#change');
		await page.waitForFunction(() => document.getElementById('file').value === 'With-saver.html');
		await page.selectOption('select#file', EMPTY_WIKI);
		assert.equal(await page.isChecked('input#with-saver'), true);
	});

	test('in a folder with wikis, the new empty wikis come last, and never replace a file', async () => {
		const counted = await serveEmptyWiki(wikis.current);
		try {
			const older = await readFile('marked/older.html');
			await page.goto(loader);
			await page.evaluate(() => { window.__nextFolder = 'marked'; });
			await page.click('button:has-text("Select a folder")');
			await page.waitForSelector('#add', { state: 'visible' });
			assert.deepEqual(await page.$$eval('select#file option', options => options.map(option => option.value)), ['export.html', 'journal.html', 'older.html', ...NEW_WIKIS]);
			await page.selectOption('select#file', EMPTY_WIKI);
			assert.equal(await page.inputValue('input#name'), 'marked');
			await page.fill('input#name', 'older');
			await page.click('button:text-is("Add")');
			await page.waitForSelector('#message:text-is("The folder \\"marked\\" already has a file \\"older.html\\"")');
			// Nor a file whose name differs only by case: on Windows and macOS, it is the same file.
			await page.fill('input#name', 'OLDER');
			await page.$eval('#message', message => { message.textContent = ''; });
			await page.click('button:text-is("Add")');
			await page.waitForSelector('#message:text-is("The folder \\"marked\\" already has a file \\"older.html\\"")');
			assert.equal(counted.downloads, 0);
			assert.equal(await readFile('marked/older.html'), older);
			assert.equal(await page.isVisible('#wikis a[href="w/older/older.html"]'), false);
			// Under another name, the wiki gets a file of its own.
			await page.fill('input#name', 'later');
			await page.click('button:text-is("Add")');
			await page.waitForSelector('#wikis a[href="w/later/later.html"]');
			assert.deepEqual(await filesIn('marked'), ['export.html', 'journal.html', 'later.html', 'older.html']);
			assert.equal(await readFile('marked/later.html'), withPlugin(wikis.current));
		} finally {
			await context.unroute(EMPTY_WIKI);
		}
		// Nor a file that came while the new wiki downloaded, e.g. from another tab.
		let release;
		await serveEmptyWiki(wikis.current, new Promise(resolve => { release = resolve; }));
		try {
			await page.click('button:has-text("Select a folder")');
			await page.waitForSelector('#add', { state: 'visible' });
			await page.selectOption('select#file', EMPTY_WIKI);
			await page.fill('input#name', 'meanwhile');
			await page.click('button:text-is("Add")');
			await page.waitForSelector('#message:text-is("Downloading the empty wiki from tiddlywiki.com")');
			await writeFile('marked/Meanwhile.html', 'Written meanwhile');
			release();
			await page.waitForSelector('#message:text-is("The folder \\"marked\\" already has a file \\"Meanwhile.html\\"")');
			assert.equal(await readFile('marked/Meanwhile.html'), 'Written meanwhile');
			assert.equal(await page.isVisible('#wikis a[href="w/meanwhile/meanwhile.html"]'), false);
		} finally {
			await context.unroute(EMPTY_WIKI);
			await page.evaluate(async () => (await (await navigator.storage.getDirectory()).getDirectoryHandle('marked')).removeEntry('Meanwhile.html')).catch(() => {});
		}
	});

	test('when tiddlywiki.com cannot be reached, "New empty wiki" writes and adds nothing', async () => {
		await serveEmptyWiki(null);
		try {
			await page.goto(loader);
			await page.evaluate(() => { window.__nextFolder = 'unreached'; });
			await page.click('button:has-text("Select a folder")');
			await page.waitForSelector('#add', { state: 'visible' });
			await page.click('button:text-is("Add")');
			const message = await waitFor(async () => {
				const text = await page.textContent('#message');
				return text.startsWith('The loader cannot') && text;
			}, 'the message');
			assert.match(message, /^The loader cannot download the empty wiki from tiddlywiki\.com: .+$/);
			assert.deepEqual(await filesIn('unreached'), []);
			assert.equal(await page.isVisible('#wikis a[href="w/unreached/unreached.html"]'), false);
			// "Add" can be clicked again, e.g. once the network is back.
			assert.equal(await page.isEnabled('button:text-is("Add")'), true);
		} finally {
			await context.unroute(EMPTY_WIKI);
		}
	});

	test('a write that fails is aborted, for a new empty wiki and for a file from this computer, and the page says why', async () => {
		// Writes fail, as on a full disk. While a writable is open, Chrome keeps a swap file beside
		// the file: the page must abort it. Chrome answers abort() before it releases the file's
		// lock, and now and then refuses the removal that follows: here, always once.
		// `step`: the write, or closing the file once written.
		const failWrites = (step = 'write') => page.evaluate(step => {
			window.__openWritables = 0;
			const createWritable = FileSystemFileHandle.prototype.createWritable;
			FileSystemFileHandle.prototype.createWritable = async function (...args) {
				const writable = await createWritable.apply(this, args);
				window.__openWritables++;
				const full = () => Promise.reject(new DOMException('Disk full', 'QuotaExceededError'));
				return {
					write: step === 'write' ? full : data => writable.write(data),
					close: step === 'close' ? full : () => { window.__openWritables--; return writable.close(); },
					abort: () => { window.__openWritables--; return writable.abort(); }
				};
			};
			window.__removalsRefused = 0;
			const removeEntry = FileSystemDirectoryHandle.prototype.removeEntry;
			FileSystemDirectoryHandle.prototype.removeEntry = function (...args) {
				if (window.__removalsRefused++ === 0) {
					return Promise.reject(new DOMException('No modification allowed', 'NoModificationAllowedError'));
				}
				return removeEntry.apply(this, args);
			};
		}, step);
		const openWritables = () => page.evaluate(() => window.__openWritables);
		const removalsRefused = () => page.evaluate(() => window.__removalsRefused);
		const counted = await serveEmptyWiki(wikis.current);
		try {
			await page.goto(loader);
			await failWrites();
			await page.evaluate(() => { window.__nextFolder = 'full'; });
			await page.click('button:has-text("Select a folder")');
			await page.waitForSelector('#add', { state: 'visible' });
			await page.click('button:text-is("Add")');
			await page.waitForSelector('#message:text-is("Disk full")');
			assert.equal(await openWritables(), 0, 'the writable is aborted');
			assert.equal(counted.downloads, 1);
			assert.ok(await removalsRefused() >= 1, 'the first removal was refused');
			assert.deepEqual(await filesIn('full'), []);
			assert.equal(await page.isEnabled('button:text-is("Add")'), true);
			// The same when the write goes through, and closing the file fails.
			await page.goto(loader);
			await failWrites('close');
			await page.evaluate(() => { window.__nextFolder = 'full'; });
			await page.click('button:has-text("Select a folder")');
			await page.waitForSelector('#add', { state: 'visible' });
			await page.click('button:text-is("Add")');
			await page.waitForSelector('#message:text-is("Disk full")');
			assert.equal(await openWritables(), 0, 'the writable is aborted');
			assert.deepEqual(await filesIn('full'), []);
			// A file from this computer, kept in the browser.
			await page.goto(loader);
			await failWrites();
			await page.click('button:has-text("Keep it in this browser")');
			await page.getByLabel('File from this computer').setInputFiles({ name: 'full.html', mimeType: 'text/html', buffer: Buffer.from(wikis.oldest) });
			await page.fill('input#name', 'full');
			await page.click('button:text-is("Add")');
			await page.waitForSelector('#message:text-is("Disk full")');
			assert.equal(await openWritables(), 0, 'the writable is aborted');
			// The folder made for it in the browser's storage goes with it.
			assert.ok(await removalsRefused() >= 1, 'the first removal was refused');
			assert.equal((await filesIn('wikis').catch(() => [])).includes('full'), false);
			assert.equal(await page.isVisible('#wikis a[href="w/full/full.html"]'), false);
		} finally {
			await context.unroute(EMPTY_WIKI);
		}
	});

	test('"New empty wiki, prerelease" downloads the prerelease of tiddlywiki.com, and not the release', async () => {
		const prerelease = await serveEmptyWiki(wikis.oldest, undefined, PRERELEASE);
		const release = await serveEmptyWiki(wikis.current);
		try {
			await page.goto(loader);
			await page.evaluate(() => { window.__nextFolder = 'beta'; });
			await page.click('button:has-text("Select a folder")');
			await page.waitForSelector('#add', { state: 'visible' });
			await page.selectOption('select#file', PRERELEASE);
			assert.equal(await page.inputValue('input#name'), 'beta');
			assert.equal(await page.textContent('#address'), 'Its address: w/beta/beta.html');
			await page.click('button:text-is("Add")');
			await page.waitForSelector('#wikis a[href="w/beta/beta.html"]');
			assert.deepEqual([prerelease.downloads, release.downloads], [1, 0]);
			assert.equal(await readFile('beta/beta.html'), withPlugin(wikis.oldest));
		} finally {
			await context.unroute(PRERELEASE);
			await context.unroute(EMPTY_WIKI);
		}
	});

	test('the folder\'s address opens the wiki at its own, and keeps the permalink', async () => {
		await openWiki(loader + 'w/notes/#GettingStarted');
		assert.equal(page.url(), loader + 'w/notes/notes.html#GettingStarted');
		await openWiki(loader + 'w/notes');
		assert.equal(page.url(), loader + 'w/notes/notes.html');
		assert.equal(await page.evaluate(() => document.querySelector('link[rel="manifest"]').href), loader + 'w/notes/manifest.webmanifest');
	});

	test('each wiki has a manifest of its own', async () => {
		const response = await request('manifest.webmanifest');
		assert.equal(response.status, 200);
		assert.match(response.type, /^application\/manifest\+json/);
		const manifest = JSON.parse(response.text);
		assert.equal(manifest.name, 'notes');
		assert.equal(new URL(manifest.id, loader).href, loader + 'w/notes/');
		assert.equal(new URL(manifest.start_url, loader).href, loader + 'w/notes/notes.html');
		assert.equal(new URL(manifest.scope, loader).href, loader + 'w/notes/');
		assert.equal(manifest.display, 'standalone');
		assert.equal(new URL(manifest.icons[0].src, loader).href, loader + 'icon.svg');
	});

	test('the loader page offers no "Install app": Chrome fetches the manifest it is given past the service worker, where it is not', async () => {
		// Chrome 158 has navigator.install(); the stub gives it to any Chrome, and stays on this page.
		await page.addInitScript(() => { navigator.install = async () => ({}); });
		await page.goto(loader);
		await page.waitForSelector('#wikis a[href="w/notes/notes.html"]');
		const rows = await page.$$eval('#wikis li', rows => rows.map(row => [...row.querySelectorAll('button')].map(button => button.textContent)));
		assert.ok(rows.length > 0);
		for (const buttons of rows) {
			assert.deepEqual(buttons.filter(label => label !== 'Allow access'), ['Remove'], JSON.stringify(rows));
		}
		// Back on the wiki, where the test before left the page.
		await openWiki(loader + 'w/notes/notes.html');
	});

	test('the files beside the wiki are served, files/ and backups/ take new files, and only the wiki is saved over', async () => {
		const photo = await request('files/photo.png');
		assert.equal(photo.status, 200);
		assert.equal(photo.type, 'image/png');
		assert.deepEqual(photo.bytes, PNG);
		assert.equal(photo.dav, null);
		const index = await request('index.html');
		assert.equal(index.status, 200);
		assert.match(index.text, /An index of my own/);
		assert.equal((await request('missing.png')).status, 404);
		assert.equal((await request('files/')).status, 404);
		assert.equal((await request('files/..%2Fnotes.html')).status, 404);
		// Asked for JSON, a folder's address lists it: folders first, then files.
		const files = await request('files/', { headers: { accept: 'application/json' } });
		assert.equal(files.status, 200);
		assert.equal(files.type, 'application/json');
		assert.deepEqual(JSON.parse(files.text).map(({ kind, name, size }) => [kind, name, size]), [['file', 'photo.png', PNG.length]]);
		assert.deepEqual(JSON.parse((await request('./', { headers: { accept: 'application/json' } })).text).map(entry => entry.name), ['backups', 'files', 'index.html', 'notes.html']);

		const wikiOptions = await request('notes.html', { method: 'OPTIONS' });
		assert.equal(wikiOptions.status, 200);
		assert.ok(wikiOptions.dav, 'the wiki\'s address answers OPTIONS with DAV');
		for (const path of ['files/photo.png', BACKUP, 'index.html']) {
			assert.equal((await request(path, { method: 'OPTIONS' })).dav, null, path + ' has no DAV');
		}
		// Under backups/, a file is only created; under files/, a second PUT replaces it, unless
		// If-None-Match: * asks not to. Elsewhere, nothing is written.
		assert.equal((await request('index.html', { method: 'PUT', body: 'replaced' })).status, 405);
		assert.equal((await request(BACKUP, { method: 'PUT', body: 'replaced' })).status, 412);
		const dated = 'backups/notes/notes.2026-01-02T00-00-00-000Z.html';
		assert.equal((await request(dated, { method: 'PUT', body: 'a new backup' })).status, 201);
		assert.equal(await readFile('notes/' + dated), 'a new backup');
		assert.equal((await request('files/sub/note.txt', { method: 'PUT', body: 'one' })).status, 201);
		assert.equal((await request('files/sub/note.txt', { method: 'PUT', body: 'two' })).status, 204);
		assert.equal((await request('files/sub/note.txt', { method: 'PUT', body: 'three', headers: { 'if-none-match': '*' } })).status, 412);
		assert.equal(await readFile('notes/files/sub/note.txt'), 'two');
		// Only dated backups are deleted.
		assert.equal((await request('files/sub/note.txt', { method: 'DELETE' })).status, 405);
		assert.equal((await request('backups/notes/other.html', { method: 'DELETE' })).status, 403);
		assert.equal((await request(dated, { method: 'DELETE' })).status, 204);
		assert.equal((await request(dated, { method: 'DELETE' })).status, 404);
		assert.equal((await request(dated)).status, 404);
		assert.deepEqual((await request('files/photo.png')).bytes, PNG);
		assert.match(await readFile('notes/index.html'), /An index of my own/);
		assert.equal(await readFile('notes/' + BACKUP), wikis.oldest);
	});

	test('a video beside the wiki seeks: Chrome asks for part of the file, and gets that part', async () => {
		await writeFile('notes/files/clip.webm', CLIP);
		const whole = await request('files/clip.webm');
		assert.equal(whole.status, 200);
		assert.equal(whole.type, 'video/webm');
		assert.equal(whole.accepts, 'bytes');
		assert.deepEqual(whole.bytes, CLIP);
		const part = await request('files/clip.webm', { headers: { range: 'bytes=4-7' } });
		assert.equal(part.status, 206);
		assert.equal(part.range, `bytes 4-7/${CLIP.length}`);
		assert.deepEqual(part.bytes, CLIP.slice(4, 8));
		// Served whole in answer to a range, the video plays from the start only: Chrome reports
		// nothing seekable, and a seek goes back to 0.
		const played = await page.evaluate(() => new Promise((resolve, reject) => {
			const video = document.createElement('video');
			video.preload = 'metadata';
			setTimeout(() => reject(new Error('The video did not load and seek in time')), 15000);
			video.onerror = () => reject(new Error('The video failed: code ' + video.error.code));
			video.onloadedmetadata = () => {
				const seekable = video.seekable.length ? video.seekable.end(0) : 0;
				video.onseeked = () => resolve({ duration: video.duration, seekable, currentTime: video.currentTime });
				video.currentTime = 7;
			};
			video.src = 'files/clip.webm';
		}));
		assert.deepEqual(played, { duration: 10, seekable: 10, currentTime: 7 });
	});

	test('a wiki without the plugin saves with TiddlyWiki\'s own saver, without the manifest link', async () => {
		await openWiki(loader + 'w/notes/notes.html');
		await putSaverReady();
		await save('first save through the loader');
		const saved = await fileContains('notes/notes.html', 'first save through the loader');
		assert.ok(!saved.includes('manifest.webmanifest'), 'the manifest link is not in the file');
		// The reply to PUT has the new ETag, so the next save does not find a false conflict.
		await save('second save through the loader');
		await fileContains('notes/notes.html', 'second save through the loader');
		assert.deepEqual(browserDialogs, []);
		// A reload reads the file again.
		await openWiki(loader + 'w/notes/notes.html');
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddlerText('Loader test')), 'second save through the loader');
	});

	test('a save over a file changed elsewhere stops with "File changed on server"', async () => {
		await putSaverReady();
		const elsewhere = (await readFile('notes/notes.html')) + '<!-- changed elsewhere -->';
		await writeFile('notes/notes.html', elsewhere);
		await save('a save that must not replace the other version');
		await waitFor(() => browserDialogs.length, 'an alert');
		assert.match(browserDialogs.pop(), /File changed on server/);
		assert.equal(await readFile('notes/notes.html'), elsewhere);
	});

	test('a backup opened at its address is not the wiki: no manifest link, and no PUT, so the plugin does not save over it', async () => {
		await openWiki(loader + 'w/notes/' + BACKUP);
		assert.equal(await page.evaluate(() => document.querySelector('link[rel="manifest"]')), null);
		const options = await request(loader + 'w/notes/' + BACKUP, { method: 'OPTIONS' });
		assert.equal(options.dav, null);
		// Under backups/, a PUT never replaces a file.
		assert.equal((await request(loader + 'w/notes/' + BACKUP, { method: 'PUT', body: 'over the backup' })).status, 412);
		assert.equal(await readFile('notes/' + BACKUP), wikis.oldest);
		await page.goto(loader);
	});

	test('a second wiki, on the current TiddlyWiki, has its own address and saves too', async () => {
		await page.goto(loader);
		await writeFile('journal/journal.html', wikis.current);
		await addWiki('journal', 'journal.html', 'journal');
		await openWiki(loader + 'w/journal/');
		assert.equal(page.url(), loader + 'w/journal/journal.html');
		await putSaverReady();
		await save('saved in the journal');
		await fileContains('journal/journal.html', 'saved in the journal');
		assert.ok(!(await readFile('notes/notes.html')).includes('saved in the journal'));
		assert.equal(new URL(JSON.parse((await request('manifest.webmanifest')).text).id, loader).href, loader + 'w/journal/');
		// On a conflict, the current TiddlyWiki shows the loader's text after its own line (the
		// oldest shows its line only), and that tab cannot save again until it is reloaded.
		const elsewhere = (await readFile('journal/journal.html')) + '<!-- changed elsewhere -->';
		await writeFile('journal/journal.html', elsewhere);
		await save('a save that must not replace the other version');
		await waitFor(() => browserDialogs.length, 'an alert');
		const alert = browserDialogs.pop();
		assert.ok(alert.endsWith('File changed on server\n\nAnother tab or program saved "journal.html" since this page read it. Export your changes, then reload the page to see that version. Nothing was replaced.'), alert);
		assert.equal(await readFile('journal/journal.html'), elsewhere);
	});

	test('with File Uploads and a PUT uploader, an imported image lands in files/ beside the wiki, and shows from there', async () => {
		await page.goto(loader);
		await writeFile('uploads/uploads.html', wikis.uploads);
		await addWiki('uploads', 'uploads.html', 'uploads');
		await openWiki(loader + 'w/uploads/uploads.html');
		// Imports the image, and waits for File Uploads to move it out of the tiddler.
		const imported = async base64 => {
			await page.evaluate(text => $tw.wiki.addTiddler({ title: 'photo.png', type: 'image/png', text }), base64);
			return waitFor(() => page.evaluate(() => {
				const tiddler = $tw.wiki.getTiddler('photo.png');
				return tiddler && !tiddler.fields.text ? tiddler.fields._canonical_uri : null;
			}), 'the image to be moved out of the wiki');
		};
		assert.equal(await imported(PNG_BASE64), 'files/photo.png');
		const photo = await request('files/photo.png');
		assert.equal(photo.status, 200);
		assert.equal(photo.type, 'image/png');
		assert.deepEqual(photo.bytes, PNG);
		const shows = () => page.evaluate(() => new Promise(resolve => {
			const image = new Image();
			image.onload = () => resolve(image.naturalWidth);
			image.onerror = () => resolve(0);
			image.src = $tw.wiki.getTiddler('photo.png').fields._canonical_uri + '?' + Date.now();
		}));
		assert.equal(await shows(), 1);
		// Imported again under the same title, the file is replaced: the uploader sends no header.
		const red = await page.evaluate(() => {
			const canvas = document.createElement('canvas');
			canvas.width = canvas.height = 1;
			const context = canvas.getContext('2d');
			context.fillStyle = '#f00';
			context.fillRect(0, 0, 1, 1);
			return canvas.toDataURL('image/png').split(',')[1];
		});
		assert.notEqual(red, PNG_BASE64);
		assert.equal(await imported(red), 'files/photo.png');
		assert.deepEqual((await request('files/photo.png')).bytes, [...Buffer.from(red, 'base64')]);
		assert.equal(await shows(), 1);
		assert.deepEqual(await page.evaluate(() => window.__puts), [201, 204]);
		assert.deepEqual(browserDialogs, []);
	});

	test('a name has letters of any language, digits, "-" and "_", but no space', async () => {
		// The filename as macOS may write it: "é" is an "e" and an accent.
		const file = 'carnet-e\u0301te\u0301.html';
		await writeFile('carnet/' + file, wikis.oldest);
		await page.goto(loader);
		await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
		await page.evaluate(() => { window.__nextFolder = 'carnet'; });
		await page.click('button:has-text("Select a folder")');
		await page.waitForSelector('#add', { state: 'visible' });
		assert.equal(await page.inputValue('input#name'), 'carnet-\u00e9t\u00e9');
		assert.equal(await page.textContent('#address'), `Its address: w/carnet-\u00e9t\u00e9/${file}`);
		const mismatch = () => page.$eval('input#name', input => input.validity.patternMismatch);
		assert.equal(await mismatch(), false);

		await page.fill('input#name', 'mon carnet');
		assert.equal(await page.textContent('#address'), 'A name has only letters, digits, "-" and "_"');
		assert.equal(await mismatch(), true);
		await page.click('button:text-is("Add")');
		// A space at either end is dropped, as the address shows.
		await page.fill('input#name', ' carnet-\u00e9t\u00e9 ');
		assert.equal(await page.textContent('#address'), `Its address: w/carnet-\u00e9t\u00e9/${file}`);
		assert.equal(await mismatch(), false);
		await page.click('button:text-is("Add")');
		const address = `w/carnet-%C3%A9t%C3%A9/${encodeURIComponent(file)}`;
		await page.waitForSelector(`#wikis a[href="${address}"]`);
		assert.equal(await page.$('#wikis a:has-text("mon carnet")'), null);
		await openWiki(loader + address);
		assert.equal(page.url(), loader + address);
	});

	test('a hard reload, which bypasses the service worker, comes back to the wiki', async () => {
		await openWiki(loader + 'w/notes/notes.html#GettingStarted');
		hostRequests.length = 0;
		const session = await context.newCDPSession(page);
		await session.send('Page.reload', { ignoreCache: true });
		await session.detach();
		const wikiRequests = () => hostRequests.filter(line => line.includes('/w/'));
		await waitFor(() => page.url() === loader + 'w/notes/notes.html#GettingStarted' && wikiRequests().length, 'the wiki again');
		await page.waitForFunction(() => window.$tw && $tw.rootWidget);
		assert.deepEqual(wikiRequests(), ['GET /loader/w/notes/notes.html'], 'the host answered once, with 404.html');
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddlerText('Loader test')), 'second save through the loader');
	});

	test('without the loader\'s service worker, 404.html links to the loader', async () => {
		const other = await (await browser.newContext()).newPage();
		try {
			const response = await other.goto(loader + 'w/notes/notes.html');
			assert.equal(response.status(), 404);
			await other.waitForSelector('a:has-text("Open the loader")');
			assert.equal(await other.$eval('a:has-text("Open the loader")', a => a.href), loader);
			assert.equal(await other.textContent('#text'), 'This browser has not opened the loader yet');
			assert.equal(other.url(), loader + 'w/notes/notes.html');
			// The wiki's address without the final slash is still under the loader's.
			await other.goto(loader + 'w/notes');
			await other.waitForSelector('a:has-text("Open the loader")');
			assert.equal(await other.$eval('a:has-text("Open the loader")', a => a.href), loader);
			assert.equal(await other.textContent('#text'), 'This browser has not opened the loader yet');
			// Another address of the site is not.
			await other.goto(loader + 'elsewhere');
			await other.waitForSelector('a:has-text("Open the loader")');
			assert.equal(await other.textContent('#text'), 'The site has no page at this address');
		} finally {
			await other.context().close();
		}
	});

	test('when its reload does not reach the service worker, 404.html says so and offers "Reload"', async () => {
		// As when the service worker does not answer: the address comes back to 404.html, with
		// the flag of its reload.
		const session = await context.newCDPSession(page);
		await session.send('Network.enable');
		await session.send('Network.setBypassServiceWorker', { bypass: true });
		try {
			const response = await page.goto(loader + 'w/notes/notes.html?loader-retry=1');
			assert.equal(response.status(), 404);
			await page.waitForSelector('#reload:not([hidden])');
			assert.equal(await page.textContent('h1'), 'The loader did not open this wiki');
			assert.equal(await page.textContent('#text'), 'It did not start in time');
		} finally {
			await session.send('Network.setBypassServiceWorker', { bypass: false });
			await session.detach();
		}
	});

	test('"Reload" on 404.html loads the page again, also at an address with a #permalink and no flag', async () => {
		// As when the service worker takes too long: 404.html gives up waiting for it.
		const opened = await newPage();
		const session = await context.newCDPSession(opened);
		try {
			await opened.addInitScript(() => {
				Object.defineProperty(ServiceWorkerContainer.prototype, 'ready', { get: () => new Promise(() => {}) });
			});
			await session.send('Network.enable');
			await session.send('Network.setBypassServiceWorker', { bypass: true });
			await opened.goto(loader + 'w/notes/notes.html#GettingStarted');
			await opened.waitForSelector('#reload:not([hidden])', { timeout: 10000 });
			assert.equal(await opened.textContent('#text'), 'It did not start in time');
			// The address has a fragment and no flag: only a reload loads the page again.
			await Promise.all([opened.waitForEvent('load', { timeout: 10000 }), opened.click('#reload')]);
			assert.equal(await opened.evaluate(() => performance.getEntriesByType('navigation')[0].type), 'reload');
			assert.equal(opened.url(), loader + 'w/notes/notes.html#GettingStarted');
		} finally {
			await session.detach().catch(() => {});
			await opened.close();
		}
	});

	test('when its service worker cannot register, the loader page says so, and "Select a folder" is disabled', async () => {
		const other = await browser.newContext();
		try {
			// As when the site's data is blocked.
			await other.addInitScript(() => {
				navigator.serviceWorker.register = () => Promise.reject(new Error('Storage is blocked'));
			});
			const opened = await other.newPage();
			await opened.goto(loader);
			await opened.waitForSelector('#message:text-is("The loader cannot start: Storage is blocked")');
			assert.equal(await opened.isDisabled('button:has-text("Select a folder")'), true);
			assert.equal(await opened.isHidden('#add'), true);
		} finally {
			await other.close();
		}
	});

	test('an address with no wiki gets a page that links to the loader', async () => {
		const response = await page.goto(loader + 'w/nothing/');
		assert.equal(response.status(), 404);
		assert.match(await page.textContent('body'), /"nothing"/);
		assert.equal(await page.$eval('a:has-text("Open the loader")', a => a.href), loader);
		assert.equal((await page.goto(loader + 'w/notes/missing.html')).status(), 404);
	});

	test('a wiki\'s app icon is its favicon: a favicon.ico beside it, else its $:/favicon.ico', async () => {
		await writeFile('iconic/iconic.html', wikis.favicon);
		await writeFile('iconic/files/icon.png', PNG);
		await addWiki('iconic', 'iconic.html', 'iconic');
		await openWiki(loader + 'w/iconic/iconic.html');
		const icons = async () => JSON.parse((await request('manifest.webmanifest')).text).icons;
		const favicon = loader + 'w/iconic/favicon.ico';
		assert.deepEqual(await icons(), [{ src: favicon, type: 'image/png', sizes: '1x1' }]);
		const icon = await request('favicon.ico');
		assert.deepEqual([icon.status, icon.type, icon.bytes], [200, 'image/png', PNG]);

		// A favicon with a _canonical_uri is the file at that address.
		await writeFile('iconic/iconic.html', wikis.favicon.replace(`"text":"${PNG_BASE64}"`, '"_canonical_uri":"files/icon.png"'));
		assert.deepEqual(await icons(), [{ src: loader + 'w/iconic/files/icon.png', sizes: 'any' }]);
		const linked = await request('favicon.ico');
		assert.deepEqual([linked.status, linked.bytes], [200, PNG]);

		// A _canonical_uri that is not an address gives no icon: the manifest has the loader's.
		await writeFile('iconic/iconic.html', wikis.favicon.replace(`"text":"${PNG_BASE64}"`, '"_canonical_uri":"http://"'));
		assert.deepEqual(await icons(), [{ src: loader + 'icon.svg', sizes: 'any', type: 'image/svg+xml' }]);
		assert.equal((await request('favicon.ico')).status, 404);

		// A favicon.ico beside the wiki comes first.
		await writeFile('iconic/favicon.ico', ICO);
		assert.deepEqual(await icons(), [{ src: favicon, type: 'image/x-icon', sizes: '1x1' }]);
		assert.deepEqual((await request('favicon.ico')).bytes, ICO);

		// A wiki without a favicon has the loader's icon, and none at favicon.ico.
		await openWiki(loader + 'w/notes/notes.html');
		assert.deepEqual(await icons(), [{ src: loader + 'icon.svg', sizes: 'any', type: 'image/svg+xml' }]);
		assert.equal((await request('favicon.ico')).status, 404);
	});

	test('with a real folder, the service worker reads its files, and the wiki asks for access', async () => {
		const realFolder = mkdtempSync(join(tmpdir(), 'nativesaver-real-'));
		mkdirSync(join(realFolder, 'files'));
		writeFileSync(join(realFolder, 'real.html'), wikis.oldest);
		writeFileSync(join(realFolder, 'files', 'note.txt'), 'read from the disk');
		await page.goto(loader);
		// Chrome gives a dropped folder with access to read it, as the picker does with "View files".
		// The page asks to write to a dropped folder: a prompt headless Chrome leaves pending would
		// take the page's clicks for good, so the answer is given here.
		await page.evaluate(() => {
			FileSystemHandle.prototype.requestPermission = async () => 'denied';
			document.addEventListener('dragover', event => event.preventDefault());
			window.__dropped = new Promise(resolve => document.addEventListener('drop', event => {
				event.preventDefault();
				resolve(event.dataTransfer.items[0].getAsFileSystemHandle());
			}));
		});
		const session = await context.newCDPSession(page);
		const data = { items: [], files: [realFolder], dragOperationsMask: 1 };
		for (const type of ['dragEnter', 'dragOver', 'drop']) {
			await session.send('Input.dispatchDragEvent', { type, x: 20, y: 20, data });
		}
		await session.detach();
		const access = await page.evaluate(async () => {
			const folder = await window.__dropped;
			// Kept as the loader page keeps a folder it adds.
			const db = await new Promise((resolve, reject) => {
				const open = indexedDB.open('nativesaver-loader');
				open.onsuccess = () => resolve(open.result);
				open.onerror = () => reject(open.error);
			});
			await new Promise((resolve, reject) => {
				const transaction = db.transaction('wikis', 'readwrite');
				transaction.objectStore('wikis').put({ name: 'real', folder, file: 'real.html' });
				transaction.oncomplete = resolve;
				transaction.onerror = () => reject(transaction.error);
			});
			return { read: await folder.queryPermission({ mode: 'read' }), readwrite: await folder.queryPermission({ mode: 'readwrite' }) };
		});
		assert.deepEqual(access, { read: 'granted', readwrite: 'prompt' });
		await page.reload();
		await page.waitForSelector('#wikis li:has-text("real") button:has-text("Allow access")');

		const note = await request('w/real/files/note.txt');
		assert.equal(note.status, 200);
		assert.equal(note.text, 'read from the disk');
		const put = await request('w/real/real.html', { method: 'PUT', body: 'replaced' });
		assert.equal(put.status, 403);
		assert.equal(put.text, `Chrome asks again for access to the folder "${basename(realFolder)}". To allow it, open ${loader} in another tab and click "Allow access".`);
		assert.equal(readFileSync(join(realFolder, 'real.html'), 'utf8'), wikis.oldest);

		// The loader page looks again when it is shown again: its list may be older than the access.
		const shown = () => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
		await page.evaluate(() => {
			window.__query = FileSystemHandle.prototype.queryPermission;
			FileSystemHandle.prototype.queryPermission = async () => 'granted';
		});
		await shown();
		await page.waitForSelector('#wikis li:has-text("real") button:has-text("Allow access")', { state: 'detached' });
		await page.evaluate(() => { FileSystemHandle.prototype.queryPermission = window.__query; });
		await shown();
		await page.waitForSelector('#wikis li:has-text("real") button:has-text("Allow access")');

		const response = await page.goto(loader + 'w/real/real.html#GettingStarted');
		assert.equal(response.status(), 200);
		assert.equal(response.headers()['cache-control'], 'no-store');
		await page.waitForSelector('button:has-text("Allow access")');
		assert.equal(await page.evaluate(() => window.$tw), undefined);
		assert.equal(page.url(), loader + 'w/real/real.html#GettingStarted');
	});

	test('the access page waits for a click, even when the page has access', async () => {
		const opened = await newPage();
		try {
			// As if Chrome allowed the page an access its service worker cannot use.
			await opened.addInitScript(() => {
				FileSystemHandle.prototype.queryPermission = async () => 'granted';
			});
			await opened.goto(loader + 'w/real/real.html');
			await opened.waitForSelector('button:has-text("Allow access"):enabled');
			assert.equal(await opened.evaluate(() => performance.getEntriesByType('navigation')[0].type), 'navigate');
			assert.match(await opened.textContent('#text'), /^Chrome asks again for access to the folder "/);
		} finally {
			await opened.close();
		}
	});

	test('the access page shows the error of a request that fails, closes the database once read, and says when the wiki is gone', async () => {
		const failing = await newPage();
		try {
			await failing.addInitScript(() => {
				window.__closed = 0;
				const close = IDBDatabase.prototype.close;
				IDBDatabase.prototype.close = function () {
					window.__closed++;
					return close.call(this);
				};
				FileSystemHandle.prototype.requestPermission = async () => { throw new DOMException('User activation is required', 'SecurityError'); };
			});
			await failing.goto(loader + 'w/real/real.html');
			await failing.click('button:has-text("Allow access")');
			await failing.waitForSelector('#text:text-is("User activation is required")');
			assert.equal(await failing.evaluate(() => window.__closed), 1);
		} finally {
			await failing.close();
		}
		const removed = await newPage();
		try {
			// As when another tab removed the wiki meanwhile: its record is not found.
			await removed.addInitScript(() => {
				const get = IDBObjectStore.prototype.get;
				IDBObjectStore.prototype.get = function () {
					return get.call(this, 'no such wiki');
				};
			});
			await removed.goto(loader + 'w/real/real.html');
			await removed.waitForSelector('#text:text-is("No wiki has the name \\"real\\" in the loader")');
			assert.equal(await removed.isDisabled('button:has-text("Allow access")'), true);
		} finally {
			await removed.close();
		}
	});

	test('"Allow access" says when Chrome does not allow access, and shows the error of a request that fails', async () => {
		await page.goto(loader);
		await page.waitForSelector('#wikis li');
		// As for a folder Chrome asks about again, which the user then does not allow.
		await page.evaluate(() => {
			FileSystemHandle.prototype.queryPermission = async () => 'prompt';
			FileSystemHandle.prototype.requestPermission = async () => 'denied';
			return showWikis();
		});
		const allow = '#wikis li:has-text("notes.html") button:has-text("Allow access")';
		await page.click(allow);
		await page.waitForSelector('#message:text-is("Chrome did not allow access to the folder \\"notes\\"")');
		assert.equal(await page.isVisible(allow), true);
		await page.evaluate(() => {
			FileSystemHandle.prototype.requestPermission = async () => { throw new DOMException('User activation is required', 'SecurityError'); };
		});
		await page.click(allow);
		await page.waitForSelector('#message:text-is("User activation is required")');
		await page.reload();
	});

	test('a folder dropped onto the page is added as a selected one, once Chrome allows saving to it', async () => {
		const dropFolder = mkdtempSync(join(tmpdir(), 'nativesaver-drop-'));
		writeFileSync(join(dropFolder, 'dropped.html'), wikis.oldest);
		writeFileSync(join(dropFolder, 'notes.txt'), 'not a wiki');
		await page.goto(loader);
		await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
		// Chrome gives a dropped folder with access to read, and asks before writing: answered here.
		await page.evaluate(() => {
			window.__access = 'granted';
			window.__asked = [];
			FileSystemHandle.prototype.requestPermission = async function (options) {
				window.__asked.push([this.name, options.mode]);
				return window.__access;
			};
		});
		const drop = async path => {
			const session = await context.newCDPSession(page);
			const data = { items: [], files: [path], dragOperationsMask: 1 };
			for (const type of ['dragEnter', 'dragOver', 'drop']) {
				await session.send('Input.dispatchDragEvent', { type, x: 20, y: 20, data });
			}
			await session.detach();
		};
		const messageIs = text => page.waitForFunction(text => document.getElementById('message').textContent === text, text);
		// A file: its handle does not give its folder.
		await drop(join(dropFolder, 'dropped.html'));
		await messageIs('"dropped.html" is a file: drop the folder that holds the wiki');
		assert.equal(await page.isHidden('#add'), true);
		assert.deepEqual(await page.evaluate(() => window.__asked), []);
		// Saving to the folder not allowed: nothing is added.
		await page.evaluate(() => { window.__access = 'denied'; });
		await drop(dropFolder);
		await messageIs(`Chrome did not allow saving to the folder "${basename(dropFolder)}"`);
		assert.equal(await page.isHidden('#add'), true);
		assert.deepEqual(await page.evaluate(() => window.__asked), [[basename(dropFolder), 'readwrite']]);
		// Allowed: the form shows the folder and its HTML files, as after the picker.
		await page.evaluate(() => { window.__access = 'granted'; });
		await drop(dropFolder);
		await page.waitForSelector('#add', { state: 'visible' });
		assert.equal(await page.textContent('#folder'), basename(dropFolder));
		assert.deepEqual(await page.$$eval('select#file option', options => options.map(option => option.value)), ['dropped.html', ...NEW_WIKIS]);
		assert.equal(await page.inputValue('input#name'), 'dropped');
		assert.equal(await page.textContent('#message'), '');
		await page.click('button:text-is("Add")');
		await page.waitForSelector('#wikis a[href="w/dropped/dropped.html"]');
		assert.equal((await request('w/dropped/dropped.html')).status, 200);
		assert.match(await page.textContent('#main'), /or drop one anywhere on this page/);
	});

	test('a wiki whose file is not in its folder any more: its row says so, and offers the folder\'s other HTML files', async () => {
		await writeFile('moved/moved.html', wikis.oldest);
		await addWiki('moved', 'moved.html', 'moved');
		const row = page.locator('#wikis li', { has: page.locator('a[href^="w/moved/"]') });
		assert.equal(await row.locator('.missing').count(), 0);
		// Renamed while the loader is closed, e.g. in the file manager: seen when the list is drawn.
		const inFolder = action => page.evaluate(async action => {
			const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('moved');
			await new Function('folder', 'return (async () => {' + action + '})()')(folder);
		}, action);
		await inFolder("await (await folder.getFileHandle('moved.html')).move('renamed.html');");
		await writeFile('moved/other.html', '<!doctype html><title>Other</title>');
		await page.reload();
		await row.locator('.missing').waitFor();
		assert.match(await row.locator('.missing').textContent(), /^The folder has no file "moved\.html"/);
		const replacement = row.getByLabel('In its place');
		assert.deepEqual(await replacement.locator('option').allTextContents(), ['other.html', 'renamed.html']);
		await replacement.selectOption('renamed.html');
		await row.getByRole('button', { name: 'Use this file' }).click();
		await page.waitForSelector('#wikis a[href="w/moved/renamed.html"]');
		assert.equal(await page.textContent('#message'), '"moved" now opens renamed.html: its address changed');
		assert.equal(await row.locator('.missing').count(), 0);
		assert.equal((await request('w/moved/renamed.html')).status, 200);
		assert.equal((await request('w/moved/moved.html')).status, 404);
		// Gone, with no other HTML file: only "Remove" is left.
		await inFolder("await folder.removeEntry('renamed.html'); await folder.removeEntry('other.html');");
		await page.reload();
		await row.locator('.missing').waitFor();
		assert.equal(await row.locator('.missing').textContent(), 'The folder has no file "renamed.html", and no other HTML file');
		const buttons = await row.locator('button').allTextContents();
		assert.ok(buttons.includes('Remove') && !buttons.includes('Use this file'), JSON.stringify(buttons));
		// A folder the page cannot read is not checked: "Allow access" comes first.
		assert.equal(await page.locator('#wikis li', { hasText: 'real.html' }).locator('.missing').count(), 0);
	});

	test('"Keep it in this browser" keeps a wiki in the browser\'s private storage: a file of this computer or a new one, downloaded, deleted by "Remove"', async () => {
		await page.goto(loader);
		await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
		assert.equal(await page.textContent('#in-browser'), 'A wiki kept in this browser is in its own storage, where clearing the site\'s data deletes it: download it now and then. When a wiki is added, your browser may ask to keep the site\'s data: allow it, or the wiki may be lost when the disk runs low.');
		await page.click('button:has-text("Keep it in this browser")');
		await page.waitForSelector('#add', { state: 'visible' });
		assert.equal(await page.isHidden('button:has-text("Keep it in this browser")'), true);
		assert.equal(await page.textContent('#folder-label'), 'Kept in');
		assert.equal(await page.textContent('#folder'), 'this browser');
		// "Change" goes back to the choice, where Chrome has folders too.
		const change = page.getByRole('button', { name: 'Change where the wiki is kept' });
		assert.equal(await change.textContent(), 'Change');
		await change.click();
		assert.equal(await page.isHidden('#add'), true);
		assert.equal(await page.isVisible('button:has-text("Select a folder")'), true);
		await page.click('button:has-text("Keep it in this browser")');
		// The wiki file: one of this computer, through the file input, else a new empty wiki.
		assert.deepEqual(await page.$$eval('select#file option', options => options.map(option => [option.value, option.textContent])), [
			['upload', 'A file from this computer'],
			[EMPTY_WIKI, 'New empty wiki, from tiddlywiki.com'],
			[PRERELEASE, 'New empty wiki, prerelease from tiddlywiki.com']
		]);
		assert.equal(await page.inputValue('select#file'), 'upload');
		const upload = page.getByLabel('File from this computer');
		assert.equal(await upload.getAttribute('accept'), '.html,.htm');
		assert.equal(await page.inputValue('input#name'), '');
		assert.equal(await page.textContent('#address'), '');
		await upload.setInputFiles({ name: 'Kept notes.html', mimeType: 'text/html', buffer: Buffer.from(wikis.oldest) });
		assert.equal(await page.inputValue('input#name'), 'Kept-notes');
		assert.equal(await page.textContent('#address'), 'Its address: w/Kept-notes/Kept notes.html');
		await page.fill('input#name', 'kept');
		await page.click('button:text-is("Add")');
		await page.waitForSelector('#wikis a[href="w/kept/Kept%20notes.html"]');
		assert.equal(await page.textContent('#message'), '"kept" is in the loader. Open it, then bookmark its address.');
		assert.equal(await page.isHidden('#add'), true);
		const row = page.locator('#wikis li', { has: page.locator('a[href="w/kept/Kept%20notes.html"]') });
		assert.equal(await row.locator('.where').textContent(), 'Kept notes.html, kept in this browser');
		assert.deepEqual(await row.locator('button').allTextContents(), ['Download', 'Remove']);
		assert.equal(await readFile('wikis/kept/Kept notes.html'), wikis.oldest);
		// It opens and saves as any wiki of the loader: the service worker writes to the storage.
		await openWiki(loader + 'w/kept/');
		assert.equal(page.url(), loader + 'w/kept/Kept%20notes.html');
		await putSaverReady();
		await save('kept in the browser');
		await fileContains('wikis/kept/Kept notes.html', 'kept in the browser');
		// "Download" gives the file as it is, under its name.
		await page.goto(loader);
		const download = row.getByRole('button', { name: 'Download', exact: true });
		const [plain] = await Promise.all([page.waitForEvent('download'), download.click()]);
		assert.equal(plain.suggestedFilename(), 'Kept notes.html');
		assert.match(readFileSync(await plain.path(), 'utf8'), /kept in the browser/);
		// With files beside it, as the companion moves them out, the row also has "Download with
		// files (ZIP)": a ZIP of the wiki file and its files/, stored. "Download" still gives the
		// wiki file alone. The photo is read in several parts, as a stream gives a file.
		const photo = Buffer.from(Array.from({ length: 300 * 1024 }, (_, i) => (i * 7) % 251));
		await writeFile('wikis/kept/files/photo.png', [...photo]);
		await writeFile('wikis/kept/files/été/note.txt', 'beside the wiki');
		await page.reload();
		await row.waitFor();
		assert.deepEqual(await row.locator('button').allTextContents(), ['Download', 'Download with files (ZIP)', 'Remove']);
		const [alone] = await Promise.all([page.waitForEvent('download'), download.click()]);
		assert.equal(alone.suggestedFilename(), 'Kept notes.html');
		assert.match(readFileSync(await alone.path(), 'utf8'), /kept in the browser/);
		// The page then says what is missing.
		const message = text => waitFor(async () => await page.textContent('#message') === text, 'the message: ' + text);
		const without = 'This is the wiki file alone, without its files, e.g. images. "Download with files (ZIP)" gives both.';
		await message(without);
		const withFiles = row.getByRole('button', { name: 'Download with files (ZIP)' });
		// While the ZIP is made, which takes a while with large files, the page says so, and the
		// button takes no other click.
		await page.evaluate(() => {
			const getFile = FileSystemFileHandle.prototype.getFile;
			const held = new Promise(resolve => { window.releaseFiles = resolve; });
			FileSystemFileHandle.prototype.getFile = async function () {
				if (this.name === 'photo.png') {
					await held;
				}
				return getFile.call(this);
			};
			window.restoreGetFile = () => { FileSystemFileHandle.prototype.getFile = getFile; };
		});
		const downloading = page.waitForEvent('download');
		try {
			await withFiles.click();
			await waitFor(async () => await page.textContent('#message') === 'Preparing the ZIP file', 'the message');
			assert.equal(await withFiles.isDisabled(), true);
		} finally {
			await page.evaluate(() => { window.restoreGetFile(); window.releaseFiles(); });
		}
		const zipped = await downloading;
		assert.equal(zipped.suggestedFilename(), 'Kept notes.zip');
		const zippedFiles = unzipped(readFileSync(await zipped.path()));
		assert.deepEqual(zippedFiles.map(([name]) => name), ['Kept notes.html', 'files/photo.png', 'files/été/note.txt']);
		assert.match(zippedFiles[0][1].toString('utf8'), /kept in the browser/);
		assert.deepEqual(zippedFiles[1][1], photo);
		assert.equal(zippedFiles[2][1].toString('utf8'), 'beside the wiki');
		await waitFor(() => withFiles.isEnabled(), 'the button');
		// The page then says what to do with it.
		const unzip = 'Unzip it, and keep the files folder beside the wiki file';
		assert.equal(await page.textContent('#message'), unzip);
		// Names that differ only in case, which the storage keeps apart: the ZIP has both, and the
		// page says that Windows and macOS may not.
		await writeFile('wikis/kept/files/Photo.png', 'another photo');
		const [clashing] = await Promise.all([page.waitForEvent('download'), withFiles.click()]);
		assert.deepEqual(unzipped(readFileSync(await clashing.path())).map(([name]) => name), ['Kept notes.html', 'files/Photo.png', 'files/photo.png', 'files/été/note.txt']);
		await waitFor(() => withFiles.isEnabled(), 'the button');
		assert.equal(await page.textContent('#message'), `${unzip}. Windows and macOS may see these names as one: "files/Photo.png", "files/photo.png".`);
		await page.evaluate(async () => (await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('wikis')).getDirectoryHandle('kept')).getDirectoryHandle('files')).removeEntry('Photo.png'));
		// A tiddler file written since the wiki file was saved, as Native Saver Tiddlers does at each
		// change: neither download has the change, and the page says so, until the wiki is saved.
		const later = 'The wiki file does not have the last changes. Open the wiki, save it, then download it again.';
		// A tiddler that the wiki file has too is no such change, though its file is newer: a save
		// right after an edit comes before the tiddler's file.
		await writeFile('wikis/kept/tiddlers/Loader test.tid', 'title: Loader test\n\nkept in the browser');
		await writeFile('wikis/kept/tiddlers/Loader test.json', JSON.stringify([{ title: 'Loader test', text: 'kept in the browser' }]));
		await Promise.all([page.waitForEvent('download'), download.click()]);
		await message(without);
		await writeFile('wikis/kept/drafts/Draft of Note.tid', 'title: Draft of Note\n\ntyped since');
		await Promise.all([page.waitForEvent('download'), download.click()]);
		await message(`${without} ${later}`);
		await Promise.all([page.waitForEvent('download'), withFiles.click()]);
		await message(`${unzip}. ${later}`);
		await writeFile('wikis/kept/Kept notes.html', await readFile('wikis/kept/Kept notes.html'));
		await Promise.all([page.waitForEvent('download'), download.click()]);
		await message(without);
		// A file that cannot be read, e.g. replaced meanwhile: no ZIP, nor the wiki file in its
		// place, which "Download" gives. The page says why, with the browser's reason, whose full
		// stop the parentheses do without.
		const downloads = [];
		const onDownload = started => downloads.push(started.suggestedFilename());
		page.on('download', onDownload);
		try {
			await page.evaluate(() => {
				const getFile = FileSystemFileHandle.prototype.getFile;
				FileSystemFileHandle.prototype.getFile = function () {
					return this.name === 'note.txt' ? Promise.reject(new DOMException('The file cannot be read.', 'NotReadableError')) : getFile.call(this);
				};
				window.restoreGetFile = () => { FileSystemFileHandle.prototype.getFile = getFile; };
			});
			try {
				await withFiles.click();
				await waitFor(async () => (await page.textContent('#message')).startsWith('The loader cannot'), 'the message');
			} finally {
				await page.evaluate(() => window.restoreGetFile());
			}
			await waitFor(() => withFiles.isEnabled(), 'the button');
			assert.equal(await page.textContent('#message'), 'The loader cannot download the files (The file cannot be read). "Download" gives the wiki file alone.');
			const [instead] = await Promise.all([page.waitForEvent('download'), download.click()]);
			assert.equal(instead.suggestedFilename(), 'Kept notes.html');
		} finally {
			page.off('download', onDownload);
		}
		assert.deepEqual(downloads, ['Kept notes.html'], 'the failed ZIP downloads nothing');
		// A ZIP of 4 GB or more, or of more than 65,535 files, is refused, before the file over it
		// is read. The limit counts the headers: 30 and 46 bytes a file, with its name twice, and 22
		// at the end.
		const zipOfSize = size => page.evaluate(size => zipOf([['big.mp4', async () => ({ size, lastModified: 0, stream: () => new Blob().stream() })]]).then(() => 'made', error => error.message), size);
		assert.equal(await zipOfSize(2 ** 32 - 1 - 30 - 46 - 22 - 2 * 7), 'made');
		assert.equal(await zipOfSize(2 ** 32 - 30 - 46 - 22 - 2 * 7), 'they make 4 GB or more, too much for a ZIP file');
		assert.equal(await page.evaluate(() => zipOf(Array.from({ length: 0x10000 }, (_, i) => [`${i}.png`, null])).catch(error => error.message)), 'there are more than 65,535, too many for a ZIP file');
		// Without files, "Download" alone again, also with an empty folder left in files/.
		await page.evaluate(async () => {
			const kept = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('wikis')).getDirectoryHandle('kept');
			await kept.removeEntry('files', { recursive: true });
			await (await kept.getDirectoryHandle('files', { create: true })).getDirectoryHandle('empty', { create: true });
		});
		await page.reload();
		await row.waitFor();
		assert.deepEqual(await row.locator('button').allTextContents(), ['Download', 'Remove']);
		await writeFile('wikis/kept/tiddlers/Loader test.json', JSON.stringify([{ title: 'Loader test', text: 'typed since' }]));
		await Promise.all([page.waitForEvent('download'), download.click()]);
		await message(later);
		// A new empty wiki, downloaded from tiddlywiki.com into the storage.
		const counted = await serveEmptyWiki(wikis.current);
		try {
			await page.click('button:has-text("Keep it in this browser")');
			await page.selectOption('select#file', EMPTY_WIKI);
			assert.equal(await page.isHidden('input#upload'), true);
			assert.equal(await page.inputValue('input#name'), 'wiki');
			assert.equal(await page.textContent('#address'), 'Its address: w/wiki/wiki.html');
			await page.fill('input#name', 'fresh');
			await page.click('button:text-is("Add")');
			await page.waitForSelector('#wikis a[href="w/fresh/fresh.html"]');
			assert.equal(counted.downloads, 1);
			assert.equal(await readFile('wikis/fresh/fresh.html'), withPlugin(wikis.current));
		} finally {
			await context.unroute(EMPTY_WIKI);
		}
		// "Remove" deletes the wiki, with its files, once confirmed.
		const question = 'Remove "kept" from this browser? It is deleted, with its files and backups: download it first. Its bookmark and app stop working.';
		await row.getByRole('button', { name: 'Remove' }).click();
		await waitFor(() => browserDialogs.length, 'the question');
		assert.equal(browserDialogs.pop(), question);
		assert.equal(await readFile('wikis/kept/Kept notes.html').then(() => 'kept'), 'kept');
		acceptDialogs = true;
		try {
			await row.getByRole('button', { name: 'Remove' }).click();
			await page.waitForSelector('#wikis a[href="w/kept/Kept%20notes.html"]', { state: 'detached' });
		} finally {
			acceptDialogs = false;
		}
		assert.equal(browserDialogs.pop(), question);
		assert.equal(await page.textContent('#message'), '"kept" is no longer in this browser');
		assert.deepEqual(await filesIn('wikis'), ['fresh']);
		assert.equal((await request('w/kept/Kept%20notes.html')).status, 404);
	});

	test('a browser without folders, e.g. Firefox, has only "Keep it in this browser"; without private storage, nothing', async () => {
		const other = await newPage();
		try {
			await other.addInitScript(() => {
				Object.defineProperty(window, 'showDirectoryPicker', { value: undefined });
				// Nor files: Native Saver does not save there.
				Object.defineProperty(window, 'showSaveFilePicker', { value: undefined });
				// Firefox's handles, of the private storage, cannot be asked for permission.
				Object.defineProperty(FileSystemHandle.prototype, 'queryPermission', { value: undefined });
				Object.defineProperty(FileSystemHandle.prototype, 'requestPermission', { value: undefined });
				// Nor can a dropped item give a handle.
				Object.defineProperty(DataTransferItem.prototype, 'getAsFileSystemHandle', { value: undefined });
				window.__rejections = [];
				window.addEventListener('unhandledrejection', event => window.__rejections.push(String(event.reason)));
			});
			await other.goto(loader);
			await other.waitForSelector('#wikis li');
			assert.equal(await other.textContent('#message'), '');
			assert.equal(await other.isHidden('#unsupported'), true);
			assert.equal(await other.isHidden('button:has-text("Select a folder")'), true);
			assert.equal(await other.isHidden('#from-folder'), true);
			assert.equal(await other.isVisible('#in-browser'), true);
			await other.click('button:has-text("Keep it in this browser")');
			await other.waitForSelector('#add', { state: 'visible' });
			// Nothing to change to.
			assert.equal(await other.isHidden('#change'), true);
			assert.equal(await other.evaluate(() => document.activeElement.id), 'file');
			// A drop: whether the page took the drag over and the drop, from the browser.
			const drop = fill => other.evaluate(fill => {
				const transfer = new DataTransfer();
				new Function('transfer', fill)(transfer);
				const events = ['dragover', 'drop'].map(type => new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }));
				events.forEach(event => document.body.dispatchEvent(event));
				return new Promise(resolve => setTimeout(() => resolve([...events.map(event => event.defaultPrevented), window.__rejections]), 50));
			}, fill);
			// A drag without files is the browser's.
			assert.deepEqual(await drop("transfer.setData('text/plain', 'x');"), [false, false, []]);
			// A file that is not HTML: the page says so, and the form stays as it is.
			assert.deepEqual(await drop("transfer.items.add(new File(['x'], 'notes.txt', { type: 'text/plain' }));"), [true, true, []]);
			assert.equal(await other.textContent('#message'), '"notes.txt" is not a wiki file: drop its HTML file');
			assert.equal(await other.inputValue('input#name'), '');
			// A wiki file is kept in the browser: the form shows it, as when chosen in the form.
			assert.deepEqual(await drop("transfer.items.add(new File(['<html></html>'], 'dropped.html', { type: 'text/html' }));"), [true, true, []]);
			assert.equal(await other.textContent('#message'), '');
			assert.equal(await other.inputValue('select#file'), 'upload');
			assert.deepEqual(await other.$eval('input#upload', input => [...input.files].map(file => file.name)), ['dropped.html']);
			assert.equal(await other.isVisible('label:has-text("File from this computer")'), true);
			assert.equal(await other.inputValue('input#name'), 'dropped');
			assert.match(await other.textContent('#address'), /w\/dropped\/dropped\.html/);
			// The wikis of this browser's storage are listed with their "Download": they were not
			// added from a folder.
			assert.deepEqual(await other.locator('#wikis li', { hasText: 'fresh.html' }).locator('button').allTextContents(), ['Download', 'Remove']);
			// Firefox puts the request to keep the site's data to the user. Without folders, it comes
			// with "Add", the action it concerns, and not when the page opens; the page says so.
			assert.equal(await other.textContent('#in-browser'), 'A wiki kept in this browser is in its own storage, where clearing the site\'s data deletes it: download it now and then. When a wiki is added, your browser may ask to keep the site\'s data: allow it, or the wiki may be lost when the disk runs low.');
			assert.equal(await other.evaluate(() => window.__persistCalls), 0);
			await other.getByLabel('File from this computer').setInputFiles({ name: 'asked.html', mimeType: 'text/html', buffer: Buffer.from(wikis.oldest) });
			await other.click('button:text-is("Add")');
			await other.waitForSelector('#wikis a[href="w/asked/asked.html"]');
			assert.equal(await other.evaluate(() => window.__persistCalls), 1);
			// A new empty wiki offers the plugin, which saves by PUT in the loader even without file pickers.
			await serveEmptyWiki(wikis.current);
			try {
				await other.click('button:has-text("Keep it in this browser")');
				await other.selectOption('select#file', EMPTY_WIKI);
				assert.equal(await other.isVisible('label:has-text("With the Native Saver plugin")'), true);
				assert.equal(await other.isVisible(SAVER_HINT), true);
				assert.equal(await other.isChecked('input#with-saver'), true);
				await other.fill('input#name', 'firefoxwiki');
				await other.click('button:text-is("Add")');
				await other.waitForSelector('#wikis a[href="w/firefoxwiki/firefoxwiki.html"]');
				await other.click('#wikis a[href="w/firefoxwiki/firefoxwiki.html"]');
				await other.waitForFunction(() => window.$tw && $tw.wiki && $tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status')?.fields.state === 'ready');
				assert.equal(await other.evaluate(() => $tw.wiki.getTiddler('$:/temp/plugins/slaymaker1907/browser-nativesaver/status').fields.server), 'checks');
				await other.evaluate(() => {
					$tw.wiki.addTiddler({ title: 'FirefoxNote', text: 'Saved through Native Saver PUT' });
					$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
				});
				await waitFor(async () => (await readFile('wikis/firefoxwiki/firefoxwiki.html')).includes('Saved through Native Saver PUT'), 'Firefox PUT save');
				await other.goto(loader);
				await other.waitForSelector('#wikis a[href="w/firefoxwiki/firefoxwiki.html"]');
			} finally {
				await context.unroute(EMPTY_WIKI);
			}
			// Removed again, so that the storage holds only "fresh".
			acceptDialogs = true;
			try {
				for (const name of ['asked', 'firefoxwiki']) {
					await other.locator('#wikis li', { hasText: `${name}.html` }).getByRole('button', { name: 'Remove' }).click();
					await other.waitForSelector(`#wikis a[href="w/${name}/${name}.html"]`, { state: 'detached' });
					browserDialogs.pop();
				}
			} finally {
				acceptDialogs = false;
			}
		} finally {
			await other.close();
		}
		const bare = await newPage();
		try {
			await bare.addInitScript(() => {
				Object.defineProperty(window, 'showDirectoryPicker', { value: undefined });
				Object.defineProperty(StorageManager.prototype, 'getDirectory', { value: undefined });
			});
			await bare.goto(loader);
			assert.equal(await bare.textContent('#unsupported'), 'The loader needs a current browser, at an https address or on localhost');
			assert.equal(await bare.isHidden('#main'), true);
		} finally {
			await bare.close();
		}
	});

	test('"Remove" takes off the list a wiki kept in the browser whose folder is gone, e.g. after the browser cleared part of the site\'s data', async () => {
		await page.goto(loader);
		await page.waitForSelector('#wikis a[href="w/fresh/fresh.html"]');
		await page.evaluate(async () => (await (await navigator.storage.getDirectory()).getDirectoryHandle('wikis')).removeEntry('fresh', { recursive: true }));
		acceptDialogs = true;
		try {
			await page.locator('#wikis li', { hasText: 'fresh.html' }).getByRole('button', { name: 'Remove' }).click();
			await page.waitForSelector('#wikis a[href="w/fresh/fresh.html"]', { state: 'detached' });
		} finally {
			acceptDialogs = false;
		}
		assert.match(browserDialogs.pop(), /^Remove "fresh" from this browser\?/);
		assert.equal(await page.textContent('#message'), '"fresh" is no longer in this browser');
		await page.reload();
		await page.waitForSelector('#wikis li');
		assert.equal(await page.locator('#wikis a[href="w/fresh/fresh.html"]').count(), 0);
	});

	test('a wiki is removed from the loader once confirmed, and then has no address any more', async () => {
		const question = 'Remove "journal" from the loader? Its folder stays as it is. Its bookmark and app stop working.';
		const remove = '#wikis li:has-text("journal") button:has-text("Remove")';
		await page.goto(loader);
		await page.click(remove);
		await waitFor(() => browserDialogs.length, 'the question');
		assert.equal(browserDialogs.pop(), question);
		// "Cancel" keeps the wiki.
		assert.equal((await request('w/journal/journal.html')).status, 200);
		await page.reload();
		// The page lists the wikis once it has read them.
		await page.waitForSelector('#wikis li');
		assert.equal(await page.isVisible('#wikis a[href="w/journal/journal.html"]'), true);
		assert.equal(await page.textContent('#message'), '');

		acceptDialogs = true;
		try {
			await page.click(remove);
			await page.waitForSelector('#wikis a[href="w/journal/journal.html"]', { state: 'detached' });
		} finally {
			acceptDialogs = false;
		}
		assert.equal(browserDialogs.pop(), question);
		assert.equal(await page.textContent('#message'), '"journal" is no longer in the loader');
		assert.equal((await page.goto(loader + 'w/journal/journal.html')).status(), 404);
		assert.match(await readFile('journal/journal.html'), /saved in the journal/);
	});

	test('"Remove" shows the error when IndexedDB fails, and keeps the wiki', async () => {
		await page.goto(loader);
		await page.waitForSelector('#wikis li');
		// As on a full disk: the store cannot be opened.
		await page.evaluate(() => {
			indexedDB.open = () => {
				const request = { error: new DOMException('Disk full', 'QuotaExceededError') };
				setTimeout(() => request.onerror && request.onerror());
				return request;
			};
		});
		acceptDialogs = true;
		try {
			await page.click('#wikis li:has-text("iconic") button:has-text("Remove")');
			await page.waitForSelector('#message:text-is("Disk full")');
		} finally {
			acceptDialogs = false;
		}
		assert.match(browserDialogs.pop(), /^Remove "iconic"/);
		assert.equal(await page.isVisible('#wikis a[href="w/iconic/iconic.html"]'), true);
		await page.reload();
		await page.waitForSelector('#wikis a[href="w/iconic/iconic.html"]');
	});

	test('a wiki with the plugin saves by PUT, keeps its backups beside it, and shows its own dialog on a conflict', async () => {
		const STATUS = '$:/temp/plugins/slaymaker1907/browser-nativesaver/status';
		const status = () => page.evaluate(STATUS => ($tw.wiki.getTiddler(STATUS) || { fields: {} }).fields, STATUS);
		const stateIs = state => page.waitForFunction(([STATUS, state]) => ($tw.wiki.getTiddler(STATUS) || { fields: {} }).fields.state === state, [STATUS, state]);
		const listedBackups = () => page.evaluate(() => $tw.wiki.filterTiddlers('[prefix[$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/]get[url]]'));
		// The wiki in a backup, which holds it compressed when that makes it smaller.
		const unzipped = text => {
			const data = text.match(/<script id="nativesaver-backup" type="application\/octet-stream">([^<]*)<\/script>/);
			return data ? zlib.gunzipSync(Buffer.from(data[1], 'base64')).toString('utf8') : text;
		};
		const opened = async () => {
			await openWiki(loader + 'w/plugged/plugged.html');
			await stateIs('ready');
		};
		await page.goto(loader);
		await writeFile('plugged/plugged.html', wikis.plugin);
		await addWiki('plugged', 'plugged.html', 'plugged');
		await opened();
		assert.equal((await status()).server, 'checks');
		assert.equal((await status()).file, 'plugged.html');
		assert.equal((await status()).remembered, 'no');
		await save('saved by the plugin in the loader');
		const saved = await fileContains('plugged/plugged.html', 'saved by the plugin in the loader');
		assert.notEqual((await status())['last-saved'] || '', '', 'by the plugin, not TiddlyWiki\'s own saver');
		assert.ok(!saved.includes('manifest.webmanifest'), 'the manifest link is not in the file');
		// For the plugins that write files beside the wiki: no folder handle, but the storage.
		assert.deepEqual(await page.evaluate(async () => {
			const folder = $tw.modules.execute('$:/plugins/slaymaker1907/browser-nativesaver/folder.js');
			const storage = await folder.wikiStorage();
			await storage.write('files/note.txt', 'beside the wiki');
			return [await folder.wikiFolder(), (await storage.list('files')).map(entry => entry.kind + ' ' + entry.name)];
		}), [null, ['file note.txt']]);
		assert.equal(await readFile('plugged/files/note.txt'), 'beside the wiki');

		// Opened again, the page has the file's revision: the next save finds no conflict.
		await opened();
		await page.evaluate(() => {
			const settings = '$:/plugins/slaymaker1907/browser-nativesaver/settings-data';
			$tw.wiki.addTiddler(new $tw.Tiddler($tw.wiki.getTiddler(settings), { 'save-style': 'single-file-version-backup' }));
		});
		await save('saved with a backup');
		await fileContains('plugged/plugged.html', 'saved with a backup');
		assert.equal((await status()).state, 'ready');
		const url = await waitFor(async () => (await listedBackups())[0], 'a backup listed');
		assert.match(url, /^backups\/plugged\/plugged\.[^/]+\.html$/);
		const backup = await request(url);
		assert.equal(backup.status, 200);
		assert.ok(backup.text.length < unzipped(backup.text).length / 3, 'compressed');
		assert.ok(unzipped(backup.text).includes('saved with a backup'), 'a dated copy of the save');
		assert.equal((await status())['backup-folder'], 'backups/plugged');
		assert.deepEqual(browserDialogs, []);

		// A file changed elsewhere: the plugin's dialog, not TiddlyWiki's alert. "Replace" keeps
		// that version as a backup, then saves.
		const elsewhere = (await readFile('plugged/plugged.html')) + '<!-- changed elsewhere -->';
		await writeFile('plugged/plugged.html', elsewhere);
		await save('a save that must not replace the other version');
		await stateIs('conflict');
		assert.equal((await status())['can-reload'], 'yes');
		assert.equal(await readFile('plugged/plugged.html'), elsewhere);
		await page.waitForSelector('.tc-nativesaver-dialog');
		await page.click('.tc-nativesaver-dialog button:text-is("Replace plugged.html")');
		await fileContains('plugged/plugged.html', 'a save that must not replace the other version');
		await stateIs('ready');
		const backups = await waitFor(async () => {
			const names = await listedBackups();
			return names.length >= 2 ? names : null;
		}, 'the replaced version among the backups');
		const kept = (await Promise.all(backups.map(name => readFile('plugged/' + name)))).map(unzipped);
		assert.ok(kept.some(text => text.endsWith('<!-- changed elsewhere -->')), 'the replaced version is kept');
		assert.deepEqual(browserDialogs, []);

		// The backup opens at its address as a copy, which the plugin does not save.
		await openWiki(loader + 'w/plugged/' + url);
		assert.equal((await status()).state, 'copy');
	});

	test('with the companion, an image of 100 kB or more goes beside the wiki by PUT, and shows from there', async () => {
		const STATUS = '$:/temp/plugins/slaymaker1907/browser-nativesaver/status';
		const photo = () => page.evaluate(() => ({
			text: $tw.wiki.getTiddlerText('my photo.png').length,
			uri: $tw.wiki.getTiddler('my photo.png').fields._canonical_uri || null,
			alerts: $tw.wiki.filterTiddlers('[prefix[$:/temp/alerts/]get[text]]')
		}));
		await page.goto(loader);
		await writeFile('pictures/pictures.html', wikis.companion);
		await addWiki('pictures', 'pictures.html', 'pictures');
		await openWiki(loader + 'w/pictures/pictures.html');
		await page.waitForFunction(STATUS => $tw.uploadHandler && ($tw.wiki.getTiddler(STATUS) || { fields: {} }).fields.state === 'ready', STATUS);
		// Nothing to set up: File Uploads' uploader is the companion, and its own uploads are off.
		assert.deepEqual(await page.evaluate(() => [$tw.wiki.getTiddlerText('$:/config/fileUploader'), $tw.wiki.getTiddlerText('$:/config/fileUploads/uploadsEnabled')]), ['nativesaver', 'no']);
		const puts = hostRequests.length;
		// What the page asks of the image's address, which its service worker answers.
		const asked = [];
		const onRequest = request => request.url().endsWith('/files/my%20photo.png') && asked.push(request.method());
		page.on('request', onRequest);
		// As an imported image: File Uploads' filter takes binary tiddlers of 100 kB and more.
		await page.evaluate(() => $tw.wiki.addTiddler({ title: 'my photo.png', type: 'image/png', text: 'iVBORw0KGgo' + 'A'.repeat(120000) }));
		await waitFor(async () => (await photo()).uri, 'the image to be moved out of the wiki');
		page.off('request', onRequest);
		assert.ok(asked.includes('PUT'), asked.join());
		assert.ok(!asked.includes('GET'), 'the image written is not downloaded back: ' + asked.join());
		assert.deepEqual(await photo(), { text: 0, uri: 'files/my%20photo.png', alerts: [] });
		const file = await request(loader + 'w/pictures/files/my%20photo.png');
		assert.equal(file.status, 200);
		assert.equal(file.type, 'image/png');
		assert.equal(file.bytes.length, 90008, 'the whole image, beside the wiki');
		assert.equal(await page.evaluate(() => $tw.wiki.renderText('text/html', 'text/vnd.tiddlywiki', '{{my photo.png}}')), '<img src="files/my%20photo.png">');
		assert.equal(hostRequests.length, puts, 'the service worker took the file: nothing reached the site');
		assert.deepEqual(browserDialogs, []);
	});

	test('a wiki with the plugin offers "Install app" in its settings where the browser installs apps, and the click calls navigator.install() with no argument', async () => {
		const STATUS = '$:/temp/plugins/slaymaker1907/browser-nativesaver/status';
		const SETTINGS = '$:/plugins/slaymaker1907/browser-nativesaver/settings';
		// The wiki's page in a tab of its own, in a browser with navigator.install(), and in one without.
		const openIn = async (install) => {
			const tab = await context.newPage();
			await tab.addInitScript(install => {
				window.__installs = [];
				Object.defineProperty(navigator, 'install', { configurable: true, value: install ? function (...args) { window.__installs.push(args); return Promise.resolve(); } : undefined });
			}, install);
			await tab.goto(loader + 'w/app/app.html');
			await tab.waitForFunction(STATUS => window.$tw && $tw.rootWidget && ($tw.wiki.getTiddler(STATUS) || { fields: {} }).fields.state === 'ready', STATUS);
			return tab;
		};
		await page.goto(loader);
		await writeFile('app/app.html', wikis.plugin);
		await addWiki('app', 'app.html', 'app');

		const installing = await openIn(true);
		assert.equal(await installing.evaluate(STATUS => $tw.wiki.getTiddler(STATUS).fields.install, STATUS), 'yes');
		// The settings, open in the story river.
		await installing.evaluate(() => {
			$tw.wiki.addTiddler({ title: 'Saver', text: '{{$:/plugins/slaymaker1907/browser-nativesaver/settings}}' });
			$tw.wiki.addTiddler({ title: '$:/StoryList', list: ['Saver'] });
		});
		await installing.click('.tc-tiddler-frame button:text-is("Install app")');
		await installing.waitForFunction(() => window.__installs.length === 1);
		assert.deepEqual(await installing.evaluate(() => window.__installs), [[]], 'no argument: the page\'s own manifest');
		assert.equal(await installing.evaluate(() => document.querySelector('link[rel="manifest"]').getAttribute('href')), 'manifest.webmanifest');
		await installing.close();

		const plain = await openIn(false);
		assert.equal(await plain.evaluate(STATUS => $tw.wiki.getTiddler(STATUS).fields.install, STATUS), '');
		assert.doesNotMatch(await plain.evaluate(SETTINGS => $tw.wiki.renderTiddler('text/html', SETTINGS), SETTINGS), /Install app/);
		await plain.close();
		assert.deepEqual(browserDialogs, []);
	});

	test('when a wiki\'s folder is deleted while the wiki is open, saving shows the plugin dialog once without an alert', async () => {
		const STATUS = '$:/temp/plugins/slaymaker1907/browser-nativesaver/status';
		await writeFile('vanished/wiki.html', wikis.plugin);
		await addWiki('vanished', 'wiki.html', 'vanished');
		await openWiki(loader + 'w/vanished/wiki.html');
		await page.waitForFunction(STATUS => $tw.wiki.getTiddler(STATUS)?.fields.state === 'ready', STATUS);
		await page.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry('vanished', { recursive: true }));
		for (const note of ['first edit', 'second edit']) {
			await page.evaluate(note => {
				$tw.wiki.addTiddler({ title: 'Note', text: note });
				$tw.rootWidget.dispatchEvent({ type: 'tm-auto-save-wiki' });
			}, note);
			await page.waitForFunction(STATUS => $tw.wiki.getTiddler(STATUS)?.fields.state === 'error', STATUS);
		}
		const dialog = page.locator('.tc-modal');
		await dialog.waitFor();
		assert.match(await dialog.textContent(), /The folder "vanished" was moved or deleted\. Add it again in the loader\./);
		assert.deepEqual(browserDialogs, []);
		// Clean up "vanished" from IDB so later showWikis() renders don't probe a deleted handle.
		await page.goto(loader);
		acceptDialogs = true;
		try {
			await page.click('#wikis li:has(a[href="w/vanished/wiki.html"]) button:has-text("Remove")');
			await page.waitForSelector('#wikis a[href="w/vanished/wiki.html"]', { state: 'detached' });
		} finally {
			acceptDialogs = false;
		}
		browserDialogs.pop();
	});

	test('"Use this file" refuses a file already in the loader, concurrent browser adds keep the added folder, and "Add" recovers after a store error', async () => {
		const mini = '<!doctype html><title>Mini</title>';
		await writeFile('shared/one.html', mini);
		await writeFile('shared/two.html', mini);
		await addWiki('shared', 'one.html', 'shared-one');
		await addWiki('shared', 'two.html', 'shared-two');
		await page.evaluate(async () => {
			const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('shared');
			await folder.removeEntry('two.html');
		});
		await page.reload();
		const row = page.locator('#wikis li', { has: page.locator('a[href="w/shared-two/two.html"]') });
		await row.locator('.missing').waitFor();
		await row.getByLabel('In its place').selectOption('one.html');
		await row.getByRole('button', { name: 'Use this file' }).click();
		await page.waitForSelector('#message:text-is("The loader has this file already, as \\"shared-one\\"")');
		assert.equal(await page.locator('#wikis a[href="w/shared-two/two.html"]').count(), 1);

		// Concurrent browser-wiki adds under the same name, and synchronous IDB throw recovery.
		let release;
		await serveEmptyWiki(mini, new Promise(resolve => { release = resolve; }));
		try {
			await page.click('button:has-text("Keep it in this browser")');
			await page.waitForSelector('#add', { state: 'visible' });
			await page.selectOption('select#file', EMPTY_WIKI);
			await page.uncheck('input#with-saver');
			await page.fill('input#name', 'raced');
			// Kick off two concurrent add() calls for "raced" in the same origin.
			const secondAdd = page.evaluate(empty => add({ folder: null, name: 'raced', file: 'raced.html', emptyWiki: empty, withSaver: false, upload: null, token: 'browser' }), EMPTY_WIKI);
			await page.click('button:text-is("Add")');
			await page.waitForSelector('#message:text-is("Downloading the empty wiki from tiddlywiki.com")');
			release();
			await secondAdd;
			await waitFor(async () => !await page.isDisabled('button:text-is("Add")'), 'Add button to settle');
			assert.equal((await request('w/raced/raced.html')).status, 200, 'the added wiki\'s OPFS folder was not deleted');

			await page.click('button:has-text("Keep it in this browser")');
			await page.selectOption('select#file', EMPTY_WIKI);
			await page.uncheck('input#with-saver');
			await page.fill('input#name', 'clone-fail');
			await page.evaluate(() => {
				const orig = IDBObjectStore.prototype.add;
				IDBObjectStore.prototype.add = function () {
					IDBObjectStore.prototype.add = orig;
					throw new DOMException('Cannot clone handle', 'DataCloneError');
				};
			});
			await page.click('button:text-is("Add")');
			await page.waitForSelector('#message:has-text("Cannot clone handle")');
			assert.equal(await page.isDisabled('button:text-is("Add")'), false);
		} finally {
			await context.unroute(EMPTY_WIKI);
		}
	});

	test('tiddlers/ and drafts/ support PUT and DELETE with If-Match / If-None-Match and expose ETags in listings', async () => {
		const STATUS = '$:/temp/plugins/slaymaker1907/browser-nativesaver/status';
		await page.goto(loader);
		await writeFile('tidfiles/tidfiles.html', wikis.plugin);
		await addWiki('tidfiles', 'tidfiles.html', 'tidfiles');
		await openWiki(loader + 'w/tidfiles/tidfiles.html');
		await page.waitForFunction(STATUS => ($tw.wiki.getTiddler(STATUS) || { fields: {} }).fields.state === 'ready', STATUS);

		for (const dir of ['tiddlers', 'drafts']) {
			const filePath = `${dir}/Note.tid`;
			const fileOpt = await request(filePath, { method: 'OPTIONS' });
			assert.equal(fileOpt.status, 200);
			assert.equal(await page.evaluate(async p => (await fetch(p, { method: 'OPTIONS' })).headers.get('allow'), filePath), 'GET, HEAD, PUT, DELETE, OPTIONS');
			const dirOpt = await page.evaluate(async p => (await fetch(p, { method: 'OPTIONS' })).headers.get('allow'), `${dir}/`);
			assert.equal(dirOpt, 'GET, HEAD, OPTIONS');

			// Conditional PUT on missing file -> 412; create-only -> 201 + SHA-256 content-hash ETag.
			assert.equal((await request(filePath, { method: 'PUT', body: 'nope', headers: { 'if-match': '"1-2"' } })).status, 412);
			const created = await request(filePath, { method: 'PUT', body: 'title: Note\n\nv1', headers: { 'if-none-match': '*' } });
			assert.equal(created.status, 201);
			assert.match(created.etag, /^"[0-9a-f]{64}"$/);
			assert.equal((await request(filePath, { method: 'PUT', body: 'dup', headers: { 'if-none-match': '*' } })).status, 412);
			assert.equal((await request(filePath, { method: 'PUT', body: 'dup', headers: { 'if-none-match': created.etag } })).status, 412);

			// Conditional replace (same byte length!) updates SHA-256 ETag; listing JSON carries matching ETag; stale If-Match returns 412.
			const updated = await request(filePath, { method: 'PUT', body: 'title: Note\n\nv2', headers: { 'if-match': created.etag } });
			assert.equal(updated.status, 204);
			assert.match(updated.etag, /^"[0-9a-f]{64}"$/);
			assert.notEqual(updated.etag, created.etag);
			assert.equal((await request(filePath, { method: 'PUT', body: 'stale', headers: { 'if-match': created.etag } })).status, 412);

			const listed = JSON.parse((await request(`${dir}/`, { headers: { accept: 'application/json' } })).text);
			assert.deepEqual(listed.map(e => [e.kind, e.name, e.etag]), [['file', 'Note.tid', updated.etag]]);
			assert.equal((await request(filePath, { method: 'HEAD' })).etag, updated.etag);

			// Stale/matching precondition blocks DELETE (412); matching ETag deletes (204); subsequent DELETE -> 404.
			assert.equal((await request(filePath, { method: 'DELETE', headers: { 'if-match': created.etag } })).status, 412);
			assert.equal((await request(filePath, { method: 'DELETE', headers: { 'if-none-match': '*' } })).status, 412);
			assert.equal((await request(filePath, { method: 'DELETE', headers: { 'if-none-match': updated.etag } })).status, 412);
			assert.equal((await request(filePath, { method: 'DELETE', headers: { 'if-match': updated.etag } })).status, 204);
			assert.equal((await request(filePath, { method: 'DELETE' })).status, 404);
		}

		// JSON tiddlers keep application/json content-type and end-to-end wikiStorage() uses ETags seamlessly.
		const jsonPut = await request('tiddlers/data.json', { method: 'PUT', body: '[{"title":"data.json"}]' });
		assert.equal(jsonPut.status, 201);
		assert.equal((await request('tiddlers/data.json')).type, 'application/json');
		assert.equal((await request('tiddlers/data.json', { method: 'DELETE', headers: { 'if-match': jsonPut.etag } })).status, 204);

		const storageRes = await page.evaluate(async () => {
			const folder = $tw.modules.execute('$:/plugins/slaymaker1907/browser-nativesaver/folder.js');
			const storage = await folder.wikiStorage();
			const canTiddlers = await storage.canWrite('tiddlers/.nativesaver-tiddlers-probe');
			const canDrafts = await storage.canWrite('drafts/.nativesaver-tiddlers-probe');
			const v1 = await storage.put('tiddlers/FromStorage.tid', 'title: FromStorage\n\nv1', null);
			const v2 = await storage.put('tiddlers/FromStorage.tid', 'title: FromStorage\n\nv2', v1);
			const listed = await storage.list('tiddlers');
			const listedEntry = listed.find(e => e.name === 'FromStorage.tid');
			return { canTiddlers, canDrafts, v1Etag: v1.etag, v2Etag: v2.etag, listedEtag: listedEntry && listedEntry.etag };
		});
		assert.equal(storageRes.canTiddlers, true);
		assert.equal(storageRes.canDrafts, true);
		assert.match(storageRes.v1Etag, /^"[0-9a-f]{64}"$/);
		assert.match(storageRes.v2Etag, /^"[0-9a-f]{64}"$/);
		assert.notEqual(storageRes.v2Etag, storageRes.v1Etag);
		assert.equal(storageRes.listedEtag, storageRes.v2Etag);

		// 1. Same-size external OPFS edit before put/delete is caught by verifyHeadEtag -> ConflictError.
		await writeFile('tidfiles/tiddlers/FromStorage.tid', 'title: FromStorage\n\nv3');
		const preHeadConflict = await page.evaluate(async oldEtag => {
			const folder = $tw.modules.execute('$:/plugins/slaymaker1907/browser-nativesaver/folder.js');
			const storage = await folder.wikiStorage();
			const results = {};
			try {
				await storage.put('tiddlers/FromStorage.tid', 'stale', { etag: oldEtag });
			} catch (err) {
				results.putErr = err.name;
			}
			try {
				await storage.delete('tiddlers/FromStorage.tid', { etag: oldEtag });
			} catch (err) {
				results.delErr = err.name;
			}
			return results;
		}, storageRes.v2Etag);
		assert.deepEqual(preHeadConflict, { putErr: 'ConflictError', delErr: 'ConflictError' });
		assert.equal(await readFile('tidfiles/tiddlers/FromStorage.tid'), 'title: FromStorage\n\nv3');

		// 2. Same-size external OPFS edit racing right after HEAD reaches the service worker's own 412 on PUT and DELETE.
		const swConflict = await page.evaluate(async () => {
			const writeOpfs = async content => {
				let dir = await navigator.storage.getDirectory();
				for (const part of ['tidfiles', 'tiddlers']) {
					dir = await dir.getDirectoryHandle(part);
				}
				const writable = await (await dir.getFileHandle('FromStorage.tid')).createWritable();
				await writable.write(content);
				await writable.close();
			};
			const folder = $tw.modules.execute('$:/plugins/slaymaker1907/browser-nativesaver/folder.js');
			const storage = await folder.wikiStorage();
			const v3 = await storage.entry('tiddlers/FromStorage.tid');
			const origFetch = window.fetch;
			let nextRaceEdit = null;
			const statuses = [];
			window.fetch = async (input, init) => {
				const res = await origFetch(input, init);
				const method = (init && init.method) || 'GET';
				if (String(input).includes('FromStorage.tid')) {
					statuses.push([method, res.status]);
					if (method === 'HEAD' && nextRaceEdit) {
						const edit = nextRaceEdit;
						nextRaceEdit = null;
						await writeOpfs(edit);
					}
				}
				return res;
			};
			const results = { statuses };
			try {
				nextRaceEdit = 'title: FromStorage\n\nv4';
				try {
					await storage.put('tiddlers/FromStorage.tid', 'stale', v3);
				} catch (err) {
					results.putErr = err.name;
				}
				const v4 = await storage.entry('tiddlers/FromStorage.tid');
				nextRaceEdit = 'title: FromStorage\n\nv5';
				try {
					await storage.delete('tiddlers/FromStorage.tid', v4);
				} catch (err) {
					results.delErr = err.name;
				}
			} finally {
				window.fetch = origFetch;
			}
			const v5 = await storage.entry('tiddlers/FromStorage.tid');
			await storage.delete('tiddlers/FromStorage.tid', v5);
			return results;
		});
		assert.equal(swConflict.putErr, 'ConflictError');
		assert.equal(swConflict.delErr, 'ConflictError');
		assert.deepEqual(swConflict.statuses, [['HEAD', 200], ['PUT', 412], ['HEAD', 200], ['HEAD', 200], ['DELETE', 412]]);
		assert.deepEqual(browserDialogs, []);

		await page.goto(loader);
		acceptDialogs = true;
		try {
			await page.click('#wikis li:has(a[href="w/tidfiles/tidfiles.html"]) button:has-text("Remove")');
			await page.waitForSelector('#wikis a[href="w/tidfiles/tidfiles.html"]', { state: 'detached' });
		} finally {
			acceptDialogs = false;
		}
		browserDialogs.pop();
	});

	test('tiddler-files <head> opening script and external snapshot reconciliation work end-to-end in Chrome', async () => {
		const STATUS = '$:/temp/plugins/slaymaker1907/browser-nativesaver/status';
		const initialHtml = emptyWiki('tiddlywiki-oldest', { plugin: true, tiddlers: tiddlerFilesSelected() });
		await page.goto(loader);
		await writeFile('tidopen/tidopen.html', initialHtml);
		await addWiki('tidopen', 'tidopen.html', 'tidopen');
		await openWiki(loader + 'w/tidopen/tidopen.html');
		await page.waitForFunction(STATUS =>
			($tw.wiki.getTiddler(STATUS) || { fields: {} }).fields.state === 'ready' &&
			$tw.syncer && $tw.syncer.syncadaptor && $tw.syncer.syncadaptor.isReady(),
		STATUS);

		await page.evaluate(() => {
			$tw.wiki.addTiddler({ title: 'Alpha', text: 'v1' });
			$tw.wiki.addTiddler({ title: 'ToDelete', text: 'gone soon' });
			$tw.wiki.addTiddler({ title: 'FirefoxEdit', text: 'unique-firefox-v1' });
			$tw.wiki.addTiddler({ title: "Draft of 'Beta'", text: 'draft v1', 'draft.of': 'Beta', 'draft.title': 'Beta' });
		});
		await page.waitForFunction(() => $tw.syncer && !$tw.syncer.isDirty());
		assert.match(await readFile('tidopen/tiddlers/Alpha.tid'), /v1/);
		assert.match(await readFile('tidopen/tiddlers/ToDelete.tid'), /gone soon/);
		assert.match(await readFile('tidopen/tiddlers/FirefoxEdit.tid'), /unique-firefox-v1/);
		assert.match(await readFile("tidopen/drafts/Draft of 'Beta'.tid"), /draft v1/);

		await page.evaluate(() => { $tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' }); });
		const savedSnap = await fileContains('tidopen/tidopen.html', 'id="nativesaver-tiddlers-open"');
		assert.match(savedSnap, /id="nativesaver-tiddlers-manifest"/);
		assert.match(savedSnap, /"snapshot":"[0-9a-f]{16}"/);

		// 1. Mutate tiddlers/ in OPFS while closed (update, create, delete) -> <head> applies all three before boot.
		await page.goto(loader);
		await writeFile('tidopen/tiddlers/Alpha.tid', 'title: Alpha\n\nfrom git v2');
		await writeFile('tidopen/tiddlers/FromGit.tid', 'title: FromGit\n\nbrand new from git');
		await page.evaluate(async () => {
			let dir = await navigator.storage.getDirectory();
			dir = await dir.getDirectoryHandle('tidopen');
			dir = await dir.getDirectoryHandle('tiddlers');
			await dir.removeEntry('ToDelete.tid');
		});

		await openWiki(loader + 'w/tidopen/tidopen.html');
		const openedState = await page.evaluate(() => ({
			alpha: $tw.wiki.getTiddlerText('Alpha'),
			fromGit: $tw.wiki.getTiddlerText('FromGit'),
			toDeleteExists: $tw.wiki.tiddlerExists('ToDelete'),
			draftBeta: $tw.wiki.getTiddlerText("Draft of 'Beta'")
		}));
		assert.deepEqual(openedState, {
			alpha: 'from git v2',
			fromGit: 'brand new from git',
			toDeleteExists: false,
			draftBeta: 'draft v1'
		});
		await page.waitForFunction(STATUS =>
			($tw.wiki.getTiddler(STATUS) || { fields: {} }).fields.state === 'ready' &&
			$tw.syncer && $tw.syncer.syncadaptor && $tw.syncer.syncadaptor.isReady() &&
			!$tw.syncer.isDirty(),
		STATUS);
		await page.evaluate(() => { $tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' }); });
		const syncedSnap = await fileContains('tidopen/tidopen.html', 'from git v2');

		// 2. Simulate an external saver (e.g. Firefox or Timimi) editing FirefoxEdit inside the HTML store
		// without updating tiddlers/FirefoxEdit.tid -> next opening reconciles and updates tiddlers/FirefoxEdit.tid.
		await page.goto(loader);
		assert.ok(syncedSnap.includes('unique-firefox-v1'));
		await writeFile('tidopen/tidopen.html', syncedSnap.replace('unique-firefox-v1', 'edited-by-external-saver'));

		await openWiki(loader + 'w/tidopen/tidopen.html');
		await waitFor(() => readFile('tidopen/tiddlers/FirefoxEdit.tid').then(s => s.includes('edited-by-external-saver')).catch(() => false), 'FirefoxEdit.tid updated');
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddlerText('FirefoxEdit')), 'edited-by-external-saver');
		assert.deepEqual(browserDialogs, []);

		await page.goto(loader);
		acceptDialogs = true;
		try {
			await page.click('#wikis li:has(a[href="w/tidopen/tidopen.html"]) button:has-text("Remove")');
			await page.waitForSelector('#wikis a[href="w/tidopen/tidopen.html"]', { state: 'detached' });
		} finally {
			acceptDialogs = false;
		}
		browserDialogs.pop();
	});

	test('tiddler files: a wiki that just got the plugin stays one file; with the setting selected, a save and a reload write every tiddler; clearing the setting saves the wiki as one file, and selecting it again brings both sides together', async () => {
		const STATUS = '$:/temp/plugins/slaymaker1907/browser-nativesaver/status';
		const STATE = '$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state';
		const SETTINGS = '$:/plugins/theophile.dev/nativesaver-tiddlers/settings';
		const LABEL = 'Save each tiddler to a file of its own';
		const own = [
			{ title: 'Kept', text: 'in the wiki before the plugin' },
			{ title: 'Other', text: 'another one', tags: 'x' },
			{ title: "Draft of 'Kept'", text: 'a draft', 'draft.of': 'Kept', 'draft.title': 'Kept' }
		];
		// A wiki that just got the plugin: no tiddler files yet, and no manifest.
		const html = emptyWiki('tiddlywiki-oldest', { plugin: true, tiddlers: [...tiddlerFilesPlugin(), ...own] });
		assert.doesNotMatch(html, /id="nativesaver-tiddlers-manifest"/);
		await page.goto(loader);
		await writeFile('tidswitch/tidswitch.html', html);
		await addWiki('tidswitch', 'tidswitch.html', 'tidswitch');
		const state = () => page.evaluate(STATE => $tw.wiki.getTiddlerText(STATE), STATE);
		// The plugin's settings, shown in the story, as the user reads them.
		const settings = async () => {
			await page.evaluate(SETTINGS => $tw.wiki.addTiddler({ title: '$:/StoryList', list: SETTINGS }), SETTINGS);
			return page.locator(`.tc-tiddler-frame[data-tiddler-title="${SETTINGS}"] .tc-tiddler-body`);
		};
		// TiddlyWiki refreshes the page a moment after a change.
		const settingsSay = async sentence => {
			const body = await settings();
			await waitFor(async () => sentence.test(await body.innerText()), 'the settings to say: ' + sentence);
		};
		const wikiFile = (found, what) => waitFor(async () => {
			const text = await readFile('tidswitch/tidswitch.html').catch(() => '');
			return found(text) ? text : null;
		}, what);

		// 0. Just installed: the wiki is saved as one file, and nothing is written beside it.
		await openWiki(loader + 'w/tidswitch/tidswitch.html');
		await page.waitForFunction(STATUS => ($tw.wiki.getTiddler(STATUS) || { fields: {} }).fields.state === 'ready', STATUS);
		assert.equal(await page.evaluate(() => Boolean($tw.syncadaptor)), false, 'no sync adaptor before the setting is selected');
		await settingsSay(/The wiki is saved as one file\./);
		assert.equal(await (await settings()).getByLabel(LABEL).isChecked(), false);
		await page.evaluate(() => {
			$tw.wiki.addTiddler({ title: 'Kept', text: 'edited as one file, at first' });
			$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
		});
		const alone = await wikiFile(text => text.includes('edited as one file, at first'), 'the wiki saved as one file');
		assert.doesNotMatch(alone, /id="nativesaver-tiddlers-(manifest|open)"/);
		await assert.rejects(readFile('tidswitch/tiddlers/Kept.tid'), /NotFoundError/, 'no tiddler file is written');
		assert.equal(await state(), undefined, 'the plugin has no state');

		// The setting selected: it starts once the wiki is saved and opened again.
		await (await settings()).getByLabel(LABEL).check();
		await settingsSay(/Save and reload the wiki to start/);
		await page.evaluate(() => { $tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' }); });
		await page.waitForFunction(() => !$tw.saverHandler.isDirty() && !document.body.classList.contains('tc-dirty'));
		await assert.rejects(readFile('tidswitch/tiddlers/Kept.tid'), /NotFoundError/, 'still no tiddler file: the page opened as one file');

		// 1. The first opening with the setting: every tiddler and draft to its file, then the wiki file, with no save asked.
		await openWiki(loader + 'w/tidswitch/tidswitch.html');
		await waitFor(async () => (await state()) === 'yes', 'tiddler files to start');
		assert.match(await fileContains('tidswitch/tiddlers/Kept.tid', 'edited as one file, at first'), /^title: Kept$/m);
		assert.match(await fileContains('tidswitch/tiddlers/Other.tid', 'another one'), /^tags: x$/m);
		await fileContains("tidswitch/drafts/Draft of 'Kept'.tid", 'a draft');
		const first = await wikiFile(text => /"snapshot":"[0-9a-f]{16}"/.test(text), 'the wiki file with its manifest');
		assert.match(first, /id="nativesaver-tiddlers-open"/);
		assert.match(first, /"Kept\.tid":\["Kept",/);
		await settingsSay(/Tiddlers go into tiddlers beside the wiki file, and drafts into drafts/);

		// 2. The setting cleared, right after an edit: the wiki is one file, with the edit.
		await page.evaluate(() => $tw.wiki.addTiddler({ title: 'Kept', text: 'edited just before' }));
		await (await settings()).getByLabel(LABEL).uncheck();
		const one = await wikiFile(text => text.includes('edited just before') && !text.includes('id="nativesaver-tiddlers-open"'), 'the wiki saved as one file');
		assert.match(one, /id="nativesaver-tiddlers-manifest"/, 'the manifest stays, for the day the setting is selected again');
		assert.doesNotMatch(one, /"snapshot":"/);
		await settingsSay(/The wiki is saved as one file\. The files in tiddlers and drafts stay as they are\./);
		// From then on an edit saves the wiki file, and leaves the tiddler's file.
		await page.evaluate(() => $tw.wiki.addTiddler({ title: 'Kept', text: 'edited as one file' }));
		await fileContains('tidswitch/tidswitch.html', 'edited as one file');
		assert.doesNotMatch(await readFile('tidswitch/tiddlers/Kept.tid'), /edited as one file/);
		// Meanwhile, a file changes elsewhere.
		await writeFile('tidswitch/tiddlers/Other.tid', 'tags: x\ntitle: Other\n\nchanged by Git');

		// 3. Selected again, in the same page: both sides come together.
		await (await settings()).getByLabel(LABEL).check();
		await fileContains('tidswitch/tiddlers/Kept.tid', 'edited as one file');
		await waitFor(() => page.evaluate(() => $tw.wiki.getTiddlerText('Other') === 'changed by Git'), 'the file changed meanwhile to come in');
		await settingsSay(/Tiddlers go into tiddlers beside the wiki file, and drafts into drafts/);
		assert.equal(await page.evaluate(() => $tw.wiki.filterTiddlers('[prefix[Kept (conflict]] [prefix[Other (conflict]]').length), 0, 'each tiddler changed on one side only');
		// The wiki file is saved with its files again, and opens from them.
		await page.evaluate(() => { $tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' }); });
		await wikiFile(text => text.includes('id="nativesaver-tiddlers-open"') && /"snapshot":"[0-9a-f]{16}"/.test(text), 'the wiki saved with its files');
		await page.waitForFunction(() => !$tw.syncer.isDirty() && !document.body.classList.contains('tc-dirty'));
		await openWiki(loader + 'w/tidswitch/tidswitch.html');
		await waitFor(async () => (await state()) === 'yes', 'tiddler files to start again');
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddlerText('Kept')), 'edited as one file');
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddlerText('Other')), 'changed by Git');
		assert.deepEqual(browserDialogs, []);

		await page.goto(loader);
		acceptDialogs = true;
		try {
			await page.click('#wikis li:has(a[href="w/tidswitch/tidswitch.html"]) button:has-text("Remove")');
			await page.waitForSelector('#wikis a[href="w/tidswitch/tidswitch.html"]', { state: 'detached' });
		} finally {
			acceptDialogs = false;
		}
		browserDialogs.pop();
	});

	test('tiddler files: in a folder with other tiddler files, an alert sends to the settings, which ask before the files are loaded', async () => {
		const STATE = '$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state';
		const SETTINGS = '$:/plugins/theophile.dev/nativesaver-tiddlers/settings';
		const html = emptyWiki('tiddlywiki-oldest', { plugin: true, tiddlers: [...tiddlerFilesSelected(), { title: 'Note', text: 'wiki note' }, { title: 'Local', text: 'only in the wiki' }] });
		await page.goto(loader);
		await writeFile('tidask/tidask.html', html);
		// As a folder of TiddlyWiki on Node.js would have them.
		await writeFile('tidask/tiddlers/Note.tid', 'title: Note\n\ndisk note');
		await writeFile('tidask/tiddlers/FromNode.tid', 'title: FromNode\n\nfrom node');
		await addWiki('tidask', 'tidask.html', 'tidask');
		const state = () => page.evaluate(STATE => $tw.wiki.getTiddlerText(STATE), STATE);

		await openWiki(loader + 'w/tidask/tidask.html');
		await waitFor(async () => (await state()) === 'ask', 'the question');
		const alert = page.locator('.tc-alert', { hasText: 'tiddler files that would change the wiki' });
		await alert.waitFor();
		assert.match(await alert.innerText(), /The wiki's folder has 2 tiddler files that would change the wiki\. See the settings of Native Saver Tiddlers\./);
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddlerText('Note')), 'wiki note', 'nothing changes before the answer');
		await assert.rejects(readFile('tidask/tiddlers/Local.tid'), /NotFoundError/, 'and nothing is written');

		await page.evaluate(SETTINGS => $tw.wiki.addTiddler({ title: '$:/StoryList', list: SETTINGS }), SETTINGS);
		const body = page.locator(`.tc-tiddler-frame[data-tiddler-title="${SETTINGS}"] .tc-tiddler-body`);
		await waitFor(async () => /The folder has 2 tiddler files that would change the wiki/.test(await body.innerText()), 'the settings to ask');
		assert.equal(await body.getByRole('button', { name: 'Keep the wiki\'s' }).count(), 1);
		await body.getByRole('button', { name: 'Load 2 tiddler files' }).click();

		await waitFor(async () => (await state()) === 'yes', 'tiddler files to start');
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddlerText('Note')), 'disk note');
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddlerText('FromNode')), 'from node');
		assert.equal(await page.evaluate(() => $tw.wiki.getTiddlerText($tw.wiki.filterTiddlers('[prefix[Note (conflict]]')[0])), 'wiki note', 'the wiki\'s version is kept as a copy');
		await fileContains('tidask/tiddlers/Local.tid', 'only in the wiki');
		assert.equal(await readFile('tidask/tiddlers/Note.tid'), 'title: Note\n\ndisk note', 'the file is left as it was');
		await alert.waitFor({ state: 'detached' });
		await waitFor(async () => /Tiddlers go into tiddlers beside the wiki file/.test(await body.innerText()), 'the settings to say where the tiddlers go');
		await fileContains('tidask/tidask.html', 'id="nativesaver-tiddlers-open"');
		assert.deepEqual(browserDialogs, []);

		await page.waitForFunction(() => !$tw.syncer.isDirty() && !document.body.classList.contains('tc-dirty'));
		await page.goto(loader);
		acceptDialogs = true;
		try {
			await page.click('#wikis li:has(a[href="w/tidask/tidask.html"]) button:has-text("Remove")');
			await page.waitForSelector('#wikis a[href="w/tidask/tidask.html"]', { state: 'detached' });
		} finally {
			acceptDialogs = false;
		}
		browserDialogs.pop();
	});

	// Last: it stops the server.
	test('tiddler files: a backup put back in place of the wiki file asks before the newer files change it, and either answer holds', async () => {
		const STATE = '$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state';
		const SETTINGS = '$:/plugins/theophile.dev/nativesaver-tiddlers/settings';
		const SAVER = '$:/plugins/slaymaker1907/browser-nativesaver/settings-data';
		const html = emptyWiki('tiddlywiki', { plugin: true, tiddlers: [
			...tiddlerFilesSelected(), { title: 'Plan', text: 'the good version' }, { title: 'Gone', text: 'deleted later' },
			{ title: SAVER, type: 'application/json', 'save-style': 'single-file-version-backup', 'minutes-between-backups': '0', 'show-welcome-modal?': 'no' }
		] });
		const address = loader + 'w/tidback/tidback.html';
		const state = () => page.evaluate(STATE => $tw.wiki.getTiddlerText(STATE), STATE);
		const text = title => page.evaluate(title => $tw.wiki.getTiddlerText(title, 'none'), title);
		const names = folder => page.evaluate(async folder => {
			let dir = await navigator.storage.getDirectory();
			for (const part of folder.split('/')) {
				dir = await dir.getDirectoryHandle(part);
			}
			return (await Array.fromAsync(dir.keys())).sort();
		}, folder);
		const backups = async () => (await names('tidback/backups/tidback').catch(() => [])).map(name => 'tidback/backups/tidback/' + name);
		const quiet = () => page.waitForFunction(() => !$tw.syncer.isDirty() && !document.body.classList.contains('tc-dirty'));
		const saveAs = async what => {
			await quiet();
			const before = (await backups()).length;
			await page.evaluate(() => { $tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' }); });
			return waitFor(async () => {
				const now = await backups();
				return now.length > before ? now.at(-1) : null;
			}, what);
		};
		const settings = page.locator(`.tc-tiddler-frame[data-tiddler-title="${SETTINGS}"] .tc-tiddler-body`);
		const asked = async () => {
			await openWiki(address);
			await waitFor(async () => (await state()) === 'ask', 'the question');
			assert.deepEqual([await text('Plan'), await text('Later'), await text('Gone')], ['the good version', 'none', 'deleted later'], 'the wiki opens as the backup has it');
			assert.equal(await readFile('tidback/tiddlers/Plan.tid'), 'title: Plan\n\nruined by mistake');
			assert.match(await page.locator('.tc-alert').innerText(), /The wiki file is a backup\. 3 tiddlers have changed since\. See the settings of Native Saver Tiddlers\./);
			await page.evaluate(SETTINGS => $tw.wiki.addTiddler({ title: '$:/StoryList', list: SETTINGS }), SETTINGS);
			await waitFor(async () => /The wiki file is a backup\. 3 tiddlers have changed since\./.test(await settings.innerText()), 'the settings to ask');
		};

		await page.goto(loader);
		await writeFile('tidback/tidback.html', html);
		await addWiki('tidback', 'tidback.html', 'tidback');
		await openWiki(address);
		await waitFor(async () => (await state()) === 'yes', 'tiddler files to start');
		await fileContains('tidback/tidback.html', 'id="nativesaver-tiddlers-open"');
		const good = await readFile(await saveAs('a backup of the good version'));
		assert.match(good, /<script id="nativesaver-backup"/, 'compressed, as the plugin ships it');
		await page.evaluate(() => {
			$tw.wiki.addTiddler({ title: 'Plan', text: 'ruined by mistake' });
			$tw.wiki.addTiddler({ title: 'Later', text: 'added since' });
			$tw.wiki.deleteTiddler('Gone');
		});
		await fileContains('tidback/tiddlers/Later.tid', 'added since');
		await saveAs('a save of the newer version');

		// The newer tiddlers: the wiki is as it was before the backup came back.
		await writeFile('tidback/tidback.html', good);
		await asked();
		await settings.getByRole('button', { name: 'Load the newer tiddlers' }).click();
		await waitFor(async () => (await state()) === 'yes', 'tiddler files to start again');
		assert.deepEqual([await text('Plan'), await text('Later'), await text('Gone')], ['ruined by mistake', 'added since', 'none']);
		await waitFor(async () => !/<(script id="|meta name="tw-)nativesaver-backup"/.test(await readFile('tidback/tidback.html')), 'the wiki file saved, no longer a backup');
		await quiet();

		// The backup's: the files go back to it.
		await writeFile('tidback/tidback.html', good);
		await asked();
		await settings.getByRole('button', { name: 'Keep the backup\'s tiddlers' }).click();
		await waitFor(async () => (await state()) === 'yes', 'tiddler files to start again');
		await waitFor(async () => !/<(script id="|meta name="tw-)nativesaver-backup"/.test(await readFile('tidback/tidback.html')), 'the wiki file saved, no longer a backup');
		assert.match(await readFile('tidback/tiddlers/Plan.tid'), /\n\nthe good version$/);
		const files = await names('tidback/tiddlers');
		assert.ok(files.includes('Gone.tid') && !files.includes('Later.tid'), files.join());
		const [kept] = (await names('tidback/backups')).filter(name => name.endsWith('.json'));
		assert.deepEqual(JSON.parse(await readFile('tidback/backups/' + kept)).map(({ title, text }) => [title, text]).sort(), [['Later', 'added since'], ['Plan', 'ruined by mistake']]);
		assert.match(await page.locator('.tc-alert').innerText(), new RegExp(`back at the backup's version\\. The 2 tiddlers that this replaced are in "backups/${kept.replace(/\./g, '\\.')}"`));
		await quiet();
		await openWiki(address);
		await waitFor(async () => (await state()) === 'yes', 'tiddler files to start, with no question');
		assert.deepEqual([await text('Plan'), await text('Later'), await text('Gone')], ['the good version', 'none', 'deleted later']);
		assert.equal(await page.locator('.tc-alert').count(), 0);
		assert.deepEqual(browserDialogs, []);

		await page.goto(loader);
		acceptDialogs = true;
		try {
			await page.click('#wikis li:has(a[href="w/tidback/tidback.html"]) button:has-text("Remove")');
			await page.waitForSelector('#wikis a[href="w/tidback/tidback.html"]', { state: 'detached' });
		} finally {
			acceptDialogs = false;
		}
		browserDialogs.pop();
	});

	test('tiddler files in two tabs: in sync, each saves on top of the other without a copy, and a tab that opens keeps a file changed elsewhere; apart, an edit of a tiddler the other tab saved is kept as a conflict copy', async () => {
		const STATE = '$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state';
		const SAVER_SETTINGS = '$:/plugins/slaymaker1907/browser-nativesaver/settings-data';
		const other = await newPage();
		const started = tab => waitFor(async () => (await tab.evaluate(STATE => $tw.wiki.getTiddlerText(STATE), STATE)) === 'yes', 'tiddler files to start');
		const text = (tab, title) => tab.evaluate(title => $tw.wiki.getTiddlerText(title), title);
		const edit = (tab, text) => tab.evaluate(text => $tw.wiki.addTiddler({ title: 'Shared', text }), text);
		const copies = tab => tab.evaluate(() => $tw.wiki.filterTiddlers('[prefix[Shared (conflict]]'));
		const settled = tab => tab.waitForFunction(() => !$tw.syncer.isDirty() && !document.body.classList.contains('tc-dirty'));
		// The wiki `name`, with the tiddler "Shared" in its file, open in `page` and in `other`.
		const twoTabs = async (name, own) => {
			await page.goto(loader);
			await writeFile(`${name}/${name}.html`, emptyWiki('tiddlywiki-oldest', { plugin: true, tiddlers: [...tiddlerFilesSelected(), { title: 'Shared', text: 'v1' }, ...own] }));
			await addWiki(name, `${name}.html`, name);
			await openWiki(loader + `w/${name}/${name}.html`);
			await started(page);
			await fileContains(`${name}/tiddlers/Shared.tid`, 'v1');
			await fileContains(`${name}/${name}.html`, 'id="nativesaver-tiddlers-open"');
			await settled(page);
			await other.goto(loader + `w/${name}/${name}.html`);
			await other.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.saverHandler);
			await started(other);
		};
		const remove = async name => {
			await page.goto(loader);
			acceptDialogs = true;
			try {
				await page.click(`#wikis li:has(a[href="w/${name}/${name}.html"]) button:has-text("Remove")`);
				await page.waitForSelector(`#wikis a[href="w/${name}/${name}.html"]`, { state: 'detached' });
			} finally {
				acceptDialogs = false;
			}
			browserDialogs.pop();
		};

		// 1. In sync, as wikis are by default: each tab has the other's edit, and saves on top of it.
		await twoTabs('tidtabs', []);
		await edit(page, 'from A');
		await fileContains('tidtabs/tiddlers/Shared.tid', 'from A');
		await waitFor(async () => (await text(other, 'Shared')) === 'from A', 'the other tab to get the edit');
		await edit(other, 'from B');
		await fileContains('tidtabs/tiddlers/Shared.tid', 'from B');
		await waitFor(async () => (await text(page, 'Shared')) === 'from B', 'the first tab to get the edit');
		await edit(page, 'A again');
		await fileContains('tidtabs/tiddlers/Shared.tid', 'A again');
		await settled(page);
		await settled(other);
		assert.deepEqual([await copies(page), await copies(other)], [[], []]);
		assert.equal(await page.locator('.tc-alert').count() + await other.locator('.tc-alert').count(), 0);

		// A tab that opens reads the files itself: the first tab does not send it the version it
		// wrote of a tiddler whose file was changed elsewhere since.
		await other.goto('about:blank');
		await edit(page, 'A, once more');
		await fileContains('tidtabs/tiddlers/Shared.tid', 'A, once more');
		await settled(page);
		await writeFile('tidtabs/tiddlers/Shared.tid', 'title: Shared\n\nchanged by Git');
		await other.goto(loader + 'w/tidtabs/tidtabs.html');
		await other.waitForFunction(() => window.$tw && $tw.rootWidget && $tw.saverHandler);
		await started(other);
		await page.evaluate(() => $tw.wiki.addTiddler({ title: 'Ping', text: 'pong' }));
		await waitFor(async () => (await text(other, 'Ping')) === 'pong', 'the tab that opened to get an edit of the first tab');
		assert.equal(await text(other, 'Shared'), 'changed by Git');
		assert.equal(await other.locator('.tc-alert').count(), 0);
		await settled(page);
		await other.goto('about:blank');
		await remove('tidtabs');

		// 2. Apart, with "Keep open tabs in sync" cleared: the second tab does not have the first one's edit.
		await twoTabs('tidapart', [{ title: SAVER_SETTINGS, 'sync-tabs?': 'no' }]);
		await edit(page, 'from A');
		await fileContains('tidapart/tiddlers/Shared.tid', 'from A');
		await settled(page);
		assert.equal(await text(other, 'Shared'), 'v1');
		await edit(other, 'from B');
		await waitFor(async () => (await text(other, 'Shared')) === 'from A', 'the file\'s version to come into the second tab');
		const kept = await copies(other);
		assert.equal(kept.length, 1);
		assert.equal(await text(other, kept[0]), 'from B');
		await other.locator('.tc-alert', { hasText: '"Shared" was modified elsewhere' }).waitFor();
		await settled(other);
		assert.match(await readFile('tidapart/tiddlers/Shared.tid'), /\n\nfrom A$/, 'the first tab\'s file is not replaced');
		assert.deepEqual(browserDialogs, []);
		await other.close();
		await remove('tidapart');
	});

	test('a wiki\'s page is the bytes of its file, with only the manifest link added after <head>', async () => {
		// Characters outside ASCII before <head>, and a byte that is not UTF-8: é in Latin-1.
		const before = [...Buffer.from('<!doctype html>\n<!-- Été, 日本語 -->\n<html lang="fr">\n<head data-note="ü">')];
		const after = [...Buffer.from('\n<title>Carnet</title>\n</head>\n<body>Caf'), 0xe9, ...Buffer.from(' 🎉</body>\n</html>')];
		await writeFile('bytes/carnet.html', [...before, ...after]);
		await addWiki('bytes', 'carnet.html', 'bytes');
		const served = await request(loader + 'w/bytes/carnet.html');
		assert.deepEqual(served.bytes, [...before, ...Buffer.from('<link rel="manifest" href="manifest.webmanifest">'), ...after]);
	});

	test('...also when <head> comes after the first 64 kB of the file', async () => {
		const before = '<!doctype html>\n<!-- ' + 'x'.repeat(70000) + ' -->\n<html>\n<head>';
		const after = '\n<title>Late head</title>\n</head>\n<body></body>\n</html>';
		await writeFile('late/late.html', before + after);
		await addWiki('late', 'late.html', 'late');
		assert.equal((await request(loader + 'w/late/late.html')).text, before + '<link rel="manifest" href="manifest.webmanifest">' + after);
	});

	test('when the site answers a server error, the loader page opens from the copy too', async () => {
		await page.goto(loader);
		await page.waitForSelector('#wikis a[href="w/notes/notes.html"]');
		hostFailure = 503;
		try {
			await page.goto(loader);
			await page.waitForSelector('#wikis a[href="w/notes/notes.html"]');
			assert.equal((await request('index.html')).status, 200);
			const icon = await request('icon.svg');
			assert.deepEqual([icon.status, icon.type], [200, 'image/svg+xml']);
			// A wiki's address is the service worker's: the site is not asked.
			assert.equal((await request('w/notes/notes.html')).status, 200);
		} finally {
			hostFailure = null;
		}
	});

	test('offline, the loader page opens from the copy its service worker keeps', async () => {
		await page.goto(loader);
		await page.waitForSelector('#wikis a[href="w/notes/notes.html"]');
		// A first visit is enough: the service worker keeps the copies when it installs.
		const first = await browser.newContext();
		const firstPage = await first.newPage();
		await firstPage.goto(loader);
		await firstPage.evaluate(() => navigator.serviceWorker.ready.then(() => true));
		server.close();
		server.closeAllConnections();

		try {
			await firstPage.goto(loader);
			await firstPage.waitForSelector('#none:not([hidden])');
		} finally {
			await first.close();
		}
		await page.goto(loader);
		await page.waitForSelector('#wikis a[href="w/notes/notes.html"]');
		assert.equal((await request('index.html')).status, 200);
		const icon = await request('icon.svg');
		assert.deepEqual([icon.status, icon.type], [200, 'image/svg+xml']);
		acceptDialogs = true;
		try {
			await page.click('#wikis li:has-text("plugged") button:has-text("Remove")');
			await page.waitForSelector('#wikis a[href="w/plugged/plugged.html"]', { state: 'detached' });
		} finally {
			acceptDialogs = false;
		}
		assert.match(browserDialogs.pop(), /^Remove "plugged" from the loader\?/);
		// The wikis open offline too.
		await openWiki(loader + 'w/notes/notes.html');

		// A hard reload bypasses the service worker, so it fails. A normal reload comes back.
		await page.goto(loader);
		await page.waitForSelector('#wikis a[href="w/notes/notes.html"]');
		const session = await context.newCDPSession(page);
		await session.send('Page.reload', { ignoreCache: true });
		await session.detach();
		await page.waitForFunction(() => !document.getElementById('wikis'));
		await page.reload();
		await page.waitForSelector('#wikis a[href="w/notes/notes.html"]');
		assert.deepEqual(browserDialogs, []);
	});
});
