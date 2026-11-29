// Loads the built plugin file into a real TiddlyWiki (the tiddlywiki npm package).
import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pluginFile = join(root, 'dist', '$__plugins_slaymaker1907_browser-nativesaver.json');
const info = JSON.parse(readFileSync(join(root, 'src', 'plugin.info'), 'utf8'));

describe('npm run build', () => {
	let wiki;

	before(() => {
		execFileSync('npm', ['run', '-s', 'build'], { cwd: root, stdio: 'pipe' });
		const folder = mkdtempSync(join(tmpdir(), 'nativesaver-wiki-'));
		mkdirSync(join(folder, 'tiddlers'));
		writeFileSync(join(folder, 'tiddlywiki.info'), JSON.stringify({ plugins: [], themes: ['tiddlywiki/vanilla'] }));
		if (!existsSync(pluginFile)) {
			return; // reported by the first test
		}
		copyFileSync(pluginFile, join(folder, 'tiddlers', 'plugin.json'));
		// What the saver writes after a successful save, so the settings page has a status to show.
		writeFileSync(join(folder, 'tiddlers', 'status.json'), JSON.stringify([{
			title: '$:/temp/plugins/slaymaker1907/browser-nativesaver/status',
			file: 'wiki.html', remembered: 'yes', permission: 'granted', 'last-saved': '20261129101500000', error: ''
		}]));
		const output = execFileSync(process.execPath, [join(root, 'test', 'tw-boot-check.cjs'), folder], { encoding: 'utf8' });
		wiki = JSON.parse(output);
	}, { timeout: 120000 });

	test('writes a plugin file into dist/', () => {
		assert.ok(existsSync(pluginFile), pluginFile + ' not written');
	});

	test('the plugin loads in TiddlyWiki with its saver and widget modules', () => {
		assert.ok(wiki, 'no plugin file to load');
		assert.equal(wiki.pluginVersion, info.version);
		assert.deepEqual(wiki.savers, ['$:/plugins/slaymaker1907/browser-nativesaver/saver.js']);
		assert.deepEqual(wiki.widgets, ['$:/plugins/slaymaker1907/browser-nativesaver/saver-controller.js']);
		assert.deepEqual(wiki.syncadaptors, []);
		assert.deepEqual(wiki.saverExports.sort(), ['canSave', 'create', 'getCurrentSaver']);
		assert.deepEqual(wiki.widgetExports, ['nativesavercontroller']);
	});

	test('the settings page and welcome dialog render', () => {
		assert.ok(wiki, 'no plugin file to load');
		for (const page of [wiki.settings, wiki.welcome]) {
			assert.equal(page.undefinedWidget, false);
			assert.ok(page.length > 500, 'page looks empty');
		}
		assert.match(wiki.settings.html, /Reset file save location/);
	});

	test('the settings page shows the saver status', () => {
		assert.ok(wiki, 'no plugin file to load');
		const text = wiki.settings.html.replace(/<[^>]+>/g, '');
		assert.match(text, /Saving to: wiki\.html/);
		assert.match(text, /Remembered for your next visits/);
		assert.match(text, /Chrome lets this page write to the file/);
		assert.match(text, /Last saved: 2026-11-29 \d\d:15:00/);
		assert.doesNotMatch(text, /Not remembered|Last error|No wiki file chosen/);
	});

	test('the plugin page has readme and license tabs, and the readme renders', () => {
		assert.ok(wiki, 'no plugin file to load');
		assert.deepEqual(wiki.pluginList, ['readme', 'license']);
		assert.ok(wiki.shadowTiddlers.includes('$:/plugins/slaymaker1907/browser-nativesaver/license'));
		assert.equal(wiki.readme.undefinedWidget, false);
		assert.match(wiki.readme.html, /Consistency check/);
	});
});
