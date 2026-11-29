import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PLUGIN, createBrowser, loadModule } from './harness.mjs';
import { readTid, buildPlugin } from '../scripts/plugin-files.mjs';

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
			for (const gone of ['Reset file save location', 'Single file with versioned backups', 'welcome dialog']) {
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

describe('settings page controller', () => {
	test('"Reset file save location" does not throw when the saver is not active in this browser', () => {
		class Widget {
			initialise() {}
			computeAttributes() { return {}; }
			makeChildWidgets() {}
			renderChildren() {}
			addEventListener(type, handler) { (this.listeners ||= {})[type] = handler; }
		}
		const { window } = createBrowser();
		const exports = loadModule('saver-controller.js', window, {
			'$:/core/modules/widgets/widget.js': { widget: Widget },
			[PLUGIN + '/saver.js']: { getCurrentSaver: () => null }
		});
		const widget = new exports.nativesavercontroller({}, {});
		widget.render({}, null);
		assert.doesNotThrow(() => widget.listeners['ns-reset-file-saver']({}));
	});

	test('the buttons in the settings and the dialog reach the saver', () => {
		class Widget {
			initialise() {}
			computeAttributes() { return {}; }
			makeChildWidgets() {}
			renderChildren() {}
			addEventListener(type, handler) { (this.listeners ||= {})[type] = handler; }
		}
		const calls = [];
		const saver = {};
		for (const method of ['reset', 'chooseFile', 'allowAccess', 'overwrite']) {
			saver[method] = () => calls.push(method);
		}
		const { window } = createBrowser();
		const exports = loadModule('saver-controller.js', window, {
			'$:/core/modules/widgets/widget.js': { widget: Widget },
			[PLUGIN + '/saver.js']: { getCurrentSaver: () => saver }
		});
		const widget = new exports.nativesavercontroller({}, {});
		widget.render({}, null);
		for (const message of ['ns-forget-file', 'ns-choose-file', 'ns-allow-access', 'ns-overwrite', 'ns-reset-file-saver']) {
			assert.equal(widget.listeners[message]({}), false, message + ' should stop here');
		}
		assert.deepEqual(calls, ['reset', 'chooseFile', 'allowAccess', 'overwrite', 'reset']);
	});

	test('an action that fails later, once the picker has closed, does not leave an unhandled rejection', async () => {
		class Widget {
			initialise() {}
			computeAttributes() { return {}; }
			makeChildWidgets() {}
			renderChildren() {}
			addEventListener(type, handler) { (this.listeners ||= {})[type] = handler; }
		}
		const unhandled = [];
		const onUnhandled = reason => unhandled.push(reason);
		process.on('unhandledRejection', onUnhandled);
		try {
			const { window } = createBrowser();
			const exports = loadModule('saver-controller.js', window, {
				'$:/core/modules/widgets/widget.js': { widget: Widget },
				[PLUGIN + '/saver.js']: { getCurrentSaver: () => ({ chooseFile: async () => { throw new Error('render failed'); } }) }
			});
			const widget = new exports.nativesavercontroller({}, {});
			widget.render({}, null);
			assert.equal(widget.listeners['ns-choose-file']({}), false);
			await new Promise(resolve => setTimeout(resolve, 20));
		} finally {
			process.off('unhandledRejection', onUnhandled);
		}
		assert.deepEqual(unhandled, []);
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
