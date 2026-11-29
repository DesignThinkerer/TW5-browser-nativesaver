// The GitHub release: its notes, made from README.md, and the workflow that publishes it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { releaseNotes } from '../scripts/plugin-files.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const readme = read('README.md');
const version = JSON.parse(read('src/plugin.info')).version;

describe('release notes', () => {
	const notes = releaseNotes('0.10.0', readme);

	test('tell how to install the file attached to the release', () => {
		assert.match(notes, /^## Install\n\nDownload `browser-nativesaver-0\.10\.0\.json` below and drag it into your wiki/);
		assert.match(notes, /Tested in Chrome on a computer \(86\+\)\. Edge 86\+ and Chrome on Android 132\+ should work, untested\./);
	});

	test('list the changes of that version from README.md, and only those', () => {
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

	test('cannot be made for a version that README.md does not describe', () => {
		assert.throws(() => releaseNotes('9.9.9', readme), /9\.9\.9/);
	});

	test('exist for the current plugin version, from the command line', () => {
		const output = execFileSync(process.execPath, ['scripts/plugin-files.mjs', 'release-notes', version], {
			cwd: new URL('../', import.meta.url), encoding: 'utf8'
		});
		assert.equal(output.trim(), releaseNotes(version, readme).trim());
	});
});

describe('release workflow', () => {
	const workflow = read('.github/workflows/release.yml');

	test('publishes the notes made from README.md', () => {
		assert.match(workflow, /plugin-files\.mjs release-notes "\$version" > release-notes\.md/);
		assert.match(workflow, /--notes-file release-notes\.md/);
		assert.doesNotMatch(workflow, /--generate-notes/);
	});

	test('names the release after the version and the file browser-nativesaver-VERSION.json', () => {
		assert.match(workflow, /--title "\$version"/);
		assert.match(workflow, /cp 'dist\/\$__plugins_slaymaker1907_browser-nativesaver\.json' "browser-nativesaver-\$version\.json"/);
		assert.match(workflow, /gh release create "\$GITHUB_REF_NAME" "browser-nativesaver-\$version\.json"/);
	});
});
