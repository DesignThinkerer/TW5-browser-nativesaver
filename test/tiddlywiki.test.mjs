// Loads the built plugin file into a real TiddlyWiki (the tiddlywiki npm package).
import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pluginFileText } from '../scripts/plugin-files.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const info = JSON.parse(readFileSync(join(root, 'src', 'plugin.info'), 'utf8'));

// Statuses the saver writes, to render the settings page and the dialog with.
const base = { file: 'wiki.html', remembered: 'yes', permission: 'granted', 'last-saved': '20261129101500000', error: '', 'opened-from': 'web', 'suggested-name': 'wiki.html' };
const onServer = { ...base, file: 'notes.html', remembered: 'no', 'page-file': 'notes.html', server: 'checks' };
const LISTED = '$:/temp/plugins/slaymaker1907/browser-nativesaver/backups/';
const listedBackup = (time, saved, size, number) => {
	const name = 'wiki.' + time + '.html';
	return { title: LISTED + 'folder/backups/wiki/' + name, name, saved, size, url: 'blob:https://example.com/' + number };
};
const listedBackups = [
	listedBackup('2026-11-28T09-00-00-000Z', '20261128090000000', '2.3 MB', 2),
	listedBackup('2026-11-29T10-15-00-000Z', '20261129101500000', '2.4 MB', 1)
];
// TiddlyWiki's tree keeps a folder open while its state tiddler says "show".
const folderState = (path, text) => ({ title: '$:/state/tree/' + LISTED + path, text });
const VARIANTS = [
	{ name: 'ready', status: { ...base, state: 'ready' } },
	{ name: 'ready-disk', status: { ...base, state: 'ready', remembered: 'no', 'opened-from': 'disk' } },
	{ name: 'choose', status: { ...base, state: 'choose', file: '', remembered: 'no', permission: '', 'last-saved': '' } },
	{ name: 'choose-cancelled', status: { ...base, state: 'choose', file: '', 'last-saved': '', error: 'Not saved: no file was chosen.' } },
	{ name: 'allow', status: { ...base, state: 'allow', permission: 'prompt' } },
	{ name: 'allow-disk', status: { ...base, state: 'allow', permission: 'prompt', 'opened-from': 'disk', 'page-file': 'wiki.html', 'page-folder': '/home/me' } },
	{ name: 'allow-refused', status: { ...base, state: 'allow', permission: 'denied', error: 'Your browser did not allow saving to "wiki.html".' } },
	{ name: 'conflict-wikitext-name', status: { ...base, state: 'conflict', file: '__My__ WikiNotes.html', error: '"__My__ WikiNotes.html" was changed elsewhere since this tab last saved it.', 'can-reload': 'no' } },
	{ name: 'choose-gone', status: { ...base, state: 'choose', file: '', remembered: 'no', error: '"demo.html" was moved or deleted.' } },
	{ name: 'conflict', status: { ...base, state: 'conflict', error: '"wiki.html" was changed after this page was opened, for example in another tab.', 'can-reload': 'no' } },
	{ name: 'conflict-folder', status: { ...base, state: 'conflict', file: 'notes/wiki.html', error: '"wiki.html" was changed after this page was opened, for example in another tab.', 'can-reload': 'no' }, settings: { 'save-style': 'single-file-version-backup' } },
	{ name: 'conflict-reload', status: { ...base, state: 'conflict', 'opened-from': 'disk', error: '"wiki.html" was changed after this page was opened, for example in another tab.', 'can-reload': 'yes' } },
	{ name: 'conflict-reload-path', status: { ...base, state: 'conflict', 'opened-from': 'disk', 'page-file': 'wiki.html', 'page-folder': '/home/me/y/notes', error: '"wiki.html" was changed after this page was opened, for example in another tab.', 'can-reload': 'yes' } },
	{ name: 'conflict-reload-root', status: { ...base, state: 'conflict', 'opened-from': 'disk', 'page-file': 'wiki.html', 'page-folder': '/', error: '"wiki.html" was changed after this page was opened, for example in another tab.', 'can-reload': 'yes' } },
	{ name: 'conflict-reload-windows', status: { ...base, state: 'conflict', 'opened-from': 'disk', 'page-file': 'wiki.html', 'page-folder': 'C:/Users/me', error: '"wiki.html" was changed after this page was opened, for example in another tab.', 'can-reload': 'yes' } },
	{ name: 'conflict-website', status: { ...base, state: 'conflict', error: '"wiki.html" has changes that this page does not have.', 'can-reload': 'no', 'website-version': 'yes' } },
	{ name: 'conflict-website-combine', status: { ...base, state: 'conflict', error: '"wiki.html" has changes that this page does not have.', 'can-reload': 'no', 'website-version': 'yes', changes: 'read', 'changed-in-file': 'Alpha', 'can-combine': 'yes' } },
	{ name: 'conflict-website-folder', status: { ...base, state: 'conflict', file: 'notes/wiki.html', error: '"wiki.html" has changes that this page does not have.', 'can-reload': 'no', 'website-version': 'yes' }, settings: { 'save-style': 'single-file-version-backup' } },
	{ name: 'error', status: { ...base, state: 'error', error: 'Disk full' } },
	// Once the file is read: what each side changed.
	{ name: 'conflict-changes', status: { ...base, state: 'conflict', error: '"wiki.html" was changed elsewhere since this tab last saved it.', 'can-reload': 'no', 'changed-in-file': 'Alpha [[Beta gamma]]', 'changed-on-page': 'Delta', 'changed-on-both': '', 'can-combine': 'yes' }, tiddlers: [{ title: 'Beta gamma', text: 'b' }, { title: 'Delta', text: 'd' }] },
	{ name: 'conflict-changes-many', status: { ...base, state: 'conflict', error: '"wiki.html" was changed elsewhere since this tab last saved it.', 'can-reload': 'no', 'changed-in-file': '', 'changed-on-page': '', 'changed-on-both': Array.from({ length: 13 }, (_, i) => 'T' + (i + 1)).join(' ') }, tiddlers: [{ title: 'T5', text: 't' }] },
	// Titles that are not on this page, with wikitext in them; and only deletions on this page.
	{ name: 'conflict-changes-deleted', status: { ...base, state: 'conflict', error: '"wiki.html" was changed elsewhere since this tab last saved it.', 'can-reload': 'no', 'changed-in-file': "HelloWorld [[My ''bold'' note]]", 'changed-on-page': 'Gone', 'changed-on-both': '' } },
	// "Reload" can open the file's version: when this page changed nothing, and when it did.
	{ name: 'conflict-reload-unchanged', status: { ...base, state: 'conflict', 'opened-from': 'disk', error: '"wiki.html" was changed after this page was opened, for example in another tab.', 'can-reload': 'yes', changes: 'read', 'changed-in-file': 'Alpha', 'can-combine': 'yes' } },
	{ name: 'conflict-reload-changed', status: { ...base, state: 'conflict', 'opened-from': 'disk', error: '"wiki.html" was changed after this page was opened, for example in another tab.', 'can-reload': 'yes', changes: 'read', 'changed-in-file': 'Alpha', 'changed-on-page': 'Delta', 'can-combine': 'yes' }, tiddlers: [{ title: 'Delta', text: 'd' }] },
	// "Combine and save" with backups.
	{ name: 'conflict-combine-backups', status: { ...base, state: 'conflict', file: 'notes/wiki.html', error: '"wiki.html" was changed elsewhere since this tab last saved it.', 'can-reload': 'no', changes: 'read', 'changed-in-file': 'Alpha', 'can-combine': 'yes' }, settings: { 'save-style': 'single-file-version-backup' } },
	// Found as the tab came back into view.
	{ name: 'conflict-on-return', status: { ...base, state: 'conflict', error: '"wiki.html" was changed elsewhere since this tab last saved it.', 'can-reload': 'no', 'on-return': 'yes' } },
	// While the file is read for the lists.
	{ name: 'conflict-reading', status: { ...base, state: 'conflict', error: '"wiki.html" was changed elsewhere since this tab last saved it.', 'can-reload': 'no', changes: 'reading' } },
	// System tiddlers among them; and more than the dialog lists, with system ones.
	{ name: 'conflict-changes-system', status: { ...base, state: 'conflict', error: '"wiki.html" was changed elsewhere since this tab last saved it.', 'can-reload': 'no', 'changed-in-file': '$:/config/a Alpha $:/plugins/b', 'changed-on-page': '$:/x', 'changed-on-both': '' } },
	{ name: 'conflict-changes-many-system', status: { ...base, state: 'conflict', error: '"wiki.html" was changed elsewhere since this tab last saved it.', 'can-reload': 'no', 'changed-in-file': '', 'changed-on-page': '', 'changed-on-both': Array.from({ length: 13 }, (_, i) => 'T' + (i + 1)).join(' ') + ' $:/sys/a $:/sys/b' } },
	// How each tiddler changed: new, deleted in the file or on this page, else edited.
	{ name: 'conflict-changes-kinds', status: { ...base, state: 'conflict', error: '"wiki.html" was changed elsewhere since this tab last saved it.', 'can-reload': 'no', 'changed-in-file': 'Edited New Old', 'changed-on-page': 'Mine Removed', 'changed-on-both': 'Both1 Both2 Both3', added: 'New Mine Both1', 'deleted-in-file': 'Old Both2', 'deleted-on-page': 'Removed Both3' }, tiddlers: [{ title: 'Edited', text: 'e' }, { title: 'Mine', text: 'm' }, { title: 'Both2', text: 'b' }] },
	{ name: 'choose-disk', status: { ...base, state: 'choose', file: '', remembered: 'no', permission: '', 'last-saved': '', 'opened-from': 'disk', 'suggested-name': 'notes.html', 'page-file': 'notes.html', 'page-folder': '/home/me/notes' } },
	{ name: 'choose-disk-remembering', status: { ...base, state: 'choose', file: '', remembered: 'no', permission: '', 'last-saved': '', 'opened-from': 'disk', 'suggested-name': 'notes.html', 'page-file': 'notes.html', 'page-folder': '/home/me/notes' }, settings: { 'allow-indexedDB?': 'yes' } },
	{ name: 'choose-folder-disk', status: { ...base, state: 'choose', file: '', remembered: 'no', 'last-saved': '', 'opened-from': 'disk', 'suggested-name': 'demo2.html', 'page-file': 'demo2.html', 'page-folder': '/home/me/notes' }, settings: { 'save-style': 'single-file-version-backup' } },
	{ name: 'choose-folder-web', status: { ...base, state: 'choose', file: '', remembered: 'no', 'last-saved': '' }, settings: { 'save-style': 'single-file-version-backup' } },
	// A file opened on Android: its address gives no folder, and sometimes no name.
	{ name: 'choose-disk-nameless', status: { ...base, state: 'choose', file: '', remembered: 'no', permission: '', 'last-saved': '', 'opened-from': 'disk', 'suggested-name': 'Saver.html', 'page-file': '', 'page-folder': '' } },
	{ name: 'choose-folder-android', status: { ...base, state: 'choose', file: '', remembered: 'no', 'last-saved': '', 'opened-from': 'disk', 'suggested-name': 'notes.html', 'page-file': 'notes.html', 'page-folder': '' }, settings: { 'save-style': 'single-file-version-backup' } },
	{ name: 'choose-folder-nameless', status: { ...base, state: 'choose', file: '', remembered: 'no', 'last-saved': '', 'opened-from': 'disk', 'suggested-name': 'Saver.html', 'page-file': '', 'page-folder': '' }, settings: { 'save-style': 'single-file-version-backup' } },
	{ name: 'ready-folder-nameless', status: { ...base, state: 'ready', file: 'TW/notes.html', 'opened-from': 'disk', 'suggested-name': 'Saver.html', 'page-file': '', 'page-folder': '' }, settings: { 'save-style': 'single-file-version-backup' } },
	{ name: 'choose-folder-named', status: { ...base, state: 'choose', file: '', remembered: 'no', 'last-saved': '', 'opened-from': 'disk', 'suggested-name': 'Saver.html', 'page-file': '', 'page-folder': '' }, settings: { 'save-style': 'single-file-version-backup', 'wiki-file-name': 'mine.html' } },
	{
		name: 'backups-listed',
		status: { ...base, state: 'ready', file: 'folder/wiki.html', 'backup-folder': 'folder/backups/wiki', 'backups-more': '31' },
		settings: { 'save-style': 'single-file-version-backup' },
		tiddlers: [...listedBackups, folderState('folder/', 'show'), folderState('folder/backups/', 'show'), folderState('folder/backups/wiki/', 'show')]
	},
	{
		name: 'backups-closed',
		status: { ...base, state: 'ready', file: 'folder/wiki.html', 'backup-folder': 'folder/backups/wiki' },
		settings: { 'save-style': 'single-file-version-backup' },
		tiddlers: [...listedBackups, folderState('folder/', 'hide'), folderState('folder/backups/', 'show'), folderState('folder/backups/wiki/', 'show')]
	},
	// "Backups to keep" against the 33 backups listed (2, and 31 older ones), or the 2 listed.
	{
		name: 'backups-fewer-kept',
		status: { ...base, state: 'ready', file: 'folder/wiki.html', 'backup-folder': 'folder/backups/wiki', 'backups-more': '31' },
		settings: { 'save-style': 'single-file-version-backup', 'backups-to-keep': '5' },
		tiddlers: listedBackups
	},
	{
		name: 'backups-keep-all',
		status: { ...base, state: 'ready', file: 'folder/wiki.html', 'backup-folder': 'folder/backups/wiki', 'backups-more': '31' },
		settings: { 'save-style': 'single-file-version-backup', 'backups-to-keep': '0' },
		tiddlers: listedBackups
	},
	{
		name: 'backups-keep-as-many',
		status: { ...base, state: 'ready', file: 'folder/wiki.html', 'backup-folder': 'folder/backups/wiki' },
		settings: { 'save-style': 'single-file-version-backup', 'backups-to-keep': '2' },
		tiddlers: listedBackups
	},
	{
		name: 'invalid-settings',
		status: { ...base, state: 'ready', file: 'folder/wiki.html' },
		settings: { 'save-style': 'single-file-version-backup', 'wiki-file-name': 'notes/wiki.html', 'backups-to-keep': '2.5' }
	},
	{ name: 'folder-only', status: { ...base, state: 'ready', file: 'folder/wiki.html' }, settings: { 'save-style': 'single-file-folder' } },
	{ name: 'choose-folder-only', status: { ...base, state: 'choose', file: '', remembered: 'no', 'last-saved': '' }, settings: { 'save-style': 'single-file-folder' } },
	{ name: 'backslash-name', status: { ...base, state: 'ready' }, settings: { 'save-style': 'single-file-version-backup', 'wiki-file-name': 'notes\\wiki.html' } },
	{ name: 'no-html-name', status: { ...base, state: 'ready' }, settings: { 'save-style': 'single-file-version-backup', 'wiki-file-name': 'mywiki' } },
	{ name: 'blank-name', status: { ...base, state: 'ready' }, settings: { 'save-style': 'single-file-version-backup', 'wiki-file-name': '   ' } },
	{ name: 'htm-name', status: { ...base, state: 'ready' }, settings: { 'save-style': 'single-file-version-backup', 'wiki-file-name': 'MyWiki.HTM' } },
	{ name: 'folder-editing', status: { ...base, state: 'ready', file: 'folder/wiki.html' }, settings: { 'save-style': 'single-file-folder' }, tiddlers: [{ title: '$:/temp/plugins/slaymaker1907/browser-nativesaver/edit-file-name', text: 'yes' }] },
	{ name: 'choose-folder-website-named', status: { ...base, state: 'choose', file: '', remembered: 'no', 'last-saved': '', 'page-file': 'demo.html' }, settings: { 'save-style': 'single-file-folder' } },
	// On a server that takes PUT, such as the loader: it saves the wiki and holds its folder.
	{ name: 'server', status: { ...onServer, state: 'ready' } },
	{ name: 'server-backups', status: { ...onServer, state: 'ready', 'backup-folder': 'backups/notes' }, settings: { 'save-style': 'single-file-version-backup' } },
	{ name: 'server-no-checks', status: { ...onServer, state: 'ready', server: 'no-checks' } },
	{ name: 'server-no-backups', status: { ...onServer, state: 'ready', 'no-backups': 'yes' }, settings: { 'save-style': 'single-file-version-backup' } },
	{ name: 'server-conflict', status: { ...onServer, state: 'conflict', error: '"notes.html" has changes that this page does not have.', 'can-reload': 'yes' } },
	{ name: 'server-error', status: { ...onServer, state: 'error', error: 'The folder "notes" was moved or deleted. Add it again in the loader.' } },
	// In a browser that installs apps, on a page with a manifest, as the loader gives each wiki.
	{ name: 'server-installable', status: { ...onServer, state: 'ready', install: 'yes' } },
	{ name: 'unsupported', status: { state: 'unsupported' } },
	{ name: 'copy', status: { state: 'copy' } },
	// A backup opened from disk, whose images the companion moved out: files/ is not beside it.
	{ name: 'copy-disk', status: { state: 'copy', 'opened-from': 'disk' } },
	{ name: 'copy-disk-files', status: { state: 'copy', 'opened-from': 'disk' }, tiddlers: [{ title: 'Photo', type: 'image/png', _canonical_uri: 'files/Photo.png' }] },
	{ name: 'copy-disk-elsewhere', status: { state: 'copy', 'opened-from': 'disk' }, tiddlers: [{ title: 'Photo', type: 'image/png', _canonical_uri: 'https://example.com/Photo.png' }] },
	{ name: 'copy-web-files', status: { state: 'copy', 'opened-from': 'web' }, tiddlers: [{ title: 'Photo', type: 'image/png', _canonical_uri: 'files/Photo.png' }] },
	{ name: 'off', status: { ...base, state: 'ready' }, settings: { 'enable-saver?': 'no' } }
];

