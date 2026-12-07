// scripts/screenshot.mjs, which retakes docs/settings.webp, run into a temporary file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { skipWithoutChrome } from './chrome.mjs';

const file = path => fileURLToPath(new URL('../' + path, import.meta.url));

// The width and height of a WebP image, from its header.
function webpSize(data) {
	assert.equal(data.toString('ascii', 0, 4) + data.toString('ascii', 8, 12), 'RIFFWEBP');
	switch (data.toString('ascii', 12, 16)) {
		case 'VP8 ': return [data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff];
		case 'VP8L': { const bits = data.readUInt32LE(21); return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1]; }
		case 'VP8X': return [data.readUIntLE(24, 3) + 1, data.readUIntLE(27, 3) + 1];
	}
	assert.fail('not a WebP image');
}

test('the screenshot of the settings has twice the size the site gives it', { skip: skipWithoutChrome }, () => {
	const [, width, height] = readFileSync(file('docs/index.html'), 'utf8').match(/<img src="settings\.webp" width="(\d+)" height="(\d+)"/);
	const out = join(mkdtempSync(join(tmpdir(), 'nativesaver-screenshot-')), 'settings.webp');
	execFileSync(process.execPath, [file('scripts/screenshot.mjs'), out], { stdio: 'pipe' });
	assert.deepEqual(webpSize(readFileSync(out)), [2 * width, 2 * height], 'a new one');
	assert.deepEqual(webpSize(readFileSync(file('docs/settings.webp'))), [2 * width, 2 * height], 'the site\'s');
});
