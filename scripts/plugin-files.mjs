// Assemble the three plugins from their sources and compiled modules, update the plugin files on
// the GitHub Pages site in docs/, and build that site with its demo wiki. Compile first (the npm
// scripts do).
//
// Usage:
//   node scripts/plugin-files.mjs build [FILE]   write the plugin files to dist/ (FILE: the saver's only)
//   node scripts/plugin-files.mjs update-docs    update the plugin files in docs/
//   node scripts/plugin-files.mjs build-site     write the project site to dist/site: docs/, the demo wiki, the loader
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOADER_FILES, LOADER_FOLDER } from './serve-loader.mjs';

const ROOT = new URL('../', import.meta.url);

const lf = text => text.replace(/\r\n/g, '\n');

// The plugins of this repository: the saver, its optional companion that moves files out of the
// wiki, and the optional, experimental plugin that saves each tiddler to a file of its own.
// `source` has plugin.info, the .tid files and the TypeScript; `build` the compiled modules;
// `file` names the plugin's files on the site and in a release. The three have one version,
// written in the saver's plugin.info.
export const SAVER = { source: 'src/', build: 'build/', file: 'browser-nativesaver', dist: '$__plugins_slaymaker1907_browser-nativesaver.json' };
export const FILES = { source: 'companion/', build: 'build/companion/', file: 'nativesaver-files', dist: '$__plugins_theophile.dev_nativesaver-files.json' };
export const TIDDLERS = { source: 'tiddler-files/', build: 'build/tiddler-files/', file: 'nativesaver-tiddlers', dist: '$__plugins_theophile.dev_nativesaver-tiddlers.json' };
export const PLUGINS = [SAVER, FILES, TIDDLERS];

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
function readJsTiddler(name, plugin) {
	const source = lf(readFileSync(new URL(plugin.source + name + '.ts', ROOT), 'utf8'));
	const header = source.match(/^\/\*\\\n([\s\S]*?)\n\n[\s\S]*?\n\\\*\/\n/);
	if (!header) {
		throw new Error(plugin.source + name + '.ts has no /*\\ ... \\*/ header');
	}
	const fields = {};
	for (const line of header[1].split('\n')) {
		const colon = line.indexOf(':');
		if (colon > 0) {
			fields[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
		}
	}
	return { ...fields, text: header[0] + lf(readFileSync(new URL(plugin.build + name + '.js', ROOT), 'utf8')) };
}

// TiddlyWiki stores list fields as space-separated titles, [[bracketed]] when they contain spaces.
const listField = value => Array.isArray(value)
	? value.map(title => (/\s/.test(title) ? '[[' + title + ']]' : title)).join(' ')
	: value;

// A plugin as TiddlyWiki would load it from its plugin.info, its .tid files and its compiled
// modules.
export function buildPlugin(plugin = SAVER) {
	const info = JSON.parse(readFileSync(new URL(plugin.source + 'plugin.info', ROOT), 'utf8'));
	const fields = {};
	for (const [name, value] of Object.entries(info)) {
		fields[name] = listField(value);
	}
	if (plugin !== SAVER) {
		fields.version = JSON.parse(readFileSync(new URL(SAVER.source + 'plugin.info', ROOT), 'utf8')).version;
	}
	const tiddlers = {};
	for (const file of readdirSync(new URL(plugin.source, ROOT)).filter(f => f.endsWith('.tid'))) {
		const { fields: tidFields, text } = readTid(new URL(plugin.source + file, ROOT));
		tiddlers[tidFields.title] = text === '' ? tidFields : { ...tidFields, text };
	}
	for (const file of readdirSync(new URL(plugin.build, ROOT)).filter(f => f.endsWith('.js'))) {
		const tiddler = readJsTiddler(file.replace(/\.js$/, ''), plugin);
		tiddlers[tiddler.title] = tiddler;
	}
	return { fields, tiddlers };
}

// A plugin as a file TiddlyWiki imports by drag and drop: a JSON array with one tiddler.
export function pluginFileText(plugin = SAVER) {
	const { fields, tiddlers } = buildPlugin(plugin);
	return JSON.stringify([{ ...fields, type: 'application/json', text: JSON.stringify({ tiddlers }) }]);
}

export function writePluginFile(path, plugin = SAVER) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, pluginFileText(plugin));
}

// Where `npm run build` writes a plugin, and where the site keeps it.
export const distFile = plugin => fileURLToPath(new URL('dist/' + plugin.dist, ROOT));
export const docsFile = plugin => fileURLToPath(new URL('docs/' + plugin.file + '.json', ROOT));

// A tiddler of the demo replaces the plugin's own whole: a setting it leaves out would be empty,
// not the plugin's value, and an empty "enable-saver?" disables the saver. So the demo's
// settings for the saver, in `folder`, are completed with the plugin's.
function withSaverSettings(folder) {
	const defaults = readTid(new URL(SAVER.source + 'settings-data.tid', ROOT)).fields;
	for (const name of readdirSync(folder).filter(name => name.endsWith('.tid'))) {
		const path = join(folder, name);
		const { fields, text } = readTid(path);
		if (fields.title === defaults.title) {
			const merged = { ...defaults, ...fields };
			writeFileSync(path, Object.entries(merged).map(([field, value]) => `${field}: ${value}`).join('\n') + (text ? '\n\n' + text : '\n'));
		}
	}
}

