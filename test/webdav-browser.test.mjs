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
// folder that exists, which MKCOL creates.
function davServer(root) {
	const etagOf = stat => `"${stat.size.toString(16)}-${Math.round(stat.mtimeMs).toString(16)}"`;
	return createServer((req, res) => {
		const address = new URL(req.url, 'http://localhost').pathname;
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

	before(async () => {
		root = mkdtempSync(join(tmpdir(), 'nativesaver-webdav-'));
		mkdirSync(join(root, 'notes'));
		buildDemo(join(root, 'notes', 'wiki.html'));
		server = davServer(root);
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
});