// The plugin is loaded into the TiddlyWiki it is developed on, and into the oldest one it
// supports (the tiddlywiki-oldest package, at the version plugin.info asks for).
const CORES = [
	{ label: 'the current TiddlyWiki', name: 'tiddlywiki' },
	{ label: 'the oldest TiddlyWiki it supports', name: 'tiddlywiki-oldest' }
];
// The labels of the buttons under the text: the actions.
const actions = html => [...html.split('class="tc-nativesaver-actions"')[1].matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map(match => match[1].replace(/<[^>]+>/g, '').trim());
const coreVersion = name => JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version;

describe('the oldest TiddlyWiki the plugin supports', () => {
	test('is the one the tests load it into', () => {
		assert.equal(info['core-version'], '>=' + coreVersion('tiddlywiki-oldest'));
		assert.equal(info['core-version'], '>=5.2.2', 'TiddlyWiki 5.2.1 leaves the revision mark out of saves');
	});
});

for (const core of CORES) describe('the plugin file, on ' + core.label, () => {
	let wiki;

	before(() => {
		const folder = mkdtempSync(join(tmpdir(), 'nativesaver-wiki-'));
		mkdirSync(join(folder, 'tiddlers'));
		writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: ['tiddlywiki/vanilla'] }));
		// From build/, as `npm test` compiled it.
		writeFileSync(join(folder, 'tiddlers', 'plugin.json'), pluginFileText());
		// What the saver writes after a successful save, so the settings page has a status to show.
		writeFileSync(join(folder, 'tiddlers', 'status.json'), JSON.stringify([{
			title: '$:/temp/plugins/slaymaker1907/browser-nativesaver/status',
			file: 'wiki.html', remembered: 'yes', permission: 'granted', 'last-saved': '20261129101500000', error: ''
		}]));
		const variantsFile = join(folder, 'variants.json');
		writeFileSync(variantsFile, JSON.stringify(VARIANTS));
		const output = execFileSync(process.execPath, [join(root, 'test', 'tw-boot-check.cjs'), folder, variantsFile],
			{ encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, TIDDLYWIKI_PACKAGE: core.name } });
		wiki = JSON.parse(output);
	}, { timeout: 120000 });

	test('the plugin loads in TiddlyWiki with its two saver modules and libraries, and adds no widget', () => {
		assert.ok(wiki, 'no plugin file to load');
		assert.equal(wiki.tiddlywikiVersion, coreVersion(core.name));
		assert.equal(wiki.pluginVersion, info.version);
		// The saver, and the one that takes the saves in a backup opened in a tab.
		assert.deepEqual([...wiki.savers].sort(), ['backup-copy', 'saver'].map(name => `$:/plugins/slaymaker1907/browser-nativesaver/${name}.js`));
		assert.ok(wiki.libraries.length > 0, 'the saver is split into library modules');
		assert.deepEqual(wiki.widgets, [], 'the buttons are heard at the root widget');
		assert.deepEqual(wiki.syncadaptors, []);
		assert.deepEqual(wiki.saverExports.sort(), ['canSave', 'create']);
	});

	test('a settings tiddler that leaves out some settings: those take the plugin\'s value, as the settings page shows them', () => {
		assert.ok(wiki, 'no plugin file to load');
		assert.deepEqual(wiki.partialSettings, {
			fields: {
				'enable-saver?': 'yes', 'show-welcome-modal?': 'no', 'check-consistency?': 'yes', 'allow-indexedDB?': 'no',
				'enable-logging?': 'no', 'save-style': 'single-file', 'backups-to-keep': '20', 'wiki-file-name': ''
			},
			enabled: true,
			style: 'single-file'
		});
	});

	test('a setting the tiddler holds is its own, even empty: the checkbox shows it unticked', () => {
		assert.ok(wiki, 'no plugin file to load');
		assert.equal(wiki.emptySettings.enabled, false);
		assert.equal(wiki.emptySettings.fields['enable-saver?'], '');
		assert.equal(wiki.emptySettings.fields['show-welcome-modal?'], '');
		assert.equal(wiki.emptySettings.fields['check-consistency?'], 'yes', 'one it leaves out');
	});

	test('the settings page and the dialog render', () => {
		assert.ok(wiki, 'no plugin file to load');
		for (const [page, minimum] of [[wiki.settings, 2000], [wiki.dialog, 200]]) {
			assert.equal(page.undefinedWidget, false);
			assert.ok(page.length > minimum, 'page looks empty');
			assert.doesNotMatch(page.html, /<p>\s*<div/, 'a div in a paragraph');
		}
	});

	const variant = name => {
		assert.ok(wiki, 'no plugin file to load');
		const rendered = wiki.variants[name];
		assert.equal(rendered.settingsUndefinedWidget, false, name + ': settings use an undefined widget');
		assert.equal(rendered.dialogUndefinedWidget, false, name + ': dialog uses an undefined widget');
		return rendered;
	};

	const LOADER = 'https://designthinkerer.github.io/TW5-browser-nativesaver/loader/';

	test('settings, ready: where it saves, that it is remembered, and a way to change the file', () => {
		const { settings, settingsButtons, settingsLinks } = variant('ready');
		assert.match(settings, /Saving to wiki\.html/);
		assert.match(settings, /Remembered between visits(?! ?\.)/);
		assert.match(settings, /Last saved 2026-11-29 \d\d:15:00/);
		assert.ok(settingsButtons.includes('Choose a different file'), settingsButtons);
		assert.ok(settingsButtons.includes('Forget the file'), settingsButtons);
		assert.match(settings, /Over http\(s\), the file is always remembered, for this site only(?! ?\.)/);
		assert.doesNotMatch(settings, /Remember the wiki file between visits/, 'the file:// option only shows when opened from disk');
		assert.equal(settingsLinks.some(link => link.href === LOADER), false, 'over http(s), Chrome keeps the access: no link to the loader');
	});

	test('settings, opened from disk: the file:// option and its risk, in readable text, and a link to the loader', () => {
		const { settings, settingsLinks } = variant('ready-disk');
		assert.match(settings, /Not remembered: the next visit asks for the file again(?! ?\.)/);
		assert.match(settings, /Remember the wiki file between visits/);
		assert.match(settings, /with it enabled, any HTML file you open from disk could write to your wiki, or to its whole folder when it saves there\. Leave it disabled if you open HTML files you do not trust\./);
		// From disk, Chrome does not keep the access between visits; the loader does. The link
		// opens the loader's page, where the folder is selected as for any wiki, in a new tab.
		assert.match(settings, /From disk, your browser asks for access again at each visit\. In the loader ?, which opens wikis from their folders, it keeps the access: select this wiki's folder there\./);
		const loader = settingsLinks.find(link => link.href === LOADER);
		assert.ok(loader, 'a link to the loader in: ' + JSON.stringify(settingsLinks));
		assert.equal(loader.text, 'loader');
		assert.equal(loader.target, '_blank');
		assert.equal(loader.rel, 'noopener noreferrer');
	});

	// The radio buttons of the save mode, in order: [label, selected].
	const radios = html => [...html.matchAll(/<label class="(tc-radio[^"]*)"><input[^>]*><span>([^<]*)/g)].map(match => [match[2].trim(), /tc-radio-selected/.test(match[1])]);
	const SAVE_TO = ['The wiki file', 'The folder that holds it'];

	test('settings: saves to the wiki file or to the folder that holds it, with backups only in the folder', () => {
		const ready = variant('ready');
		assert.deepEqual(radios(ready.settingsHtml), [[SAVE_TO[0], true], [SAVE_TO[1], false]]);
		assert.match(ready.settings, /Needed for backups and for plugins that write files beside the wiki(?! ?\.)/);
		assert.doesNotMatch(ready.settings, /Keep backups|Backups to keep|Wiki filename/, 'shown in the folder only');
		const folder = variant('folder-only');
		assert.deepEqual(radios(folder.settingsHtml), [[SAVE_TO[0], false], [SAVE_TO[1], true]]);
		assert.match(folder.settings, /Keep backups/);
		assert.match(folder.settings, /Wiki filename/);
		assert.doesNotMatch(folder.settings, /Backups to keep|Backups go into/, 'without backups');
		assert.match(folder.settings, /Saving to folder\/wiki\.html/);
		assert.ok(folder.settingsButtons.includes('Choose a different folder'), folder.settingsButtons);
		const backups = variant('conflict-folder');
		assert.deepEqual(radios(backups.settingsHtml), [[SAVE_TO[0], false], [SAVE_TO[1], true]]);
		assert.match(backups.settings, /Backups to keep/);
	});

	test('dialog, choose: where to save before the button, and backups only for the folder', () => {
		assert.deepEqual(radios(variant('choose').dialogHtml), [[SAVE_TO[0], true], [SAVE_TO[1], false]]);
		assert.doesNotMatch(variant('choose').dialog, /Keep backups/);
		for (const name of ['choose-folder-only', 'choose-folder-web']) {
			const { dialog, dialogHtml, dialogButtons } = variant(name);
			assert.deepEqual(radios(dialogHtml), [[SAVE_TO[0], false], [SAVE_TO[1], true]], name);
			assert.ok(dialog.indexOf('Keep backups') < dialog.indexOf('Choose the wiki folder'), name + ': read before the click');
			assert.ok(dialogButtons.includes('Choose the wiki folder'), name);
		}
		assert.doesNotMatch(variant('choose-folder-only').dialog, /Backups go in/);
		assert.match(variant('choose-folder-web').dialog, /Backups go in its backups folder/);
	});

	test('the folder, for other plugins: with the file only, a button that also turns to the folder, and what the browser asks', () => {
		const { folder, folderButtons } = variant('ready');
		assert.deepEqual(folderButtons, ['Choose the wiki folder']);
		assert.match(folder, /Your browser then asks for access to the whole folder(?! ?\.)/);
		assert.doesNotMatch(folder, /Saving to/);
	});

	test('the folder, for other plugins: in the folder, the saver\'s status', () => {
		const ready = variant('folder-only');
		assert.match(ready.folder, /Saving to folder\/wiki\.html/);
		assert.deepEqual(ready.folderButtons, ['Choose a different folder']);
		const choose = variant('choose-folder-only');
		assert.match(choose.folder, /No wiki folder chosen yet/);
		assert.match(choose.folder, /Your browser then asks for access to the whole folder/);
		assert.deepEqual(choose.folderButtons, ['Choose the wiki folder']);
		assert.deepEqual(variant('allow').folderButtons.slice(0, 1), ['Choose the wiki folder'], 'with the file only, whatever its state');
		for (const name of ['ready', 'folder-only', 'choose-folder-only', 'off', 'copy']) {
			assert.equal(variant(name).folderUndefinedWidget, false, name);
		}
		assert.doesNotMatch(variant('off').folder, /Choose/, 'not while the saver is disabled');
	});

	test('settings, on a server that takes PUT: the server saves the wiki, "Save to" is shown but disabled, and "Keep backups" applies', () => {
		const { settings, settingsHtml, settingsButtons, settingsLinks } = variant('server');
		assert.match(settings, /Saving to notes\.html/);
		assert.equal(settingsLinks.some(link => link.href === LOADER), false, 'the server keeps the access');
		assert.match(settings, /Saved by the server(?! ?\.)/);
		assert.deepEqual(radios(settingsHtml), [[SAVE_TO[0], false], [SAVE_TO[1], true]]);
		assert.equal([...settingsHtml.matchAll(/<input(?=[^>]*type="radio")(?=[^>]*disabled)[^>]*>/g)].length, 2, 'both disabled');
		assert.match(settings, /The server saves this wiki(?! ?\.)/);
		assert.match(settings, /Wiki filename notes\.html/);
		assert.match(settings, /Keep backups/);
		assert.doesNotMatch(settings, /Backups to keep|Saving asks for the folder|Needed for backups|Over http\(s\)|Remember the wiki file|loader|does not check|no backups/);
		for (const button of ['Change', 'Choose a different folder', 'Forget the file']) {
			assert.ok(!settingsButtons.includes(button), button);
		}
		const backups = variant('server-backups');
		assert.deepEqual(radios(backups.settingsHtml), [[SAVE_TO[0], false], [SAVE_TO[1], true]]);
		assert.match(backups.settings, /Backups to keep/);
		assert.match(backups.settings, /This wiki's backups, beside it on the server\. Each opens in a new tab\./);
	});

	test('settings, on a server that gives no ETag, or does not list its files: what it does not do', () => {
		assert.match(variant('server-no-checks').settings, /This server does not check saves: two tabs saving at once can lose one(?! ?\.)/);
		const noBackups = variant('server-no-backups');
		assert.match(noBackups.settings, /This server does not list its files, so no backups are kept(?! ?\.)/);
		assert.doesNotMatch(noBackups.settings, /Backups are listed here/);
		const listing = variant('server-no-checks');
		assert.doesNotMatch(listing.settings, /does not list/);
		assert.match(variant('server-backups').settings, /Backups to keep/);
		assert.doesNotMatch(variant('server').settings, /once the folder is chosen/, 'the server holds the folder');
	});

	test('dialog and settings, on a server: "Reload" and "Replace", "Try again", and no other file or folder', () => {
		for (const name of ['server-conflict', 'server-error']) {
			const { settingsButtons, dialogButtons } = variant(name);
			for (const buttons of [settingsButtons, dialogButtons]) {
				assert.deepEqual(buttons.filter(button => /different/.test(button)), [], name);
			}
		}
		assert.ok(variant('server-conflict').dialogButtons.includes('Reload'));
		assert.ok(variant('server-conflict').dialogButtons.includes('Replace notes.html'));
		assert.match(variant('server-conflict').dialog, /"Reload" opens that version instead\./);
		assert.ok(variant('server-error').settingsButtons.includes('Try again'));
		assert.match(variant('server-error').dialog, /The folder "notes" was moved or deleted\. Add it again in the loader\./, 'the server\'s own words');
	});

	test('settings, where the page can be installed as an app: "Install app", and what it does', () => {
		const { settings, settingsButtons, folderButtons, dialogButtons } = variant('server-installable');
		assert.ok(settingsButtons.includes('Install app'), settingsButtons);
		assert.match(settings, /Puts this wiki among your computer's apps, in a window of its own with its icon(?! ?\.)/);
		assert.deepEqual(folderButtons, [], 'not in the folder view of other plugins');
		assert.ok(!dialogButtons.includes('Install app'), 'not in the dialog');
		for (const name of ['server', 'ready', 'ready-disk', 'off', 'copy']) {
			assert.ok(!variant(name).settingsButtons.includes('Install app'), name);
			assert.doesNotMatch(variant(name).settings, /computer's apps/, name);
		}
	});

	test('the folder, for other plugins, on a server: the saver\'s status, whatever "Save to" says', () => {
		const { folder, folderButtons } = variant('server');
		assert.match(folder, /Saving to notes\.html/);
		assert.match(folder, /Saved by the server/);
		assert.deepEqual(folderButtons, []);
	});

	test('settings and dialog, choose: one button to choose the file', () => {
		const { settings, settingsButtons, dialogTitle, dialog, dialogButtons } = variant('choose');
		assert.match(settings, /No wiki file chosen yet/);
		assert.ok(settingsButtons.includes('Choose the wiki file'), settingsButtons);
		assert.equal(dialogTitle, 'Choose where to save this wiki');
		assert.match(dialog, /^Choose a file for this wiki, e\.g\. wiki\.html ?\. /);
		assert.deepEqual(dialogButtons.filter(label => label !== 'Not now'), ['Choose the wiki file']);
		assert.ok(dialogButtons.includes('Not now'));
	});

	test('dialog, choose, for a wiki opened from disk: offers to remember the file, with the risk, before the button', () => {
		const { dialog, dialogHtml, dialogButtons } = variant('choose-disk');
		assert.match(dialog, /Remember the wiki file between visits/);
		assert.match(dialog, /Choose notes\.html ?, the file you opened\. /);
		assert.match(dialog, /Any HTML file you open from disk could then write to that file\./);
		assert.ok(dialog.indexOf('Remember the wiki file between visits') < dialog.indexOf('Choose the wiki file', dialog.indexOf('Remember')), 'read before the click');
		assert.deepEqual(dialogButtons.filter(label => label !== 'Not now'), ['Choose the wiki file']);
		// The same setting as in the settings page, not ticked until the user ticks it.
		const boxes = [...dialogHtml.matchAll(/<input[^>]*type="checkbox"[^>]*>/g)].map(match => /\bchecked\b/.test(match[0]));
		assert.deepEqual(boxes, [false, true], 'remember: off; show this when the wiki opens: on');
		const ticked = [...variant('choose-disk-remembering').dialogHtml.matchAll(/<input[^>]*type="checkbox"[^>]*>/g)].map(match => /\bchecked\b/.test(match[0]));
		assert.deepEqual(ticked, [true, true]);
		assert.match(variant('choose-folder-disk').dialog, /Any HTML file you open from disk could then write to that folder\./);
	});

	test('dialog, choose: "Keep backups" is ticked when they are on', () => {
		const ticks = name => [...variant(name).dialogHtml.matchAll(/<input[^>]*type="checkbox"[^>]*>/g)].map(match => /\bchecked\b/.test(match[0]));
		assert.deepEqual(ticks('choose'), [true], 'show this when the wiki opens: on');
		assert.deepEqual(ticks('choose-folder-web'), [true, true]);
		assert.deepEqual(ticks('choose-folder-only'), [false, true]);
		assert.deepEqual(ticks('choose-folder-disk'), [true, false, true], 'backups, remember, show');
	});

	test('dialog, choose, over http(s): no such option, the file is always remembered', () => {
		for (const name of ['choose', 'choose-folder-web', 'choose-gone']) {
			assert.doesNotMatch(variant(name).dialog, /Remember the wiki file/, name);
		}
	});

	test('dialog and settings, file no longer there: say so, with the button to choose one', () => {
		const { settings, dialog, dialogButtons } = variant('choose-gone');
		for (const text of [settings, dialog]) {
			assert.match(text, /"demo\.html" was moved or deleted\./);
		}
		assert.deepEqual(dialogButtons.filter(label => label !== 'Not now'), ['Choose the wiki file']);
	});

	test('settings, choose after a cancel: says the wiki was not saved', () => {
		assert.match(variant('choose-cancelled').settings, /Not saved: no file was chosen\./);
	});

	test('settings and dialog, allow: a button to allow saving, and a way out by choosing another file', () => {
		const { settings, settingsButtons, dialogTitle, dialog, dialogButtons } = variant('allow');
		assert.match(settings, /Your browser needs permission to save to wiki\.html/);
		assert.equal(dialogTitle, 'Allow saving again');
		assert.match(dialog, /wiki\.html/);
		assert.deepEqual(dialogButtons.filter(label => label !== 'Not now'), ['Allow saving', 'Choose a different file']);
		assert.deepEqual(settingsButtons.slice(0, 2), ['Allow saving', 'Choose a different file']);
		for (const text of [settings, dialog]) {
			assert.doesNotMatch(text, /did not allow/);
		}
	});

	test('settings and dialog, allow after a refusal in Chrome: say so', () => {
		const { settings, dialog } = variant('allow-refused');
		for (const text of [settings, dialog]) {
			assert.match(text, /Your browser did not allow saving to "wiki\.html"\./);
		}
	});

	test('a file name is shown as it is, never parsed as wikitext', () => {
		const { settings, settingsButtons, dialog, dialogButtons } = variant('conflict-wikitext-name');
		for (const buttons of [settingsButtons, dialogButtons]) {
			assert.ok(buttons.includes('Replace __My__ WikiNotes.html'), buttons);
		}
		for (const text of [settings, dialog]) {
			assert.match(text, /open __My__ WikiNotes\.html with Ctrl\+O/);
		}
	});

	test('settings and dialog, conflict: what happened and the two ways forward', () => {
		const { settings, settingsButtons, dialogTitle, dialog, dialogButtons } = variant('conflict');
		assert.match(settings, /changed after this page was opened/);
		for (const buttons of [settingsButtons, dialogButtons]) {
			assert.ok(buttons.includes('Save to a different file'), buttons);
			assert.ok(buttons.includes('Replace wiki.html'), buttons);
		}
		assert.equal(dialogTitle, 'The wiki file was changed elsewhere');
		for (const text of [settings, dialog]) {
			assert.match(text, /"Replace" downloads the file's version first\. To keep that version instead, open wiki\.html with Ctrl\+O \(⌘O on a Mac\)\./);
		}
		for (const text of [variant('conflict-folder').settings, variant('conflict-folder').dialog]) {
			assert.match(text, /"Replace" keeps the file's version as a backup\. To keep that version instead, open wiki\.html with Ctrl\+O/);
		}
		assert.match(variant('conflict-reload').dialog, /"Replace" downloads the file's version first\. "Reload" opens that version instead\./);
		for (const buttons of [settingsButtons, dialogButtons]) {
			assert.ok(!buttons.includes('Reload'), 'reloading a page from a website does not open the file');
		}
	});

	test('settings and dialog, a conflict once the file is read: what each side changed, "Combine and save" and "Export this page\'s changes"', () => {
		const { settings, settingsButtons, settingsLinks, settingsHtml, dialog, dialogButtons, dialogHtml } = variant('conflict-changes');
		for (const [text, buttons, html] of [[settings, settingsButtons, settingsHtml], [dialog, dialogButtons, dialogHtml]]) {
			assert.match(text, /Changed in the file: Alpha ?, Beta gamma(?! and)/);
			assert.match(text, /Changed on this page: Delta/);
			assert.doesNotMatch(text, /Changed on both sides/);
			assert.ok(buttons.includes('Export this page\'s changes'), buttons);
			assert.equal(actions(html)[0], 'Combine and save', 'first: none changed on both sides');
		}
		// A link to a tiddler of this page; plain text for one it does not have, e.g. one added in the file.
		assert.ok(settingsLinks.some(link => link.text === 'Beta gamma' && link.href === '#Beta%20gamma'), JSON.stringify(settingsLinks));
		assert.ok(!settingsLinks.some(link => link.text === 'Alpha'), 'no link to a missing tiddler');
		assert.doesNotMatch(settings, /The export does not include/);
		const many = variant('conflict-changes-many');
		assert.match(many.dialog, /Changed on both sides: T1, T2, T3, T4, T5 ?, T6, T7, T8, T9, T10 and 3 more/);
		assert.doesNotMatch(many.dialog, /T11/);
		assert.ok(many.dialogButtons.includes('Export this page\'s changes'));
		assert.ok(!many.dialogButtons.includes('Combine and save'), 'some changed on both sides');
		// Some were deleted here: the export cannot carry them.
		assert.match(many.dialog, /The export does not include the tiddlers deleted on this page/);
		// Titles as text, whatever they hold; and no export when this page only deleted tiddlers.
		const deleted = variant('conflict-changes-deleted');
		assert.match(deleted.settings, /Changed in the file: HelloWorld, My ''bold'' note/);
		assert.ok(!deleted.settingsLinks.some(link => link.text === 'HelloWorld'), JSON.stringify(deleted.settingsLinks));
		assert.doesNotMatch(deleted.settingsHtml, /<strong>/);
		assert.match(deleted.settings, /Changed on this page: Gone/);
		assert.doesNotMatch(deleted.settings, /The export does not include/, 'there is no export');
		assert.ok(!deleted.settingsButtons.includes('Export this page\'s changes'), deleted.settingsButtons);
		assert.ok(!deleted.dialogButtons.includes('Export this page\'s changes'), deleted.dialogButtons);
		// Before the file is read, or when it cannot be: neither.
		const { settings: plain, settingsButtons: plainButtons } = variant('conflict');
		assert.doesNotMatch(plain, /Changed (in the file|on this page|on both sides)/);
		assert.ok(!plainButtons.includes('Export this page\'s changes'));
		// The click downloads this page's changed tiddlers, with TiddlyWiki's own JSON exporter.
		assert.deepEqual(wiki.exportChanges, {
			type: 'tm-download-file',
			param: '$:/core/templates/exporters/JsonFile',
			filename: 'wiki.changes.json',
			exported: ['Delta', 'T5']
		});
		// A tiddler in changed-on-both only because of an open draft here is not exported over the file's newer version.
		assert.deepEqual(wiki.exportDraftOnly.exported, ["Draft of 'UntouchedBase'"]);
		assert.doesNotMatch(wiki.exportDraftOnly.text, /The export does not include the tiddlers deleted on this page/);
	});

	test('settings and dialog, a conflict once the file is read: each listed tiddler says whether it is new or deleted', () => {
		const { settings, dialog } = variant('conflict-changes-kinds');
		for (const text of [settings, dialog]) {
			assert.match(text, /Changed in the file: Edited ?, New \(new\) ?, Old \(deleted\)/);
			assert.match(text, /Changed on this page: Mine \(new\) ?, Removed \(deleted\)/);
			assert.match(text, /Changed on both sides: Both1 \(new\) ?, Both2 \(deleted in the file\) ?, Both3 \(deleted on this page\)/);
		}
	});

	test('settings, a conflict: a list twice as long takes twice the work, not four times', () => {
		const [fifty, hundred] = wiki.enlisted;
		assert.ok(fifty >= 50, 'the titles are listed');
		assert.ok(hundred <= fifty * 2.5, `${fifty} titles read for 50, ${hundred} for 100`);
	});

	test('settings and dialog, a conflict: the likely action is the main button, first', () => {
		const main = html => [...html.split('class="tc-nativesaver-actions"')[1].matchAll(/<button[^>]*class="[^"]*tc-btn-big-green[^"]*"[^>]*>([\s\S]*?)<\/button>/g)].map(match => match[1].replace(/<[^>]+>/g, '').trim());
		// This page changed nothing: "Reload".
		const unchanged = variant('conflict-reload-unchanged');
		for (const html of [unchanged.settingsHtml, unchanged.dialogHtml]) {
			assert.deepEqual(actions(html), ['Reload', 'Combine and save', 'Save to a different file', 'Replace wiki.html']);
			assert.deepEqual(main(html), ['Reload']);
		}
		// It did: "Combine and save", where it is offered.
		for (const name of ['conflict-reload-changed', 'conflict-changes']) {
			const { settingsHtml, dialogHtml } = variant(name);
			for (const html of [settingsHtml, dialogHtml]) {
				assert.equal(actions(html)[0], 'Combine and save', name);
				assert.deepEqual(main(html), ['Combine and save'], name);
			}
		}
		assert.deepEqual(actions(variant('conflict-reload-changed').dialogHtml).slice(1, 3), ['Save to a different file', 'Reload']);
		// Before the lists are known: no main button, as before.
		const { dialogHtml } = variant('conflict-reload');
		assert.deepEqual(actions(dialogHtml), ['Save to a different file', 'Reload', 'Replace wiki.html']);
		assert.deepEqual(main(dialogHtml), []);
	});

	test('settings and dialog, a conflict: "Combine and save" keeps the file\'s version too', () => {
		for (const text of [variant('conflict-changes').settings, variant('conflict-changes').dialog]) {
			assert.match(text, /"Combine and save" and "Replace" download the file's version first\./);
		}
		assert.match(variant('conflict-combine-backups').dialog, /"Combine and save" and "Replace" keep the file's version as a backup\./);
		assert.match(variant('conflict').dialog, /(?<!and )"Replace" downloads the file's version first\./, 'not offered');
		assert.match(variant('conflict-website-combine').dialog, /"Combine and save" and "Replace" download your saved version first\./);
		assert.match(variant('conflict-website').dialog, /(?<!and )"Replace" downloads your saved version first\./, 'not offered');
	});

	test('settings and dialog, a conflict: what to do with the export after "Reload"', () => {
		const AFTER_EXPORT = /To keep this page's changes after "Reload", export them, then drag the file into the wiki(?!\.)/;
		const changed = variant('conflict-reload-changed');
		for (const text of [changed.settings, changed.dialog]) {
			assert.match(text, AFTER_EXPORT);
		}
		assert.doesNotMatch(variant('conflict-changes').dialog, AFTER_EXPORT, 'no "Reload"');
		assert.doesNotMatch(variant('conflict-reload-unchanged').dialog, AFTER_EXPORT, 'nothing to export');
	});

	test('settings and dialog, a conflict found as the tab came back into view: says so', () => {
		const LINE = /last saved it\. While this tab was in the background, the file was changed, e\.g\. in another tab or by a sync tool\. "Replace"/;
		for (const text of [variant('conflict-on-return').settings, variant('conflict-on-return').dialog]) {
			assert.match(text, LINE);
		}
		assert.doesNotMatch(variant('conflict-changes').dialog, /in the background/);
	});

	test('settings and dialog, a conflict while the file is read: "Reading the file…" in place of the lists', () => {
		const reading = variant('conflict-reading');
		for (const text of [reading.settings, reading.dialog]) {
			assert.match(text, /Mac\)\. Reading the file… Save to a different file/);
		}
		for (const text of [variant('conflict').dialog, variant('conflict-changes').dialog]) {
			assert.doesNotMatch(text, /Reading the file/);
		}
	});

	test('the dialog lists the user\'s tiddlers first, up to 10, and counts the others; the settings list them all', () => {
		const system = variant('conflict-changes-system');
		assert.match(system.dialog, /Changed in the file: Alpha and 2 system tiddlers/);
		assert.match(system.dialog, /Changed on this page: 1 system tiddler(?!s)/);
		assert.match(system.settings, /Changed in the file: Alpha ?, \$:\/config\/a ?, \$:\/plugins\/b/);
		assert.match(system.settings, /Changed on this page: \$:\/x/);
		const many = variant('conflict-changes-many-system');
		assert.match(many.dialog, /Changed on both sides: T1, T2, T3, T4, T5, T6, T7, T8, T9, T10, 3 more and 2 system tiddlers/);
		assert.match(many.settings, /Changed on both sides: T1, (T\d+, ){11}T13, \$:\/sys\/a, \$:\/sys\/b/);
		assert.doesNotMatch(many.settings, /more|system tiddlers/);
		assert.match(variant('conflict-changes-many').settings, /T10, T11, T12, T13(?! and)/);
		// What the dialog leaves out opens the settings, where the lists are whole, and closes the dialog.
		assert.deepEqual(wiki.conflictClicks.dialogRest, [['tm-navigate', '$:/plugins/slaymaker1907/browser-nativesaver/settings'], ['tm-close-tiddler']]);
	});

	test('in the dialog, a click on a title opens its tiddler, then closes the dialog; in the settings, a title is a link', () => {
		assert.deepEqual(wiki.conflictClicks.dialogTitle, [['tm-navigate', 'Delta'], ['tm-close-tiddler']]);
		assert.equal(wiki.conflictClicks.settingsTitle, null, 'no button');
		const { settingsLinks, dialogHtml } = variant('conflict-changes');
		assert.ok(settingsLinks.some(link => link.text === 'Beta gamma'), JSON.stringify(settingsLinks));
		assert.doesNotMatch(dialogHtml, /<a [^>]*>Beta gamma<\/a>/, 'no link behind the modal');
	});

	test('settings and dialog, a page from a website whose saved version is in the file: where it is and how to carry on', () => {
		const { settings, settingsButtons, dialogTitle, dialog, dialogButtons } = variant('conflict-website');
		assert.equal(dialogTitle, "This page is the website's version");
		assert.match(settings, /This page is the website's version/);
		for (const [text, buttons] of [[settings, settingsButtons], [dialog, dialogButtons]]) {
			assert.match(text, /Your saved version is in wiki\.html ?\. To carry on from it, open that file with Ctrl\+O \(⌘O on a Mac\)\./);
			assert.match(text, /"Replace" downloads your saved version first\./);
			assert.doesNotMatch(text, /The wiki file was changed elsewhere|has changes that this page does not have/);
			assert.deepEqual(buttons.filter(label => ['Save to a different file', 'Reload', 'Replace wiki.html'].includes(label)),
				['Save to a different file', 'Replace wiki.html']);
		}
	});

	test('settings and dialog, the same with versioned backups: the file by its name, and a different folder', () => {
		const { settings, settingsButtons, dialog, dialogButtons } = variant('conflict-website-folder');
		for (const [text, buttons] of [[settings, settingsButtons], [dialog, dialogButtons]]) {
			assert.match(text, /Your saved version is in wiki\.html ?\./);
			assert.match(text, /"Replace" keeps your saved version as a backup\./);
			assert.ok(buttons.includes('Save to a different folder'), buttons);
			assert.ok(buttons.includes('Replace wiki.html'), buttons);
		}
	});

	test('settings and dialog, conflict on a page opened from that file: a Reload button', () => {
		const { settings, settingsButtons, dialog, dialogButtons } = variant('conflict-reload');
		for (const [text, buttons] of [[settings, settingsButtons], [dialog, dialogButtons]]) {
			assert.match(text, /"Reload" opens that version instead\./);
			assert.deepEqual(buttons.filter(label => ['Save to a different file', 'Reload', 'Replace wiki.html'].includes(label)),
				['Save to a different file', 'Reload', 'Replace wiki.html']);
		}
	});

	test('settings and dialog, Reload on a page whose address is a path: the file it opens', () => {
		for (const [name, path] of [['conflict-reload-path', '/home/me/y/notes/wiki.html'], ['conflict-reload-root', '/wiki.html'], ['conflict-reload-windows', 'C:/Users/me/wiki.html']]) {
			const { settings, dialog } = variant(name);
			for (const text of [settings, dialog]) {
				assert.match(text, new RegExp('"Reload" opens ' + path.replace(/[.\\/]/g, '\\$&') + ' ?again\\.'), name);
				assert.doesNotMatch(text, /opens that version instead/, name);
			}
		}
	});

	test('versioned backups, wiki opened from disk: choose the folder that holds its file', () => {
		const { settings, dialog, dialogButtons } = variant('choose-folder-disk');
		assert.match(dialog, /Choose the folder that holds demo2\.html ?: \/home\/me\/notes ?\./);
		assert.match(dialog, /Backups go in its backups folder\./);
		assert.ok(dialogButtons.includes('Choose the wiki folder'), dialogButtons);
		assert.match(settings, /Saving asks for the folder that holds the wiki file \(\/home\/me\/notes\)\. Backups go into a backups folder inside it/);
		assert.match(settings, /Spread over time: close together for recent saves, further apart for older ones, back to the first\. 0 keeps all\./);
		assert.doesNotMatch(settings, /The oldest backups are deleted after each save/);
	});

	test('versioned backups, wiki from a website: choose a folder, saved under the page\'s file name', () => {
		const { settings, dialog } = variant('choose-folder-web');
		assert.match(dialog, /^Choose a folder for wiki\.html ?\. Backups go in its backups folder\./);
		assert.match(settings, /Saving asks for the folder that holds the wiki file\. Backups go into a backups folder inside it/);
		assert.match(settings, /Empty: named after the wiki's title, wiki\.html ?\./);
	});

	test('with backups: the settings show them as a tree like the Explorer, each backup a file that opens in a new tab', () => {
		const { settings, settingsLinks, settingsButtons, settingsHtml } = variant('backups-listed');
		assert.match(settings, /This wiki's backups, in the folder you chose\. Each opens in a new tab\./);
		assert.match(settingsHtml, /<div class="tc-tree">/, "TiddlyWiki's own tree");
		for (const folder of ['folder/', 'backups/', 'wiki/']) {
			assert.ok(settingsButtons.includes(folder), 'no folder ' + folder + ' in: ' + settingsButtons);
		}
		assert.match(settings, /folder\/ \(2\)[\s\S]*backups\/ \(2\)[\s\S]*wiki\/ \(2\)/, 'each folder says how many backups it holds');
		// The files, by name as in a file manager: the oldest first.
		const backups = settingsLinks.filter(link => link.href.startsWith('blob:'));
		assert.deepEqual(backups.map(link => link.text), ['wiki.2026-11-28T09-00-00-000Z.html', 'wiki.2026-11-29T10-15-00-000Z.html']);
		assert.deepEqual(backups.map(link => link.href), ['blob:https://example.com/2', 'blob:https://example.com/1']);
		for (const link of backups) {
			assert.equal(link.target, '_blank');
			assert.equal(link.rel, 'noopener noreferrer');
		}
		assert.match(backups[1].title, /^Saved 2026-11-29 \d\d:15:00$/, 'the local time of the save, as a tooltip');
		assert.match(settings, /wiki\.2026-11-29T10-15-00-000Z\.html 2\.4 MB/);
		assert.match(settings, /And 31 older ones in the folder(?! ?\.)/);
		assert.doesNotMatch(settingsHtml, /<a [^>]*href="#[^"]*temp/, 'no link to the tiddlers behind the list');
	});

	test('with backups: a folder the user closed hides what is in it', () => {
		const { settingsLinks, settingsButtons, settings } = variant('backups-closed');
		assert.ok(settingsButtons.includes('folder/'), settingsButtons);
		assert.match(settings, /folder\/ \(2\)/);
		assert.ok(!settingsButtons.includes('wiki/'), settingsButtons);
		assert.deepEqual(settingsLinks.filter(link => link.href.startsWith('blob:')), []);
	});

	test('with backups, before any is listed: say when they will be; with one file: no list', () => {
		assert.match(variant('choose-folder-web').settings, /Backups are listed here once the folder is chosen and your browser allows access(?! ?\.)/);
		for (const name of ['ready', 'choose']) {
			assert.doesNotMatch(variant(name).settings, /backups, in the folder you chose|listed here/);
		}
	});

	test('"Backups to keep" lower than the number of backups listed: the next backup deletes all but that many', () => {
		assert.match(variant('backups-fewer-kept').settings, /Backups to keep[\s\S]*The folder has 33 backups: the next backup deletes all but 5(?! ?\.)/);
		assert.match(variant('backups-listed').settings, /The folder has 33 backups: the next backup deletes all but 20(?! ?\.)/, 'the default too');
		// 0 keeps all; as many as there are deletes only the oldest one each time a backup is made.
		for (const name of ['backups-keep-all', 'backups-keep-as-many', 'backups-closed', 'server-backups']) {
			assert.doesNotMatch(variant(name).settings, /The folder has|deletes all but|A lower number/, name);
		}
	});

	test('...and before the backups are listed: a lower number deletes the others', () => {
		for (const name of ['choose-folder-web', 'invalid-settings', 'choose-folder-disk']) {
			assert.match(variant(name).settings, /Backups to keep[\s\S]*A lower number deletes the others at the next backup(?! ?\.)/, name);
			assert.doesNotMatch(variant(name).settings, /The folder has/, name);
		}
		for (const name of ['server-no-backups', 'ready', 'folder-only']) {
			assert.doesNotMatch(variant(name).settings, /A lower number|The folder has/, name);
		}
	});

	test('a value that is not used says so under its field', () => {
		const invalid = variant('invalid-settings').settings;
		assert.match(invalid, /A filename cannot contain \/ or \\: the default is used(?! ?\.)/);
		assert.match(invalid, /Not a whole number: 20 are kept(?! ?\.)/);
		assert.match(variant('backslash-name').settings, /A filename cannot contain/);
		assert.match(variant('no-html-name').settings, /A filename has to end with \.html or \.htm: the default is used(?! ?\.)/);
		assert.doesNotMatch(variant('invalid-settings').settings, /has to end with/, 'one note for one reason');
		for (const name of ['ready', 'backups-closed', 'htm-name', 'blank-name']) {
			assert.doesNotMatch(variant(name).settings, /cannot contain|has to end with|Not a whole number/, name);
		}
	});

	test('the interface is written as TiddlyWiki writes: full words, "disabled", "filename", and "select" for a choice in Chrome', () => {
		for (const { name } of VARIANTS) {
			const { dialogTitle, dialog, settings } = variant(name);
			const text = dialogTitle + ' ' + dialog + ' ' + settings;
			assert.doesNotMatch(text, /\b\w+n't\b/, name + ' has a contraction');
			assert.doesNotMatch(text, /turned off|\bticked\b|\bfile name\b/i, name);
		}
		assert.match(variant('allow').dialog, /Select "Allow on every visit" to stop it asking\./);
		assert.match(variant('allow').settings, /Select "Allow on every visit" to stop your browser asking(?! ?\.)/);
		for (const { name } of VARIANTS) {
			const { dialogTitle, dialog, settings } = variant(name);
			// Edge and other Chromium browsers save too: only the advice for other browsers names them.
			assert.doesNotMatch((dialogTitle + ' ' + dialog + ' ' + settings).replace('in Chrome or Edge', ''), /Chrome/, name);
		}
		assert.equal(variant('unsupported').dialogTitle, 'This browser cannot save to files directly');
		assert.equal(variant('off').dialogTitle, 'Saving to the wiki file is disabled');
	});

	test('no word of the interface or the readme becomes a link to a missing tiddler', () => {
		// Where CamelCase words link, as by default before TiddlyWiki 5.3, "TiddlyWiki" needs its tilde.
		const pages = { readme: wiki.readme.html, 'settings tab': wiki.settingsTab.html };
		for (const { name } of VARIANTS) {
			pages[name + ' settings'] = variant(name).settingsHtml;
			pages[name + ' dialog'] = variant(name).dialogHtml;
		}
		for (const [name, html] of Object.entries(pages)) {
			assert.doesNotMatch(html, /tc-tiddlylink-missing/, name);
			assert.doesNotMatch(html, /~TiddlyWiki/, name + ' shows the tilde');
		}
		assert.match(variant('unsupported').dialog, /^TiddlyWiki uses its other savers\./);
	});

	test('dialog: a file whose address gives no folder or no name, as on Android', () => {
		assert.match(variant('choose-disk-nameless').dialog, /^Choose the file you opened\. /);
		assert.match(variant('choose-folder-android').dialog, /^Choose the folder that holds notes\.html ?\. Backups go in its backups folder\./);
		assert.match(variant('choose-folder-nameless').dialog, /^Choose the folder that holds the wiki file ?\. Backups go in its backups folder\./);
		assert.match(variant('choose-folder-named').dialog, /^Choose the folder that holds mine\.html ?\. Backups go in its backups folder\./);
		assert.match(variant('choose-disk-nameless').settings, /All pages opened from disk share this memory: with it enabled/);
	});

	test('settings: a file opened from disk is never said to be named after the wiki\'s title', () => {
		for (const name of ['choose-folder-nameless']) {
			const { settings, settingsHtml } = variant(name);
			assert.match(settings, /Empty: the file you opened, found in the chosen folder\. A new name applies from the next save\./, name);
			assert.doesNotMatch(settings + settingsHtml, /Saver\.html|named after the wiki/, name);
		}
		assert.match(variant('ready-folder-nameless').settings, /Wiki filename notes\.html/, 'the file that was found');
		assert.match(variant('choose-folder-android').settings, /Wiki filename notes\.html/, 'the name in the address');
		assert.match(variant('choose-folder-web').settings, /Empty: named after the wiki's title, wiki\.html ?\./);
		assert.match(variant('choose-folder-web').settingsHtml, /placeholder="wiki\.html"/);
	});

	// The field of "Wiki filename".
	const nameField = html => /<span>Wiki filename<\/span><input/.test(html);

	test('settings: in the folder, a known wiki file is shown, and "Change" opens its field', () => {
		for (const [name, file] of [['folder-only', 'wiki.html'], ['ready-folder-nameless', 'notes.html'], ['choose-folder-disk', 'demo2.html'], ['choose-folder-android', 'notes.html'], ['choose-folder-website-named', 'demo.html']]) {
			const { settings, settingsHtml, settingsButtons } = variant(name);
			assert.match(settings, new RegExp('Wiki filename ' + file.replace('.', '\\.') + ' ?Change'), name);
			assert.ok(settingsButtons.includes('Change'), name);
			assert.equal(nameField(settingsHtml), false, name);
			assert.doesNotMatch(settings, /Empty:|A new name applies/, name);
		}
		// No name known yet, a name set, or "Change" clicked: the field.
		for (const name of ['choose-folder-web', 'choose-folder-nameless', 'choose-folder-named', 'no-html-name', 'folder-editing']) {
			const { settings, settingsHtml, settingsButtons } = variant(name);
			assert.ok(nameField(settingsHtml), name);
			assert.match(settings, /Wiki filename/, name);
			assert.match(settings, /A new name applies from the next save/, name);
			assert.ok(!settingsButtons.includes('Change'), name);
		}
		assert.match(variant('folder-editing').settings, /Empty: named after the wiki's title, wiki\.html ?\./);
		assert.match(variant('folder-editing').settingsHtml, /placeholder="wiki\.html"/);
	});

	test('a note of one sentence ends without a full stop, as hints do in the control panel', () => {
		assert.match(variant('choose').settings, /The first save asks for it(?! ?\.)/);
		assert.match(variant('ready').settings, /The next save asks again(?! ?\.)/);
		assert.match(variant('ready').settings, /Details in the readme(?! ?\.)/);
	});

	// Chrome keeps "Allow on every visit" over http(s), but not for a page opened from disk: access
	// ends with its tab.
	test('access asked again: "Allow on every visit" is suggested over http(s) only', () => {
		assert.match(variant('allow').dialog, /Your browser needs permission to save to wiki\.html ?\. Select "Allow on every visit" to stop it asking\./);
		assert.match(variant('allow').dialogHtml, /<\/code>\. Select/);
		assert.match(variant('allow-disk').dialogHtml, /<\/code>\. It asks/);
		assert.match(variant('allow').settings, /Select "Allow on every visit" to stop your browser asking(?! ?\.)/);
		const disk = variant('allow-disk');
		assert.doesNotMatch(disk.dialog + disk.settings, /Select "Allow on every visit"/);
		assert.match(disk.dialog, /Your browser needs permission to save to wiki\.html ?\. It asks again on each visit to a page opened from disk, even after "Allow on every visit"\./);
		assert.match(disk.settings, /Your browser asks again on each visit to a page opened from disk, even after "Allow on every visit"(?! ?\.)/);
		assert.doesNotMatch(variant('allow').dialog + variant('allow').settings, /each visit/);
	});

	test('settings: the labels are short and use TiddlyWiki\'s words', () => {
		assert.match(variant('choose-folder-web').settings, /Wiki filename/);
		assert.match(variant('ready').settings, /Show the dialog when the wiki opens(?! and)/);
	});

	test('the readme uses the same verbs as the interface', () => {
		const readme = wiki.readme.html.replace(/&quot;/g, '"');
		assert.match(readme, /select "Allow on every visit"/);
		assert.match(readme, /does not keep "Allow on every visit" for a page opened from disk/);
		assert.match(readme, /enable "Remember the wiki file between visits"/);
		assert.doesNotMatch(readme, /\b(tick|pick)\b/);
		assert.match(readme, /With "The folder that holds it", saving asks for the folder/);
		assert.match(readme, /With "Keep backups", shown once the folder is selected/);
	});

	test('settings, error: the error and a way to try again', () => {
		const { settings, settingsButtons } = variant('error');
		assert.match(settings, /The last save failed: Disk full/);
		assert.ok(settingsButtons.includes('Try again'), settingsButtons);
	});

	test('settings, unsupported browser and plugin turned off: explained, without file actions', () => {
		assert.match(variant('unsupported').settings, /This browser cannot save to files directly/);
		assert.match(variant('off').settings, /Disabled: TiddlyWiki uses its other savers/);
		assert.match(variant('copy').settings, /A copy of the wiki, opened from a backup/);
		assert.match(variant('copy').settings, /The plugin does not save it: saving downloads it, as TiddlyWiki does on its own\./);
		assert.doesNotMatch(variant('copy').settings, /Save with this plugin/, 'no settings to offer in a copy');
	});

	test('settings, a backup opened from disk whose images are in files/: where they show', () => {
		// A copy opens no dialog: the status says it, in the settings and those of the companion.
		const NOTE = /Images moved out of the wiki show when this backup is opened in the loader(?!\.)/;
		assert.match(variant('copy-disk-files').settings, NOTE);
		for (const name of ['copy', 'copy-disk', 'copy-disk-elsewhere', 'copy-web-files']) {
			assert.doesNotMatch(variant(name).settings, NOTE, name);
		}
		assert.equal(variant('copy-disk').settings, variant('copy').settings, 'nothing else changes');
		for (const name of ['unsupported', 'off', 'copy']) {
			const { settingsButtons } = variant(name);
			for (const label of ['Choose the wiki file', 'Choose a different file', 'Forget the file']) {
				assert.ok(!settingsButtons.includes(label), name + ': ' + label);
			}
		}
	});

	test('the dialog is marked so the saver does not open it twice', () => {
		assert.ok(wiki, 'no plugin file to load');
		assert.match(wiki.dialog.html, /class="[^"]*tc-nativesaver-dialog/);
	});

	test('the buttons of the action macro close the dialog first, and only there', () => {
		assert.ok(wiki, 'no plugin file to load');
		assert.deepEqual(wiki.actionMacro, {
			dialog: { label: 'Label', received: ['tm-close-tiddler', 'ns-test'] },
			settings: { label: 'Label', received: ['ns-test'] }
		});
	});

	test('the stylesheet is applied and uses the wiki palette', () => {
		assert.ok(wiki, 'no plugin file to load');
		assert.ok(wiki.stylesheet, 'no stylesheet tagged $:/tags/Stylesheet');
		assert.match(wiki.stylesheet.text, /<<colour /);
		assert.doesNotMatch(wiki.stylesheet.text, /#[0-9a-f]{3,6}\b/i, 'colours come from the palette');
		assert.match(wiki.stylesheet.css, /\.tc-nativesaver-status/);
	});

	test('settings: saving options are grouped, and backups are the same checkbox as in the dialog, in the folder', () => {
		const headings = html => [...html.matchAll(/<h3[^>]*>([^<]*)<\/h3>/g)].map(match => match[1]);
		assert.deepEqual(headings(variant('ready').settingsHtml), ['Saving', 'Remembered File', 'Help']);
		const backups = name => /<input[^>]*type="checkbox"[^>]*>(?=\s*<span[^>]*>\s*Keep backups)/.exec(variant(name).settingsHtml);
		for (const [name, checked] of [['folder-only', false], ['choose-folder-web', true]]) {
			const box = backups(name);
			assert.ok(box, name + ': no "Keep backups" checkbox');
			assert.equal(/\bchecked\b/.test(box[0]), checked, name);
			assert.equal(variant(name).settingsHtml.match(/type="radio"/g).length, 2, name + ': the file or the folder');
			assert.doesNotMatch(variant(name).settingsHtml, /<select|<fieldset/, name);
			assert.doesNotMatch(variant(name).settings, /Save as|One file/, name);
		}
		assert.match(variant('choose-folder-web').dialog, /Keep backups/, 'the same label in the dialog');
	});

	test('every save of the wiki carries a new revision mark, added the TiddlyWiki way', () => {
		assert.ok(wiki, 'no plugin file to load');
		assert.ok(wiki.markTiddler, 'no plugin tiddler tagged $:/tags/RawMarkupWikified/TopHead');
		const mark = /\n<meta name="tw-nativesaver-revision" content="(\d{17})">\n/;
		const [first, second] = wiki.savedHeads.map(head => ({ head, match: mark.exec(head) }));
		assert.ok(first.match, 'no mark on its own line in the saved HTML: ' + first.head.slice(0, 500));
		assert.ok(first.head.indexOf('charset=utf-8') < first.match.index, 'after the charset');
		assert.ok(first.match.index < 1024, 'in the first 1024 bytes');
		assert.ok(first.match.index < first.head.indexOf('<meta name="generator"'), 'at the top of <head>');
		assert.ok(second.match && second.match[1] !== first.match[1], 'a new value on each save');
	});

	test('the mark comes first in <head>, before other tiddlers added there', () => {
		assert.ok(wiki, 'no plugin file to load');
		const head = wiki.savedHeadWithOther;
		assert.ok(head.includes('<meta name="aaa-first">'), 'the other tiddler is in the saved HTML');
		assert.ok(head.indexOf('tw-nativesaver-revision') < head.indexOf('<meta name="aaa-first">'), head.slice(0, 600));
	});

	test('the settings tab of the plugin page shows the status and the settings', () => {
		assert.ok(wiki, 'no plugin file to load');
		const { html, undefinedWidget } = wiki.settingsTab;
		assert.equal(undefinedWidget, false);
		assert.match(html, /class="tc-nativesaver-status /);
		assert.match(html, /Save with this plugin/);
		assert.doesNotMatch(html, /No information found/i, 'TiddlyWiki found no tiddler for the tab');
		// TiddlyWiki's tab template wraps every tab in a paragraph (the readme too); inside it,
		// the settings have none around their blocks.
		const settings = html.slice(html.indexOf('<div class="tc-nativesaver">'));
		assert.doesNotMatch(settings, /<p>\s*<div/, 'a div in a paragraph');
	});

	test('TiddlyWiki finds the plugin\'s library among its plugin libraries', () => {
		assert.ok(wiki, 'no plugin file to load');
		assert.deepEqual(wiki.pluginLibraries, ['$:/plugins/slaymaker1907/browser-nativesaver/library']);
	});

	test('the plugin page has readme, settings and license tabs, and the readme renders', () => {
		assert.ok(wiki, 'no plugin file to load');
		assert.deepEqual(wiki.pluginList, ['readme', 'settings', 'license']);
		assert.ok(wiki.shadowTiddlers.includes('$:/plugins/slaymaker1907/browser-nativesaver/license'));
		assert.equal(wiki.readme.undefinedWidget, false);
		assert.match(wiki.readme.html, /When the file was changed elsewhere/);
	});

	test('settings: "Keep open tabs in sync" is offered over http(s) only, enabled by default', () => {
		for (const name of ['ready', 'choose', 'allow', 'conflict']) {
			const { settings, settingsHtml } = variant(name);
			assert.match(settings, /Keep open tabs in sync/, name);
			assert.match(settings, /Shares tiddler edits, open drafts and saves across tabs of this wiki(?! ?\.)/, name);
			const box = /<input[^>]*type="checkbox"[^>]*>(?=\s*<span[^>]*>\s*Keep open tabs in sync)/.exec(settingsHtml);
			assert.ok(box && /\bchecked\b/.test(box[0]), name + ': enabled by default');
		}
		for (const name of ['ready-disk', 'choose-disk', 'allow-disk', 'off', 'unsupported', 'copy']) {
			assert.doesNotMatch(variant(name).settings, /Keep open tabs in sync/, name);
		}
	});

	test('open tabs notices: show on tiddlers edited elsewhere and above the story when a reload is needed', () => {
		const { viewClean, viewEditing, otherEditing, editEditing, storyClean, storyReload, storyReloadFile, storyPassword, storyPasswordFile } = wiki.tabNotices;
		assert.doesNotMatch(viewClean, /tc-nativesaver-tab-notice/);
		assert.equal(otherEditing, viewClean.replace(/Kept/g, 'Other').replace('hello', 'world'));
		assert.match(viewEditing, /<div class="tc-nativesaver-tab-notice" role="status">Being edited in another tab<\/div>/);
		assert.match(editEditing, /<div class="tc-nativesaver-tab-notice" role="status">Being edited in another tab<\/div>/);
		assert.doesNotMatch(viewEditing + editEditing, /<p>\s*<div class="tc-nativesaver-tab-notice/);
		assert.doesNotMatch(storyClean, /tc-nativesaver-tab-notice/);
		assert.match(storyReload, /class="tc-nativesaver-tab-notice tc-nativesaver-tab-reload" role="status"/);
		assert.match(storyReload, /A plugin or script was saved in another tab\./);
		assert.match(storyReload, /<button[^>]*>Reload<\/button>/);
		assert.doesNotMatch(storyReload, /<p>\s*<div/);
		assert.match(storyReloadFile, /A plugin or script was saved in another tab\. Open <code>my-wiki\.html<\/code> with Ctrl\+O/);
		assert.doesNotMatch(storyReloadFile, /<button[^>]*>Reload<\/button>/);
		assert.doesNotMatch(storyReloadFile, /<p>\s*<div/);
		// Another tab saved the wiki with another password, or without one.
		assert.match(storyPassword, /<span>The password was changed in another tab\.<\/span> <button[^>]*>Reload<\/button>/);
		assert.doesNotMatch(storyPassword, /plugin or script/);
		assert.match(storyPasswordFile, /The password was changed in another tab\. Open <code>my-wiki\.html<\/code> with Ctrl\+O/);
		assert.doesNotMatch(storyPasswordFile, /<button[^>]*>Reload<\/button>|plugin or script/);
		assert.match(wiki.stylesheet.css, /\.tc-nativesaver-tab-notice/);
	});
});
