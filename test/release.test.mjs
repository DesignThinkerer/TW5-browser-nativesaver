// The GitHub release: its notes, made from CHANGELOG.md, and the workflow that publishes it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { releaseNotes, distFile, PLUGINS } from '../scripts/plugin-files.mjs';
import { LOADER_FILES } from '../scripts/serve-loader.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const readme = read('README.md');
const changelog = read('CHANGELOG.md');
const version = JSON.parse(read('src/plugin.info')).version;

describe('the changelog', () => {
	test('holds the changes of each version, newest first, under a "## VERSION" heading each', () => {
		assert.match(changelog, /^# Changes\n/);
		const headings = [...changelog.matchAll(/^#{1,2} .*$/gm)].map(match => match[0]).slice(1);
		assert.ok(headings.length >= 55, 'the history since 0.8.0: ' + headings.length);
		for (const heading of headings) {
			assert.match(heading, /^## \d+\.\d+\.\d+$/, heading);
		}
		assert.equal(headings[0], '## ' + version, 'the current version comes first');
		assert.equal(headings[headings.length - 1], '## 0.8.0', 'the first version of the fork');
		assert.ok(changelog.includes('\n## 0.10.0\n'), 'every version between');
	});

	test('is where README.md sends for the changes, which it no longer lists', () => {
		assert.doesNotMatch(readme, /^#{1,2} Changes$/m);
		assert.doesNotMatch(readme, /^## \d+\.\d+\.\d+$/m, 'no version heading');
		assert.match(readme, /\[CHANGELOG\.md\]\(CHANGELOG\.md\)/);
	});
});

describe('release notes', () => {
	const notes = releaseNotes('0.10.0', changelog);

	test('tell how to install the file attached to the release', () => {
		assert.match(notes, /^## Install\n\nDownload `browser-nativesaver-0\.10\.0\.json` below and drag it into your wiki/);
		assert.match(notes, /\n\n`nativesaver-files-0\.10\.0\.json` is the optional companion that moves files out of the wiki: see the README\.\n\n/);
		assert.match(notes, /\n\n`nativesaver-tiddlers-0\.10\.0\.json` is the optional plugin that saves each tiddler to a file of its own\. It is experimental: see the README\.\n\n/);
		assert.match(notes, /\n\n`loader-0\.10\.0\.zip` is the loader, which opens wikis from folders with lasting access: see the README\.\n\n/);
		assert.match(notes, /Tested in Chrome on a computer \(86\+\)\. Edge 86\+ and Chrome on Android 132\+ should work, untested\./);
	});

	test('list the changes of that version from CHANGELOG.md, and only those', () => {
		const changes = notes.split('## Changes\n')[1];
		assert.ok(changes, 'no Changes section');
		assert.match(changes, /No more browser alert boxes when a save needs you\./);
		assert.match(changes, /Turning the plugin off and on takes effect at once/);
		assert.doesNotMatch(changes, /The file picker suggests your wiki's file name/, 'a 0.9.0 change');
		assert.match(notes, /See the \[README\]\(https:\/\/github\.com\/DesignThinkerer\/TW5-browser-nativesaver#readme\) for details\./);
	});

	test('keep each list item on one line (GitHub shows line breaks in release notes)', () => {
		const changes = notes.split('## Changes\n')[1].split('\nSee the')[0].trim();
		const lines = changes.split('\n');
		assert.ok(lines.length > 3);
		for (const line of lines) {
			assert.match(line, /^- \S/, 'a wrapped line: ' + line);
		}
		assert.ok(lines.some(line => line.includes('Choosing the file, allowing saving again and a file changed elsewhere open the plugin\'s own dialog')));
	});

	test('cannot be made for a version that CHANGELOG.md does not describe', () => {
		assert.throws(() => releaseNotes('9.9.9', changelog), /CHANGELOG\.md has no "## 9\.9\.9" section/);
	});

	test('exist for the current plugin version, from the command line', () => {
		const output = execFileSync(process.execPath, ['scripts/plugin-files.mjs', 'release-notes', version], {
			cwd: new URL('../', import.meta.url), encoding: 'utf8'
		});
		assert.equal(output.trim(), releaseNotes(version, changelog).trim());
	});
});

describe('release workflow', () => {
	const workflow = read('.github/workflows/release.yml');

	// The script of the step called `name`.
	const stepScript = name => {
		const match = new RegExp('- name: ' + name + '\\n(?: {8}.*\\n)*? {8}run: \\|\\n((?:(?: {10}.*)?\\n)+)').exec(workflow);
		assert.ok(match, 'no step called ' + name);
		return match[1].replace(/^ {10}/gm, '');
	};

	// Runs the step that decides what to release, as GitHub does, for a push of the branch or
	// tag `refName`. Its `gh` finds the releases in `released`. Gives what the step tells the
	// next ones.
	const decide = ({ refType, refName, released = [] }) => {
		const dir = mkdtempSync(join(tmpdir(), 'release-'));
		// Called as: gh release view TAG
		writeFileSync(join(dir, 'gh'), '#!/bin/sh\ncase " $RELEASED " in *" $3 "*) exit 0;; *) echo "release not found" >&2; exit 1;; esac\n', { mode: 0o755 });
		const output = join(dir, 'output');
		writeFileSync(output, '');
		const result = spawnSync('bash', ['-eo', 'pipefail', '-c', stepScript('Find the version to release')], {
			cwd: new URL('../', import.meta.url), encoding: 'utf8',
			env: { ...process.env, PATH: dir + ':' + process.env.PATH, RELEASED: released.join(' '), GITHUB_REF_TYPE: refType, GITHUB_REF_NAME: refName, GITHUB_OUTPUT: output }
		});
		return { status: result.status, output: readFileSync(output, 'utf8').trim(), stderr: result.stderr };
	};

	test('runs for a merge into main and for a version tag', () => {
		assert.match(workflow, /\non:\n  push:\n    branches: \[main\]\n    tags: \['v\*'\]\n/);
	});

	test('a merge releases the plugin version when it has no release yet', () => {
		const merge = decide({ refType: 'branch', refName: 'main' });
		assert.equal(merge.status, 0, merge.stderr);
		assert.equal(merge.output, 'new=' + version);
	});

	test('a merge releases nothing when the version is already released', () => {
		const merge = decide({ refType: 'branch', refName: 'main', released: ['v' + version] });
		assert.equal(merge.status, 0, merge.stderr);
		assert.equal(merge.output, '');
	});

	test('a tag pushed by hand still releases, and must match the plugin version', () => {
		assert.equal(decide({ refType: 'tag', refName: 'v' + version }).output, 'new=' + version);
		assert.equal(decide({ refType: 'tag', refName: 'v' + version, released: ['v' + version] }).output, '', 'already released by the merge');
		const wrong = decide({ refType: 'tag', refName: 'v9.9.9' });
		assert.equal(wrong.status, 1);
		assert.match(wrong.stderr, /Tag v9\.9\.9 does not match plugin version/);
		assert.equal(wrong.output, '');
	});

	test('tests, builds and publishes only for a new version', () => {
		const after = workflow.split('- name: Find the version to release')[1].split(/\n {6}- /).slice(1);
		assert.deepEqual(after.map(step => step.split('\n')[0]), ['run: npm ci', 'run: npm test', 'run: npm run build', 'name: Create the release']);
		for (const step of after) {
			assert.match(step, /\n {8}if: steps\.version\.outputs\.new(\n|$)/, step.split('\n')[0]);
		}
	});

	test('tags the commit that was merged, and waits for another run on the same commit', () => {
		assert.match(workflow, /gh release create "v\$version" .* --target "\$GITHUB_SHA"/);
		assert.match(workflow, /\nconcurrency: release-\$\{\{ github\.sha \}\}\n/);
	});

	test('publishes the notes made from CHANGELOG.md', () => {
		assert.match(workflow, /section of CHANGELOG\.md/);
		assert.match(workflow, /plugin-files\.mjs release-notes "\$version" > release-notes\.md/);
		assert.match(workflow, /--notes-file release-notes\.md/);
		assert.doesNotMatch(workflow, /--generate-notes/);
	});

	test('names the release after the version, and the files browser-nativesaver-VERSION.json, nativesaver-files-VERSION.json and nativesaver-tiddlers-VERSION.json', () => {
		assert.match(workflow, /--title "\$version"/);
		assert.match(workflow, /cp 'dist\/\$__plugins_slaymaker1907_browser-nativesaver\.json' "browser-nativesaver-\$version\.json"/);
		assert.match(workflow, /cp 'dist\/\$__plugins_theophile\.dev_nativesaver-files\.json' "nativesaver-files-\$version\.json"/);
		assert.match(workflow, /cp 'dist\/\$__plugins_theophile\.dev_nativesaver-tiddlers\.json' "nativesaver-tiddlers-\$version\.json"/);
		assert.match(workflow, /gh release create "v\$version" "browser-nativesaver-\$version\.json" "nativesaver-files-\$version\.json" "nativesaver-tiddlers-\$version\.json" /);
	});

	test('attaches the loader as loader-VERSION.zip, with its files at the top', () => {
		const zip = /\n\(cd loader && zip -X "\.\.\/loader-\$version\.zip" ([^)\n]*)\)\n/.exec(stepScript('Create the release'));
		assert.ok(zip, 'no zip of the loader');
		assert.deepEqual(zip[1].split(' '), LOADER_FILES);
		assert.match(workflow, /gh release create "v\$version" "browser-nativesaver-\$version\.json" "nativesaver-files-\$version\.json" "nativesaver-tiddlers-\$version\.json" "loader-\$version\.zip" /);
	});

	test('the files it attaches are the ones the build writes', () => {
		for (const plugin of PLUGINS) {
			assert.ok(workflow.includes("cp 'dist/" + plugin.dist + "' \"" + plugin.file + "-$version.json\""), plugin.file);
			assert.ok(distFile(plugin).endsWith('/dist/' + plugin.dist));
		}
	});
});
