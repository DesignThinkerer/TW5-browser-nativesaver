// The companion plugin's tests again, on the oldest TiddlyWiki the plugins support. TiddlyWiki
// boots once in a process, and each test file runs in its own.
process.env.COMPANION_CORE = 'tiddlywiki-oldest';
await import('./companion.test.mjs');
