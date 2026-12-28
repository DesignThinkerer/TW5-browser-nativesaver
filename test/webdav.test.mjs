// On a WebDAV server: the list of a folder's files, which the server gives to PROPFIND and not
// as the loader does, and what needs it: the backups, "Replace", the companion's files.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { World, FakeDirectoryHandle, createBrowser, createWiki, loadModule, moduleLoader, startSaver, save, wikiPage, asBackup, status } from './harness.mjs';

const ADDRESS = 'https://dav.example/notes/notes.html';
const FOLDER = 'https://dav.example/notes/';
const LOADER = 'https://me.github.io/loader/w/notes/notes.html';
const LISTED = '$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/';
// A backup at each save, all kept.
const BACKUPS = { 'save-style': 'single-file-version-backup', 'backups-to-keep': '0', 'minutes-between-backups': '0' };

// The wiki notes.html in the folder "notes" of a WebDAV server, or of `server`.
function served(server = { webDav: true }) {
	const world = new World();
	world.dirs.add('notes');
	world.served = 'notes';
	world.putServer = { etags: true, ...server };
	world.writeFile('notes/notes.html', wikiPage('as opened', 'r1'));
	return world;
}
const storageOf = (world, address = ADDRESS) => loadModule('storage.js', createBrowser({ url: address, world }).window).fetchStorage(address);
// What the page asked its server since the last call, as "METHOD path".
const asked = world => world.fetches.splice(0).map(request => request.method + ' ' + new URL(request.url).pathname.replace(/^(\/loader\/w)?\/notes\//, ''));
const fileEntry = (world, path) => ({
	kind: 'file', name: path.split('/').pop(), size: world.content(path).length, lastModified: world.files.get(path).mtime, etag: world.etagOf(path)
});
// A server's answer to PROPFIND: 207 with `body`.
const answers = (world, body, status = 207) => {
	world.answerWith = method => method === 'PROPFIND' ? { status, headers: { 'content-type': 'text/xml; charset="utf-8"' }, body } : null;
};
const multistatus = responses => `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${responses.join('')}</D:multistatus>`;
const response = (href, props = '<D:resourcetype/>') => `<D:response><D:href>${href}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
const COLLECTION = '<D:resourcetype><D:collection/></D:resourcetype>';

describe('the list of a folder on a WebDAV server', () => {
	for (const [name, server] of [['as Apache, where a folder\'s address is not found', {}], ['as nginx, which refuses a folder\'s address', { folderPage: 403 }], ['as rclone, which shows a page at a folder\'s address', { folderPage: 200 }]]) {
		test(name + ': PROPFIND with Depth: 1 gives folders first, then files, with size, time and ETag', async () => {
			const world = served({ webDav: true, ...server });
			world.dirs.add('notes/files').add('notes/files/sub folder');
			world.writeFile('notes/files/plain.txt', 'text');
			world.writeFile('notes/files/été #1 100%% (a&b).png', 'p');
			world.writeFile('notes/files/sub folder/deeper.txt', 'not listed');
			const storage = storageOf(world);
			assert.deepEqual(await storage.list('files'), [
				{ kind: 'directory', name: 'sub folder', size: 0, lastModified: 0 },
				fileEntry(world, 'notes/files/plain.txt'),
				fileEntry(world, 'notes/files/été #1 100%% (a&b).png')
			]);
			const [first, propfind] = world.fetches;
			assert.equal(first.headers.accept, 'application/json', 'first as the loader lists');
			assert.equal(propfind.headers.depth, '1');
			for (const property of ['resourcetype', 'getcontentlength', 'getlastmodified', 'getetag']) {
				assert.match(propfind.body, new RegExp(`<propfind xmlns="DAV:"><prop>.*<${property}/>.*</prop></propfind>`));
			}
			assert.deepEqual(asked(world), ['GET files/', 'PROPFIND files/']);
			// From then on the server is known: the folder's address is not asked again.
			assert.deepEqual((await storage.list('')).map(entry => entry.name), ['files', 'notes.html']);
			assert.deepEqual(await storage.list('files/sub folder'), [fileEntry(world, 'notes/files/sub folder/deeper.txt')]);
			assert.deepEqual(asked(world), ['PROPFIND ', 'PROPFIND files/sub%20folder/']);
			// The entry of a listing is the one entry() gives, so its ETag can be sent as If-Match.
			assert.deepEqual(await storage.entry('files/plain.txt'), fileEntry(world, 'notes/files/plain.txt'));
		});
	}

	test('a folder the server lacks is a NotFoundError, before and after the server is known', async () => {
		const world = served();
		const storage = storageOf(world);
		await assert.rejects(storage.list('backups/notes'), { name: 'NotFoundError' });
		assert.deepEqual(asked(world), ['GET backups/notes/', 'PROPFIND backups/notes/']);
		await storage.list('');
		asked(world);
		await assert.rejects(storage.list('backups/notes'), { name: 'NotFoundError' });
		assert.deepEqual(asked(world), ['PROPFIND backups/notes/']);
	});

	test('an empty folder lists nothing', async () => {
		const world = served();
		world.dirs.add('notes/files');
		assert.deepEqual(await storageOf(world).list('files'), []);
	});

	test('a wiki at the top of the server: its folder is listed too', async () => {
		const world = new World();
		world.served = '';
		world.putServer = { webDav: true, etags: true };
		world.writeFile('notes.html', wikiPage('as opened', 'r1'));
		world.dirs.add('files');
		world.writeFile('files/plain.txt', 'text');
		const storage = storageOf(world, 'https://dav.example/notes.html');
		assert.deepEqual(await storage.list(''), [{ kind: 'directory', name: 'files', size: 0, lastModified: 0 }, fileEntry(world, 'notes.html')]);
		assert.deepEqual(await storage.list('files'), [fileEntry(world, 'files/plain.txt')]);
	});

	// What four servers answered here to the same request, for one folder: files/ with plain.txt,
	// "été #1 100%% (a&b).png" and "sub folder". Apache 2.4.58 (mod_dav), nginx 1.24.0 (with
	// dav-ext, which gives no ETag), rclone 1.60.1 (serve webdav), WsgiDAV 4.4.1 (which gives the
	// ETag without its quotes).
	const RECORDED = { apache: '"1-6628ed37f3456"', nginx: null, rclone: '"18f0fdea28e472791"', wsgidav: null };
	const WSGIDAV_ETAGS = { 'plain.txt': '"844319-1797215433-1"', 'été #1 100%% (a&b).png': '"844318-1797215433-1"' };
	for (const [server, etag] of Object.entries(RECORDED)) {
		test('reads the answer recorded from ' + server, async () => {
			const world = served();
			answers(world, readFileSync(new URL(`./webdav/${server}.xml`, import.meta.url), 'utf8'));
			const file = name => {
				const tag = server === 'wsgidav' ? WSGIDAV_ETAGS[name] : etag;
				return { kind: 'file', name, size: 1, lastModified: Date.parse('2026-12-14T02:30:33Z'), ...(tag ? { etag: tag } : {}) };
			};
			assert.deepEqual(await storageOf(world).list('files'), [
				{ kind: 'directory', name: 'sub folder', size: 0, lastModified: 0 },
				file('plain.txt'),
				file('été #1 100%% (a&b).png')
			]);
		});
	}

	test('reads addresses and ETags as servers write them', async () => {
		const world = served();
		const sized = (size, etag) => `<D:resourcetype/><D:getcontentlength>${size}</D:getcontentlength><D:getlastmodified>Thu, 01 Jan 2026 00:00:10 GMT</D:getlastmodified>` + (etag === undefined ? '' : `<D:getetag>${etag}</D:getetag>`);
		const at = Date.UTC(2026, 0, 1, 0, 0, 10);
		answers(world, multistatus([
			// The folder itself, here without its last "/", and its entries with the server's address.
			response('https://dav.example/notes/files', COLLECTION),
			response('https://dav.example/notes/files/quoted.txt', sized(1, '&quot;q1&quot;')),
			response('/notes/files/weak.txt', sized(2, 'W/"w2"')),
			response('/notes/files/bare.txt', sized(3, 'b3')),
			response('/notes/files/none.txt', sized(4)),
			// Lower case, and a "%" left as it is.
			response('/notes/files/%c3%a9t%c3%a9.txt', sized(5, '"e5"')),
			response('/notes/files/100%.txt', sized(6, '"p6"')),
			// A folder without its last "/".
			response('/notes/files/sub', COLLECTION),
			// Not directly in the folder: a server that ignores Depth.
			response('/notes/files/sub/deep.txt', sized(7, '"d7"')),
			response('/notes/other.txt', sized(8, '"o8"')),
			// Neither size nor time.
			response('/notes/files/unknown.bin')
		]));
		assert.deepEqual(await storageOf(world).list('files'), [
			{ kind: 'directory', name: 'sub', size: 0, lastModified: 0 },
			{ kind: 'file', name: '100%.txt', size: 6, lastModified: at, etag: '"p6"' },
			{ kind: 'file', name: 'bare.txt', size: 3, lastModified: at, etag: '"b3"' },
			{ kind: 'file', name: 'none.txt', size: 4, lastModified: at },
			{ kind: 'file', name: 'quoted.txt', size: 1, lastModified: at, etag: '"q1"' },
			{ kind: 'file', name: 'unknown.bin', size: 0, lastModified: 0 },
			{ kind: 'file', name: 'weak.txt', size: 2, lastModified: at, etag: '"w2"' },
			{ kind: 'file', name: 'été.txt', size: 5, lastModified: at, etag: '"e5"' }
		]);
	});

	test('reads an answer without a prefix for its namespace', async () => {
		const world = served();
		answers(world, '<?xml version="1.0"?><multistatus xmlns="DAV:"><response><href>/notes/files/</href><propstat><prop><resourcetype><collection/></resourcetype></prop></propstat></response>'
			+ '<response><href>/notes/files/a.txt</href><propstat><prop><resourcetype/><getcontentlength>3</getcontentlength></prop></propstat></response></multistatus>');
		assert.deepEqual(await storageOf(world).list('files'), [{ kind: 'file', name: 'a.txt', size: 3, lastModified: 0 }]);
	});

	test('an answer that is not the list of the folder is a NotSupportedError, never a wrong list', async () => {
		const notSupported = { name: 'NotSupportedError', message: 'The server does not list its files.' };
		for (const [what, body, status] of [
			['not XML', '<html><body>Welcome'],
			['XML of another kind', '<?xml version="1.0"?><error>no</error>'],
			// A server behind another, which rewrites the addresses of requests and not of answers.
			['entries elsewhere', multistatus([response('/internal/files/', COLLECTION), response('/internal/files/a.txt')])],
			['a list without 207', multistatus([response('/notes/files/', COLLECTION), response('/notes/files/a.txt')]), 200],
			['a refusal', 'Forbidden', 403]
		]) {
			const world = served();
			answers(world, body, status);
			await assert.rejects(storageOf(world).list('files'), notSupported, what);
		}
	});

	test('a server that refuses once, e.g. while a login has expired, is asked again', async () => {
		const world = served();
		const storage = storageOf(world);
		answers(world, 'Unauthorized', 401);
		await assert.rejects(storage.list(''), { name: 'NotSupportedError' });
		world.answerWith = null;
		assert.deepEqual((await storage.list('')).map(entry => entry.name), ['notes.html']);
	});

	test('a server that has listed a folder and then refuses fails the listing: it is not taken for one that does not list', async () => {
		const world = served();
		const storage = storageOf(world);
		await storage.list('');
		answers(world, 'Service Unavailable', 503);
		await assert.rejects(storage.list(''), error => error.name === 'Error' && /^Could not list the wiki's folder: 503 Service Unavailable/.test(error.message));
		await assert.rejects(storage.list('backups'), error => error.name === 'Error' && /^Could not list "backups": 503 /.test(error.message));
		world.answerWith = null;
		assert.deepEqual((await storage.list('')).map(entry => entry.name), ['notes.html']);
	});

	test('JSON at a folder\'s address that is no list is not the loader\'s list: the server is asked with PROPFIND', async () => {
		for (const body of ['{"error":"not for you"}', '"a text"', 'null', 'not JSON at all']) {
			const world = served();
			world.answerWith = method => method === 'GET' ? { status: 200, headers: { 'content-type': 'application/json' }, body } : null;
			const storage = storageOf(world);
			assert.deepEqual((await storage.list('')).map(entry => entry.name), ['notes.html'], body);
			assert.deepEqual(asked(world), ['GET ', 'PROPFIND '], body);
		}
	});
});

describe('the list of a folder on a server that is not a WebDAV server', () => {
	test('the loader is asked for PROPFIND once at most, for a folder it lacks, and lists as before', async () => {
		const world = served({ listing: true });
		const storage = storageOf(world, LOADER);
		await assert.rejects(storage.list('backups/notes'), { name: 'NotFoundError' });
		assert.deepEqual(asked(world), ['GET backups/notes/', 'PROPFIND backups/notes/']);
		await assert.rejects(storage.list('backups/notes'), { name: 'NotFoundError' });
		assert.deepEqual(asked(world), ['GET backups/notes/'], 'it does not take PROPFIND: not asked again');
		assert.deepEqual((await storage.list('')).map(entry => entry.name), ['notes.html']);
		assert.deepEqual(asked(world), ['GET ']);
	});

	test('the loader that has listed a folder is never asked for PROPFIND', async () => {
		const world = served({ listing: true });
		const storage = storageOf(world, LOADER);
		await storage.list('');
		await assert.rejects(storage.list('backups/notes'), { name: 'NotFoundError' });
		assert.deepEqual(asked(world), ['GET ', 'GET backups/notes/']);
	});

	test('the loader\'s list is taken as before: an ETag as it is given, but for the W/ of a weak one', async () => {
		const world = served({ listing: true });
		world.answerWith = method => method === 'GET' ? {
			status: 200, headers: { 'content-type': 'application/json' },
			body: JSON.stringify([{ kind: 'file', name: 'b.txt', size: 2, lastModified: 7, etag: 'W/"weak"' }, { kind: 'file', name: 'a.txt', size: 1, lastModified: 5, etag: 'bare' }, { kind: 'directory', name: 'sub' }])
		} : null;
		assert.deepEqual(await storageOf(world, LOADER).list(''), [
			{ kind: 'directory', name: 'sub', size: 0, lastModified: 0 },
			{ kind: 'file', name: 'a.txt', size: 1, lastModified: 5, etag: 'bare' },
			{ kind: 'file', name: 'b.txt', size: 2, lastModified: 7, etag: '"weak"' }
		]);
	});

	test('a server that shows a page at a folder\'s address, and finds nothing for PROPFIND, does not list either', async () => {
		const world = served({ listing: false });
		answers(world, 'Not Found', 404);
		const storage = storageOf(world, LOADER);
		await assert.rejects(storage.list(''), { name: 'NotSupportedError' });
		await assert.rejects(storage.list('backups'), { name: 'NotSupportedError' }, 'not "no such folder": only the two answers together say so');
	});

	test('a server that lists neither way is a NotSupportedError, as before', async () => {
		const world = served({ listing: false });
		const storage = storageOf(world, LOADER);
		await assert.rejects(storage.list(''), { name: 'NotSupportedError', message: 'The server does not list its files.' });
		assert.deepEqual(asked(world), ['GET ', 'PROPFIND ']);
		await assert.rejects(storage.list(''), { name: 'NotSupportedError' });
		assert.deepEqual(asked(world), ['GET ']);
	});

	// Such a server takes PUT and knows no folder: it finds nothing at any folder's address, with
	// any method. The wiki's own folder is there all the same: the page came from it.
	const NOTHING_AT_FOLDERS = (method, path) => (method === 'GET' || method === 'PROPFIND') && (path === '' || path.endsWith('/')) ? { status: 404, headers: {}, body: 'Not Found' } : null;

	test('a server that finds nothing at the address of the wiki\'s own folder, either way, does not list', async () => {
		const world = served({ listing: false });
		world.answerWith = NOTHING_AT_FOLDERS;
		const storage = storageOf(world, LOADER);
		await assert.rejects(storage.list(''), { name: 'NotSupportedError', message: 'The server does not list its files.' });
		await assert.rejects(storage.list('backups'), { name: 'NotFoundError' }, 'another folder may well be missing');
	});

	test('on such a server, a save with "Keep backups" still saves the wiki, and the settings say that no backups are kept', async () => {
		const world = served({ listing: false });
		world.answerWith = NOTHING_AT_FOLDERS;
		const wiki = createWiki(BACKUPS);
		const { saver } = startSaver(createBrowser({ url: LOADER, world, revision: 'r1' }), wiki);
		await saver.ready;
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('v2', 'r2'));
		assert.equal(status(wiki).state, 'ready');
		assert.equal(status(wiki)['no-backups'], 'yes');
	});

	test('the loader that has listed a folder and then refuses fails the listing too', async () => {
		const world = served({ listing: true });
		const storage = storageOf(world, LOADER);
		await storage.list('');
		world.answerWith = method => method === 'GET' ? { status: 500, headers: {}, body: 'Something went wrong' } : null;
		await assert.rejects(storage.list(''), error => error.name === 'Error' && /^Could not list the wiki's folder: 500 Something went wrong/.test(error.message));
		assert.deepEqual(asked(world), ['GET ', 'GET '], 'not asked for PROPFIND');
		world.answerWith = null;
		assert.deepEqual((await storage.list('')).map(entry => entry.name), ['notes.html']);
	});
});

// What the tiddler files plugin asks before it starts: it keeps no files on a WebDAV server.
describe('whether a storage is on a WebDAV server', () => {
	const make = (world, address = ADDRESS) => {
		const load = moduleLoader(createBrowser({ url: address, world }).window);
		return { storage: load('storage.js').fetchStorage(address), onWebDav: load('folder.js').storageOnWebDav, load };
	};

	test('yes where the server lists by PROPFIND: the wiki\'s folder is listed once to know', async () => {
		for (const server of [{}, { folderPage: 403 }, { folderPage: 200 }]) {
			const world = served({ webDav: true, ...server });
			const { storage, onWebDav } = make(world);
			assert.equal(await onWebDav(storage), true);
			assert.deepEqual(asked(world), ['GET ', 'PROPFIND ']);
			assert.equal(await onWebDav(storage), true);
			assert.deepEqual(asked(world), [], 'known');
		}
	});

	test('no on the loader, on a server that lists neither way, and through the folder\'s handle', async () => {
		const loader = served({ listing: true });
		const onLoader = make(loader, LOADER);
		assert.equal(await onLoader.onWebDav(onLoader.storage), false);
		assert.deepEqual(asked(loader), ['GET ']);
		const older = served({ listing: false });
		const onOlder = make(older, LOADER);
		assert.equal(await onOlder.onWebDav(onOlder.storage), false);
		assert.deepEqual(asked(older), ['GET ', 'PROPFIND ']);
		const world = served({ listing: true });
		const local = make(world, LOADER);
		assert.equal(await local.onWebDav(local.load('storage.js').handleStorage(new FakeDirectoryHandle(world, 'notes'))), false);
		assert.deepEqual(asked(world), [], 'nothing is asked');
	});

	test('not known while the server does not answer: the question fails, and is asked again', async () => {
		const world = served();
		const { storage, onWebDav } = make(world);
		answers(world, 'Service Unavailable', 503);
		await assert.rejects(onWebDav(storage), { name: 'NotSupportedError' });
		world.offline = true;
		await assert.rejects(onWebDav(storage), TypeError);
		world.offline = false;
		world.answerWith = null;
		assert.equal(await onWebDav(storage), true);
	});
});

describe('a file sent into a folder the server lacks', () => {
	for (const [name, missingFolder] of [['409, as Apache and WsgiDAV', 409], ['404, as rclone', 404], ['500, as nginx', 500]]) {
		test(`refused with ${name}: the folders on the way are created with MKCOL, then the file is sent again`, async () => {
			const world = served({ webDav: true, missingFolder });
			const storage = storageOf(world);
			await storage.write('backups/notes/first.html', 'the wiki');
			assert.equal(world.content('notes/backups/notes/first.html'), 'the wiki');
			assert.deepEqual(asked(world), ['HEAD backups/notes/first.html', 'PUT backups/notes/first.html', 'MKCOL backups/', 'MKCOL backups/notes/', 'PUT backups/notes/first.html']);
			await storage.write('backups/notes/second.html', 'again');
			assert.deepEqual(asked(world), ['HEAD backups/notes/second.html', 'PUT backups/notes/second.html'], 'the folders are there');
		});
	}

	test('a file refused where every folder is there is not sent again: the server\'s answer is the failure', async () => {
		const world = served();
		world.dirs.add('notes/files');
		const storage = storageOf(world);
		world.answerWith = method => method === 'PUT' ? { status: 500, headers: {}, body: 'Out of space' } : null;
		await assert.rejects(storage.write('files/photo.png', 'png'), /Could not write "files\/photo\.png": 500 Out of space/);
		assert.deepEqual(asked(world), ['HEAD files/photo.png', 'PUT files/photo.png', 'MKCOL files/']);
		assert.equal(world.content('notes/files/photo.png'), undefined);
	});

	test('on the loader, which creates the folders itself, a failed write is not sent again either', async () => {
		const world = served({ listing: true });
		const storage = storageOf(world, LOADER);
		world.failNextWrite = true;
		await assert.rejects(storage.write('files/photo.png', 'png'), /Could not write "files\/photo\.png": 500 Disk full/);
		assert.equal(asked(world).filter(request => request.startsWith('PUT')).length, 1);
		assert.equal(world.content('notes/files/photo.png'), undefined);
	});
});

// The wiki opened at its address on the server, with the saver.
function open({ settings = BACKUPS, server } = {}) {
	const world = served({ webDav: true, ...server });
	const browser = createBrowser({ url: ADDRESS, world, revision: 'r1' });
	const wiki = createWiki(settings);
	const { saver } = startSaver(browser, wiki);
	return { wiki, saver, world };
}
const backups = world => world.filesUnder('notes/backups/notes/').map(path => path.split('/').pop()).sort();
const listed = wiki => [...wiki.tiddlers.values()].filter(tiddler => tiddler.title.startsWith(LISTED));
const requests = (world, method) => world.fetches.filter(request => request.method === method).map(request => request.url.slice(FOLDER.length));

describe('backups on a WebDAV server', () => {
	for (const [name, server] of [['as Apache', {}], ['as rclone', { folderPage: 200, missingFolder: 404 }], ['as nginx', { folderPage: 403, missingFolder: 500, etags: false }]]) {
		test(name + ': a save keeps a backup beside the wiki, the settings list it, and old ones are deleted', async () => {
			const { saver, wiki, world } = open({ settings: { ...BACKUPS, 'backups-to-keep': '2' }, server });
			await saver.ready;
			assert.equal(status(wiki).state, 'ready');
			assert.equal(status(wiki)['no-backups'], '', 'the settings no longer say that none are kept');
			assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
			assert.equal(world.content('notes/notes.html'), wikiPage('v2', 'r2'));
			assert.equal(backups(world).length, 1);
			assert.deepEqual(requests(world, 'MKCOL'), ['backups/', 'backups/notes/']);
			assert.equal(status(wiki)['backup-folder'], 'backups/notes');
			assert.deepEqual(listed(wiki).map(backup => backup.url), backups(world).map(backup => 'backups/notes/' + backup));
			assert.equal((await save(saver, wikiPage('v3', 'r3'))).error, null);
			assert.equal((await save(saver, wikiPage('v4', 'r4'))).error, null);
			assert.equal(backups(world).length, 2, 'two kept');
			assert.equal(requests(world, 'DELETE').length, 1);
			assert.match(requests(world, 'DELETE')[0], /^backups\/notes\/notes\.\d{4}-[^/]*\.html$/);
			assert.equal(listed(wiki).length, 2);
			assert.deepEqual(backups(world).map(backup => world.content('notes/backups/notes/' + backup)), [wikiPage('v2', 'r2'), wikiPage('v4', 'r4')].map(asBackup), 'the oldest and the newest');
			assert.equal(status(wiki)['no-backups'], '');
		});
	}

	test('the backups of a wiki opened again are listed in the settings', async () => {
		const { saver, world } = open();
		await saver.ready;
		assert.equal((await save(saver, wikiPage('v2', 'r2'))).error, null);
		const wiki = createWiki(BACKUPS);
		const again = startSaver(createBrowser({ url: ADDRESS, world, revision: 'r2' }), wiki).saver;
		await again.ready;
		assert.deepEqual(listed(wiki).map(backup => backup.url), backups(world).map(backup => 'backups/notes/' + backup));
	});

	test('a listing the server refuses once fails that save: backups are not given up for the visit', async () => {
		const { saver, wiki, world } = open();
		await saver.ready;
		const elsewhere = wikiPage('from another tab', 'r9');
		world.writeFile('notes/notes.html', elsewhere);
		await save(saver, wikiPage('saved', 'r2'));
		assert.equal(status(wiki).state, 'conflict');
		await saver.overwrite();
		// "Replace" lists the backups again: the file was changed elsewhere.
		answers(world, 'Service Unavailable', 503);
		const failed = await save(saver, wikiPage('saved', 'r2'));
		assert.match(failed.error, /Could not list "backups\/notes": 503/);
		assert.equal(world.content('notes/notes.html'), elsewhere, 'nothing is replaced without its backup');
		assert.notEqual(status(wiki)['no-backups'], 'yes', 'the settings do not say that no backups are kept');
		world.answerWith = null;
		await saver.overwrite();
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		assert.equal(backups(world).length, 2, 'the replaced version, and the save');
	});

	test('"Replace" keeps the file\'s version as a backup first, dated when it was changed', async () => {
		const { saver, wiki, world } = open();
		await saver.ready;
		const elsewhere = wikiPage('from another tab', 'r9');
		world.writeFile('notes/notes.html', elsewhere);
		const changedAt = world.files.get('notes/notes.html').mtime;
		await save(saver, wikiPage('saved', 'r2'));
		assert.equal(status(wiki).state, 'conflict');
		await saver.overwrite();
		assert.deepEqual(world.downloads, []);
		assert.equal((await save(saver, wikiPage('saved', 'r2'))).error, null);
		assert.equal(world.content('notes/notes.html'), wikiPage('saved', 'r2'));
		const stamp = new Date(changedAt).toISOString().replace(/:/g, '-').replace('.', '-');
		assert.equal(world.content(`notes/backups/notes/notes.${stamp}.html`), asBackup(elsewhere));
		assert.equal(backups(world).length, 2, 'the replaced version, and the save');
		assert.equal(status(wiki).state, 'ready');
	});
});
