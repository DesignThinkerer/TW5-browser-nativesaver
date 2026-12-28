// The shared tiddler-files module (tiddler-files/format.ts): tiddler groups, .tid and .json
// serialisation, Node.js-compatible file names, and the <head> manifest, tested on both current
// TiddlyWiki and the oldest supported version, and against TiddlyWiki on Node.js reading and
// writing a wiki folder.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { moduleLoader, sha256Hex } from './harness.mjs';

const require = createRequire(import.meta.url);
const SAVER_MERGE = '$:/plugins/slaymaker1907/browser-nativesaver/merge.js';
const SAVER_SETTINGS = '$:/plugins/slaymaker1907/browser-nativesaver/settings-data';
const TIDDLERS_SETTINGS = '$:/plugins/theophile.dev/nativesaver-tiddlers/settings-data';

const CORES = [
	{ label: 'current TiddlyWiki', pkg: 'tiddlywiki' },
	{ label: 'tiddlywiki-oldest', pkg: 'tiddlywiki-oldest' }
];

async function bootWiki(pkg, folder) {
	const target = folder || mkdtempSync(join(tmpdir(), 'nativesaver-tiddlers-'));
	if (!folder) {
		writeFileSync(join(target, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: [] }));
	}
	const $tw = require(pkg).TiddlyWiki();
	$tw.boot.argv = [target];
	await new Promise(resolve => $tw.boot.boot(resolve));
	return { $tw, folder: target };
}

function loadFormat($tw) {
	const window = { $tw, crypto: webcrypto };
	const merge = moduleLoader(window)('merge.js');
	const format = moduleLoader(window, { [SAVER_MERGE]: merge })('tiddler-files/format.js');
	return { merge, format };
}