// The demo wiki of the site (demo/), on the oldest TiddlyWiki the plugins support. It is also the
// plugin library: the single-file-library plugin, loaded while TiddlyWiki renders the wiki,
// writes at the top of the file where each plugin is, and a wiki that asks for one then fetches
// only that part. That plugin is left out of the file, so that a copy saved from the demo is a
// plain wiki. `pluginText`, `filesText` and `tiddlersText` are the plugin files to put in: the
// saver, its companion, which does nothing in the demo, and the tiddler files plugin, which is
// not selected there. The file is not the same twice: the saver's revision mark has the time.
export function buildDemo(file, pluginText = pluginFileText(SAVER), filesText = pluginFileText(FILES), tiddlersText = pluginFileText(TIDDLERS)) {
	const wiki = mkdtempSync(join(tmpdir(), 'nativesaver-demo-'));
	try {
		cpSync(new URL('demo/', ROOT), wiki, { recursive: true });
		withSaverSettings(join(wiki, 'tiddlers'));
		writeFileSync(join(wiki, 'tiddlers', 'plugin.json'), pluginText);
		writeFileSync(join(wiki, 'tiddlers', 'companion.json'), filesText);
		writeFileSync(join(wiki, 'tiddlers', 'tiddler-files.json'), tiddlersText);
		// single-file-library hooks into --rendertiddler, not --render.
		execFileSync(process.execPath, [
			createRequire(import.meta.url).resolve('tiddlywiki-oldest/tiddlywiki.js'), wiki,
			'--output', dirname(resolve(file)),
			'--rendertiddler', '$:/core/save/all', basename(file), 'text/plain', '',
			'publishFilter', '-[prefix[$:/plugins/theophile.dev/single-file-library]]'
		], { stdio: 'pipe' });
	} finally {
		rmSync(wiki, { recursive: true, force: true });
	}
}

// The project site's address, where GitHub Pages serves it.
export const SITE = 'https://designthinkerer.github.io/TW5-browser-nativesaver/';

// The project site as GitHub Pages serves it: the pages in docs/, the demo wiki, and the loader
// in loader/. GitHub Pages answers any address without a file with the 404.html at the site's
// root, so the loader's goes there: it brings a hard reload back to a wiki, and its link, for any
// other address, goes to the loader.
export function buildSite(folder) {
	cpSync(new URL('docs/', ROOT), folder, { recursive: true });
	buildDemo(join(folder, 'demo.html'));
	mkdirSync(join(folder, 'loader'), { recursive: true });
	for (const name of LOADER_FILES.filter(name => name !== '404.html')) {
		cpSync(new URL(name, LOADER_FOLDER), join(folder, 'loader', name));
	}
	const link = '<a id="loader" href="/">';
	const notFound = readFileSync(new URL('404.html', LOADER_FOLDER), 'utf8');
	if (!notFound.includes(link)) {
		throw new Error('loader/404.html has no ' + link);
	}
	writeFileSync(join(folder, '404.html'), notFound.replace(link, `<a id="loader" href="${new URL('loader/', SITE).pathname}">`));
}

export const DEFAULT_SITE_FOLDER = fileURLToPath(new URL('dist/site', ROOT));

const README_URL = 'https://github.com/DesignThinkerer/TW5-browser-nativesaver#readme';

// The GitHub release notes for `version`: how to install the attached file, then the changes
// listed under "## VERSION" in CHANGELOG.md. CHANGELOG.md is wrapped at 95 columns; GitHub
// shows line breaks in release notes, so each paragraph and list item is joined onto one line.
export function releaseNotes(version, changelog) {
	const heading = '## ' + version;
	const lines = changelog.replace(/\r\n/g, '\n').split('\n');
	const start = lines.findIndex(line => line.trim() === heading);
	if (start === -1) {
		throw new Error(`CHANGELOG.md has no "${heading}" section to make the release notes from`);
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
		throw new Error(`CHANGELOG.md's "${heading}" section is empty`);
	}
	const file = `${SAVER.file}-${version}.json`;
	return `## Install

Download \`${file}\` below and drag it into your wiki, then save and reload. It replaces earlier versions and keeps your settings.

\`${FILES.file}-${version}.json\` is the optional companion that moves files out of the wiki: see the README.

\`${TIDDLERS.file}-${version}.json\` is the optional plugin that saves each tiddler to a file of its own. It is experimental: see the README.

\`loader-${version}.zip\` is the loader, which opens wikis from folders with lasting access: see the README.

Tested in Chrome on a computer (86+). Edge 86+ and Chrome on Android 132+ should work, untested.

## Changes

${changes}

See the [README](${README_URL}) for details.
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const [command, file] = process.argv.slice(2);
	if (command === 'build') {
		for (const plugin of file ? [SAVER] : PLUGINS) {
			const path = file || distFile(plugin);
			writePluginFile(path, plugin);
			console.log('Wrote ' + path + ' (plugin version ' + buildPlugin(plugin).fields.version + ')');
		}
	} else if (command === 'update-docs') {
		for (const plugin of PLUGINS) {
			writePluginFile(docsFile(plugin), plugin);
			console.log('Updated docs/' + plugin.file + '.json with plugin version ' + buildPlugin(plugin).fields.version);
		}
	} else if (command === 'build-site') {
		if (!file) {
			rmSync(DEFAULT_SITE_FOLDER, { recursive: true, force: true }); // nothing left from an earlier build
		}
		buildSite(file || DEFAULT_SITE_FOLDER);
		console.log('Wrote the site to ' + (file || DEFAULT_SITE_FOLDER) + ' with plugin version ' + buildPlugin().fields.version);
	} else if (command === 'release-notes' && file) {
		process.stdout.write(releaseNotes(file, readFileSync(new URL('CHANGELOG.md', ROOT), 'utf8')));
	} else {
		console.error('Usage: node scripts/plugin-files.mjs build [FILE] | update-docs | build-site [FOLDER] | release-notes VERSION');
		process.exit(1);
	}
}
