// scripts/screenshot.mjs, which retakes the site's screenshots, run into a temporary folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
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

test('the screenshots have twice the size the site gives them', { skip: skipWithoutChrome }, () => {
	const out = mkdtempSync(join(tmpdir(), 'nativesaver-screenshot-'));
	execFileSync(process.execPath, [file('scripts/screenshot.mjs'), out], { stdio: 'pipe' });
	const taken = readdirSync(out).sort();
	assert.deepEqual(taken, ['conflict.webp', 'settings.webp']);
	for (const name of taken) {
		assert.deepEqual(webpSize(readFileSync(join(out, name))), webpSize(readFileSync(file('docs/' + name))), name + ': the site\'s, of the same size');
	}
	const shown = [...readFileSync(file('docs/index.html'), 'utf8').matchAll(/<img src="(\w+\.webp)" width="(\d+)" height="(\d+)"/g)];
	assert.ok(shown.some(([, name]) => name === 'settings.webp'), 'the settings are shown');
	for (const [, name, width, height] of shown) {
		assert.ok(taken.includes(name), name + ': taken by the script');
		assert.deepEqual(webpSize(readFileSync(join(out, name))), [2 * width, 2 * height], name);
	}
});
