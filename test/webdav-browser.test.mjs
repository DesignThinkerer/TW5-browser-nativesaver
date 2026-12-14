// In a real Chrome, the demo on a small WebDAV server: Chrome's own XML parser reads the list of
// a folder, where the other tests have a stand-in. Skipped without Chrome.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildDemo } from '../scripts/plugin-files.mjs';
import { skipWithoutChrome, launchChrome } from './chrome.mjs';

const P = '$:/plugins/slaymaker1907/browser-nativesaver';
const STATUS = '$:/temp/plugins/slaymaker1907/browser-nativesaver/status';

// A WebDAV server over the folder `root`, with the answers of Apache's mod_dav: a folder's
// address is not found by GET, PROPFIND with Depth: 1 lists it, and a file goes only into a
// folder that exists, which MKCOL creates. Once `session.ended`, something in front of it answers
// each PUT instead, and writes nothing: with its login page ('page'), or by sending the request
// on to it ('redirect').
const LOGIN_PAGE = '<!doctype html><title>Log in</title><p>Log in</p>';
function davServer(root, asked, session) {
	const etagOf = stat => `"${stat.size.toString(16)}-${Math.round(stat.mtimeMs).toString(16)}"`;
	return createServer((req, res) => {
		const address = new URL(req.url, 'http://localhost').pathname;
		asked.push(req.method + ' ' + decodeURIComponent(address));
		const target = join(root, decodeURIComponent(address));
		const stat = statSync(target, { throwIfNoEntry: false });
		const send = (status, headers = {}, body = '') => {
			res.writeHead(status, headers);
			res.end(req.method === 'HEAD' ? undefined : body);
		};
		const chunks = [];
		req.on('data', chunk => chunks.push(chunk));
		req.on('end', () => {
			if (req.method === 'OPTIONS') {
				return send(200, { dav: '1,2', allow: 'OPTIONS,GET,HEAD,DELETE,PROPFIND,MKCOL,PUT' });
			}
			if (address === '/login') {
				return send(200, { 'content-type': 'text/html' }, LOGIN_PAGE);
			}
			if (req.method === 'PUT' && session.ended) {
				return session.ended === 'page' ? send(200, { 'content-type': 'text/html' }, LOGIN_PAGE) : send(302, { location: '/login' });
			}
			if (req.method === 'PROPFIND') {
				if (!stat) {
					return send(404);
				}
				if (req.headers.depth !== '1') {
					return send(403);
				}
				const item = (href, entry) => `<D:response xmlns:lp1="DAV:"><D:href>${href}</D:href><D:propstat><D:prop>`
					+ (entry.isDirectory() ? '<lp1:resourcetype><D:collection/></lp1:resourcetype>'
						: `<lp1:resourcetype/><lp1:getcontentlength>${entry.size}</lp1:getcontentlength><lp1:getlastmodified>${entry.mtime.toUTCString()}</lp1:getlastmodified><lp1:getetag>${etagOf(entry)}</lp1:getetag>`)
					+ '</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>';
				const items = [item(address, stat), ...readdirSync(target).map(name => {
					const entry = statSync(join(target, name));
					return item(address + encodeURIComponent(name) + (entry.isDirectory() ? '/' : ''), entry);
				})];
				return send(207, { 'content-type': 'text/xml; charset="utf-8"' }, `<?xml version="1.0" encoding="utf-8"?>\n<D:multistatus xmlns:D="DAV:">\n${items.join('\n')}\n</D:multistatus>\n`);
			}
			if (req.method === 'MKCOL') {
				if (stat) {
					return send(405);
				}
				if (!existsSync(dirname(target))) {
					return send(409);
				}
				mkdirSync(target);
				return send(201);
			}
			if (!stat && req.method !== 'PUT' || stat?.isDirectory()) {
				return send(404, { 'content-type': 'text/html' }, 'Not Found');
			}
			const match = req.headers['if-match'];
			if (req.method === 'PUT' || req.method === 'DELETE') {
				if (!existsSync(dirname(target))) {
					return send(409);
				}
				if ((match && (!stat || match !== etagOf(stat))) || (req.headers['if-none-match'] === '*' && stat)) {
					return send(412);
				}
				if (req.method === 'DELETE') {
					rmSync(target);
					return send(204);
				}
				writeFileSync(target, Buffer.concat(chunks));
				return send(stat ? 204 : 201);
			}
			send(200, {
				'content-type': target.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream',
				'content-length': String(stat.size), 'last-modified': stat.mtime.toUTCString(), etag: etagOf(stat)
			}, readFileSync(target));
		});
	});
}

