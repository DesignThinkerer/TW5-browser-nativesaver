/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/status.js
type: application/javascript
module-type: library

What the settings page and the dialog show about saving.

\*/
import { isBackupCopy } from "./backups";
import { isEnabled, logDebug, SaverStyle, setting, setupLogging, SHOW_WELCOME_MODAL_FIELD, TWWiki, usesFolder, YES } from "./config";
import { ConflictHelp, errorText, notAllowedMessage, SaveError } from "./errors";
import { canInstallApp } from "./install";
import { locationName, SaveLocation } from "./location";
import { getWikiFileName, isServedFromFS, isServedFromWeb, pageFileName, pageFolder } from "./page";

declare const $tw: any;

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
    // Of changed-on-both, the titles whose own tiddler did not change on this page (only open in a draft here).
    "draft-only": string;
    // "yes" when the file's changes can be taken into this page (see merge.ts).
    "can-combine": "" | "yes";
    // "reading" while the file is read for lists not known yet, "read" once they are, else "".
    changes: "" | "reading" | "read";
}

export const EMPTY_STATUS: SaverStatus = {
    state: "", file: "", remembered: "no", permission: "", "last-saved": "", error: "", "opened-from": "", "suggested-name": "", "page-file": "", "page-folder": "", "can-reload": "", "website-version": "", "on-return": "", "backup-folder": "", "backups-more": "", server: "", "no-backups": "", install: "",
    "changed-in-file": "", "changed-on-page": "", "changed-on-both": "", added: "", "deleted-in-file": "", "deleted-on-page": "", "draft-only": "", "can-combine": "", changes: ""
};

export interface LeftLocation {
    // Null for the remembered file or folder, not in use yet.
    location: SaveLocation | null;
    status: Partial<SaverStatus>;
}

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

export function readyStatus(): Partial<SaverStatus> {
    return { state: "ready", permission: "granted", error: "", "can-reload": "", "website-version": "" };
}

export function savedStatus(lastSaved: string): Partial<SaverStatus> {
    return { ...readyStatus(), "last-saved": lastSaved };
}

export function clearSaverDirty(): void {
    const handler = typeof $tw !== "undefined" && $tw.saverHandler;
    if (handler && typeof handler.updateDirtyStatus === "function") {
        handler.numChanges = 0;
        handler.updateDirtyStatus();
    }
}

// The page has changes that are in no file, where TiddlyWiki counts none. With `titles`, only if
// TiddlyWiki would count one of them: it has a filter for it where it counts changes.
export function markSaverDirty(titles?: string[]): void {
    const handler = typeof $tw !== "undefined" && $tw.saverHandler;
    if (titles) {
        const each = (add: (tiddler: any, title: string) => void) => titles.forEach(title => add($tw.wiki.getTiddler(title), title));
        if (!handler || !handler.filterFn || handler.filterFn.call($tw.wiki, each).length === 0) {
            return;
        }
    }
    if (handler && typeof handler.updateDirtyStatus === "function" && !(handler.numChanges > 0)) {
        handler.numChanges = 1;
        handler.updateDirtyStatus();
    }
}

// What a failed save or file choice means for the status, the dialog, and TiddlyWiki's alert.
export function failureOutcome(err: unknown, onReturn = false): { changes: Partial<SaverStatus>, help?: ConflictHelp, askInModal: boolean, alert: string | null } {
    const message = err instanceof SaveError ? err.message : errorText(err);
    const needs = err instanceof SaveError ? err.needs : undefined;
    if (!needs) {
        return { changes: { state: "error", error: message }, askInModal: false, alert: message };
    }
    const help = needs === "conflict" && err instanceof SaveError ? err.help : undefined;
    const state: SaverState = needs === "cancelled" ? "choose" : needs === "declined" || needs === "ask" ? "error" : needs;
    return {
        changes: {
            state, error: message,
            "can-reload": needs === "conflict" ? (help && help.reload ? "yes" : "no") : "",
            "website-version": help && help.website ? "yes" : "", "on-return": onReturn ? "yes" : ""
        },
        help,
        askInModal: needs !== "cancelled" && needs !== "declined",
        alert: null
    };
}