for (const core of CORES) describe('tiddler-files format module, on ' + core.label, () => {
	let $tw, baseFolder, merge, format;

	before(async () => {
		const booted = await bootWiki(core.pkg);
		$tw = booted.$tw;
		baseFolder = booted.folder;
		({ merge, format } = loadFormat($tw));
	});

	after(() => {
		if (baseFolder) {
			rmSync(baseFolder, { recursive: true, force: true });
		}
	});

	test('classifies ephemeral, code, draft-of-code, draft and content tiddlers consistently', () => {
		const group = (fields, lookup) => format.tiddlerGroup(fields, lookup);
		const groupTiddler = (fields, lookup) => format.tiddlerGroup(new $tw.Tiddler(fields), lookup);

		// Ephemeral: tab state, history, temp, status, boot files, JS libraries, pending imports, encryption flag.
		for (const fields of [
			{ title: '$:/StoryList', list: 'HelloThere' },
			{ title: '$:/HistoryList', text: '[]' },
			{ title: '$:/HistoryList-2', text: '[]' },
			{ title: '$:/state/sidebar', text: 'yes' },
			{ title: '$:/temp/search', text: 'query' },
			{ title: '$:/status/UserName', text: 'Alice' },
			{ title: '$:/Import', text: 'pending' },
			{ title: '$:/isEncrypted', text: 'no' },
			{ title: '$:/boot/boot.js', text: '' },
			{ title: '$:/library/sjcl.js', type: 'application/javascript', library: 'yes', text: '' },
			{ title: 'MyCustomImport', status: 'pending', 'plugin-type': 'import', text: '{}' }
		]) {
			assert.equal(group(fields), 'ephemeral', fields.title + ' (plain)');
			assert.equal(groupTiddler(fields), 'ephemeral', fields.title + ' (Tiddler)');
		}

		// Code: stays in the snapshot only.
		for (const fields of [
			{ title: '$:/core', 'plugin-type': 'plugin', text: '{}' },
			{ title: '$:/core/ui/ViewTemplate', text: 'shadow override' },
			{ title: '$:/plugins/me/example', 'plugin-type': 'plugin', text: '{}' },
			{ title: '$:/themes/tiddlywiki/snowwhite', 'plugin-type': 'theme', text: '{}' },
			{ title: '$:/my/macro.js', type: 'application/javascript', 'module-type': 'macro', text: '' },
			{ title: '$:/config/Plugins/Disabled/$:/plugins/me/example', text: 'yes' },
			{ title: 'HeadMarkup', tags: '$:/tags/RawMarkup [[another tag]]', text: '<meta name="x">' },
			{ title: 'TopHeadMarkup', tags: '$:/tags/RawMarkupWikified/TopHead', text: '<meta name="y">' },
			{ title: 'CoreRawMarkup', tags: '$:/core/wiki/rawmarkup', text: '<script></script>' },
			{ title: 'BootAction', tags: '$:/tags/StartupAction/Browser', text: '<$action-setfield/>' },
			{ title: '$:/config/SyncFilter', text: '[is[tiddler]]' },
			{ title: '$:/config/SyncPollingInterval', text: '60000' },
			{ title: '$:/config/SyncThrottleInterval', text: '1000' },
			{ title: '$:/config/SyncDisableLazyLoading', text: 'no' },
			{ title: SAVER_SETTINGS, 'save-style': 'single-file-folder' },
			{ title: '$:/config/nativesaver-files/enabled', text: 'yes' },
			{ title: '$:/config/nativesaver-files/folder', text: 'files' },
			{ title: '$:/config/fileUploader', text: 'nativesaver' },
			{ title: '$:/config/fileUploadFilter', text: '[!is[system]]' },
			{ title: '$:/config/fileUploads/uploadsEnabled', text: 'no' },
			{ title: TIDDLERS_SETTINGS, text: '' },
			{ title: '$:/config/nativesaver-tiddlers/enabled', text: 'yes' }
		]) {
			assert.equal(group(fields), 'code', fields.title + ' (plain)');
			assert.equal(groupTiddler(fields), 'code', fields.title + ' (Tiddler)');
		}

		// Drafts of code get no file ("draft-of-code"), so 5.2.2 never runs a draft module and
		// neither version injects a RawMarkup draft from drafts/.
		const existingCode = new Map([
			['$:/my/startup.js', new $tw.Tiddler({ title: '$:/my/startup.js', type: 'application/javascript', 'module-type': 'startup', text: '' })]
		]);
		const lookup = title => existingCode.get(title);
		for (const fields of [
			{ title: "Draft of '$:/my/macro.js'", 'draft.of': '$:/my/macro.js', 'draft.title': '$:/my/macro.js', type: 'application/javascript', 'module-type': 'macro', text: '' },
			{ title: "Draft of 'HeadMarkup'", 'draft.of': 'HeadMarkup', 'draft.title': 'HeadMarkup', tags: '$:/tags/RawMarkup', text: '<script>bad()</script>' },
			{ title: "Draft of '$:/config/SyncFilter'", 'draft.of': '$:/config/SyncFilter', 'draft.title': '$:/config/SyncFilter', text: '[all[]]' },
			{ title: "Draft of 'Note'", 'draft.of': 'Note', 'draft.title': SAVER_SETTINGS, text: '' },
			// Even if module-type was removed in the draft, its draft.of target in the wiki is code.
			{ title: "Draft of '$:/my/startup.js'", 'draft.of': '$:/my/startup.js', 'draft.title': '$:/my/startup.js', text: 'edited' }
		]) {
			assert.equal(group(fields, lookup), 'draft-of-code', fields.title);
			assert.equal(groupTiddler(fields, lookup), 'draft-of-code', fields.title + ' (Tiddler)');
		}

		// Ordinary drafts go to drafts/, even when draft.of is empty.
		for (const fields of [
			{ title: "Draft of 'HelloThere'", 'draft.of': 'HelloThere', 'draft.title': 'HelloThere', text: 'wip' },
			{ title: "Draft of 'New Tiddler'", 'draft.of': '', 'draft.title': 'New Tiddler', text: 'wip' },
			{ title: "Draft of '$:/SiteTitle'", 'draft.of': '$:/SiteTitle', 'draft.title': '$:/SiteTitle', text: 'My Wiki' }
		]) {
			assert.equal(group(fields, lookup), 'draft', fields.title);
			assert.equal(groupTiddler(fields, lookup), 'draft', fields.title + ' (Tiddler)');
		}

		// Content: user notes, site title/subtitle/palette/theme/default tiddlers, other story lists,
		// completed import records, and a note merely named "Draft of '...'" without draft.of.
		for (const fields of [
			{ title: 'HelloThere', text: 'Welcome' },
			{ title: '$:/SiteTitle', text: 'Notes' },
			{ title: '$:/SiteSubtitle', text: 'Personal' },
			{ title: '$:/DefaultTiddlers', text: '[[HelloThere]]' },
			{ title: '$:/palette', text: '$:/palettes/Vanilla' },
			{ title: '$:/theme', text: '$:/themes/tiddlywiki/heavier' },
			{ title: '$:/language', text: '$:/languages/en-GB' },
			{ title: '$:/StoryList/2', list: 'Other' },
			{ title: 'CompletedImport', status: 'complete', text: 'The following tiddlers were imported:' },
			{ title: "Draft of 'Chapter 1'", text: 'not actually a draft' }
		]) {
			assert.equal(group(fields, lookup), 'content', fields.title);
			assert.equal(groupTiddler(fields, lookup), 'content', fields.title + ' (Tiddler)');
		}

		// Reading uses the same group check: tiddlers/ accepts only content, drafts/ only non-code drafts.
		assert.equal(format.canReadFromFolder({ title: 'HelloThere', text: 'ok' }, 'tiddlers', lookup), true);
		assert.equal(format.canReadFromFolder({ title: '$:/my/mod.js', 'module-type': 'startup', type: 'application/javascript', text: '' }, 'tiddlers', lookup), false);
		assert.equal(format.canReadFromFolder({ title: 'Head', tags: '$:/tags/RawMarkup', text: '' }, 'tiddlers', lookup), false);
		assert.equal(format.canReadFromFolder({ title: '$:/status/UserName', text: 'me' }, 'tiddlers', lookup), false);
		assert.equal(format.canReadFromFolder({ title: "Draft of 'HelloThere'", 'draft.of': 'HelloThere', text: '' }, 'tiddlers', lookup), false);
		assert.equal(format.canReadFromFolder({ title: "Draft of 'HelloThere'", 'draft.of': 'HelloThere', text: '' }, 'drafts', lookup), true);
		assert.equal(format.canReadFromFolder({ title: "Draft of 'Head'", 'draft.of': 'Head', tags: '$:/tags/RawMarkup', text: '' }, 'drafts', lookup), false);
		assert.equal(format.canReadFromFolder({ title: 'HelloThere', text: 'not a draft' }, 'drafts', lookup), false);
	});

	test('tells the draft of a module packed in a plugin, and parses no plugin again for the draft of a new system tiddler', () => {
		// The plugin gives the tiddlers it packs no title, and TiddlyWiki has not unpacked it.
		const PACKED = '$:/plugins/me/packed';
		const draftOf = target => new $tw.Tiddler({ title: `Draft of '${target}'`, 'draft.of': target, 'draft.title': target, text: 'wip' });
		$tw.wiki.addTiddler({
			title: PACKED, type: 'application/json', 'plugin-type': 'plugin',
			text: JSON.stringify({ tiddlers: {
				[PACKED + '/startup.js']: { type: 'application/javascript', 'module-type': 'startup', text: '' },
				[PACKED + '/note']: { text: 'x'.repeat(10000) }
			} })
		});
		const parse = JSON.parse;
		let parsed = 0;
		try {
			assert.equal(format.tiddlerGroup(draftOf(PACKED + '/startup.js')), 'draft-of-code');
			assert.equal(format.tiddlerGroup(draftOf(PACKED + '/note')), 'draft');
			// A group is asked for at each key typed in a draft, several times.
			JSON.parse = (text, ...rest) => {
				parsed += text.length > 5000 ? 1 : 0;
				return parse(text, ...rest);
			};
			for (let i = 0; i < 5; i++) {
				assert.equal(format.tiddlerGroup(draftOf('$:/my/new')), 'draft');
			}
			assert.equal(parsed, 0, 'the plugins are not parsed again');
		} finally {
			JSON.parse = parse;
			$tw.wiki.deleteTiddler(PACKED);
		}
	});

	test('chooses .tid or .json without data loss and round-trips every tiddler identically', async () => {
		const tidCases = [
			{ title: 'Plain note', text: 'Line 1\n\nLine 2', tags: '[[tag one]] two', custom: 'value' },
			{ title: 'Explicit wikitext', type: 'text/vnd.tiddlywiki', text: '!! Heading' },
			{ title: 'Multiple wikitext', type: 'text/vnd.tiddlywiki-multiple', text: 'title: inner\n\nbody' },
			{ title: 'External image', type: 'image/png', _canonical_uri: 'files/photo.png', text: '' },
			{ title: 'Empty text field', text: '' },
			{ title: 'No text field at all', caption: 'tag-only' },
			{ title: 'Starts with LF', text: '\nfirst line' },
			{ title: 'Starts with single CRLF', text: '\r\nfirst line\r\nsecond line' },
			// Text of any other type, by TiddlyWiki's own table of types.
			{ title: 'Plain text type', type: 'text/plain', text: 'raw text' },
			{ title: 'JSON data tiddler', type: 'application/json', text: '{"a":1}' },
			{ title: 'Inline SVG', type: 'image/svg+xml', text: '<svg/>' },
			{ title: 'Markdown note', type: 'text/x-markdown', tags: 'journal', text: '# Monday\n\n- one\n- two\n' },
			{ title: 'Stylesheet', type: 'text/css', tags: '$:/tags/Stylesheet', text: 'body {\n  color: red;\n}\n' },
			{ title: 'Dictionary', type: 'application/x-tiddler-dictionary', text: 'a: 1\nb: 2' },
			{ title: 'A type TiddlyWiki does not know', type: 'text/x-unknown', text: 'a\n\nb' }
		];
		for (const fields of tidCases) {
			const original = new $tw.Tiddler(fields);
			const out = format.serializeTiddler(original);
			assert.equal(out.extension, '.tid', fields.title + ' should be .tid');
			const readBack = format.deserializeTiddlerFile('test.tid', out.text);
			assert.ok(readBack, fields.title + ' deserialized');
			assert.equal(merge.same(original, readBack), true, fields.title + ' round-trips identically');
		}

		const jsonCases = [
			{ title: 'Image in the wiki', type: 'image/png', text: 'iVBORw0KGgo=' },
			{ title: 'PDF in the wiki', type: 'application/pdf', text: 'JVBERi0=' },
			{ title: 'Markdown with a padded field', type: 'text/x-markdown', note: ' padded', text: '# x' },
			{ title: 'Field with newline', note: 'line1\nline2', text: 'body' },
			{ title: 'Field with NUL', note: 'a\x00b', text: 'body' },
			{ title: 'Field with leading space', note: ' padded', text: 'body' },
			{ title: 'Field with trailing space', note: 'padded ', text: 'body' },
			{ title: 'Field name with colon', 'ns:key': 'val', text: 'body' },
			{ title: 'Field name with hash', '#commented': 'val', text: 'body' },
			{ title: 'Field name with hash inside', 'a#b': 'val', text: 'body' },
			{ title: 'Field name with leading space', ' key': 'val', text: 'body' },
			{ title: 'Field name with trailing NBSP', 'key\u00a0': 'val', text: 'body' },
			{ title: 'Field name with control char', 'bad\x01name': 'val', text: 'body' },
			{ title: 'Title with trailing space', text: 'body' },
			{ title: 'CRLF blank line in text', text: 'para 1\r\n\r\npara 2' },
			{ title: 'CRLF then LF in text', text: 'para 1\r\n\npara 2' },
			{ title: 'LF then CRLF in text', text: 'para 1\n\r\npara 2' },
			{ title: 'Starts with LF then CRLF', text: '\n\r\npara 2' },
			{ title: 'Stylesheet with a CRLF blank line', type: 'text/css', text: 'a {}\r\n\r\nb {}' }
		];
		jsonCases[13] = { title: 'Trailing space title ', text: 'body' };

		for (const fields of jsonCases) {
			const original = new $tw.Tiddler(fields);
			const out = format.serializeTiddler(original);
			assert.equal(out.extension, '.json', fields.title + ' should be .json');
			const readBack = format.deserializeTiddlerFile('test.json', out.text);
			assert.ok(readBack, fields.title + ' deserialized');
			assert.equal(merge.same(original, readBack), true, fields.title + ' round-trips identically');
		}

		// Also verify reading .json with control-char field names inside th-boot-tiddlers-loaded,
		// before core/modules/deserializers.js runs.
		const ctrlTiddler = new $tw.Tiddler({ title: 'BootCtrl', 'field\x01': 'kept', text: 'ok' });
		const ctrlOut = format.serializeTiddler(ctrlTiddler);
		let atHook = null;
		const fresh = require(core.pkg).TiddlyWiki();
		fresh.boot.argv = [baseFolder];
		fresh.hooks.addHook('th-boot-tiddlers-loaded', () => {
			const bootLoaded = loadFormat(fresh);
			atHook = bootLoaded.format.deserializeTiddlerFile('BootCtrl.json', ctrlOut.text);
		});
		await new Promise(resolve => fresh.boot.boot(resolve));
		assert.ok(atHook);
		assert.equal(merge.same(ctrlTiddler, atHook), true, 'control-char field name round-trips at th-boot-tiddlers-loaded');

		// Corrupt or unrelated files return null rather than a "JSON error: ..." tiddler.
		assert.equal(format.deserializeTiddlerFile('broken.json', '{not valid json'), null);
		assert.equal(format.deserializeTiddlerFile('not-tiddler.json', '{"hello":"world"}'), null);
		assert.equal(format.deserializeTiddlerFile('bad-field-type.json', '[{"title":"X","count":42}]'), null);
		assert.equal(format.deserializeTiddlerFile('empty.tid', 'no-title-here: yes\n\nbody'), null);
		assert.equal(format.deserializeTiddlerFile('.DS_Store', 'anything'), null);
		assert.equal(format.deserializeTiddlerFile('notes.txt', 'title: Ignored\n\nbody'), null);
	});

	test('writes a stylesheet as a .tid file, and still as the .json file that 0.50 wrote where it is compared with that file', () => {
		const style = new $tw.Tiddler({ title: 'Style', type: 'text/css', tags: '$:/tags/Stylesheet', text: 'body {\n  color: red;\n}\n' });
		const now = format.serializeTiddler(style);
		assert.equal(now.extension, '.tid');
		assert.equal(now.text, 'tags: $:/tags/Stylesheet\ntitle: Style\ntype: text/css\n\nbody {\n  color: red;\n}\n');
		assert.equal(format.serializeTiddler(style, null).extension, '.tid');
		// Byte for byte as 0.50 wrote it: the manifest of such a wiki has the hash of this text.
		const before = format.serializeTiddler(style, 'Style.json');
		assert.equal(before.extension, '.json');
		assert.equal(before.text, '[\n    {\n        "title": "Style",\n        "type": "text/css",\n        "tags": "$:/tags/Stylesheet",\n        "text": "body {\\n  color: red;\\n}\\n"\n    }\n]');
		// A .tid file keeps its format too, where the tiddler fits in one.
		const image = new $tw.Tiddler({ title: 'photo.png', type: 'image/png', text: 'iVBORw0KGgo=' });
		assert.equal(format.serializeTiddler(image).extension, '.json');
		assert.equal(format.serializeTiddler(image, 'photo.png.tid').extension, '.tid');
		assert.equal(format.serializeTiddler(new $tw.Tiddler({ title: 'Padded', note: ' padded', text: 'x' }), 'Padded.tid').extension, '.json', 'a .tid cannot hold it');
	});

	test('matches Node.js generateTiddlerFilepath rules, keeps existing names, cuts to <= 255 UTF-8 bytes without splitting code points, and matches by NFC + lower case', () => {
		const emptyDir = mkdtempSync(join(tmpdir(), 'nativesaver-names-'));
		try {
			const titles = [
				'HelloThere',
				'$:/SiteTitle',
				'$:/config/NewTiddler/Tags',
				'a/b\\c',
				'CON',
				'aux',
				'com1',
				'LPT9',
				'  leading spaces',
				'.dotfile',
				'...three',
				'ctrl\x00\x1f\x80\x9fend',
				'unsafe<>~:"|?*^chars',
				'Café résumé',
				'already.tid',
				'already.json',
				'???',
				'___',
				'a'.repeat(240)
			];
			for (const title of titles) {
				for (const ext of ['.tid', '.json']) {
					const nodeName = basename($tw.utils.generateTiddlerFilepath(title, { extension: ext, directory: emptyDir }));
					const ours = format.tiddlerFileName(title, ext);
					assert.equal(ours, nodeName, `${title} (${ext})`);
				}
			}
		} finally {
			rmSync(emptyDir, { recursive: true, force: true });
		}

		// Keeps the file a tiddler already has (covering _1, Node names, and 5.2.2 vs 5.4.1 ellipsis transliteration),
		// unless its extension changed or another tiddler already took that file.
		assert.equal(
			format.tiddlerFileName('Wait…', '.tid', { currentFile: 'Wait….tid' }),
			'Wait….tid',
			'keeps 5.2.2 name on 5.4.1'
		);
		assert.equal(
			format.tiddlerFileName('Wait…', '.tid', { currentFile: 'Wait....tid' }),
			'Wait....tid',
			'keeps 5.4.1 name on 5.2.2'
		);
		assert.equal(
			format.tiddlerFileName('HelloThere', '.tid', { currentFile: 'HelloThere_1.tid' }),
			'HelloThere_1.tid',
			'keeps existing _1 file'
		);
		assert.equal(
			format.tiddlerFileName('HelloThere', '.json', { currentFile: 'HelloThere.tid' }),
			'HelloThere.json',
			'moves when switching .tid -> .json'
		);
		assert.equal(
			format.tiddlerFileName('HelloThere', '.tid', { currentFile: 'HelloThere.tid', taken: ['hellothere.tid'] }),
			'HelloThere_1.tid',
			'picks _1 when currentFile is already taken by another tiddler'
		);
		assert.equal(format.tiddlerFileName('CON.tid', '.tid'), '_CON_.tid', 'escapes Windows device name even when title included extension');
		assert.equal(format.tiddlerFileName('HelloThere', '.tid', { currentFile: '.tid' }), 'HelloThere.tid');
		assert.equal(format.tiddlerFileName('HelloThere', '.tid', { currentFile: 'sub/HelloThere.tid' }), 'HelloThere.tid');

		// Code-point-safe cut: an emoji (2 UTF-16 code units, 4 UTF-8 bytes) at index 199..200 is not split.
		const emojiAtBoundary = 'a'.repeat(199) + '😀b';
		const emojiName = format.tiddlerFileName(emojiAtBoundary, '.tid');
		assert.equal(emojiName, 'a'.repeat(199) + '.tid');
		assert.equal(emojiName.isWellFormed(), true);

		// UTF-8 255-byte limit: 200 CJK characters (600 UTF-8 bytes) and 100 colons stay <= 255 UTF-8 bytes,
		// including _1 / _12 collision suffixes and the extension.
		const cjkTitle = '漢'.repeat(200);
		const cjkFirst = format.tiddlerFileName(cjkTitle, '.json');
		assert.ok(Buffer.byteLength(cjkFirst, 'utf8') <= 255, 'CJK .json <= 255 bytes: ' + Buffer.byteLength(cjkFirst, 'utf8'));
		assert.equal(cjkFirst.isWellFormed(), true);
		const cjkSecond = format.tiddlerFileName(cjkTitle, '.json', { taken: [cjkFirst] });
		assert.notEqual(format.fileNameKey(cjkSecond), format.fileNameKey(cjkFirst));
		assert.ok(cjkSecond.endsWith('_1.json'), cjkSecond);
		assert.ok(Buffer.byteLength(cjkSecond, 'utf8') <= 255, 'CJK _1.json <= 255 bytes: ' + Buffer.byteLength(cjkSecond, 'utf8'));

		const manyColons = ':'.repeat(100);
		const colonsName = format.tiddlerFileName(manyColons, '.tid');
		assert.ok(Buffer.byteLength(colonsName, 'utf8') <= 255, 'punctuation charCode fallback <= 255 bytes');

		// NFC + lowercase collision detection (macOS HFS+ NFD & Windows/macOS case-insensitivity).
		assert.equal(format.fileNameKey('Café.tid'), format.fileNameKey('cafe\u0301.TID'));
		const nfcTaken = ['Café.tid'];
		// Note: transliterate turns "é" into "e", so test a pre-existing NFD/NFC non-ASCII filename in `taken`
		// such as a Hangul syllable (which transliterate leaves non-ASCII and NFD decomposes into Jamo).
		const hangulNFC = '\uAC00'; // 가 (NFC)
		const hangulNFD = '\u1100\u1161'; // 가 (NFD)
		const firstHangul = format.tiddlerFileName(hangulNFC, '.tid');
		assert.equal(firstHangul, hangulNFC + '.tid');
		const secondHangul = format.tiddlerFileName(hangulNFD, '.tid', { taken: [firstHangul] });
		assert.equal(secondHangul, hangulNFD + '_1.tid', 'NFD collides with NFC');
		assert.equal(
			format.tiddlerFileName('README', '.tid', { taken: ['readme.tid'] }),
			'README_1.tid',
			'case-insensitive collision'
		);
		void nfcTaken;
	});

	test('hashes to 128 bits, renders and parses the <head> manifest safely, omits it when encrypted, and indexes entries by NFC + lower case', async () => {
		const fullSha = await sha256Hex('title: Hello\n\nWorld');
		const h = await format.hash128('title: Hello\n\nWorld');
		assert.equal(h.length, 32);
		assert.equal(h, fullSha.slice(0, 32));

		const manifest = {
			version: 1,
			tiddlers: {
				'Hello.tid': ['Hello', 19, 1700000000000, h],
				'ScriptBreak.tid': ['</script><script>evil()</script>', 42, 1700000001000, null],
				'\uAC00.tid': ['\uAC00', 15, 1700000002000, h]
			},
			drafts: {
				"Draft of 'Hello'.tid": ["Draft of 'Hello'", 30, 1700000003000, null]
			}
		};

		const script = format.renderManifestScript(manifest);
		assert.match(script, /^<script id="nativesaver-tiddlers-manifest" type="application\/json">[\s\S]*<\/script>$/);
		// No literal "</script>" inside the JSON payload.
		assert.equal(script.match(/<\/script>/gi).length, 1);

		const page = `<!doctype html><html><head>${script}</head><body></body></html>`;
		const parsed = format.extractManifest(page);
		assert.deepEqual(parsed, manifest);

		// Match an NFD / uppercase folder listing entry against the manifest.
		const index = format.manifestIndex(parsed.tiddlers);
		const matched = index.get(format.fileNameKey('\u1100\u1161.TID'));
		assert.deepEqual(matched, {
			file: '\uAC00.tid',
			title: '\uAC00',
			size: 15,
			mtime: 1700000002000,
			hash: h
		});

		// Encrypted wiki: no manifest is rendered, so titles never leak into unencrypted <head>.
		try {
			$tw.crypto.setPassword('top-secret');
			assert.equal(format.renderManifestScript(manifest), '');
		} finally {
			$tw.crypto.setPassword(null);
		}
		assert.notEqual(format.renderManifestScript(manifest), '');

		const encryptedWiki = new $tw.Wiki();
		encryptedWiki.addTiddler(new $tw.Tiddler({ title: '$:/isEncrypted', text: 'yes' }));
		assert.equal(format.renderManifestScript(manifest, encryptedWiki), '');

		// Malformed or unsafe manifests return null.
		assert.equal(format.extractManifest('<html><head></head></html>'), null);
		assert.equal(format.parseManifest('not json'), null);
		assert.equal(format.parseManifest(JSON.stringify({ version: 2, tiddlers: {}, drafts: {} })), null);
		assert.equal(format.parseManifest(JSON.stringify({ version: 1, tiddlers: { '../escape.tid': ['X', 1, 1, null] }, drafts: {} })), null);
		assert.equal(format.parseManifest(JSON.stringify({ version: 1, tiddlers: { 'a.tid': ['X', 1, 1, 'not-32-hex'] }, drafts: {} })), null);
	});

	test('TiddlyWiki on Node.js reads a wiki folder written by the module, and the module reads one written by Node.js', async () => {
		const wikiDir = mkdtempSync(join(tmpdir(), 'nativesaver-node-read-'));
		const nodeDir = mkdtempSync(join(tmpdir(), 'nativesaver-node-write-'));
		try {
			mkdirSync(join(wikiDir, 'tiddlers'));
			writeFileSync(join(wikiDir, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: [] }));

			const corpus = [
				{ title: 'HelloThere', text: 'Welcome to ~TiddlyWiki!\n\nSecond paragraph.', tags: '[[Getting Started]] intro' },
				{ title: '$:/SiteTitle', text: 'Shared Folder Wiki' },
				{ title: 'readme', text: 'lower case' },
				{ title: 'README', text: 'upper case collision' },
				{ title: 'CON', text: 'Windows device name' },
				{ title: '???', text: 'punctuation title' },
				{ title: 'EmptyText', text: '' },
				{ title: 'NoTextField', caption: 'metadata only' },
				{ title: 'Photo.png', type: 'image/png', _canonical_uri: 'files/Photo.png', text: '' },
				{ title: 'Data.json', type: 'application/json', text: '{"items":[1,2,3]}' },
				{ title: 'Notes.txt', type: 'text/plain', text: 'plain lines\nwith breaks' },
				{ title: 'UnsafeFields', 'a:b': 'colon', '#hash': 'hash', padded: ' space ', multiline: 'a\nb', text: 'crlf\r\n\r\nblank' },
				{ title: '漢字と絵文字😀/' + 'x'.repeat(210), text: 'long Unicode title' }
			].map(fields => new $tw.Tiddler(fields));

			const taken = new Set();
			for (const tiddler of corpus) {
				assert.equal(format.tiddlerGroup(tiddler), 'content');
				const { extension, text } = format.serializeTiddler(tiddler);
				const name = format.tiddlerFileName(tiddler.fields.title, extension, { taken });
				taken.add(name);
				writeFileSync(join(wikiDir, 'tiddlers', name), text, 'utf8');
			}

			// Boot a fresh TiddlyWiki on Node.js on that folder and verify every tiddler matches.
			const { $tw: nodeTw } = await bootWiki(core.pkg, wikiDir);
			for (const original of corpus) {
				const loaded = nodeTw.wiki.getTiddler(original.fields.title);
				assert.ok(loaded, 'Node.js loaded ' + original.fields.title);
				assert.equal(merge.same(original, loaded), true, 'Node.js read identical fields for ' + original.fields.title);
			}

			// Now have TiddlyWiki on Node.js write tiddlers with its own generateTiddlerFileInfo + saveTiddlerToFileSync,
			// and verify our module deserialises them and preserves Node's filenames.
			const tiddlersDir = join(nodeDir, 'tiddlers');
			mkdirSync(tiddlersDir, { recursive: true });
			const nodeSamples = [
				new $tw.Tiddler({ title: 'From Node', text: 'Hello from Node.js', tags: 'node test' }),
				new $tw.Tiddler({ title: 'Wait…', text: 'ellipsis title' }),
				new $tw.Tiddler({ title: 'UnsafeFromNode', 'col:on': 'v', text: 'saved as json by Node' })
			];
			for (const sample of nodeSamples) {
				const info = $tw.utils.generateTiddlerFileInfo(sample, { directory: tiddlersDir, wiki: $tw.wiki });
				assert.equal(info.hasMetaFile, false);
				$tw.utils.saveTiddlerToFileSync(sample, info);
			}
			for (const file of readdirSync(tiddlersDir)) {
				const content = readFileSync(join(tiddlersDir, file), 'utf8');
				const parsed = format.deserializeTiddlerFile(file, content);
				assert.ok(parsed, 'parsed Node file ' + file);
				const expected = nodeSamples.find(t => t.fields.title === parsed.fields.title);
				assert.ok(expected);
				assert.equal(merge.same(expected, parsed), true, 'matches Node-written ' + file);
				const { extension } = format.serializeTiddler(parsed);
				assert.equal(format.tiddlerFileName(parsed.fields.title, extension, { currentFile: file }), file, 'keeps Node filename ' + file);
			}
		} finally {
			rmSync(wikiDir, { recursive: true, force: true });
			rmSync(nodeDir, { recursive: true, force: true });
		}
	});
});

