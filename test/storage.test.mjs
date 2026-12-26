// The files beside the wiki, through one interface: on the folder's handle, and by HTTP on a
// server that takes PUT. The same contract for both: a write never replaces a file, a listing
// gives what was written, a delete deletes what it is told and nothing else.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { World, FakeDirectoryHandle, createBrowser, loadModule } from './harness.mjs';

const ADDRESS = 'https://me.github.io/loader/w/notes/notes.html';
const DATED = 'backups/notes/notes.2026-01-01T00-00-00-000Z.html';

// Each implementation over the folder "notes" of a fake world, which holds the wiki file.
const IMPLEMENTATIONS = [
	{
		name: 'the folder\'s handle',
		make(world) {
			const { window } = createBrowser({ world });
			return loadModule('storage.js', window).handleStorage(new FakeDirectoryHandle(world, 'notes'));
		}
	},
	{
		name: 'a server that takes PUT',
		make(world, server = {}) {
			world.served = 'notes';
			world.putServer = { etags: true, listing: true, ...server };
			const { window } = createBrowser({ url: ADDRESS, world });
			return loadModule('storage.js', window).fetchStorage(ADDRESS);
		}
	}
];

for (const { name, make } of IMPLEMENTATIONS) {
	describe('the wiki\'s storage on ' + name, () => {
		const setUp = server => {
			const world = new World();
			world.dirs.add('notes');
			world.writeFile('notes/notes.html', '<html>the wiki</html>');
			return { world, storage: make(world, server) };
		};

		test('writes a new file, with the folders on the way, and reads it back', async () => {
			const { world, storage } = setUp();
			await storage.write('files/sub/note.txt', 'hello');
			assert.equal(world.content('notes/files/sub/note.txt'), 'hello');
			assert.ok(world.dirs.has('notes/files') && world.dirs.has('notes/files/sub'));
			const file = await storage.read('files/sub/note.txt');
			assert.equal(await file.text(), 'hello');
			assert.equal(file.size, 5);
			assert.equal(file.name, 'note.txt');
			assert.equal(file.lastModified, world.files.get('notes/files/sub/note.txt').mtime);
			// From a Blob too, as the companion writes images.
			await storage.write('files/copy.txt', new Blob(['from a blob']));
			assert.equal(world.content('notes/files/copy.txt'), 'from a blob');
		});

		test('never replaces a file: a second write fails, and the file stays', async () => {
			const { world, storage } = setUp();
			await storage.write(DATED, 'a backup');
			await assert.rejects(storage.write(DATED, 'another'), { name: 'ExistsError' });
			assert.equal(world.content('notes/' + DATED), 'a backup');
			await assert.rejects(storage.write('notes.html', 'over the wiki'), { name: 'ExistsError' });
			assert.equal(world.content('notes/notes.html'), '<html>the wiki</html>');
		});

		test('lists a folder: folders first, then files, names in order, with sizes and times', async () => {
			const { world, storage } = setUp();
			await storage.write('files/b.txt', 'bb');
			await storage.write('files/a.txt', 'a');
			await storage.write('files/sub/c.txt', 'ccc');
			await storage.write(DATED, 'a backup');
			const files = await storage.list('files');
			assert.deepEqual(files.map(entry => [entry.kind, entry.name, entry.size]), [['directory', 'sub', 0], ['file', 'a.txt', 1], ['file', 'b.txt', 2]]);
			assert.equal(files[1].lastModified, world.files.get('notes/files/a.txt').mtime);
			assert.deepEqual((await storage.list('')).map(entry => entry.kind + ' ' + entry.name), ['directory backups', 'directory files', 'file notes.html']);
			assert.deepEqual((await storage.list('backups/notes')).map(entry => entry.name), ['notes.2026-01-01T00-00-00-000Z.html']);
		});

		test('a listing leaves out a file that cannot be read, e.g. one deleted while the folder is listed', async () => {
			const { world, storage } = setUp();
			world.writeFile('notes/gone.txt', 'deleted meanwhile');
			world.unreadable.add('notes/gone.txt');
			assert.deepEqual((await storage.list('')).map(entry => entry.name), ['notes.html']);
		});

		test('a missing file or folder: read, list and delete fail with NotFoundError', async () => {
			const { storage } = setUp();
			await assert.rejects(storage.read('files/none.txt'), { name: 'NotFoundError' });
			await assert.rejects(storage.list('files'), { name: 'NotFoundError' });
			await assert.rejects(storage.delete(DATED), { name: 'NotFoundError' });
		});

		test('deletes a file', async () => {
			const { world, storage } = setUp();
			await storage.write(DATED, 'a backup');
			await storage.delete(DATED);
			assert.equal(world.files.has('notes/' + DATED), false);
			assert.deepEqual(await storage.list('backups/notes'), []);
			assert.equal(world.content('notes/notes.html'), '<html>the wiki</html>');
		});

		test('names can have spaces and letters of any language', async () => {
			const { world, storage } = setUp();
			await storage.write('files/été photo.png', 'png');
			assert.equal(world.content('notes/files/été photo.png'), 'png');
			assert.deepEqual((await storage.list('files')).map(entry => entry.name), ['été photo.png']);
			assert.equal(await (await storage.read('files/été photo.png')).text(), 'png');
		});

		test('gives a file\'s entry, as a listing does, without its content, and its ETag where the server sends one', async () => {
			const { world, storage } = setUp({ tiddlers: true });
			await storage.write('tiddlers/note.tid', 'title: Note\n\nhi');
			const entry = await storage.entry('tiddlers/note.tid');
			const expectedEtag = name === IMPLEMENTATIONS[1].name ? world.etagOf('notes/tiddlers/note.tid') : undefined;
			assert.equal(entry.kind, 'file');
			assert.equal(entry.name, 'note.tid');
			assert.equal(entry.size, 15);
			assert.equal(typeof entry.lastModified, 'number');
			assert.equal(entry.etag, expectedEtag);
			assert.deepEqual(entry, (await storage.list('tiddlers'))[0]);
			const readFile = await storage.read('tiddlers/note.tid');
			assert.equal(readFile.etag, expectedEtag);
			await assert.rejects(storage.entry('tiddlers/other.tid'), { name: 'NotFoundError' });
		});

		test('put() creates or replaces a file at the expected version, and refuses with ConflictError when changed or deleted elsewhere', async () => {
			const { world, storage } = setUp({ tiddlers: true });
			// Create-only when expected is null.
			const created = await storage.put('tiddlers/Hello.tid', 'v1', null);
			assert.equal(world.content('notes/tiddlers/Hello.tid'), 'v1');
			assert.equal(created.name, 'Hello.tid');
			assert.equal(created.size, 2);
			await assert.rejects(storage.put('tiddlers/Hello.tid', 'v1-dup', null), { name: 'ConflictError' });
			assert.equal(world.content('notes/tiddlers/Hello.tid'), 'v1');

			// Conditional replace succeeds when the version still matches.
			const updated = await storage.put('tiddlers/Hello.tid', 'version 2', created);
			assert.equal(world.content('notes/tiddlers/Hello.tid'), 'version 2');
			assert.equal(updated.size, 9);

			// Stale expected version fails with ConflictError and leaves the newer file intact.
			await assert.rejects(storage.put('tiddlers/Hello.tid', 'stale overwrite', created), { name: 'ConflictError' });
			assert.equal(world.content('notes/tiddlers/Hello.tid'), 'version 2');

			// File modified externally fails conditional replace, while unconditional put() replaces it.
			world.writeFile('notes/tiddlers/Hello.tid', 'external edit');
			await assert.rejects(storage.put('tiddlers/Hello.tid', 'mine', updated), { name: 'ConflictError' });
			assert.equal(world.content('notes/tiddlers/Hello.tid'), 'external edit');
			const forced = await storage.put('tiddlers/Hello.tid', 'forced');
			assert.equal(world.content('notes/tiddlers/Hello.tid'), 'forced');

			// A failed write while replacing an existing file leaves the previous version intact.
			world.failNextWrite = true;
			await assert.rejects(storage.put('tiddlers/Hello.tid', 'broken write', forced));
			assert.equal(world.content('notes/tiddlers/Hello.tid'), 'forced');

			// File deleted externally fails conditional replace with ConflictError without re-creating it.
			world.files.delete('notes/tiddlers/Hello.tid');
			await assert.rejects(storage.put('tiddlers/Hello.tid', 'recreate?', forced), { name: 'ConflictError' });
			assert.equal(world.files.has('notes/tiddlers/Hello.tid'), false);
		});

		test('delete() with an expected version deletes only when unchanged, refusing with ConflictError if modified and NotFoundError if gone', async () => {
			const { world, storage } = setUp({ tiddlers: true });
			const v1 = await storage.put('tiddlers/Temp.tid', 'first', null);
			world.writeFile('notes/tiddlers/Temp.tid', 'edited elsewhere');
			await assert.rejects(storage.delete('tiddlers/Temp.tid', v1), { name: 'ConflictError' });
			assert.equal(world.content('notes/tiddlers/Temp.tid'), 'edited elsewhere');

			const current = await storage.entry('tiddlers/Temp.tid');
			await storage.delete('tiddlers/Temp.tid', current);
			assert.equal(world.files.has('notes/tiddlers/Temp.tid'), false);
			await assert.rejects(storage.delete('tiddlers/Temp.tid', current), { name: 'NotFoundError' });
		});

		test('can write a file in "files": the folder\'s handle always can, the loader there', async () => {
			const { storage } = setUp();
			assert.equal(await storage.canWrite('files/photo.png'), true);
			assert.equal(await storage.canWrite('files/trips/photo.png'), true);
		});

		test('refuses a path that is not a list of names', async () => {
			const { world, storage } = setUp();
			for (const path of ['files//x.txt', './x.txt', 'files/../notes.html', 'files\\x.txt', '']) {
				await assert.rejects(storage.write(path, 'x'), TypeError, path);
				await assert.rejects(storage.read(path), TypeError, path);
			}
			await assert.rejects(storage.list('../other'), TypeError);
			assert.deepEqual(world.filesUnder('notes/'), ['notes/notes.html']);
		});

		test('a failed write leaves no file, even when Chrome still holds the aborted writable\'s lock', async () => {
			const { world, storage } = setUp();
			world.failNextWrite = true;
			await assert.rejects(storage.write('files/x.txt', 'x'));
			// The server removes its own file; the handle's first removal is refused by the fake.
			assert.equal(world.removalsRefused, name === IMPLEMENTATIONS[0].name ? 1 : 0);
			assert.equal(world.files.has('notes/files/x.txt'), false);
			await storage.write('files/x.txt', 'x');
			assert.equal(world.content('notes/files/x.txt'), 'x');
		});
	});
}

