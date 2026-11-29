import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLUGIN } from './harness.mjs';
import { readTid, buildPlugin, pluginFileText, writePluginFile } from '../scripts/plugin-files.mjs';

const src = name => new URL('../src/' + name, import.meta.url);
// The settings page, with the tiddlers it shows (it is split to render without stray paragraphs).
const settingsText = () => ['settings.tid', 'ui-settings.tid', 'ui-status.tid'].map(name => readTid(src(name)).text).join('\n');

describe('plugin sources', () => {
	test('the settings page has no inline onclick handler ($button ignores it)', () => {
		assert.doesNotMatch(settingsText(), /onclick=/);
	});

	test('the "Check consistency?" checkbox defaults to the same value as the shipped setting', () => {
		const shipped = readTid(src('settings-data.tid')).fields['check-consistency?'];
		const checkbox = settingsText().match(/field="check-consistency\?"[^>]*default="(\w+)"/);
		assert.ok(checkbox, 'checkbox not found');
		assert.equal(checkbox[1], shipped);
	});
});

describe('the JavaScript the plugin ships', () => {
	const modules = () => Object.values(buildPlugin().tiddlers).filter(tiddler => tiddler.type === 'application/javascript');
	const sources = readdirSync(src('')).filter(name => name.endsWith('.ts'));

	test('is one module for each source file: the saver, and the libraries it is split into', () => {
		assert.ok(sources.length > 1, 'src/ has only ' + sources);
		assert.deepEqual(modules().map(tiddler => tiddler.title).sort(), sources.map(name => PLUGIN + '/' + name.replace(/\.ts$/, '.js')).sort());
		for (const module of modules()) {
			assert.equal(module['module-type'], module.title === PLUGIN + '/saver.js' ? 'saver' : 'library', module.title);
		}
	});

	test('requires only modules of the plugin, by relative name as TiddlyWiki resolves them', () => {
		const titles = modules().map(tiddler => tiddler.title);
		for (const module of modules()) {
			for (const [, name] of module.text.matchAll(/\brequire\("([^"]*)"\)/g)) {
				assert.match(name, /^\.\//, module.title + ' requires ' + name);
				assert.ok(titles.includes(PLUGIN + '/' + name.slice(2) + '.js'), module.title + ' requires ' + name);
			}
		}
	});

	test('no source file is long: a task reads only the part it touches', () => {
		for (const name of sources) {
			const lines = readFileSync(src(name), 'utf8').split('\n').length;
			assert.ok(lines <= 600, name + ' has ' + lines + ' lines');
		}
	});

	test('keeps its headers, which say what each module is, and where the commented source is', () => {
		for (const module of modules()) {
			const header = /^\/\*\\\n([\s\S]*?)\n\\\*\/\n/.exec(module.text);
			assert.ok(header, module.title + ' has no /*\\ ... \\*/ header at the top');
			assert.ok(header[1].includes('\ntitle: ' + module.title + '\n') || header[1].startsWith('title: ' + module.title + '\n'), module.title);
		}
		assert.match(modules().find(module => module['module-type'] === 'saver').text, /https:\/\/github\.com\/DesignThinkerer\/TW5-browser-nativesaver/);
	});

	test('carries no other comments: they stay in the source, not in every saved wiki', () => {
		for (const { title, text } of modules()) {
			const code = text.slice(text.indexOf('\\*/') + 3);
			const comments = code.split('\n').filter(line => /^\s*(\/\/|\/\*|\*\s)/.test(line));
			assert.deepEqual(comments.slice(0, 3), [], title + ': ' + comments.length + ' comment lines');
		}
	});
});

describe('the tests', () => {
	// `npm test` compiles build/ once, then the test files run side by side and load it. One that
	// compiled again would rewrite the files another is reading.
	test('never compile or build while they run', () => {
		const folder = new URL('./', import.meta.url);
		for (const name of readdirSync(folder).filter(name => /\.(mjs|cjs)$/.test(name))) {
			const source = readFileSync(new URL(name, folder), 'utf8');
			assert.doesNotMatch(source, /execFileSync\(\s*'(npm|npx|tsc)'/, name + ' runs npm or tsc');
		}
		assert.equal(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts.build, 'tsc && node scripts/plugin-files.mjs build');
	});

	test('the build writes the plugin file where it is told', () => {
		const file = join(mkdtempSync(join(tmpdir(), 'nativesaver-build-')), 'plugin.json');
		writePluginFile(file);
		assert.equal(readFileSync(file, 'utf8'), pluginFileText());
	});
});

describe('plugin documentation and settings text', () => {
	const built = () => buildPlugin();

	test('has readme, settings and license tabs', () => {
		const { fields, tiddlers } = built();
		assert.equal(fields.list, 'readme settings license');
		assert.ok(tiddlers[PLUGIN + '/settings'], 'no settings tiddler for the tab');
		assert.ok(tiddlers[PLUGIN + '/readme']?.text.length > 500, 'readme missing or short');
		assert.match(tiddlers[PLUGIN + '/license']?.text || '', /MIT License/);
	});

	test('the readme explains the buttons, and the docs no longer name removed ones', () => {
		// The rendering tests (tiddlywiki.test.mjs) check that these labels are on the buttons.
		const docs = [readTid(src('readme.tid')).text, readFileSync(new URL('../README.md', import.meta.url), 'utf8')];
		const readme = docs[0];
		assert.match(readme, /''settings'' tab/, 'the readme does not point to the settings tab');
		for (const label of ['Choose the wiki file', 'Choose a different file', 'Forget the file', 'Allow saving', 'Save to a different file']) {
			assert.ok(readme.includes(label), 'the readme does not explain: ' + label);
		}
		for (const text of docs) {
			for (const gone of ['Reset file save location', 'Single file with versioned backups', 'welcome dialog', 'One file, with backups', 'Wiki file name']) {
				// README.md's change log names them when saying what replaced them.
				const current = text.split(/^# Changes/m)[0];
				assert.ok(!current.includes(gone), 'still names: ' + gone);
			}
		}
	});

	test('the description fits on one line and, with both readmes, says the fork was made with Claude Fable 5.2', () => {
		const { fields, tiddlers } = built();
		assert.equal(fields.description, 'Saves to disk. Made with Claude Fable 5.2');
		const sentence = /This fork was made with Claude Fable 5\.2, guided and tested by its maintainer\./;
		assert.match(tiddlers[PLUGIN + '/readme'].text, sentence);
		assert.match(tiddlers[PLUGIN + '/readme'].text, /Original plugin by Dyllon Gagnier\./);
		assert.match(readFileSync(new URL('../README.md', import.meta.url), 'utf8').replace(/\n/g, ' '), sentence);
	});

	test('explains in plain words what the IndexedDB option does and its risk', () => {
		const text = settingsText();
		const label = text.match(/field="allow-indexedDB\?"[^>]*>([^<]*)<\/\$checkbox>/);
		assert.ok(label, 'checkbox not found');
		assert.match(label[1], /remember/i);
		assert.match(text, /any HTML file/i);
		// The dialog offers the same setting, under the same name.
		const inDialog = readTid(src('ui-dialog.tid')).text.match(/field="allow-indexedDB\?"[^>]*>([^<]*)<\/\$checkbox>/);
		assert.ok(inDialog, 'checkbox not found in the dialog');
		assert.equal(inDialog[1], label[1]);
	});

	test('the settings and the dialog turn backups on and off with the same checkbox', () => {
		const box = name => readTid(src(name)).text.match(/field="save-style" checked="([^"]*)" unchecked="([^"]*)" default="([^"]*)">([^<]*)<\/\$checkbox>/);
		const [settings, dialog] = [box('ui-settings.tid'), box('ui-dialog.tid')];
		assert.ok(settings, 'checkbox not found in the settings');
		assert.ok(dialog, 'checkbox not found in the dialog');
		assert.deepEqual(settings.slice(1), ['single-file-version-backup', 'single-file', 'single-file', ' Keep backups']);
		assert.deepEqual(dialog.slice(1), settings.slice(1));
	});

	test('warns that versioned backups give access to the whole folder', () => {
		assert.match(settingsText(), /whole folder/i);
	});

	test('offers the number of backups to keep, matching the shipped default', () => {
		const shipped = readTid(src('settings-data.tid')).fields['backups-to-keep'];
		assert.equal(shipped, '20');
		const input = settingsText().match(/<\$edit-text [^\n]*field="backups-to-keep"[^\n]*/);
		assert.ok(input, 'no input for backups-to-keep');
		assert.match(input[0], /default="20"/);
	});

	test('shows the saver status', () => {
		assert.match(settingsText(), /\$:\/temp\/plugins\/slaymaker1907\/browser-nativesaver\/status/);
	});
});

describe('Reload button', () => {
	test('sends TiddlyWiki\'s own tm-browser-refresh message, in the dialog and the status panel', () => {
		for (const name of ['ui-dialog.tid', 'ui-status.tid']) {
			assert.match(readTid(src(name)).text, /<\$button message="tm-browser-refresh">Reload<\/\$button>/, name);
		}
	});
});

describe('package.json', () => {
	const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
	const info = JSON.parse(readFileSync(src('plugin.info'), 'utf8'));

	test('has the same version as the plugin', () => {
		assert.equal(pkg.version, info.version);
	});

	test('describes this fork', () => {
		assert.equal(pkg.name, 'tw5-browser-nativesaver');
		assert.equal(pkg.repository.url, 'git+https://github.com/DesignThinkerer/TW5-browser-nativesaver.git');
		assert.equal(pkg.homepage, 'https://github.com/DesignThinkerer/TW5-browser-nativesaver#readme');
		assert.equal(pkg.bugs.url, 'https://github.com/DesignThinkerer/TW5-browser-nativesaver/issues');
		assert.doesNotMatch(pkg.description, /subtree/);
	});
});