describe('tiddler-files module source conventions', () => {
	test('every module has a TiddlyWiki header, LF endings, <= 600 lines, no comments in compiled JS, and loads alongside Native Saver', async () => {
		const { SAVER, pluginFileText } = await import('../scripts/plugin-files.mjs');
		const folderUrl = new URL('../tiddler-files/', import.meta.url);
		const entries = readdirSync(folderUrl).sort();
		const tsModules = entries.filter(name => name.endsWith('.ts') && name !== 'globals.d.ts');
		const tidFiles = entries.filter(name => name.endsWith('.tid'));

		for (const file of tidFiles) {
			const content = readFileSync(new URL(file, folderUrl), 'utf8');
			assert.doesNotMatch(content, /\r\n/, file + ' uses LF endings like companion/');
		}

		const loadedSources = [];
		for (const file of tsModules) {
			const modName = file.replace(/\.ts$/, '.js');
			const source = readFileSync(new URL(file, folderUrl), 'utf8');
			assert.ok(source.split('\n').length <= 600, file + ' stays <= 600 lines');
			assert.doesNotMatch(source, /\r\n/, file + ' uses LF line endings like companion/');
			const header = /^\/\*\\\n([\s\S]*?)\n\n[\s\S]*?\n\\\*\/\n/.exec(source);
			assert.ok(header, file + ' has /*\\ ... \\*/ header');
			assert.match(header[1], new RegExp('^title: \\$:\\/plugins\\/theophile\\.dev\\/nativesaver-tiddlers\\/' + modName.replace('.', '\\.') + '$', 'm'));
			assert.match(header[1], /^module-type: (library|syncadaptor|macro|startup)$/m);

			const compiled = readFileSync(new URL('../build/tiddler-files/' + modName, import.meta.url), 'utf8');
			const comments = compiled.split('\n').filter(line => /^\s*(\/\/|\/\*|\*\s)/.test(line));
			assert.deepEqual(comments, [], modName + ' has no comments in compiled JS');
			const requires = [...compiled.matchAll(/\brequire\("([^"]*)"\)/g)].map(([, id]) => id);
			for (const id of requires) {
				assert.ok(
					/^\.\/[\w-]+$/.test(id) || id.startsWith('$:/plugins/slaymaker1907/browser-nativesaver/'),
					modName + ' unexpected require: ' + id
				);
			}
			loadedSources.push({ modName, text: header[0] + compiled });
		}

		for (const core of CORES) {
			const dir = mkdtempSync(join(tmpdir(), 'nativesaver-sandbox-'));
			try {
				mkdirSync(join(dir, 'tiddlers'));
				writeFileSync(join(dir, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: [] }));
				writeFileSync(join(dir, 'tiddlers', 'saver.json'), pluginFileText(SAVER));
				for (const mod of loadedSources) {
					writeFileSync(join(dir, 'tiddlers', mod.modName), mod.text);
				}
				const { $tw } = await bootWiki(core.pkg, dir);
				const format = $tw.modules.execute('$:/plugins/theophile.dev/nativesaver-tiddlers/format.js');
				assert.equal(format.tiddlerGroup({ title: 'HelloThere', text: 'hi' }), 'content', core.label);
				assert.equal(format.tiddlerFileName('$:/SiteTitle', '.tid'), '$__SiteTitle.tid', core.label);
				const adaptorMod = $tw.modules.execute('$:/plugins/theophile.dev/nativesaver-tiddlers/adaptor.js');
				assert.equal(adaptorMod.adaptorClass, undefined, 'adaptorClass is omitted under Node.js: ' + core.label);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		}
	});
});
