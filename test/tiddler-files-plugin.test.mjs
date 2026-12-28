// The tiddler files plugin as it is built and released: its fields, its settings and its readme,
// then loaded into TiddlyWiki on Node.js, current and oldest supported, with Native Saver and
// without it.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLUGIN } from './harness.mjs';
import { buildPlugin, distFile, docsFile, pluginFileText, PLUGINS, SAVER, TIDDLERS } from '../scripts/plugin-files.mjs';
import { CORES, ENABLED_CONFIG, LOAD_FILES_STATE } from './tiddler-files-rig.mjs';

const require = createRequire(import.meta.url);
const P = '$:/plugins/theophile.dev/nativesaver-tiddlers';
const STATE = '$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state';

describe('the tiddler files plugin', () => {
	const saver = () => buildPlugin(SAVER).fields;
	const plugin = () => buildPlugin(TIDDLERS);

	test('has the version of the saver, which it needs, and the same oldest TiddlyWiki', () => {
		const { fields } = plugin();
		assert.equal(fields.title, P);
		assert.equal(fields.name, 'Native Saver Tiddlers');
		assert.equal(fields.version, saver().version);
		const written = JSON.parse(readFileSync(new URL('../tiddler-files/plugin.info', import.meta.url), 'utf8'));
		assert.equal(written.version, undefined, 'the version is written once, in src/plugin.info');
		assert.equal(fields['core-version'], saver()['core-version']);
		assert.equal(fields.dependents, PLUGIN);
		assert.equal(fields['plugin-type'], 'plugin');
		assert.equal(fields['parent-plugin'], undefined, 'it is no sub-plugin');
	});

	test('its description fits on one line, says that it is experimental, and names the model, as the saver\'s does', () => {
		const { fields } = plugin();
		assert.equal(fields.description, 'Saves each tiddler to a file of its own. Experimental. Made with Claude Fable 5.2 & Opus 5.5');
		// TiddlyWiki 5.3.7 and later show it as a mark beside the plugin's name.
		assert.equal(fields.stability, 'STABILITY_1_EXPERIMENTAL');
	});

	test('has readme and settings tabs, and ships its setting, not selected, and the tiddler that writes the manifest', () => {
		const { fields, tiddlers } = plugin();
		assert.equal(fields.list, 'readme settings');
		assert.ok(tiddlers[P + '/readme'].text.length > 500, 'readme short');
		assert.ok(tiddlers[P + '/settings']);
		assert.equal(tiddlers[P + '/manifest'].tags, '$:/tags/RawMarkupWikified');
		assert.deepEqual(Object.keys(tiddlers).filter(title => !title.startsWith(P + '/')), [ENABLED_CONFIG]);
		assert.equal(tiddlers[ENABLED_CONFIG].text, 'no');
	});

	test('is one of the plugins the build writes, with a file for the site and one for a release', () => {
		assert.ok(PLUGINS.includes(TIDDLERS));
		assert.ok(distFile(TIDDLERS).endsWith('/dist/$__plugins_theophile.dev_nativesaver-tiddlers.json'));
		assert.ok(docsFile(TIDDLERS).endsWith('/docs/nativesaver-tiddlers.json'));
		const file = JSON.parse(pluginFileText(TIDDLERS));
		assert.equal(file.length, 1);
		assert.equal(file[0].title, P);
		assert.deepEqual(Object.keys(JSON.parse(file[0].text).tiddlers).sort(), Object.keys(plugin().tiddlers).sort());
	});

	test('its readme says what it needs, that it is experimental, where the tiddlers go, and what is never deleted', () => {
		const readme = plugin().tiddlers[P + '/readme'].text;
		assert.match(readme, /''Native Saver''/);
		assert.match(readme, /''Experimental''/);
		assert.match(readme, /Made with Claude Fable 5\.2 & Opus 5\.5\./);
		assert.match(readme, /"Choose the wiki folder"/);
		assert.match(readme, /`tiddlers`/);
		assert.match(readme, /`drafts`/);
		assert.match(readme, /the loader/);
		assert.match(readme, /"Save each tiddler to a file of its own"/, 'the setting, by its label');
		assert.match(readme, /# Install this plugin, then save and reload the wiki\.\n# In the ''settings'' tab, select "Save each tiddler to a file of its own", then save and reload the wiki again\.\n/, 'it starts once selected');
		assert.match(readme, /"\(conflict" and the date after its title/, 'how a conflict copy is named');
		assert.match(readme, /asks before it loads them/, 'a folder that already has tiddler files');
		assert.match(readme, /"Keep the wiki's"/);
		assert.match(readme, /No file is deleted/);
		assert.match(readme, /Files written before it had a password are not encrypted\. An alert says so once\./);
		assert.match(readme, /TiddlyStow v2/);
		assert.match(readme, /\* A file is a `\.tid` file, as text, whatever its tiddler's type, e\.g\. a stylesheet\. An image kept in the wiki is a `\.json` file\.\n/);
		// Not compatible with TiddlyWiki on Node.js: said once, with what the plugin does then.
		assert.match(readme, /\* It is not compatible with ~TiddlyWiki on Node\.js\. In a wiki that ~TiddlyWiki on Node\.js serves, or that syncs its tiddlers with another server, this plugin does nothing\. Where `tiddlers` has files of ~TiddlyWiki on Node\.js, e\.g\. a `\.meta` file or a subfolder, it reads and writes nothing there, and the wiki stays one file\. To go on, move the wiki file to a folder of its own\.\n/);
		assert.equal(readme.match(/Node\.js/g).length, 3, 'nothing else presents the folder as one for TiddlyWiki on Node.js');
	});

	test('README.md says how to use it with Git and sync tools, that it is not compatible with TiddlyWiki on Node.js, and where the wiki stays one file', () => {
		const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
		const section = readme.split('\n# Saving each tiddler to a file\n')[1].split('\n# ')[0];
		const subsections = [...section.matchAll(/^## (.*)$/gm)].map(match => match[1]);
		assert.deepEqual(subsections, ['Changes made elsewhere', 'Git and sync tools', 'TiddlyWiki on Node.js', 'Disabling it', 'Limits']);
		const text = section.replace(/\n\s*/g, ' ');
		assert.match(text, /It is experimental: keep backups\./);
		assert.match(text, /It comes from "Get more plugins", then "Native Saver", from the project site, or from a release/);
		assert.match(text, /It does nothing until you select it in its settings\./);
		assert.match(text, /as `\.tid` files: text, whatever the tiddler's type, e\.g\. a stylesheet or a Markdown note\. An image kept in the wiki is a `\.json` file, with any tiddler that has fields a `\.tid` cannot hold\./);
		assert.match(text, /select "Save each tiddler to a file of its own", then save and reload again\./);
		assert.match(text, /A wiki that saved its tiddlers to files with 0\.49 goes on: its setting is selected\./);
		assert.match(text, /Add `drafts\/` to `\.gitignore`\./);
		assert.match(text, /the wiki file rarely/);
		assert.match(text, /Syncthing, Dropbox or Nextcloud/);
		const node = section.split('\n## TiddlyWiki on Node.js\n')[1].split('\n## ')[0].replace(/\n\s*/g, ' ');
		assert.match(node, /^ The plugin is not compatible with TiddlyWiki on Node\.js\. /);
		assert.match(node, /- In a wiki that TiddlyWiki on Node\.js serves, the plugin does nothing: the server saves each tiddler, and the plugin's settings say so\. The same goes for a wiki that syncs its tiddlers with another server\./);
		assert.match(node, /- Do not serve `tiddlers` with TiddlyWiki on Node\.js\. It saves some tiddlers its own way, e\.g\. an image as `photo\.png` and `photo\.png\.meta` in place of `photo\.png\.json`, and the plugin cannot read those\./);
		assert.match(node, /- Where `tiddlers` has such a file, a subfolder or `tiddlywiki\.files`, the plugin stops: it reads and writes nothing there, the wiki stays one file, and the plugin's settings say so\. What TiddlyWiki on Node\.js changed stays in its files\./);
		assert.match(node, /- To go on with the plugin, move the wiki file to a folder of its own: the plugin writes every tiddler there\./);
		assert.doesNotMatch(text, /TiddlyWiki on Node\.js can read|Use one at a time|names TiddlyWiki on Node\.js gives|from TiddlyWiki on Node\.js/, 'nothing presents the folder as one for TiddlyWiki on Node.js');
		assert.match(text, /TiddlyStow v2\]\([^)]*\), which takes PUT at the wiki's address only/);
		assert.match(text, /asks before it loads them/, 'a folder that already has tiddler files');
		assert.match(text, /"Keep the wiki's"/);
		assert.match(text, /A wiki with a password stays one file\./);
		// The settings' label and the dialog's button, as the plugin writes them.
		assert.ok(text.includes('"' + /> ([^<]*)<\/\$checkbox>/.exec(plugin().tiddlers[P + '/settings'].text)[1] + '"'), 'the setting, by its label');
		assert.match(text, /"Choose the wiki folder"/);
	});

	test('README.md does not plan the compatibility with TiddlyWiki on Node.js: its Roadmap sends ideas and bugs to the issues', () => {
		const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
		const roadmap = readme.split('\n# Roadmap\n')[1].split('\n# ')[0].replace(/\n\s*/g, ' ');
		// Issue 320, closed as not planned: the plugin stops in such a folder, and the docs say so.
		assert.doesNotMatch(roadmap, /320|Node\.js|Compatibility/);
		assert.match(roadmap, /- Ideas and bugs go to the \[issues\]\(/);
	});

	test('writes its readme and its settings as TiddlyWiki writes its own interface', () => {
		const { tiddlers } = plugin();
		for (const title of [P + '/readme', P + '/settings']) {
			const text = tiddlers[title].text;
			assert.doesNotMatch(text, /Control Panel/, title + ': the core writes "control panel"');
			assert.doesNotMatch(text, /\b(can't|don't|doesn't|won't|isn't)\b|\bi\.e\.|\betc\b|…|—/, title);
			assert.doesNotMatch(text, /(?<![~\w/])TiddlyWiki/, title + ': ~TiddlyWiki, or it is a link');
			assert.doesNotMatch(text, /\bturn(ed|ing)? (it )?(on|off)\b/i, title + ': "enable" and "disable"');
		}
	});
});

for (const core of CORES) describe('the tiddler files plugin in TiddlyWiki, on ' + core.label, () => {
	const folders = [];
	let $tw, alone;

	async function boot(files) {
		const folder = mkdtempSync(join(tmpdir(), 'nativesaver-tiddlers-plugin-'));
		folders.push(folder);
		mkdirSync(join(folder, 'tiddlers'));
		writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: [] }));
		for (const [name, text] of Object.entries(files)) {
			writeFileSync(join(folder, 'tiddlers', name), text);
		}
		const tw = require(core.pkg).TiddlyWiki();
		tw.boot.argv = [folder];
		await new Promise(resolve => tw.boot.boot(resolve));
		return tw;
	}

	before(async () => {
		$tw = await boot({ 'saver.json': pluginFileText(SAVER), 'tiddlers.json': pluginFileText(TIDDLERS) });
		alone = await boot({ 'tiddlers.json': pluginFileText(TIDDLERS) });
	});

	after(() => {
		folders.forEach(folder => rmSync(folder, { recursive: true, force: true }));
	});

	const render = (tw, title) => tw.wiki.renderTiddler('text/html', title);
	const settings = (tw = $tw) => render(tw, P + '/settings').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

	test('loads beside Native Saver, with its sync adaptor, for a browser only, and its macro', () => {
		assert.equal($tw.utils.stringifyList($tw.wiki.getTiddler(P).fields.list), 'readme settings');
		assert.ok(Object.keys($tw.modules.types.syncadaptor).includes(P + '/adaptor.js'));
		assert.equal($tw.modules.execute(P + '/adaptor.js').adaptorClass, undefined, 'TiddlyWiki on Node.js keeps its own way of saving');
		assert.ok(Object.keys($tw.modules.types.macro).includes(P + '/manifest-macro.js'));
		assert.equal($tw.wiki.getTiddlerText(ENABLED_CONFIG), 'no');
		assert.ok($tw.wiki.isShadowTiddler(ENABLED_CONFIG));
	});

	test('its readme and its settings render, without a link to a missing tiddler', () => {
		for (const title of [P + '/readme', P + '/settings']) {
			const html = render($tw, title);
			assert.ok(html.length > 100, title);
			assert.doesNotMatch(html, /Undefined widget|tc-tiddlylink-missing/, title);
		}
		assert.match(render($tw, P + '/settings'), /type="checkbox"/);
		assert.match(settings(), /Save each tiddler to a file of its own/);
	});

	test('its settings say that the files are not encrypted, while the wiki has a password, selected or not', () => {
		const note = /Files already in tiddlers and drafts are not encrypted(?! ?\.)/;
		assert.doesNotMatch(settings(), note);
		$tw.crypto.setPassword('secret');
		try {
			assert.match(settings(), note, 'not selected');
			$tw.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'yes' });
			$tw.wiki.addTiddler({ title: STATE, text: 'password' });
			assert.match(settings(), note, 'selected');
			// Where the wiki syncs with a server, the plugin writes no file.
			$tw.wiki.addTiddler({ title: STATE, text: 'server' });
			assert.doesNotMatch(settings(), note);
		} finally {
			$tw.crypto.setPassword(null);
			$tw.wiki.deleteTiddler(STATE);
			$tw.wiki.deleteTiddler(ENABLED_CONFIG);
		}
	});

	test('its settings say what happens to the tiddlers, for each state of the page', () => {
		const SENTENCES = {
			yes: /Tiddlers go into tiddlers beside the wiki file, and drafts into drafts(?! ?\.)/,
			wait: /Nothing is written yet: the wiki has to be saved to its folder, or by a server, and opened from there(?! ?\.)/,
			ask: /The folder has 2 tiddler files that would change the wiki\. Nothing is written there until you choose\./,
			keep: /The wiki is saved as one file until it is opened again(?! ?\.)/,
			password: /The wiki has a password: it is saved as one file(?! ?\.)/,
			refused: /Tiddler files cannot be kept here: the wiki is saved as one file(?! ?\.)/,
			node: /The folder tiddlers has files of TiddlyWiki on Node\.js, e\.g\. photo\.png\.meta \. This plugin is not compatible with it: nothing is read or written there, and the wiki is saved as one file\./,
			none: /Save and reload the wiki to start(?! ?\.)/
		};
		const DISABLED = /The wiki is saved as one file\. The files in tiddlers and drafts stay as they are\./;
		const SERVER = /The wiki syncs its tiddlers with a server, e\.g\. TiddlyWiki on Node\.js: this plugin does nothing here(?! ?\.)/;
		const all = Object.values(SENTENCES).concat(DISABLED, SERVER);
		const only = (shown, what) => {
			const text = settings();
			assert.match(text, shown, what);
			for (const other of all.filter(sentence => sentence !== shown)) {
				assert.doesNotMatch(text, other, what);
			}
		};
		try {
			// Installed: nothing is selected, and the wiki is one file.
			only(DISABLED, 'just installed');
			assert.doesNotMatch(render($tw, P + '/settings'), /<input[^>]*type="checkbox"[^>]*checked/);
			// Selected, and not opened again yet: the adaptor has not said anything.
			$tw.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'yes' });
			assert.match(render($tw, P + '/settings'), /<input[^>]*type="checkbox"[^>]*checked|<input[^>]*checked[^>]*type="checkbox"/);
			only(SENTENCES.none, 'no state');
			$tw.wiki.addTiddler({ title: LOAD_FILES_STATE, text: 'ask', count: '2' });
			for (const [state, sentence] of Object.entries(SENTENCES).filter(([state]) => state !== 'none')) {
				$tw.wiki.addTiddler({ title: STATE, text: state, ...(state === 'node' ? { file: 'photo.png.meta' } : {}) });
				only(sentence, state);
			}
			// Disabled: whatever the page was doing, it is one file from now on.
			$tw.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'no' });
			for (const state of ['ask', 'yes']) {
				$tw.wiki.addTiddler({ title: STATE, text: state });
				only(DISABLED, 'disabled, ' + state);
			}
			$tw.wiki.deleteTiddler(STATE);
			only(DISABLED, 'disabled, no state');
			// Where another sync adaptor has the wiki, that is all there is to say, selected or not.
			$tw.wiki.addTiddler({ title: STATE, text: 'server' });
			only(SERVER, 'synced with a server, not selected');
			$tw.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'yes' });
			only(SERVER, 'synced with a server, selected');
		} finally {
			$tw.wiki.deleteTiddler(STATE);
			$tw.wiki.deleteTiddler(LOAD_FILES_STATE);
			$tw.wiki.deleteTiddler(ENABLED_CONFIG);
		}
	});

	test('in a folder with other tiddler files, its settings ask, with a button to load them and one to keep the wiki\'s', () => {
		const buttons = () => {
			const widget = $tw.wiki.makeTranscludeWidget(P + '/settings', { document: $tw.fakeDocument, parseAsInline: false });
			const container = $tw.fakeDocument.createElement('div');
			widget.render(container, null);
			const found = [];
			const walk = node => {
				if (node.parseTreeNode && node.parseTreeNode.type === 'button') {
					found.push({ message: node.getAttribute('message'), label: node.domNodes[0].textContent.replace(/\s+/g, ' ').trim() });
				}
				(node.children || []).forEach(walk);
			};
			walk(widget);
			return found.filter(button => /^nst-/.test(button.message || ''));
		};
		try {
			assert.deepEqual(buttons(), [], 'nothing to ask');
			$tw.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'yes' });
			$tw.wiki.addTiddler({ title: STATE, text: 'ask' });
			$tw.wiki.addTiddler({ title: LOAD_FILES_STATE, text: 'ask', count: '2' });
			assert.deepEqual(buttons(), [
				{ message: 'nst-load-files', label: 'Load 2 tiddler files' },
				{ message: 'nst-keep-wiki', label: 'Keep the wiki\'s' }
			]);
			const text = settings();
			assert.match(text, /A file that is loaded replaces its tiddler in the wiki\. The wiki's version is kept as a tiddler with "\(conflict" and the date after its title\./);
			assert.match(text, /Otherwise the wiki stays one file, and asks again the next time it is opened\./);
			$tw.wiki.addTiddler({ title: LOAD_FILES_STATE, text: 'ask', count: '1' });
			assert.match(settings(), /The folder has 1 tiddler file that would change the wiki\./);
			assert.equal(buttons()[0].label, 'Load 1 tiddler file');
			// A backup put back in place of the wiki file: the files are newer than the wiki.
			$tw.wiki.addTiddler({ title: LOAD_FILES_STATE, text: 'ask', count: '3', backup: 'yes' });
			assert.deepEqual(buttons(), [
				{ message: 'nst-keep-wiki', label: 'Keep the backup\'s tiddlers' },
				{ message: 'nst-load-files', label: 'Load the newer tiddlers' }
			]);
			assert.match(settings(), /The wiki file is a backup\. 3 tiddlers have changed since\. No tiddler file is written until you choose\./);
			assert.match(settings(), /With the backup's tiddlers, the files go back to them\. What they had is kept in one file in backups ?\. Import it to get a tiddler back\./);
			assert.doesNotMatch(settings(), /replaces its tiddler|Otherwise the wiki stays one file/);
			$tw.wiki.addTiddler({ title: LOAD_FILES_STATE, text: 'ask', count: '1', backup: 'yes' });
			assert.match(settings(), /The wiki file is a backup\. 1 tiddler has changed since\./);
			// The answer is being carried out: the state is still the question's.
			$tw.wiki.deleteTiddler(LOAD_FILES_STATE);
			assert.deepEqual(buttons(), []);
			assert.doesNotMatch(settings(), /that would change the wiki|The wiki file is a backup/);
			$tw.wiki.addTiddler({ title: LOAD_FILES_STATE, text: 'ask', count: '1', backup: 'yes' });
			// Answered, or disabled: no question.
			$tw.wiki.addTiddler({ title: STATE, text: 'keep' });
			assert.deepEqual(buttons(), []);
			$tw.wiki.addTiddler({ title: STATE, text: 'ask' });
			$tw.wiki.addTiddler({ title: ENABLED_CONFIG, text: 'no' });
			assert.deepEqual(buttons(), []);
		} finally {
			$tw.wiki.deleteTiddler(STATE);
			$tw.wiki.deleteTiddler(LOAD_FILES_STATE);
			$tw.wiki.deleteTiddler(ENABLED_CONFIG);
		}
	});

	// TiddlyWiki runs the adaptor's module and the macro's as it starts: an error there would show
	// at each opening. Dragged into a wiki that has no Native Saver, the plugin does nothing.
	test('without Native Saver, it loads without an error, with no sync adaptor, and writes nothing into <head>', () => {
		assert.equal(alone.wiki.getTiddler(PLUGIN), undefined);
		assert.equal(alone.modules.execute(P + '/adaptor.js').adaptorClass, undefined);
		assert.equal(alone.modules.execute(P + '/format.js').hasSaver, false);
		assert.equal($tw.modules.execute(P + '/format.js').hasSaver, true);
		const manifest = { version: 1, tiddlers: { 'A.tid': ['A', 1, 1, null] }, drafts: {} };
		const written = tw => {
			const store = new (tw.modules.execute(P + '/store.js').TiddlerFilesStore)(tw.wiki);
			store.seedFromManifest(manifest);
			tw.modules.execute(P + '/store.js').setStore(tw.wiki, store);
			return tw.wiki.renderTiddler('text/plain', P + '/manifest');
		};
		assert.match(written($tw), /id="nativesaver-tiddlers-manifest"/, 'with the saver, the manifest of the page is kept');
		assert.equal(written(alone).trim(), '');
	});

	test('its settings show the saver\'s folder, with the button to choose it, or say that the saver is needed', () => {
		assert.match(render($tw, P + '/settings'), /Choose the wiki folder/);
		assert.doesNotMatch(settings(), /Needs the Native Saver plugin/);
		assert.match(settings(alone), /Needs the Native Saver plugin(?! ?\.)/);
		assert.doesNotMatch(render(alone, P + '/settings'), /Choose the wiki folder|tc-tiddlylink-missing/);
	});
});