describe('the wiki\'s storage on the folder\'s handle', () => {
	test('a write whose file cannot be closed is aborted, and leaves no file', async () => {
		const world = new World();
		world.dirs.add('notes');
		const storage = IMPLEMENTATIONS[0].make(world);
		world.failNextClose = true;
		await assert.rejects(storage.write('files/x.txt', 'x'), { name: 'QuotaExceededError' });
		assert.equal(world.openWritables, 0, 'no swap file stays');
		assert.equal(world.files.has('notes/files/x.txt'), false);
	});

	test('list() reads file entries in bounded parallel batches rather than one by one', async () => {
		const world = new World();
		const { window } = createBrowser({ world });
		let inFlight = 0;
		let peak = 0;
		const makeHandle = idx => ({
			kind: 'file',
			async getFile() {
				inFlight++;
				peak = Math.max(peak, inFlight);
				await new Promise(resolve => setTimeout(resolve, 0));
				inFlight--;
				return { size: idx, lastModified: 1000 + idx };
			}
		});
		const folder = {
			kind: 'directory',
			async *entries() {
				for (let i = 0; i < 150; i++) {
					yield [`note-${String(i).padStart(3, '0')}.tid`, makeHandle(i)];
				}
			}
		};
		const storage = loadModule('storage.js', window).handleStorage(folder);
		const entries = await storage.list('');
		assert.equal(entries.length, 150);
		assert.equal(peak, 64, 'reads 64 file entries concurrently per batch');
	});

	test('two concurrent writes to the same new path fail the second with ExistsError without clobbering or deleting the first', async () => {
		const world = new World();
		world.dirs.add('notes');
		world.writeDelayMs = 15;
		const storage = IMPLEMENTATIONS[0].make(world);
		const [first, second] = await Promise.allSettled([
			storage.write('files/x.txt', 'kept'),
			storage.write('files/X.TXT', 'duplicate')
		]);
		assert.equal(first.status, 'fulfilled');
		assert.equal(second.status, 'rejected');
		assert.equal(second.reason.name, 'ExistsError');
		assert.equal(world.content('notes/files/x.txt'), 'kept');
	});
});

