// Finds a local Chrome for the browser tests, starts it with playwright-core, and tells whether
// it can read a file handle back from IndexedDB.
import { existsSync } from 'node:fs';

export const chromePath = [
	process.env.CHROME_PATH,
	'/usr/bin/google-chrome',
	'/usr/bin/google-chrome-stable',
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser',
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find(path => path && existsSync(path));

export const skipWithoutChrome = chromePath ? false : 'Chrome not found (set CHROME_PATH)';

export async function launchChrome() {
	const { chromium } = await import('playwright-core');
	return chromium.launch({
		executablePath: chromePath,
		// Chrome's sandbox does not run as root (for example in containers).
		args: process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : []
	});
}

// Whether this Chrome can store a private file's handle in IndexedDB and read it back.
// Some headless builds crash when reading it, so the probe uses its own browser.
export async function canRestoreHandles(launch, origin) {
	const browser = await launch();
	try {
		const page = await browser.newPage();
		await page.goto(origin + '/probe');
		const closed = new Promise(resolve => page.once('close', () => resolve(false)));
		const restored = page.evaluate(async () => {
			const db = await new Promise((resolve, reject) => {
				const request = indexedDB.open('probe', 1);
				request.onupgradeneeded = () => request.result.createObjectStore('handles');
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			const run = (mode, action) => new Promise((resolve, reject) => {
				const transaction = db.transaction('handles', mode);
				const request = action(transaction.objectStore('handles'));
				transaction.oncomplete = () => resolve(request.result);
				transaction.onerror = () => reject(transaction.error);
			});
			const handle = await (await navigator.storage.getDirectory()).getFileHandle('probe.html', { create: true });
			await run('readwrite', store => store.put(handle, 'probe'));
			return (await run('readonly', store => store.get('probe'))).kind === 'file';
		}).catch(() => false);
		return await Promise.race([restored, closed]);
	} finally {
		await browser.close().catch(() => {});
	}
}