// Status update when "Save to" switches between one file and the folder.
export function statusOnStyleSwitch(status: SaverStatus, current: SaveLocation | null, style: SaverStyle, shownStyle: SaverStyle, left: LeftLocation | null): { left: LeftLocation | null, changes: Partial<SaverStatus> } | null {
    // On a server that takes PUT, saves go to its file whatever the choice.
    if (status.server || usesFolder(style) === usesFolder(shownStyle)) {
        return null;
    }
    const matching = current && usesFolder(current.style) === usesFolder(style) ? current : null;
    const restored = matching && left && left.location === matching ? left.status : { state: "ready" as SaverState };
    const back = !current && left && !left.location ? left.status : null;
    const { state, error, "can-reload": canReload, "website-version": websiteVersion } = status;
    const nextLeft = matching || back || !status.file ? null
        : { location: current, status: { state, error, file: status.file, "can-reload": canReload, "website-version": websiteVersion } };
    const changes = back || (matching ? { ...restored, file: locationName(matching) }
        : { state: "choose" as SaverState, file: "", error: "", "can-reload": "" as const, "website-version": "" as const });
    return { left: nextLeft, changes };
}

export function allowRefusedStatus(name: string, permission: PermissionState): Partial<SaverStatus> {
    return { state: "allow", permission, error: notAllowedMessage(name), "can-reload": "", "website-version": "" };
}

export function triggerSave() {
    $tw.rootWidget.dispatchEvent({ type: "tm-save-wiki" });
}

export function tabSaverState(conflicts: { currentRevision(): string | null, combinedFrom?: string | null }, status: SaverStatus, onServer: boolean, location: SaveLocation | null) {
    return {
        revision: conflicts.currentRevision(),
        combinedFrom: conflicts.combinedFrom,
        conflict: status.state === "conflict",
        onServer,
        locationFile: location ? locationName(location) : null,
        statusFile: status.file,
        remembered: status.remembered === "yes"
    };
}

export function shouldShowWelcome(wiki: TWWiki, state: SaverState, saveSettled: boolean): boolean {
    return setting(wiki, SHOW_WELCOME_MODAL_FIELD) === YES && isEnabled(wiki) && state !== "ready" && state !== "unsupported" && !saveSettled;
}

// After "Forget the file": nothing chosen, and what the page and the browser tell, as before.
export function statusAfterReset(status: SaverStatus): SaverStatus {
    const kept: (keyof SaverStatus)[] = ["opened-from", "suggested-name", "page-file", "page-folder", "server", "install"];
    return Object.assign({ ...EMPTY_STATUS, state: "choose" }, ...kept.map(field => ({ [field]: status[field] })));
}

export const hasFilePickers = () => typeof window.showSaveFilePicker === "function" && !!window.isSecureContext;

// For TiddlyWiki's question to the saver, once when the wiki opens: whether it saves here. A
// backup opened in a tab is a copy to look at, and stays as it was saved: saving it is left to
// TiddlyWiki's other savers, which download it. Without file pickers, the plugin saves only over
// http(s) when the page's server takes PUT, and starts as "unsupported" until the server answers.
export function canSaveHere(wiki: TWWiki): boolean {
    try {
        setupLogging(wiki);
        if (isBackupCopy()) {
            writeStatus(wiki, { ...EMPTY_STATUS, state: "copy", "opened-from": isServedFromFS() ? "disk" : "web" });
            return false;
        }
        if (hasFilePickers()) {
            return true;
        }
        writeStatus(wiki, { ...EMPTY_STATUS, state: "unsupported" });
        return isServedFromWeb();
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