describe('in Chrome, on a WebDAV server', { skip: skipWithoutChrome }, () => {
	let root, server, browser, page, url;
	// What the server was asked, e.g. "PUT /notes/wiki.html".
	const asked = [];
	const session = { ended: null };

	before(async () => {
		root = mkdtempSync(join(tmpdir(), 'nativesaver-webdav-'));
		mkdirSync(join(root, 'notes'));
		buildDemo(join(root, 'notes', 'wiki.html'));
		server = davServer(root, asked, session);
		await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
		url = `http://127.0.0.1:${server.address().port}/notes/wiki.html`;
		browser = await launchChrome();
		page = await browser.newPage();
	}, { timeout: 120000 });

	after(async () => {
		await browser?.close();
		server?.close();
		if (root) {
			rmSync(root, { recursive: true, force: true });
		}
	});

	const status = () => page.evaluate(title => ({ ...$tw.wiki.getTiddler(title)?.fields }), STATUS);
	const backups = () => existsSync(join(root, 'notes', 'backups', 'wiki')) ? readdirSync(join(root, 'notes', 'backups', 'wiki')).sort() : [];
	const save = async text => {
		const before = (await status())['last-saved'] || '';
		await page.evaluate(text => {
			$tw.wiki.addTiddler({ title: 'Browser test', text });
			$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
		}, text);
		await page.waitForFunction(([title, before]) => {
			const fields = $tw.wiki.getTiddler(title).fields;
			return fields.state !== 'ready' || (fields['last-saved'] && fields['last-saved'] !== before);
		}, [STATUS, before]);
		return (await status()).state;
	};

	test('a save keeps a backup in folders the plugin creates, the settings list the backups, and old ones are deleted', async () => {
		await page.goto(url);
		await page.waitForFunction(title => window.$tw && $tw.saverHandler && $tw.wiki.getTiddler(title)?.fields.state === 'ready', STATUS);
		await page.evaluate(title => {
			for (const [field, value] of Object.entries({ 'save-style': 'single-file-version-backup', 'backups-to-keep': '2', 'minutes-between-backups': '0' })) {
				$tw.wiki.setText(title, field, null, value);
			}
		}, P + '/settings-data');
		assert.equal(await save('first save'), 'ready');
		assert.match(readFileSync(join(root, 'notes', 'wiki.html'), 'utf8'), /first save/);
		assert.equal(backups().length, 1);
		const listed = () => page.evaluate(() => $tw.wiki.filterTiddlers('[prefix[$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/]get[url]]').sort());
		await page.waitForFunction(() => $tw.wiki.filterTiddlers('[prefix[$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/]]').length === 1);
		assert.deepEqual(await listed(), backups().map(name => 'backups/wiki/' + name));
		assert.notEqual((await status())['no-backups'], 'yes');
		assert.equal((await status())['backup-folder'], 'backups/wiki');
		assert.equal(await save('second save'), 'ready');
		assert.equal(await save('third save'), 'ready');
		await page.waitForFunction(() => $tw.wiki.filterTiddlers('[prefix[$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/]]').length === 2);
		assert.equal(backups().length, 2, 'two kept of three');
		assert.deepEqual(await listed(), backups().map(name => 'backups/wiki/' + name));
		// What other plugins get: the list of a folder is what the folder holds.
		const entries = await page.evaluate(async title => (await (await $tw.modules.execute(title).wikiStorage()).list('backups/wiki')).map(entry => [entry.kind, entry.name, entry.size]), P + '/folder.js');
		assert.deepEqual(entries, backups().map(name => ['file', name, statSync(join(root, 'notes', 'backups', 'wiki', name)).size]));
	});

	test('once the session ended, a save that the login page answers, or that is sent on to it, is not a save', async () => {
		const file = join(root, 'notes', 'wiki.html');
		const kept = readFileSync(file);
		const saveFails = async (text, error) => {
			await page.evaluate(text => {
				$tw.wiki.addTiddler({ title: 'Browser test', text });
				$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
			}, text);
			await page.waitForFunction(([title, error]) => {
				const fields = $tw.wiki.getTiddler(title).fields;
				return fields.state === 'error' && fields.error === error;
			}, [STATUS, error]);
		};
		try {
			session.ended = 'page';
			await saveFails('not written', 'The server did not save "wiki.html": the file there does not have the size of what was sent');
			session.ended = 'redirect';
			await saveFails('not written either', `The server sent the save of "wiki.html" to another address: ${new URL('/login', url).href}`);
			assert.ok(readFileSync(file).equals(kept), 'nothing was written');
			assert.equal(await page.evaluate(() => $tw.saverHandler.isDirty()), true, 'the wiki stays unsaved');
		} finally {
			session.ended = null;
		}
		// Logged in again: the next save is written.
		const before = (await status())['last-saved'] || '';
		await page.evaluate(() => {
			$tw.wiki.addTiddler({ title: 'Browser test', text: 'written again' });
			$tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' });
		});
		await page.waitForFunction(([title, before]) => {
			const fields = $tw.wiki.getTiddler(title).fields;
			return fields.state === 'ready' && fields['last-saved'] !== before;
		}, [STATUS, before]);
		assert.match(readFileSync(file, 'utf8'), /written again/);
		assert.equal(await page.evaluate(() => $tw.saverHandler.isDirty()), false);
	});

	// Every address of a WebDAV server takes PUT, a backup's too: TiddlyWiki's own saver for http(s)
	// would save the copy over the backup, at the first edit.
	test('a backup opened at its address stays as it was saved: an edit there saves nothing, and the save button downloads the copy', async () => {
		const name = backups()[0];
		const address = '/notes/backups/wiki/' + name;
		const file = join(root, 'notes', 'backups', 'wiki', name);
		const kept = readFileSync(file);
		// The plugin wrote the backup by PUT: what counts is what is sent from here on.
		const before = asked.length;
		const sentToBackup = () => asked.slice(before).filter(request => request === 'PUT ' + address);
		const tab = await browser.newPage();
		try {
			await tab.goto(new URL(address, url).href);
			await tab.waitForFunction(title => window.$tw && $tw.saverHandler && $tw.wiki.getTiddler(title)?.fields.state === 'copy', STATUS);
			// TiddlyWiki's saver for http(s) has asked whether the server takes PUT there, and it does.
			await tab.waitForFunction(() => $tw.saverHandler.savers.some(saver => saver.info.name === 'put' && saver.serverAcceptsPuts));
			assert.equal(await tab.evaluate(() => $tw.wiki.getTiddlerText('$:/config/AutoSave', 'yes')), 'yes');
			const taken = await tab.evaluate(() => {
				$tw.wiki.addTiddler({ title: 'Edited in the backup', text: 'An edit in the tab of a backup' });
				return $tw.saverHandler.saveWiki({ method: 'autosave', downloadType: 'text/plain' });
			});
			assert.equal(taken, true, 'the save after an edit is taken');
			await new Promise(resolve => setTimeout(resolve, 1500));
			assert.deepEqual(sentToBackup(), [], 'nothing is sent to the backup\'s address');
			assert.ok(readFileSync(file).equals(kept), 'the backup is as it was saved');
			assert.equal(await tab.evaluate(() => $tw.saverHandler.isDirty()), true, 'the copy stays unsaved');
			// The save button: the copy is downloaded, under the backup's name.
			const [download] = await Promise.all([
				tab.waitForEvent('download'),
				tab.evaluate(() => { $tw.rootWidget.dispatchEvent({ type: 'tm-save-wiki' }); })
			]);
			assert.equal(download.suggestedFilename(), name);
			assert.match(readFileSync(await download.path(), 'utf8'), /An edit in the tab of a backup/);
			assert.deepEqual(sentToBackup(), []);
			assert.ok(readFileSync(file).equals(kept), 'the backup is as it was saved');
		} finally {
			await tab.close();
		}
	});
});
