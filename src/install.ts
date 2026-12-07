/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/install.js
type: application/javascript
module-type: library

"Install app": installing the page as an app of its own, where the browser offers it and the
page has a manifest, as the loader gives each wiki.

\*/
import { logDebug } from "./config";

// Chrome's navigator.install(), the Web Install API: not in TypeScript's DOM types yet.
interface InstallingNavigator extends Navigator {
    install?: () => Promise<unknown>;
}

// Whether the page can be installed as an app from here: the browser has navigator.install(),
// the page links a manifest (the loader adds one to each wiki, with its favicon as the icon),
// and the page is not running as an app already.
export function canInstallApp(): boolean {
    try {
        const navigator = window.navigator as InstallingNavigator;
        const asApp = typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches;
        return typeof navigator.install === "function" && !!window.document.querySelector('link[rel="manifest"]') && !asApp;
    } catch (err) {
        return false;
    }
}

// "Install app": opens the browser's install prompt for this page, on the click, as the browser
// wants. With no argument, the browser reads the page's own manifest. A refusal, the user's or
// the browser's, is logged only: the user saw the prompt, or nothing.
export async function installApp(): Promise<void> {
    try {
        const navigator = window.navigator as InstallingNavigator;
        if (typeof navigator.install === "function") {
            await navigator.install();
        }
    } catch (err) {
        logDebug("Could not install the app: %o", err);
    }
}
