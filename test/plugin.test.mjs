import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PLUGIN, createBrowser, loadModule } from './harness.mjs';
import { readTid, readExamplePlugin, buildPlugin } from '../scripts/plugin-files.mjs';

const src = name => new URL('../src/' + name, import.meta.url);

describe('plugin sources', () => {
	test('the settings page has no inline onclick handler ($button ignores it)', () => {
		assert.doesNotMatch(readTid(src('settings.tid')).text, /onclick=/);
	});

	test('the "Check consistency?" checkbox defaults to the same value as the shipped setting', () => {
		const shipped = readTid(src('settings-data.tid')).fields['check-consistency?'];
		const checkbox = readTid(src('settings.tid')).text.match(/field="check-consistency\?"[^>]*default="(\w+)"/);
		assert.ok(checkbox, 'checkbox not found');
		assert.equal(checkbox[1], shipped);
	});
});

describe('example-wiki.html', () => {
	test('ships the plugin built from the current sources', () => {
		const shipped = readExamplePlugin(new URL('../example-wiki.html', import.meta.url));
		const built = buildPlugin();
		assert.equal(shipped.fields.version, built.fields.version);
		assert.deepEqual(Object.keys(shipped.tiddlers).sort(), Object.keys(built.tiddlers).sort(),
			'same tiddlers (0.7.1 also shipped a stale, empty sync adaptor module)');
		for (const [title, tiddler] of Object.entries(built.tiddlers)) {
			assert.deepEqual(shipped.tiddlers[title], tiddler, title + ' differs');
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
});
