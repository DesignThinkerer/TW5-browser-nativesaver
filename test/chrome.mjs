// Finds a local Chrome for the browser tests and starts it with playwright-core.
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
