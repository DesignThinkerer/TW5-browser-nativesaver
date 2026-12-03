/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/status.js
type: application/javascript
module-type: library

What the settings page and the dialog show about saving.

\*/
import { logDebug, TWWiki } from "./config";

// Not saved with the wiki ($:/temp/); the settings page shows it.
const STATUS_TIDDLER = "$:/temp/plugins/slaymaker1907/browser-nativesaver/status";

// What the settings page and the dialog show about saving. Field values are strings, as in
// any tiddler. "state" is what the user sees first:
// - ready: saves go to the file; choose: no file yet; allow: Chrome needs permission again;
// - conflict: the file was changed elsewhere; error: the last save failed;
// - unsupported: this browser cannot save files.
// Whether the plugin is turned off is read from its settings instead.
export type SaverState = "" | "ready" | "choose" | "allow" | "conflict" | "error" | "unsupported" | "copy";

export interface SaverStatus {
    state: SaverState;
    file: string;
    remembered: "yes" | "no";
    permission: string; // "granted", "prompt", "denied", or "" when unknown
    "last-saved": string; // TiddlyWiki date (UTC), or ""
    error: string;
    "opened-from": "" | "disk" | "web";
    "suggested-name": string;
    // The file this page was opened from, from its address, or "" when it has no file name.
    "page-file": string;
    // The folder of a wiki opened from disk, from the page's address, or "".
    "page-folder": string;
    // For a conflict, from ConflictHelp: "yes" when reloading this page shows the file's version.
    "can-reload": "" | "yes" | "no";
    // For a conflict, from ConflictHelp: "yes" when this page is a website's version of the wiki
    // and the file holds the version the user saved.
    "website-version": "" | "yes";
    // Where the listed backups are, as "folder/backups/wiki", or "" while none are listed, and
    // how many older ones the list leaves out, or "".
    "backup-folder": string;
    "backups-more": string;
    // The wiki's name in the loader, for a wiki opened there, or "".
    loader: string;
}

export const EMPTY_STATUS: SaverStatus = {
    state: "", file: "", remembered: "no", permission: "", "last-saved": "", error: "", "opened-from": "", "suggested-name": "", "page-file": "", "page-folder": "", "can-reload": "", "website-version": "", "backup-folder": "", "backups-more": "", loader: ""
};

export function writeStatus(wiki: TWWiki, status: SaverStatus) {
    try {
        wiki.addTiddler({ title: STATUS_TIDDLER, ...status });
    } catch (err) {
        logDebug("Could not update the status tiddler: %o", err);
    }
}