describe('the wiki\'s storage on a server that takes PUT', () => {
	const serverOnly = IMPLEMENTATIONS[1];

	test('sends the file under its encoded address, with If-None-Match: *, after a HEAD for servers that ignore the header', async () => {
		const world = new World();
		world.dirs.add('notes');
		const storage = serverOnly.make(world);
		await storage.write('files/été photo.png', 'png');
		assert.deepEqual(world.fetches.map(request => request.method + ' ' + request.url), [
			'HEAD https://me.github.io/loader/w/notes/files/%C3%A9t%C3%A9%20photo.png',
			'PUT https://me.github.io/loader/w/notes/files/%C3%A9t%C3%A9%20photo.png'
		]);
		assert.equal(world.fetches[1].headers['if-none-match'], '*');
		world.fetches.length = 0;
		await assert.rejects(storage.write('files/été photo.png', 'again'), { name: 'ExistsError' });
		assert.deepEqual(world.fetches.map(request => request.method), ['HEAD'], 'the file is there: nothing is sent');
		await storage.delete('backups/notes/notes.2026-01-01T00-00-00-000Z.html').catch(() => {});
		assert.equal(world.fetches.at(-1).method, 'DELETE');
		assert.equal(world.fetches.at(-1).url, 'https://me.github.io/loader/w/notes/backups/notes/notes.2026-01-01T00-00-00-000Z.html');
	});

	test('lists with Accept: application/json at the folder\'s address, and fails with NotSupportedError where the server does not list', async () => {
		const world = new World();
		world.dirs.add('notes');
		world.dirs.add('notes/backups');
		world.writeFile('notes/notes.html', '<html>the wiki</html>');
		const storage = serverOnly.make(world);
		await storage.list('');
		assert.equal(world.fetches.at(-1).url, 'https://me.github.io/loader/w/notes/');
		assert.equal(world.fetches.at(-1).headers.accept, 'application/json');
		await storage.list('backups');
		assert.equal(world.fetches.at(-1).url, 'https://me.github.io/loader/w/notes/backups/');
		const older = serverOnly.make(world, { listing: false });
		await assert.rejects(older.list(''), { name: 'NotSupportedError' });
	});

	test('gives a file\'s entry by HEAD, and reads the file only where the server compresses it', async () => {
		const world = new World();
		world.dirs.add('notes');
		world.dirs.add('notes/files');
		world.writeFile('notes/files/photo.png', 'PNGDATA');
		const storage = serverOnly.make(world);
		assert.equal((await storage.entry('files/photo.png')).size, 7);
		assert.deepEqual(world.fetches.map(request => request.method), ['HEAD'], 'nothing downloaded');
		// Content-Length is then the size of what is sent.
		world.fetches.length = 0;
		world.answerWith = (method, path) => method === 'HEAD' && path === 'files/photo.png' ? { status: 200, headers: { 'content-length': '3', 'content-encoding': 'gzip' } } : null;
		assert.equal((await storage.entry('files/photo.png')).size, 7);
		assert.deepEqual(world.fetches.map(request => request.method), ['HEAD', 'GET']);
	});

	// A WebDAV server, e.g. Apache's mod_dav: a PUT into a folder it lacks is refused with 409, and
	// MKCOL creates a folder, whose parent has to exist (RFC 4918, 9.3.1 and 9.7.1).
	const webDav = (world, mkcol = (folders, dir) => folders.has(dir.split('/').slice(0, -1).join('/')) ? null : 409) => {
		const folders = new Set(['']);
		world.answerWith = (method, path) => {
			if (method === 'MKCOL') {
				const dir = path.replace(/\/$/, '');
				const refused = folders.has(dir) ? 405 : mkcol(folders, dir);
				if (refused) {
					return { status: refused, headers: {}, body: { 403: 'Forbidden', 405: 'Method Not Allowed' }[refused] || 'Conflict' };
				}
				folders.add(dir);
				return { status: 201, headers: {} };
			}
			return method === 'PUT' && !folders.has(path.split('/').slice(0, -1).join('/')) ? { status: 409, headers: {}, body: 'Conflict' } : null;
		};
	};

	test('on a WebDAV server, which takes no file in a folder it lacks, creates the folders on the way with MKCOL, then writes the file', async () => {
		const world = new World();
		world.dirs.add('notes');
		const storage = serverOnly.make(world);
		webDav(world);
		await storage.write('files/trips/été.png', 'png');
		assert.equal(world.content('notes/files/trips/été.png'), 'png');
		const base = 'https://me.github.io/loader/w/notes/';
		assert.deepEqual(world.fetches.map(request => request.method + ' ' + request.url.slice(base.length)), [
			'HEAD files/trips/%C3%A9t%C3%A9.png',
			'PUT files/trips/%C3%A9t%C3%A9.png',
			'MKCOL files/',
			'MKCOL files/trips/',
			'PUT files/trips/%C3%A9t%C3%A9.png'
		]);
		assert.equal(world.fetches.at(-1).headers['if-none-match'], '*', 'still never over another file');
		world.fetches.length = 0;
		await storage.write('files/other.png', 'png');
		assert.deepEqual(world.fetches.map(request => request.method), ['HEAD', 'PUT'], 'the folder is there');
	});

	test('on a WebDAV server, files written at the same time into a folder it lacks are all written, whichever creates the folder', async () => {
		// What the server answers for a folder it lacks, and for the MKCOL of one that another
		// request just created: Apache gives 403 when both run at once.
		for (const [missingFolder, there] of [[409, 405], [404, 405], [409, 403]]) {
			const world = new World();
			world.dirs.add('notes');
			const storage = serverOnly.make(world, { webDav: true, missingFolder });
			world.answerWith = (method, path) => (method === 'MKCOL' && world.dirs.has('notes/' + path.replace(/\/$/, '')) ? { status: there, headers: {} } : null);
			await Promise.all(['a', 'b', 'c'].map(name => storage.write(`files/new/${name}.txt`, name)));
			assert.deepEqual(['a', 'b', 'c'].map(name => world.content(`notes/files/new/${name}.txt`)), ['a', 'b', 'c']);
		}
	});

	test('on a WebDAV server, a folder that cannot be created is an error with the server\'s answer for it', async () => {
		const world = new World();
		world.dirs.add('notes');
		const storage = serverOnly.make(world, { webDav: true });
		world.answerWith = method => (method === 'MKCOL' ? { status: 403, headers: {} } : null);
		await assert.rejects(storage.write('files/new/a.txt', 'a'), /Could not create the folder "files": 403/);
	});

	test('on Apache that compresses files (mod_deflate), whose ETags then end in "-gzip": put() and delete() take the ETag of an entry, a file and a listing', async () => {
		const world = new World();
		world.dirs.add('notes');
		world.dirs.add('notes/files');
		const storage = serverOnly.make(world, { webDav: true, gzip: true });
		await storage.put('files/a.txt', 'one');
		const versions = [() => storage.entry('files/a.txt'), () => storage.read('files/a.txt'), async () => (await storage.list('files'))[0]];
		for (const version of versions) {
			const { etag } = await version();
			assert.equal(etag, world.etagOf('notes/files/a.txt'));
			await storage.put('files/a.txt', 'more than ' + world.content('notes/files/a.txt'), { etag });
			await assert.rejects(storage.put('files/a.txt', 'stale', { etag }), { name: 'ConflictError' });
			await assert.rejects(storage.delete('files/a.txt', { etag }), { name: 'ConflictError' });
		}
		await storage.delete('files/a.txt', await storage.read('files/a.txt'));
		assert.equal(world.files.has('notes/files/a.txt'), false);
	});

	test('a folder that cannot be created: the write fails with the server\'s answer, and writes nothing', async () => {
		const world = new World();
		world.dirs.add('notes');
		const storage = serverOnly.make(world);
		webDav(world, () => 403);
		await assert.rejects(storage.write('files/photo.png', 'png'), /Could not create the folder "files": 403/);
		assert.deepEqual(world.filesUnder('notes/'), []);
	});

	test('asks the server whether it takes a file at a path, by OPTIONS, and writes nothing', async () => {
		const world = new World();
		world.dirs.add('notes');
		const storage = serverOnly.make(world);
		assert.equal(await storage.canWrite('photos/été.png'), false, 'the loader takes files under "files" and "backups" only');
		assert.equal(await storage.canWrite('files/été.png'), true);
		assert.deepEqual(world.fetches.map(request => request.method + ' ' + request.url), [
			'OPTIONS https://me.github.io/loader/w/notes/photos/%C3%A9t%C3%A9.png',
			'OPTIONS https://me.github.io/loader/w/notes/files/%C3%A9t%C3%A9.png'
		]);
		assert.deepEqual(world.filesUnder('notes/'), []);
		// A server that does not say, or cannot be reached: the write will tell.
		world.answerWith = method => method === 'OPTIONS' ? { status: 404, headers: {} } : null;
		assert.equal(await storage.canWrite('photos/x.png'), true, 'no Allow header');
		world.answerWith = method => method === 'OPTIONS' ? { status: 405, headers: { allow: 'GET, HEAD' } } : null;
		assert.equal(await storage.canWrite('photos/x.png'), false, 'a server that serves files only');
		world.answerWith = null;
		world.beforeRequest = () => { throw new TypeError('Failed to fetch'); };
		assert.equal(await storage.canWrite('photos/x.png'), true, 'no answer');
		await assert.rejects(storage.canWrite('../x.png'), TypeError);
	});

	test('a refused write or delete fails with the server\'s answer', async () => {
		const world = new World();
		world.dirs.add('notes');
		const storage = serverOnly.make(world);
		await assert.rejects(storage.write('other/x.txt', 'x'), /405/);
		await assert.rejects(storage.delete('files/x.txt'), /405/);
		world.writeFile('notes/backups/notes/other.html', 'x');
		await assert.rejects(storage.delete('backups/notes/other.html'), /403/);
	});

	test('a file counts as written or deleted only when the answer says so: not with 202 or 207, nor from another address, and the error names it', async () => {
		const ELSEWHERE = 'https://me.github.io/login';
		for (const [instead, reason, name = 'Error'] of [
			[{ status: 202 }, '202 Accepted'],
			[{ status: 207 }, '207 Multi-Status'],
			[{ status: 202, body: 'Queued for review' }, '202 Queued for review'],
			[{ status: 200, body: '<!doctype html><p>Log in</p>', redirected: ELSEWHERE }, 'the server sent it to another address: ' + ELSEWHERE, 'RedirectError']
		]) {
			const world = new World();
			world.dirs.add('notes');
			const storage = serverOnly.make(world, { tiddlers: true });
			await storage.put('tiddlers/There.tid', 'as it was');
			const there = await storage.entry('tiddlers/There.tid');
			world.answerWith = method => method === 'PUT' || method === 'DELETE' ? { headers: {}, ...instead } : null;
			const written = { name, message: `Could not write "tiddlers/New.tid": ${reason}` };
			await assert.rejects(storage.write('tiddlers/New.tid', 'new'), written);
			await assert.rejects(storage.put('tiddlers/New.tid', 'new'), written);
			await assert.rejects(storage.put('tiddlers/New.tid', 'new', null), written);
			await assert.rejects(storage.put('tiddlers/There.tid', 'changed', there), { message: `Could not write "tiddlers/There.tid": ${reason}` });
			await assert.rejects(storage.delete('tiddlers/There.tid'), { message: `Could not delete "tiddlers/There.tid": ${reason}` });
			await assert.rejects(storage.delete('tiddlers/There.tid', there), { message: `Could not delete "tiddlers/There.tid": ${reason}` });
			assert.deepEqual(world.filesUnder('notes/').map(path => world.content(path)), ['as it was']);
			world.answerWith = null;
			await storage.write('tiddlers/New.tid', 'new');
			await storage.delete('tiddlers/There.tid', there);
			assert.deepEqual(world.filesUnder('notes/'), ['notes/tiddlers/New.tid']);
		}
	});

	test('a refusal without a text gives its status once', async () => {
		const world = new World();
		world.dirs.add('notes');
		const storage = serverOnly.make(world);
		world.answerWith = method => method === 'PUT' ? { status: 403, headers: {} } : null;
		await assert.rejects(storage.write('files/x.txt', 'x'), { message: 'Could not write "files/x.txt": 403 Forbidden' });
	});

	test('put() and delete() fall back to size and time on a PUT server without ETags, and put() creates missing WebDAV folders with MKCOL', async () => {
		const world = new World();
		world.dirs.add('notes');
		const storage = serverOnly.make(world, { etags: false, tiddlers: true });
		const v1 = await storage.put('tiddlers/NoEtag.tid', 'v1', null);
		assert.equal(v1.etag, undefined);
		const v2 = await storage.put('tiddlers/NoEtag.tid', 'version 2', v1);
		assert.equal(world.content('notes/tiddlers/NoEtag.tid'), 'version 2');
		await assert.rejects(storage.put('tiddlers/NoEtag.tid', 'stale', v1), { name: 'ConflictError' });
		await assert.rejects(storage.delete('tiddlers/NoEtag.tid', v1), { name: 'ConflictError' });
		await storage.delete('tiddlers/NoEtag.tid', v2);
		assert.equal(world.files.has('notes/tiddlers/NoEtag.tid'), false);

		const davWorld = new World();
		davWorld.dirs.add('notes');
		const davStorage = serverOnly.make(davWorld, { tiddlers: true });
		webDav(davWorld);
		await davStorage.put('tiddlers/NewNote.tid', 'created via put');
		assert.equal(davWorld.content('notes/tiddlers/NewNote.tid'), 'created via put');
	});

	test('handles weak ETags (W/), servers that ignore If-Match (such as files/ in the loader), servers without ETag or Last-Modified, and HEAD failures on delete(path, null)', async () => {
		// 1. Server that sends weak ETags W/"..." on GET/HEAD/PUT/list, and requires strong If-Match.
		const weakWorld = new World();
		weakWorld.dirs.add('notes');
		weakWorld.served = 'notes';
		weakWorld.putServer = { etags: true, listing: true, tiddlers: true };
		weakWorld.answerWith = (method, path) => {
			const full = 'notes/' + path;
			const existing = weakWorld.files.get(full);
			if (path === 'tiddlers/' && method === 'GET') {
				return {
					status: 200,
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(existing ? [] : [...weakWorld.files.entries()]
						.filter(([k]) => k.startsWith('notes/tiddlers/'))
						.map(([k, f]) => ({ kind: 'file', name: k.slice('notes/tiddlers/'.length), size: f.content.length, lastModified: f.mtime, etag: 'W/' + weakWorld.etagOf(k) })))
				};
			}
			if (!path.startsWith('tiddlers/')) return null;
			const strong = existing ? weakWorld.etagOf(full) : null;
			if (method === 'HEAD' || method === 'GET') {
				if (!existing) return { status: 404, headers: {}, body: 'Not Found' };
				return {
					status: 200,
					headers: { 'content-type': 'text/plain', 'content-length': String(existing.content.length), 'last-modified': new Date(existing.mtime).toUTCString(), etag: 'W/' + strong },
					body: method === 'GET' ? existing.content : null
				};
			}
			if (method === 'PUT' || method === 'DELETE') {
				const sentMatch = weakWorld.fetches.at(-1).headers?.['if-match'];
				// Strong comparison in RFC 9110: a W/ tag in If-Match never matches!
				if (sentMatch && (sentMatch.startsWith('W/') || !existing || sentMatch !== strong)) {
					return { status: 412, headers: {}, body: 'Precondition Failed' };
				}
			}
			return null;
		};
		const weakStorage = serverOnly.make(weakWorld, { tiddlers: true });
		const w1 = await weakStorage.put('tiddlers/Weak.tid', 'v1', null);
		assert.equal(w1.etag?.startsWith('W/'), false);
		assert.equal((await weakStorage.entry('tiddlers/Weak.tid')).etag, w1.etag);
		assert.equal((await weakStorage.read('tiddlers/Weak.tid')).etag, w1.etag);
		assert.equal((await weakStorage.list('tiddlers'))[0].etag, w1.etag);
		const w2 = await weakStorage.put('tiddlers/Weak.tid', 'v2', { etag: 'W/' + w1.etag });
		assert.equal(weakWorld.content('notes/tiddlers/Weak.tid'), 'v2');
		await weakStorage.delete('tiddlers/Weak.tid', w2);
		assert.equal(weakWorld.files.has('notes/tiddlers/Weak.tid'), false);

		// 2. Server that serves ETags on HEAD/GET but ignores If-Match on PUT.
		const loaderWorld = new World();
		loaderWorld.dirs.add('notes');
		loaderWorld.answerWith = (method, path) => {
			if (method !== 'PUT' || path !== 'files/note.txt') return null;
			const existed = loaderWorld.files.has('notes/' + path);
			loaderWorld.dirs.add('notes/files');
			loaderWorld.writeFile('notes/' + path, 'unconditional');
			return { status: existed ? 204 : 201, headers: { etag: loaderWorld.etagOf('notes/' + path) } };
		};
		const loaderStorage = serverOnly.make(loaderWorld);
		const f1 = await loaderStorage.put('files/note.txt', 'v1', null);
		assert.ok(f1.etag);
		loaderWorld.writeFile('notes/files/note.txt', 'changed elsewhere');
		await assert.rejects(loaderStorage.put('files/note.txt', 'stale overwrite', f1), { name: 'ConflictError' });
		assert.equal(loaderWorld.fetches.at(-1).method, 'HEAD', 'verifyHeadEtag rejected before PUT');
		assert.equal(loaderWorld.content('notes/files/note.txt'), 'changed elsewhere');

		// 3. Server that sends neither ETag nor Last-Modified.
		const bareWorld = new World();
		bareWorld.dirs.add('notes');
		bareWorld.answerWith = (method, path) => {
			if (!path.startsWith('tiddlers/')) return null;
			const full = 'notes/' + path;
			const existing = bareWorld.files.get(full);
			if (method === 'HEAD' || method === 'GET') {
				if (!existing) return { status: 404, headers: {}, body: 'Not Found' };
				return { status: 200, headers: { 'content-length': String(existing.content.length) }, body: method === 'GET' ? existing.content : null };
			}
			return null;
		};
		const bareStorage = serverOnly.make(bareWorld, { etags: false, tiddlers: true });
		const b1 = await bareStorage.put('tiddlers/Bare.tid', 'v1', null);
		assert.equal(b1.lastModified, 0);
		const b2 = await bareStorage.put('tiddlers/Bare.tid', 'version 2', b1);
		assert.equal(bareWorld.content('notes/tiddlers/Bare.tid'), 'version 2');
		bareWorld.writeFile('notes/tiddlers/Bare.tid', 'much longer external text');
		await assert.rejects(bareStorage.put('tiddlers/Bare.tid', 'mine', b2), { name: 'ConflictError' });
		const bCurrent = await bareStorage.entry('tiddlers/Bare.tid');
		await bareStorage.delete('tiddlers/Bare.tid', bCurrent);
		assert.equal(bareWorld.files.has('notes/tiddlers/Bare.tid'), false);

		// 4. delete(path, null) when HEAD fails with 500 or 403 must NOT send a DELETE.
		const errWorld = new World();
		errWorld.dirs.add('notes');
		errWorld.writeFile('notes/tiddlers/Keep.tid', 'keep me');
		errWorld.answerWith = method => method === 'HEAD' ? { status: 500, headers: {}, body: 'Server error' } : null;
		const errStorage = serverOnly.make(errWorld, { tiddlers: true });
		await assert.rejects(errStorage.delete('tiddlers/Keep.tid', null), /500/);
		assert.deepEqual(errWorld.fetches.map(r => r.method), ['HEAD'], 'never sent DELETE');
		assert.equal(errWorld.content('notes/tiddlers/Keep.tid'), 'keep me');
	});
});

