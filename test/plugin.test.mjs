import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLUGIN } from './harness.mjs';
import { readTid, buildPlugin, pluginFileText, writePluginFile, SAVER, FILES, TIDDLERS, PLUGINS } from '../scripts/plugin-files.mjs';

const src = name => new URL('../src/' + name, import.meta.url);
const COMPANION = '$:/plugins/theophile.dev/nativesaver-files';
const TIDDLER_FILES = '$:/plugins/theophile.dev/nativesaver-tiddlers';
// The settings page, with the tiddlers it shows (it is split to render without stray paragraphs).
const settingsText = () => ['settings.tid', 'ui-state.tid', 'ui-settings.tid', 'ui-status.tid'].map(name => readTid(src(name)).text).join('\n');

describe('plugin sources', () => {
	test('the saver\'s .ts and .tid files end every line with CRLF', () => {
		for (const name of readdirSync(src('.')).filter(name => /\.(ts|tid)$/.test(name))) {
			const text = readFileSync(src(name), 'utf8');
			assert.doesNotMatch(text, /\r(?!\n)|(?<!\r)\n/, name);
			assert.ok(text.endsWith('\r\n') || !text.endsWith('\r'), name + ' ends with a carriage return alone');
		}
	});

	test('the settings page has no inline onclick handler ($button ignores it)', () => {
		assert.doesNotMatch(settingsText(), /onclick=/);
	});

	test('the "Check consistency?" checkbox defaults to the same value as the shipped setting', () => {
		const shipped = readTid(src('settings-data.tid')).fields['check-consistency?'];
		const checkbox = settingsText().match(/field="check-consistency\?"[^>]*default="(\w+)"/);
		assert.ok(checkbox, 'checkbox not found');
		assert.equal(checkbox[1], shipped);
	});

	test('every setting the settings page and the dialog edit is shipped, with the value they show by default', () => {
		// The saver reads a setting a settings tiddler leaves out from the shipped one: the page
		// and the dialog have to show the same.
		const shipped = readTid(src('settings-data.tid')).fields;
		const text = ['ui-settings.tid', 'ui-dialog.tid'].map(name => readTid(src(name)).text).join('\n');
		const edited = [...text.matchAll(/<\$(checkbox|edit-text) tiddler=<<nativeSaverSettings>> field="([^"]+)"[^>]*>/g)];
		assert.ok(edited.length >= 8, 'found ' + edited.length);
		for (const [tag, widget, field] of edited) {
			const shown = (/ default="([^"]*)"/.exec(tag) || [])[1] ?? '';
			assert.ok(field in shipped, field + ' is not shipped');
			assert.equal(shown, shipped[field], widget + ' ' + field);
		}
	});
});

// The three plugins, with the modules that are not libraries, and the modules of other plugins
// that theirs may ask for, by title.
const SHIPPED = [
	{ plugin: SAVER, title: PLUGIN, types: { saver: 'saver', 'backup-copy': 'saver' }, others: [] },
	{ plugin: FILES, title: COMPANION, types: { uploader: 'uploader', startup: 'startup' }, others: [PLUGIN + '/folder.js'] },
	{ plugin: TIDDLERS, title: TIDDLER_FILES, types: { adaptor: 'syncadaptor', 'manifest-macro': 'macro', password: 'startup' }, others: [PLUGIN + '/folder.js', PLUGIN + '/merge.js'] }
];

