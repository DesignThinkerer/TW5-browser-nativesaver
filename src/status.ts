/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/status.js
type: application/javascript
module-type: library

What the settings page and the dialog show about saving.

\*/
import { isBackupCopy } from "./backups";
import { logDebug, setupLogging, TWWiki } from "./config";
import { getWikiFileName, isServedFromFS, pageFileName, pageFolder } from "./page";
import { canInstallApp } from "./install";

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
    // For a conflict: "yes" when the tab found it coming back into view, not at a save.
    "on-return": "" | "yes";
    // Where the listed backups are, as "folder/backups/wiki", or "" while none are listed, and
    // how many older ones the list leaves out, or "".
    "backup-folder": string;
    "backups-more": string;
    // On a web server that takes PUT, which saves the wiki: "checks" when it refuses a save over
    // a version this page does not know (it gives ETags), "no-checks" when it cannot. ""
    // elsewhere.
    server: "" | "checks" | "no-checks";
    // With backups on such a server: "yes" when the server does not list its files, so that no
    // backups are kept there.
    "no-backups": "" | "yes";
    // "yes" when the page can be installed as an app from the settings: the browser has
    // navigator.install(), the page has a manifest, as the loader gives, and is not an app yet.
    install: "" | "yes";
    // For a conflict, once the file is read: the titles that changed in the file only, on this
    // page only, and on both sides differently, since this page last had the file's version, as
    // TiddlyWiki lists. "" for none, or until they are known.
    "changed-in-file": string;
    "changed-on-page": string;
    "changed-on-both": string;
    // Of those, the titles this page did not have when it last had the file's version, and those
    // the file or this page deleted since.
    added: string;
    "deleted-in-file": string;
    "deleted-on-page": string;
    // "yes" when the file's changes can be taken into this page (see merge.ts).
    "can-combine": "" | "yes";
    // "reading" while the file is read for lists not known yet, "read" once they are, else "".
    changes: "" | "reading" | "read";
}

export const EMPTY_STATUS: SaverStatus = {
    state: "", file: "", remembered: "no", permission: "", "last-saved": "", error: "", "opened-from": "", "suggested-name": "", "page-file": "", "page-folder": "", "can-reload": "", "website-version": "", "on-return": "", "backup-folder": "", "backups-more": "", server: "", "no-backups": "", install: "",
    "changed-in-file": "", "changed-on-page": "", "changed-on-both": "", added: "", "deleted-in-file": "", "deleted-on-page": "", "can-combine": "", changes: ""
};

// What the page and the browser tell: where the page was opened from, its file and folder, the
// name to suggest for the wiki file, and whether the browser can install it as an app.
export async function pageStatus(wiki: TWWiki): Promise<Partial<SaverStatus>> {
    return {
        "opened-from": isServedFromFS() ? "disk" : "web",
        "page-file": pageFileName() || "",
        "page-folder": pageFolder(),
        "suggested-name": pageFileName() || await getWikiFileName(wiki),
        install: canInstallApp() ? "yes" : ""
    };
}

// After "Forget the file": nothing chosen, and what the page and the browser tell, as before.
export function statusAfterReset(status: SaverStatus): SaverStatus {
    const kept: (keyof SaverStatus)[] = ["opened-from", "suggested-name", "page-file", "page-folder", "server", "install"];
    return Object.assign({ ...EMPTY_STATUS, state: "choose" }, ...kept.map(field => ({ [field]: status[field] })));
}

// For TiddlyWiki's question to the saver, once when the wiki opens: whether it saves here. A
// backup opened in a tab is a copy to look at, and stays as it was saved: saving it is left to
// TiddlyWiki's other savers, which download it. A browser that cannot save files says so.
export function canSaveHere(wiki: TWWiki): boolean {
    try {
        setupLogging(wiki);
        if (isBackupCopy()) {
            writeStatus(wiki, { ...EMPTY_STATUS, state: "copy", "opened-from": isServedFromFS() ? "disk" : "web" });
            return false;
        }
        const supported = typeof window.showSaveFilePicker === "function" && window.isSecureContext;
        if (!supported) {
            writeStatus(wiki, { ...EMPTY_STATUS, state: "unsupported" });
        }
        return supported;
    } catch (err) {
        logDebug(err);
        return false;
    }
}

export function writeStatus(wiki: TWWiki, status: SaverStatus) {
    try {
        wiki.addTiddler({ title: STATUS_TIDDLER, ...status });
    } catch (err) {
        logDebug("Could not update the status tiddler: %o", err);
    }
}