describe('version checks, hashes and removeFile retry on storage', () => {
	test('refuses empty or inapplicable expected versions, verifies sha256 against same-size same-time edits, and retries delete() after an aborted put()', async () => {
		const { sha256Hex } = await import('./harness.mjs');
		for (const impl of IMPLEMENTATIONS) {
			const world = new World();
			world.dirs.add('notes');
			const storage = impl.make(world, { etags: false, tiddlers: true });
			const v1 = await storage.put('tiddlers/SameSize.tid', 'abcd', null);

			await assert.rejects(storage.put('tiddlers/SameSize.tid', 'xxxx', {}), TypeError);
			await assert.rejects(storage.delete('tiddlers/SameSize.tid', {}), TypeError);

			// Same size (4 bytes) and forced identical mtime: size + time match, sha256 catches it!
			const mtime = world.files.get('notes/tiddlers/SameSize.tid').mtime;
			world.files.set('notes/tiddlers/SameSize.tid', { content: 'wxyz', mtime });
			const oldHash = (await sha256Hex('abcd')).slice(0, 32);
			const newHash = (await sha256Hex('wxyz')).slice(0, 32);
			await assert.rejects(
				storage.put('tiddlers/SameSize.tid', 'mine', { size: v1.size, lastModified: mtime, sha256: oldHash }),
				{ name: 'ConflictError' }
			);
			await assert.rejects(
				storage.delete('tiddlers/SameSize.tid', { size: v1.size, lastModified: mtime, sha256: oldHash }),
				{ name: 'ConflictError' }
			);
			assert.equal(world.content('notes/tiddlers/SameSize.tid'), 'wxyz');

			const updated = await storage.put('tiddlers/SameSize.tid', 'next!', { size: 4, lastModified: mtime, sha256: newHash });
			assert.equal(world.content('notes/tiddlers/SameSize.tid'), 'next!');
			await storage.delete('tiddlers/SameSize.tid', { size: updated.size, sha256: await sha256Hex('next!') });
			assert.equal(world.files.has('notes/tiddlers/SameSize.tid'), false);
		}

		// On handleStorage: { etag } alone (with no size, time or sha256) never matches a local file,
		// and delete() right after a failed put() retries NoModificationAllowedError via removeFile().
		const handleWorld = new World();
		handleWorld.dirs.add('notes');
		const handleStore = IMPLEMENTATIONS[0].make(handleWorld);
		await handleStore.put('tiddlers/Local.tid', 'v1', null);
		await assert.rejects(handleStore.put('tiddlers/Local.tid', 'v2', { etag: '"server-etag"' }), { name: 'ConflictError' });
		await assert.rejects(handleStore.delete('tiddlers/Local.tid', { etag: '"server-etag"' }), { name: 'ConflictError' });

		handleWorld.failNextClose = true;
		await assert.rejects(handleStore.put('tiddlers/Local.tid', 'aborted replace'));
		assert.equal(handleWorld.content('notes/tiddlers/Local.tid'), 'v1');
		await handleStore.delete('tiddlers/Local.tid');
		assert.equal(handleWorld.removalsRefused, 1, 'retried after Chrome held the aborted writable lock');
		assert.equal(handleWorld.files.has('notes/tiddlers/Local.tid'), false);
	});
});