for (const { plugin, title: pluginTitle, types, others } of SHIPPED) {
	describe('the JavaScript that ' + plugin.file + ' ships', () => {
		const modules = () => Object.values(buildPlugin(plugin).tiddlers).filter(tiddler => tiddler.type === 'application/javascript');
		const source = name => new URL('../' + plugin.source + name, import.meta.url);
		const sources = readdirSync(source('')).filter(name => name.endsWith('.ts') && !name.endsWith('.d.ts'));

		test('is one module for each source file', () => {
			assert.ok(sources.length > 1, plugin.source + ' has only ' + sources);
			assert.deepEqual(modules().map(tiddler => tiddler.title).sort(), sources.map(name => pluginTitle + '/' + name.replace(/\.ts$/, '.js')).sort());
			for (const module of modules()) {
				const name = module.title.slice(pluginTitle.length + 1).replace(/\.js$/, '');
				assert.equal(module['module-type'], types[name] || 'library', module.title);
			}
			assert.deepEqual(Object.keys(types).filter(name => !sources.includes(name + '.ts')), []);
		});

		test('requires its own modules by relative name, as TiddlyWiki resolves them, and no other but those it names', () => {
			const titles = modules().map(tiddler => tiddler.title);
			for (const module of modules()) {
				for (const [, name] of module.text.matchAll(/\brequire\("([^"]*)"\)/g)) {
					if (others.includes(name)) {
						continue;
					}
					assert.match(name, /^\.\//, module.title + ' requires ' + name);
					assert.ok(titles.includes(pluginTitle + '/' + name.slice(2) + '.js'), module.title + ' requires ' + name);
				}
			}
			for (const other of others) {
				assert.ok(buildPlugin(SAVER).tiddlers[other], 'the saver has no ' + other);
			}
		});

		test('fails with errors: no promise is rejected with a string', () => {
			for (const name of sources) {
				const code = readFileSync(source(name), 'utf8');
				assert.doesNotMatch(code, /Promise\.reject\(/, name + ': an async function throws instead');
				assert.doesNotMatch(code, /reject\([^)]*\|\| "/, name + ': rejects with an Error');
			}
		});

		test('no source file is long: a task reads only the part it touches', () => {
			for (const name of sources) {
				const lines = readFileSync(source(name), 'utf8').split('\n').length;
				assert.ok(lines <= 600, name + ' has ' + lines + ' lines');
			}
		});

		test('keeps its headers, which say what each module is', () => {
			for (const module of modules()) {
				const header = /^\/\*\\\n([\s\S]*?)\n\\\*\/\n/.exec(module.text);
				assert.ok(header, module.title + ' has no /*\\ ... \\*/ header at the top');
				assert.ok(header[1].includes('\ntitle: ' + module.title + '\n') || header[1].startsWith('title: ' + module.title + '\n'), module.title);
			}
		});

		test('carries no other comments: they stay in the source, not in every saved wiki', () => {
			for (const { title, text } of modules()) {
				const code = text.slice(text.indexOf('\\*/') + 3);
				const comments = code.split('\n').filter(line => /^\s*(\/\/|\/\*|\*\s)/.test(line));
				assert.deepEqual(comments.slice(0, 3), [], title + ': ' + comments.length + ' comment lines');
			}
		});
	});
}

describe('the saver module', () => {
	test('says in its header where the commented source is', () => {
		assert.match(buildPlugin().tiddlers[PLUGIN + '/saver.js'].text.split('\\*/')[0], /https:\/\/github\.com\/DesignThinkerer\/TW5-browser-nativesaver/);
	});
});

// TiddlyWiki shows a plugin as "name: description". Their titles stay: wikis and plugins know them.
describe('the names of the three plugins', () => {
	test('say which one saves, and which ones go with it', () => {
		assert.equal(buildPlugin(SAVER).fields.name, 'Native Saver');
		assert.equal(buildPlugin(FILES).fields.name, 'Native Saver Companion');
		assert.equal(buildPlugin(TIDDLERS).fields.name, 'Native Saver Tiddlers');
	});

	test('the saver\'s settings, in the control panel, and its plugin library, in "Get more plugins", have its name', () => {
		const { fields, tiddlers } = buildPlugin(SAVER);
		assert.equal(tiddlers[PLUGIN + '/settings'].caption, fields.name);
		assert.equal(tiddlers[PLUGIN + '/library'].caption, fields.name);
	});

	test('the old names are gone from the plugins, the site, the loader and the demo', () => {
		const file = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
		const texts = {
			'the plugins': PLUGINS.map(plugin => JSON.stringify(buildPlugin(plugin))).join('\n'),
			'the site': file('docs/index.html'),
			'the loader': file('loader/index.html'),
			'the demo': readdirSync(new URL('../demo/tiddlers', import.meta.url)).filter(name => name.endsWith('.tid')).map(name => file('demo/tiddlers/' + name)).join('\n')
		};
		for (const [where, text] of Object.entries(texts)) {
			for (const old of ['Native File System Saver', 'Native Saver Files', 'nativesaver-files plugin']) {
				assert.ok(!text.includes(old), where + ' still name ' + old);
			}
		}
	});
});

describe('the companion plugin', () => {
	const saver = () => buildPlugin(SAVER).fields;
	const companion = () => buildPlugin(FILES);

	test('has the version of the saver, which it needs, and the same oldest TiddlyWiki', () => {
		const { fields } = companion();
		assert.equal(fields.title, COMPANION);
		assert.equal(fields.version, saver().version);
		const written = JSON.parse(readFileSync(new URL('../companion/plugin.info', import.meta.url), 'utf8'));
		assert.equal(written.version, undefined, 'the version is written once, in src/plugin.info');
		assert.equal(fields['core-version'], saver()['core-version']);
		assert.equal(fields.dependents, PLUGIN);
		// As File Uploads' own uploaders: a plugin library lists it under File Uploads.
		assert.equal(fields['parent-plugin'], '$:/plugins/commons/file-uploads');
		assert.equal(fields['plugin-type'], 'plugin');
	});

	test('its description fits on one line and names the model, as the saver\'s does', () => {
		assert.equal(companion().fields.description, 'Moves images into a folder beside the wiki. Made with Claude Fable 5.2 & Opus 5.5');
	});

	test('has readme and settings tabs, and ships its two settings and File Uploads\' two', () => {
		const { fields, tiddlers } = companion();
		assert.equal(fields.list, 'readme settings');
		assert.ok(tiddlers[COMPANION + '/readme'].text.length > 500, 'readme short');
		assert.ok(tiddlers[COMPANION + '/settings']);
		// Outside its own titles: its two settings, File Uploads' two, and the plugin library of
		// File Uploads.
		assert.deepEqual(Object.keys(tiddlers).filter(title => !title.startsWith(COMPANION + '/')).sort(), ['$:/config/fileUploader', '$:/config/fileUploads/uploadsEnabled', '$:/config/nativesaver-files/enabled', '$:/config/nativesaver-files/folder', 'SQPL']);
		// Exactly: File Uploads' button compares the text as it is.
		assert.equal(tiddlers['$:/config/fileUploader'].text, 'nativesaver');
		assert.equal(tiddlers['$:/config/fileUploads/uploadsEnabled'].text, 'no');
		assert.match(tiddlers[COMPANION + '/uploader.js'].text, /exports\.name = "nativesaver";/);
		// No plugin-priority: File Uploads has one, 0, and a plugin with one gets its shadows first.
		assert.equal(fields['plugin-priority'], undefined);
	});

	test('its readme names the two plugins it needs, and what it never does', () => {
		const readme = companion().tiddlers[COMPANION + '/readme'].text;
		assert.match(readme, /''Native Saver''/);
		assert.match(readme, /File Uploads/);
		assert.match(readme, /"Choose the wiki folder"/);
		assert.doesNotMatch(readme, /"Keep backups"/, 'backups are not needed');
		// Set up by the plugin: nothing to select or disable in File Uploads.
		assert.doesNotMatch(readme, /"Toggle file uploads"|"File uploader"/);
		assert.match(readme, /the loader/);
		assert.match(readme, /never replaced/);
		assert.match(readme, /never deleted/);
		assert.match(readme, /Backups do not hold/);
	});

	test('says where File Uploads comes from: in its readme, in README.md and on the site', () => {
		const library = 'https://saqimtiaz.github.io/SQPL/';
		assert.ok(companion().tiddlers[COMPANION + '/readme'].text.includes('[[its author\'s plugin library|' + library + ']]'), 'the readme');
		assert.ok(readFileSync(new URL('../README.md', import.meta.url), 'utf8').includes('[SQ Plugin Library](' + library + ')'), 'README.md');
		assert.ok(readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8').includes('<a href="' + library + '">File Uploads</a>'), 'the site');
	});

	test('says that it comes with the two plugins from "Get more plugins", and names the library it adds as its caption does', () => {
		const { tiddlers } = companion();
		const name = tiddlers.SQPL.caption;
		assert.equal(tiddlers.SQPL.tags, '$:/tags/PluginLibrary');
		const readme = tiddlers[COMPANION + '/readme'].text;
		assert.ok(readme.includes('Installed from "Get more plugins", this plugin comes with both.'), 'the readme');
		assert.ok(readme.includes('which this plugin adds as "' + name + '"'), 'the readme names the library');
		const docs = readFileSync(new URL('../README.md', import.meta.url), 'utf8').replace(/\n/g, ' ');
		assert.ok(docs.includes('installing it installs the three plugins'), 'README.md');
	});

	test('writes its readme as TiddlyWiki writes its own interface', () => {
		const readme = companion().tiddlers[COMPANION + '/readme'].text;
		assert.doesNotMatch(readme, /Control Panel/, 'the core writes "control panel"');
		assert.match(readme, /selects ''nativesaver''/, 'a value to recognise is in bold');
		assert.doesNotMatch(readme, /\b(can't|don't|doesn't|won't|isn't)\b|\bi\.e\.|\betc\b|…|—/);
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
		const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
		assert.equal(scripts.compile, 'tsc && tsc -p companion && tsc -p tiddler-files', 'the saver, its companion, then tiddler-files');
		// Node applies --test-timeout to each test file as a whole, not only to each test: the Chrome
		// tests take up to a minute on GitHub, so a file has three.
		assert.equal(scripts.test, 'npm run compile && node --test --test-timeout=180000 test/*.test.mjs');
		assert.equal(scripts.build, 'npm run compile && node scripts/plugin-files.mjs build');
	});

	test('the build writes each plugin file where it is told', () => {
		for (const plugin of PLUGINS) {
			const file = join(mkdtempSync(join(tmpdir(), 'nativesaver-build-')), 'plugin.json');
			writePluginFile(file, plugin);
			assert.equal(readFileSync(file, 'utf8'), pluginFileText(plugin));
			assert.equal(JSON.parse(readFileSync(file, 'utf8')).length, 1, 'one tiddler: the plugin');
		}
		assert.equal(new Set(PLUGINS.map(plugin => pluginFileText(plugin))).size, 3);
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
				// CHANGELOG.md names them when saying what replaced them; the docs do not.
				assert.ok(!text.includes(gone), 'still names: ' + gone);
			}
		}
	});

	test('README.md opens with what the three parts do, in the site\'s order, with a link to each, then the loader first', () => {
		const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
		const sections = [...readme.matchAll(/^# (.*)$/gm)].map(match => match[1]);
		assert.deepEqual(sections, ['TW5-browser-nativesaver', 'Opening wikis in the loader', 'The plugin', 'Moving images out of the wiki', 'Saving each tiddler to a file', 'Roadmap', 'Development']);
		const opening = readme.split('\n# ')[0].replace(/\n/g, ' ');
		assert.match(opening, /^# TW5-browser-nativesaver {2}Native Saver saves a TiddlyWiki straight to its file\./, 'what it does comes first');
		for (const anchor of ['#opening-wikis-in-the-loader', '#the-plugin', '#moving-images-out-of-the-wiki', '#saving-each-tiddler-to-a-file']) {
			assert.ok(opening.includes('](' + anchor + ')'), 'no link to ' + anchor);
		}
		assert.ok(opening.indexOf('The loader') < opening.indexOf('The plugin') && opening.indexOf('The plugin') < opening.indexOf('The companion'), 'the site\'s order');
		assert.ok(opening.indexOf('The companion') < opening.indexOf('An experimental plugin, Native Saver Tiddlers'), 'the experimental plugin after the three parts');
		assert.ok(opening.indexOf('straight to its file') < opening.indexOf('fork of'), 'the history comes after');
		// The plugin's normal use, then its special cases, apart.
		const plugin = readme.split('\n# The plugin\n')[1].split('\n# ')[0];
		const subsections = [...plugin.matchAll(/^## (.*)$/gm)].map(match => match[1]);
		assert.deepEqual(subsections, ['Installing', 'Using it', 'Remembering the file', 'The wiki\'s folder', 'Backups', 'Special cases', 'Other servers that take PUT']);
		assert.doesNotMatch(plugin.split('\n## Using it\n')[1].split('\n## ')[0], /Two tabs|from a website|Android/, 'special cases in the normal flow');
		assert.match(plugin.split('\n## Special cases\n')[1], /Two tabs[\s\S]*from a website[\s\S]*Android/);
	});

	test('the description fits on one line and, with both readmes, says the fork was made with Claude Fable 5.2 & Opus 5.5', () => {
		const { fields, tiddlers } = built();
		assert.equal(fields.description, 'Saves the wiki to its file, in Chrome and Edge. Made with Claude Fable 5.2 & Opus 5.5');
		const sentence = /This fork was made with Claude Fable 5\.2 & Opus 5\.5, guided and tested by its maintainer\./;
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

	test('the settings and the dialog show the same choice of the file or the folder, and of backups', () => {
		const SAVE_TO = '{{$:/plugins/slaymaker1907/browser-nativesaver/ui/save-to}}';
		for (const name of ['ui-settings.tid', 'ui-dialog.tid']) {
			assert.ok(readTid(src(name)).text.includes(SAVE_TO), name);
			assert.doesNotMatch(readTid(src(name)).text, /field="save-style"/, name + ': only through the shared tiddler');
		}
		const text = readTid(src('ui-save-to.tid')).text;
		const radios = text.split('\n').filter(line => line.includes('<$radio ') && line.includes('field="save-style"'));
		assert.equal(radios.length, 2);
		assert.match(radios[0], /value="single-file" default="single-file"> The wiki file</);
		// Selected in both folder modes, with backups or not.
		assert.ok(radios[1].includes('value={{{ [<nativeSaverSettings>get[save-style]match[single-file-version-backup]] ~[[single-file-folder]] }}} default="single-file"> The folder that holds it<'), radios[1]);
		const box = text.match(/field="save-style" checked="([^"]*)" unchecked="([^"]*)" default="([^"]*)">([^<]*)<\/\$checkbox>/);
		assert.ok(box, 'no backups checkbox');
		assert.deepEqual(box.slice(1), ['single-file-version-backup', 'single-file-folder', 'single-file', ' Keep backups']);
	});

	test('the folder\'s button, with the file only, asks for the folder and leaves "Save to" to the saver', () => {
		const text = readTid(src('ui-folder-view.tid')).text;
		const button = text.match(/<\$button [^>]*actions="""(.*?)"""[^>]*>Choose the wiki folder<\/\$button>/);
		assert.ok(button, 'button not found');
		// "Save to" set here would stay on the folder when the picker is cancelled.
		assert.equal(button[1], '<$action-sendmessage $message="ns-choose-folder"/>');
	});

	test('"Change" beside the wiki file opens its field', () => {
		const button = settingsText().match(/<\$button [^>]*actions="""(.*?)"""[^>]*>Change<\/\$button>/);
		assert.ok(button, 'button not found');
		assert.equal(button[1], '<$action-setfield $tiddler="$:/temp/plugins/slaymaker1907/browser-nativesaver/edit-file-name" text="yes"/>');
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

	test('offers to compress backups, enabled by default as shipped, after the other backup settings', () => {
		assert.equal(readTid(src('settings-data.tid')).fields['compress-backups?'], 'yes');
		const text = settingsText();
		const box = text.match(/<\$checkbox tiddler=<<nativeSaverSettings>> field="compress-backups\?" checked="yes" unchecked="no" default="yes"> Compress backups<\/\$checkbox>/);
		assert.ok(box, 'no checkbox for compress-backups?');
		assert.ok(box.index > text.indexOf('field="minutes-between-backups"'), 'after "Minutes between backups"');
		assert.ok(text.indexOf('About 4 times smaller. A compressed backup opens in a browser, not in a text editor.', box.index) > box.index, 'its note');
		const block = text.slice(text.indexOf('<$list filter="[<backups>match[yes]]"'), text.indexOf('field="minutes-between-backups"'));
		assert.ok(block.includes('field="backups-to-keep"'), 'shown with the other backup settings, only with backups');
	});

	test('shows the saver status', () => {
		assert.match(settingsText(), /\$:\/temp\/plugins\/slaymaker1907\/browser-nativesaver\/status/);
	});
});

describe('Reload button', () => {
	test('sends TiddlyWiki\'s own tm-browser-refresh message, in the conflict text the dialog and the status panel share', () => {
		assert.match(readTid(src('ui-conflict.tid')).text, /<\$button message="tm-browser-refresh">Reload<\/\$button>/);
	});
});

describe('the templates', () => {
	// The settings, the status, the dialog, its title and footer, and the folder for other plugins
	// all show the same state: it is derived once, in ui/state, which shows the view named by
	// nativeSaverView. So are the action macro, and the text of a conflict.
	const templates = () => readdirSync(src('.')).filter(name => name.endsWith('.tid')).map(name => readTid(src(name)).text).join('\n');
	test('derive the state once, define the action macro once, and write the conflict once', () => {
		for (const [what, piece] of [['the state', 'get[enable-saver?]match[no]then[off]'], ['the action macro', '\\define action('], ['the conflict', 'Your saved version is in']]) {
			assert.equal(templates().split(piece).length - 1, 1, what);
		}
	});

	test('every view is shown through ui/state, with its own variable naming it', () => {
		const state = '<$transclude tiddler="$:/plugins/slaymaker1907/browser-nativesaver/ui/state" mode="inline"/>';
		const views = {
			'settings.tid': ['ui/settings'], 'dialog.tid': ['dialog/title', 'dialog/footer', 'ui/dialog'], 'ui-folder.tid': ['ui/folder/view']
		};
		for (const [name, shown] of Object.entries(views)) {
			const text = readTid(src(name)).text + '\n' + Object.values(readTid(src(name)).fields).join('\n');
			assert.equal(text.split(state).length - 1, shown.length, name);
			for (const view of shown) {
				assert.ok(text.includes('nativeSaverView="$:/plugins/slaymaker1907/browser-nativesaver/' + view + '"'), name + ' shows ' + view);
			}
		}
		// The dialog's buttons close it first.
		assert.match(readTid(src('dialog.tid')).text, /nativeSaverView="[^"]*\/ui\/dialog" nativeSaverClose="yes"/);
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
