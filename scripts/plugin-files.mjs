// Assemble the plugin from src/ and the compiled build/, and update the copies on the
// GitHub Pages site in docs/. Run `tsc` first (the npm scripts do).
//
// Usage:
//   node scripts/plugin-files.mjs build [FILE]   write the plugin file (default: dist/)
//   node scripts/plugin-files.mjs update-docs    update docs/demo.html and docs/browser-nativesaver.json
//   node scripts/plugin-files.mjs build-site     write the project site to dist/site: docs/ and the plugin library
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url);
const STORE = /(<script class="tiddlywiki-tiddler-store" type="application\/json">)([\s\S]*?)(<\/script>)/;

const lf = text => text.replace(/\r\n/g, '\n');

// Parse a .tid file: "name: value" header lines, a blank line, then the text.
export function readTid(url) {
	const content = lf(readFileSync(url, 'utf8'));
	const split = content.indexOf('\n\n');
	const header = split === -1 ? content : content.slice(0, split);
	const fields = {};
	for (const line of header.split('\n')) {
		const colon = line.indexOf(':');
		if (colon > 0) {
			fields[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
		}
	}
	const text = split === -1 ? '' : content.slice(split + 2);
	return { fields, text };
}

// A JavaScript module of the plugin. Its fields come from the /*\ ... \*/ header of its
// TypeScript source. Its text is that header, then the compiled code, which tsc writes without
// comments: they stay in the source rather than in every saved wiki.
function readJsTiddler(name) {
	const source = lf(readFileSync(new URL('src/' + name + '.ts', ROOT), 'utf8'));
	const header = source.match(/^\/\*\\\n([\s\S]*?)\n\n[\s\S]*?\n\\\*\/\n/);
	if (!header) {
		throw new Error('src/' + name + '.ts has no /*\\ ... \\*/ header');
	}
	const fields = {};
	for (const line of header[1].split('\n')) {
		const colon = line.indexOf(':');
		if (colon > 0) {
			fields[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
		}
	}
	return { ...fields, text: header[0] + lf(readFileSync(new URL('build/' + name + '.js', ROOT), 'utf8')) };
}

// TiddlyWiki stores list fields as space-separated titles, [[bracketed]] when they contain spaces.
const listField = value => Array.isArray(value)
	? value.map(title => (/\s/.test(title) ? '[[' + title + ']]' : title)).join(' ')
	: value;

// The plugin as TiddlyWiki would load it from src/*.tid, src/plugin.info and build/*.js.
export function buildPlugin() {
	const info = JSON.parse(readFileSync(new URL('src/plugin.info', ROOT), 'utf8'));
	const fields = {};
	for (const [name, value] of Object.entries(info)) {
		fields[name] = listField(value);
	}
	const tiddlers = {};
	for (const file of readdirSync(new URL('src/', ROOT)).filter(f => f.endsWith('.tid'))) {
		const { fields: tidFields, text } = readTid(new URL('src/' + file, ROOT));
		tiddlers[tidFields.title] = text === '' ? tidFields : { ...tidFields, text };
	}
	for (const file of readdirSync(new URL('build/', ROOT)).filter(f => f.endsWith('.js'))) {
		const tiddler = readJsTiddler(file.replace(/\.js$/, ''));
		tiddlers[tiddler.title] = tiddler;
	}
	return { fields, tiddlers };
}

function readStore(html) {
	const match = html.match(STORE);
	if (!match) {
		throw new Error('No tiddler store found in the wiki');
	}
	return match;
}

// The plugin embedded in a single-file wiki: its fields and its tiddlers (LF line endings).
export function readExamplePlugin(url) {
	const store = JSON.parse(readStore(readFileSync(url, 'utf8'))[2]);
	const plugin = store.find(t => t.title === buildPlugin().fields.title);
	const { text, ...fields } = plugin;
	const tiddlers = JSON.parse(text).tiddlers;
	for (const tiddler of Object.values(tiddlers)) {
		if (typeof tiddler.text === 'string') {
			tiddler.text = lf(tiddler.text);
		}
	}
	return { fields, tiddlers };
}

// Replace the plugin in a single-file wiki, leaving every other tiddler untouched.
export function updateExampleWiki(url) {
	const html = readFileSync(url, 'utf8');
	const [whole, open, store, close] = readStore(html);
	const { fields, tiddlers } = buildPlugin();
	const lines = store.split('\n');
	const index = lines.findIndex(line => line.startsWith('{"title":' + JSON.stringify(fields.title) + ','));
	if (index === -1) {
		throw new Error('Plugin not found in the wiki store');
	}
	const old = JSON.parse(lines[index].replace(/,$/, ''));
	const updated = { ...old, ...fields, type: 'application/json', text: JSON.stringify({ tiddlers }) };
	// Like TiddlyWiki, escape "<" so the store can never close its <script> element.
	const json = JSON.stringify(updated).replace(/</g, '\\u003C');
	lines[index] = json + (lines[index].endsWith(',') ? ',' : '');
	writeFileSync(url, html.replace(whole, () => open + lines.join('\n') + close));
}

// The plugin as a file TiddlyWiki imports by drag and drop: a JSON array with one tiddler.
export function pluginFileText() {
	const { fields, tiddlers } = buildPlugin();
	return JSON.stringify([{ ...fields, type: 'application/json', text: JSON.stringify({ tiddlers }) }]);
}

export function writePluginFile(path) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, pluginFileText());
}