describe('concurrent put() on the folder\'s handle', () => {
	test('serialises concurrent conditional puts to the same path across separate handleStorage() calls so the second sees the first\'s write and fails with ConflictError', async () => {
		const world = new World();
		world.dirs.add('notes');
		world.writeDelayMs = 15;
		const { window } = createBrowser({ world });
		const { handleStorage } = loadModule('storage.js', window);
		const storageA = handleStorage(new FakeDirectoryHandle(world, 'notes'));
		const storageB = handleStorage(new FakeDirectoryHandle(world, 'notes'));
		const v1 = await storageA.put('tiddlers/Race.tid', 'v1', null);
		const [a, b] = await Promise.allSettled([
			storageA.put('tiddlers/Race.tid', 'winner', v1),
			storageB.put('tiddlers/Race.tid', 'loser', v1)
		]);
		assert.equal(a.status, 'fulfilled');
		assert.equal(b.status, 'rejected');
		assert.equal(b.reason?.name, 'ConflictError');
		assert.equal(world.content('notes/tiddlers/Race.tid'), 'winner');

		// Case-only difference on a new file is also serialised against write().
		const [w, p] = await Promise.allSettled([
			storageA.write('tiddlers/NewCase.tid', 'first'),
			storageB.put('tiddlers/newcase.tid', 'second', null)
		]);
		assert.equal(w.status, 'fulfilled');
		assert.equal(p.status, 'rejected');
		assert.equal(p.reason?.name, 'ConflictError');
	});
});