// The plugin library: a single-file wiki with the plugin, rendered by TiddlyWiki with the
// single-file-library plugin (library/), which writes at the top of the file where each plugin
// is. A wiki that asks for the plugin then fetches only that part. `pluginText` is the plugin
// file to offer. The file is not the same twice: the plugin's revision mark has the time.
export function buildLibrary(file, pluginText = pluginFileText()) {
	const wiki = mkdtempSync(join(tmpdir(), 'nativesaver-library-'));
	try {
		cpSync(new URL('library/', ROOT), wiki, { recursive: true });
		writeFileSync(join(wiki, 'tiddlers', 'plugin.json'), pluginText);
		// single-file-library hooks into --rendertiddler, not --render.
		execFileSync(process.execPath, [
			createRequire(import.meta.url).resolve('tiddlywiki/tiddlywiki.js'), wiki,
			'--output', dirname(resolve(file)),
			'--rendertiddler', '$:/core/save/all', basename(file), 'text/plain'
		], { stdio: 'pipe' });
	} finally {
		rmSync(wiki, { recursive: true, force: true });
	}
}

// The project site as GitHub Pages serves it: the pages in docs/, and the plugin library.
export function buildSite(folder) {
	cpSync(new URL('docs/', ROOT), folder, { recursive: true });
	buildLibrary(join(folder, 'library.html'));
}

export const DEFAULT_SITE_FOLDER = fileURLToPath(new URL('dist/site', ROOT));

export const DEFAULT_PLUGIN_FILE = fileURLToPath(new URL('dist/$__plugins_slaymaker1907_browser-nativesaver.json', ROOT));

const README_URL = 'https://github.com/DesignThinkerer/TW5-browser-nativesaver#readme';

// The GitHub release notes for `version`: how to install the attached file, then the changes
// listed under "## VERSION" in README.md. README.md is wrapped at 95 columns; GitHub shows
// line breaks in release notes, so each paragraph and list item is joined onto one line.
export function releaseNotes(version, readme) {
	const heading = '## ' + version;
	const lines = readme.replace(/\r\n/g, '\n').split('\n');
	const start = lines.findIndex(line => line.trim() === heading);
	if (start === -1) {
		throw new Error(`README.md has no "${heading}" section to make the release notes from`);
	}
	const end = lines.findIndex((line, index) => index > start && /^#{1,2} /.test(line));
	const blocks = [];
	for (const line of lines.slice(start + 1, end === -1 ? undefined : end)) {
		if (line.trim() === '') {
			blocks.push(null);
		} else if (/^\s/.test(line) && blocks.length && blocks[blocks.length - 1] !== null) {
			blocks[blocks.length - 1] += ' ' + line.trim();
		} else if (!/^- /.test(line) && blocks.length && blocks[blocks.length - 1] !== null && !/^- /.test(blocks[blocks.length - 1])) {
			blocks[blocks.length - 1] += ' ' + line.trim();
		} else {
			blocks.push(line.trim());
		}
	}
	const changes = blocks.reduce((text, block) => block === null ? text.replace(/\n?$/, '\n\n') : text + block + '\n', '').trim();
	if (!changes) {
		throw new Error(`README.md's "${heading}" section is empty`);
	}
	const file = `browser-nativesaver-${version}.json`;
	return `## Install

Download \`${file}\` below and drag it into your wiki, then save and reload. It replaces earlier versions and keeps your settings.

Tested in Chrome on a computer (86+). Edge 86+ and Chrome on Android 132+ should work, untested.

## Changes

${changes}

See the [README](${README_URL}) for details.
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const [command, file] = process.argv.slice(2);
	if (command === 'build') {
		const path = file || DEFAULT_PLUGIN_FILE;
		writePluginFile(path);
		console.log('Wrote ' + path + ' (plugin version ' + buildPlugin().fields.version + ')');
	} else if (command === 'update-docs') {
		updateExampleWiki(new URL('docs/demo.html', ROOT));
		writePluginFile(fileURLToPath(new URL('docs/browser-nativesaver.json', ROOT)));
		console.log('Updated docs/demo.html and docs/browser-nativesaver.json with plugin version ' + buildPlugin().fields.version);
	} else if (command === 'build-site') {
		buildSite(file || DEFAULT_SITE_FOLDER);
		console.log('Wrote the site to ' + (file || DEFAULT_SITE_FOLDER) + ' with plugin version ' + buildPlugin().fields.version);
	} else if (command === 'release-notes' && file) {
		process.stdout.write(releaseNotes(file, readFileSync(new URL('README.md', ROOT), 'utf8')));
	} else {
		console.error('Usage: node scripts/plugin-files.mjs build [FILE] | update-docs | build-site [FOLDER] | release-notes VERSION');
		process.exit(1);
	}
}
