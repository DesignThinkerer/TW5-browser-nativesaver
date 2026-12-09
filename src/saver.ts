/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/saver.js
type: application/javascript
module-type: saver

Saves the wiki to a file on disk with the File System Access API, which Chromium browsers have.
Compiled from TypeScript, without its comments. The source is at
https://github.com/DesignThinkerer/TW5-browser-nativesaver

\*/
"use strict";
import { ALLOW_INDEXED_DB_FIELD, getSaverStyle, isEnabled, logDebug, onMessages, onSettingChange, PLUGIN_NAME, SAVER_STYLE_FIELD, SaverCapability, SaverHandler, SaverInfo, SaverStyle, setting, setupLogging, SHOW_WELCOME_MODAL_FIELD, TWSaver, TWSaverCB, TWWiki, usesFolder, YES } from "./config";
import { errorName, errorText, goneMessage, notAllowedMessage, SaveError } from "./errors";
import { ensurePermission, stillExists } from "./files";
import { canUseIndexedDB, forgetRememberedHandle, readRememberedHandle } from "./remembered";
import { provideWikiFolder } from "./folder";
import { fileOfOtherStyle, fileToStartIn, findLocation, followWikiFileName, knownWikiFileName, locationName, pickerId, SaveLocation } from "./location";
import { ServerWiki, serverWiki } from "./put";
import { canSaveHere, EMPTY_STATUS, pageStatus, SaverState, SaverStatus, statusAfterReset, writeStatus } from "./status";
import { openDialog } from "./accessible-dialog";
import { installApp } from "./install";
import { ConflictCheck, onPageShown, Overwrite, withSaveLock } from "./conflict";
import { BackupPlace, Backups, fileToReplace, keepFirst, placeIn, placeOf } from "./backups";
import { handleStorage } from "./storage";
import { ChangeReport } from "./merge";

// TiddlyWiki gives every module its $tw object.
declare const $tw: any;

class FileSystemSaver implements TWSaver {
    public info: SaverInfo = {
        name: PLUGIN_NAME,
        priority: 100000,
        capabilities: [SaverCapability.Save, SaverCapability.AutoSave]
    };
    // Where saves go, with what this page knows of the file there. Null until it is found or
    // chosen, and again once it is forgotten or gone.
    private location: SaveLocation | null = null;
    // Saves run one after another, never interleaved.
    private queue: Promise<void> = Promise.resolve();
    private status: SaverStatus = { ...EMPTY_STATUS };
    // Settles once the startup check (status and dialog) is done.
    public ready: Promise<void> = Promise.resolve();
    // Set by "Replace" and "Combine and save" for the save they start (see Overwrite). Taken by the
    // next save, whatever its result, and cleared by choosing another file or forgetting it.
    private overwriteNext: Overwrite = null;
    // Set while "Combine and save" runs: a second click does nothing.
    private combining = false;
    // How many times "Forget the file" was used: a save that started before shows nothing.
    private resets = 0;
    // Set when the remembered file or folder must not be used: after "Forget the file", or when
    // it no longer exists. Saves ask for one, without trying it again, until one is chosen.
    private askForLocation = false;
    // Set once a save has finished or a file was chosen, after which that outcome, not the
    // startup check, is shown.
    private saveSettled = false;
    // The situation the dialog was last shown for, until a save succeeds.
    private dialogShownFor: string | null = null;
    private backups: Backups;
    private conflicts: ConflictCheck;
    // For a conflict: what each side changed.
    private changes = new ChangeReport(this.wiki, () => this.status, changes => this.updateStatus(changes));
    // Whether a file is the one this page was opened from, or last saved.
    private isThisPage = (file: File) => this.conflicts.hasSameRevision(file);
    // The save style the status shows, until the setting changes.
    private shownStyle = getSaverStyle(this.wiki);
    // The wiki file on the page's web server, when the server takes PUT: saves go there, by
    // PUT, and nothing is chosen, remembered or asked.
    private server: Promise<ServerWiki | null>;
    // The remembered folder, as the wiki opened with access to it: its backups, until a save
    // finds the location.
    private rememberedPlace: BackupPlace | null = null;
    // The location in use, and its status, when "Save to" changed to the other mode: shown again
    // when it comes back to that location.
    private left: { location: SaveLocation, status: Partial<SaverStatus> } | null = null;

    constructor(private wiki: TWWiki) {
        this.server = serverWiki();
        this.backups = new Backups(wiki, changes => this.updateStatus(changes));
        this.conflicts = new ConflictCheck(wiki);
        provideWikiFolder({ wiki, location: () => this.location, isThisPage: this.isThisPage, server: () => this.server });
        setupLogging(wiki);
        logDebug("Constructing a FileSystemSaver");
    }

    // Returns where to save for the current save style, asking the user if needed.
    // Nothing is cached on failure, so the next save asks again.
    async getLocation(interactive = true): Promise<SaveLocation> {
        const style = getSaverStyle(this.wiki);
        const startIn = fileOfOtherStyle(this.location, style);
        if (startIn) {
            logDebug("Save style changed to %o, choosing a new location.", style);
            this.location = null;
            this.backups.clear();
        }
        if (this.location) {
            // With backups or not, in the same folder.
            this.location.style = style;
            return this.location;
        }
        const location = await this.findLocation(style, this.askForLocation, startIn, interactive);
        this.useLocation(location);
        return location;
    }

    // Saves go to `location` from now on.
    private useLocation(location: SaveLocation) {
        // A remembered location keeps the list made when the wiki opened; one just chosen may be
        // another folder.
        if (location.picked) {
            this.backups.clear();
        }
        this.location = location;
        this.askForLocation = false;
        this.rememberedPlace = null;
        this.updateStatus({ file: locationName(location), remembered: location.remembered ? "yes" : "no" });
    }

    private findLocation(style: SaverStyle, skipRemembered: boolean, startIn: FileSystemHandle | undefined, interactive: boolean): Promise<SaveLocation> {
        return findLocation(this.wiki, this.isThisPage, style, skipRemembered, startIn, interactive, () => this.forgetGone());
    }

    // The file or folder remembered from an earlier visit. On a server that takes PUT, none is
    // used.
    private async rememberedHandle(): Promise<FileSystemHandle | null> {
        return await this.server ? null : readRememberedHandle(this.wiki);
    }

    // The remembered file or folder no longer exists: saves ask for a new one, and it is forgotten
    // so that the next visit doesn't say so again.
    private async forgetGone() {
        this.askForLocation = true;
        this.rememberedPlace = null;
        this.backups.clear();
        await forgetRememberedHandle();
    }

    private updateStatus(changes: Partial<SaverStatus>) {
        this.status = { ...this.status, ...changes };
        writeStatus(this.wiki, this.status);
    }

    // What the dialog is about: the state and the file.
    private situation(): string {
        return `${this.status.state}\n${this.status.file}`;
    }

    // Opens the dialog for the current state, unless it is already open.
    private showDialog(asked: boolean) {
        this.dialogShownFor = this.situation();
        logDebug("Showing the dialog for state %o", this.status.state);
        const state = this.status.state;
        openDialog(() => this.status.state === state, asked);
    }

    // Starts a save, as the save button does.
    private saveNow() {
        $tw.rootWidget.dispatchEvent({ type: "tm-save-wiki" });
    }

    // The buttons in the settings and the dialog send these messages.
    private listenToButtons() {
        onMessages({
            "ns-choose-file": () => this.chooseFile(),
            "ns-allow-access": () => this.allowAccess(),
            "ns-overwrite": () => this.overwrite(),
            "ns-combine": () => this.combine(),
            "ns-forget-file": () => this.reset(),
            "ns-install-app": () => installApp()
        });
    }

    // "Allow saving": asks Chrome for permission, then saves. Asked now, not during the save:
    // Chrome only opens its prompt, like the pickers, within a few seconds of a click, and
    // rendering a big or password-protected wiki for the save can take longer than that.
    async allowAccess() {
        try {
            const handle = this.location ? this.location.permissionHandle : await this.rememberedHandle();
            if (handle && (await handle.queryPermission({ mode: "readwrite" })) !== "granted") {
                const permission = await handle.requestPermission({ mode: "readwrite" });
                if (permission !== "granted") {
                    // The user has just answered Chrome: the status says so, without a dialog.
                    this.saveSettled = true;
                    this.updateStatus({ state: "allow", permission, error: notAllowedMessage(handle.name), "can-reload": "", "website-version": "" });
                    return;
                }
            }
        } catch (err) {
            // The save asks again, and reports what is wrong.
            logDebug("Could not ask for permission: %o", err);
        }
        this.saveNow();
    }

    // "Choose the wiki file", "Choose a different file": asks for it, even if one is remembered,
    // then saves. Asked now, not during the save, for the same reason as in allowAccess.
    async chooseFile() {
        // On a server that takes PUT, the wiki saves to its file there.
        if (await this.server) {
            return;
        }
        this.overwriteNext = null;
        const style = getSaverStyle(this.wiki);
        let location: SaveLocation;
        try {
            location = await this.findLocation(style, true, await fileToStartIn(this.wiki, this.location, style), true);
        } catch (err) {
            // Cancelling leaves the file in use as it is. Anything else is shown; TiddlyWiki is
            // not saving, so its alert has to be replaced by the dialog.
            const cancelled = err instanceof SaveError && err.needs === "cancelled";
            if (!(cancelled && this.location) && this.reportFailure(err, true) !== null) {
                this.showDialog(true);
            }
            return;
        }
        // A save under way ends in the file it started with. From here on the status shows what
        // was chosen, not what the startup check finds.
        this.queue = this.queue.then(() => this.useLocation(location));
        await this.queue;
        this.saveSettled = true;
        this.saveNow();
    }

    // "Replace": the next save skips the consistency check once. The file's version is kept: as a
    // backup, by that save, or without backups downloaded now, on the click. If it cannot be,
    // nothing is replaced.
    async overwrite() {
        const server = await this.server;
        const found = this.rememberedPlace && this.rememberedPlace.wikiFileName;
        try {
            await keepFirst(this.wiki, this.noBackups(server), () => server ? server.current() : fileToReplace(this.wiki, this.location, this.isThisPage, found));
        } catch (err) {
            this.failed(err);
            return;
        }
        this.overwriteNext = "replace";
        this.saveNow();
    }

    // "Combine and save": when the file's changes can still be combined with this page's, keeps
    // the file's version first, as "Replace" does, takes them in, then saves over that version
    // only: a newer one is a conflict again. Else the dialog says why not.
    async combine() {
        if (this.combining) {
            return;
        }
        this.combining = true;
        try {
            const server = await this.server;
            // Chrome's prompt, if needed, on the click, before the file is read.
            const handle = server ? null : this.location ? this.location.permissionHandle : await this.rememberedHandle();
            if (handle) {
                await ensurePermission(handle, true);
            }
            const file = await this.changes.combine(version => keepFirst(this.wiki, this.noBackups(server), async () => version));
            if (file) {
                await this.conflicts.adopt(file, server, this.location);
                this.overwriteNext = "combine";
                this.saveNow();
            } else if (this.status.state === "conflict") {
                this.showDialog(true);
            }
        } catch (err) {
            this.failed(err);
        } finally {
            this.combining = false;
        }
    }

    // Whether the server does not list its files, so that backups cannot be kept there.
    private noBackups(server: ServerWiki | null): boolean {
        return !!server && this.status["no-backups"] === "yes";
    }

    // A button's action that failed: the dialog says why.
    private failed(err: unknown) {
        if (this.reportFailure(err, true) !== null) {
            this.showDialog(true);
        }
    }

    // When the page comes back into view: whether the wiki file was changed elsewhere meanwhile,
    // shown as an autosave shows it. Only while the wiki saves as it is, and nothing is asked. A
    // look that fails stops nothing queued after it.
    private lookAtFile(): Promise<void> {
        const look = this.queue.then(async () => {
            if (this.status.state !== "ready" || !isEnabled(this.wiki) || !this.conflicts.shouldCheck()) {
                return;
            }
            const wikiFile = this.rememberedPlace && this.rememberedPlace.wikiFileName;
            const where = { server: await this.server, location: this.location, useRemembered: !this.askForLocation, wikiFile, isThisPage: this.isThisPage };
            const conflict = await this.conflicts.changedElsewhere(where);
            if (conflict && this.status.state === "ready") {
                this.reportFailure(conflict, false, true);
            }
        });
        this.queue = look.catch(() => {});
        return look;
    }

    // Settles when the saves started so far are over.
    idle(): Promise<void> {
        return this.queue;
    }

    private async refreshPermission() {
        if (!this.location) {
            return;
        }
        try {
            this.updateStatus({ permission: await this.location.permissionHandle.queryPermission({ mode: "readwrite" }) });
        } catch (err) {
            logDebug("Could not query permission: %o", err);
        }
    }

    // On opening the wiki: show whether a file is remembered and whether Chrome will ask for
    // permission, and show the dialog only when the first save will need a click.
    async startup() {
        pickerId();
        // Let TiddlyWiki finish starting up: its root widget and modal manager come after the savers.
        await new Promise(resolve => window.setTimeout(resolve, 0));
        this.changes.opened();
        this.listenToButtons();
        onPageShown(() => this.lookAtFile());
        onSettingChange(this.wiki, ALLOW_INDEXED_DB_FIELD, () => this.forgetIfNotAllowed());
        onSettingChange(this.wiki, SAVER_STYLE_FIELD, () => this.styleChanged());
        let state: SaverState = "choose";
        // Where to list the backups right away: on the server, or in the remembered folder.
        let backupsIn: BackupPlace | null = null;
        try {
            const where = await pageStatus(this.wiki);
            this.updateStatus(this.saveSettled ? where : { ...where, state });
            const server = await this.server;
            const style = getSaverStyle(this.wiki);
            const handle = server ? null : await readRememberedHandle(this.wiki);
            const expectedKind = style === SaverStyle.SingleFile ? "file" : "directory";
            if (server) {
                const shown = await server.open(this.conflicts, !this.saveSettled && this.conflicts.shouldCheck());
                state = shown.state;
                if (!this.saveSettled) {
                    this.updateStatus(shown);
                    this.changes.describe(state === "conflict" ? { reload: true, website: false, file: () => server.current() } : undefined);
                }
                if (style === SaverStyle.SingleFileVersionBackup) {
                    backupsIn = server.backupPlace;
                }
            } else if (handle && handle.kind === expectedKind) {
                const permission = await handle.queryPermission({ mode: "readwrite" });
                // The wiki file in a remembered folder, when it can be told.
                const wikiFile = style === SaverStyle.SingleFile ? null : await knownWikiFileName(handle as FileSystemDirectoryHandle, this.wiki, this.isThisPage);
                const file = wikiFile ? `${handle.name}/${wikiFile}` : handle.name;
                state = permission === "granted" ? "ready" : "allow";
                // With access already allowed, tell now if the file is gone, or has changes this
                // page doesn't. Once a save is under way in this page, its own checks decide.
                const checkNow = state === "ready" && !this.location && !this.saveSettled;
                const gone = checkNow && !(await stillExists(handle));
                if (checkNow && !gone && wikiFile) {
                    const dir = handle as FileSystemDirectoryHandle;
                    this.rememberedPlace = placeIn(dir, wikiFile, handleStorage(dir));
                    backupsIn = style === SaverStyle.SingleFileVersionBackup ? this.rememberedPlace : null;
                }
                const conflict = checkNow && !gone && this.conflicts.shouldCheck() ? await this.conflicts.openingConflict(handle, style, wikiFile) : null;
                if (conflict) {
                    state = "conflict";
                }
                if (gone) {
                    state = "choose";
                    await this.forgetGone();
                    if (!this.saveSettled) {
                        this.updateStatus({ state, file: "", remembered: "no", permission, error: goneMessage(handle.name) });
                    }
                } else if (!this.saveSettled) {
                    // A save may have finished meanwhile; its outcome is more recent.
                    this.updateStatus({
                        state, file, remembered: "yes", permission,
                        ...(conflict ? { error: conflict.message, "can-reload": conflict.help.reload ? "yes" : "no", "website-version": conflict.help.website ? "yes" : "" } : {})
                    });
                    this.changes.describe(conflict ? conflict.help : undefined);
                }
            }
        } catch (err) {
            logDebug("Could not check the remembered file: %o", err);
        }

        const showDialog = setting(this.wiki, SHOW_WELCOME_MODAL_FIELD) === YES;
        if (showDialog && isEnabled(this.wiki) && state !== "ready" && !this.saveSettled) {
            this.showDialog(false);
        }
        if (backupsIn && isEnabled(this.wiki)) {
            await this.backups.listRemembered(backupsIn);
        }
        // Left by an earlier visit, before the setting was disabled. Nothing stores one meanwhile.
        if (!canUseIndexedDB(this.wiki)) {
            await forgetRememberedHandle();
        }
    }

    // `interactive` is false for autosaves: they never open a picker, a permission prompt or a
    // question, so that declining one doesn't bring it back after every edit.
    async saveToDisk(text: string, interactive = true, overwrite: Overwrite = null) {
        const server = await this.server;
        if (server) {
            return this.saveToServer(server, text, overwrite);
        }
        let location = await this.getLocation(interactive);
        try {
            const followed = await followWikiFileName(location, this.wiki, this.isThisPage, interactive);
            if (followed !== location) {
                this.location = location = followed;
                this.updateStatus({ file: locationName(location) });
            }
            await this.writeTo(location, text, interactive, overwrite);
        } catch (err) {
            if (errorName(err) !== "NotFoundError") {
                throw err;
            }
            this.location = null;
            // The file or its folder was moved or deleted: ask for a new one, without an alert.
            await this.forgetGone();
            throw new SaveError(goneMessage(locationName(location)), err, "choose");
        }
    }

    // On a server that takes PUT, which serialises the saves of the tabs and refuses one over a
    // version this page does not know: no lock, and nothing in here asks the user. "Keep
    // backups" applies whatever "Save to" says.
    private async saveToServer(server: ServerWiki, text: string, overwrite: Overwrite) {
        const check = this.conflicts.shouldCheck() && overwrite !== "replace";
        const untouched = check && await server.check(this.conflicts) && !overwrite;
        const write = () => server.save(text, check);
        if (getSaverStyle(this.wiki) === SaverStyle.SingleFileVersionBackup) {
            await this.backups.saveWith(server.backupPlace, text, overwrite ? () => server.current() : null, untouched, write);
        } else {
            await write();
        }
        this.conflicts.saved(text);
        this.updateStatus({ server: server.checksStatus() });
    }

    private async writeTo(location: SaveLocation, text: string, interactive: boolean, overwrite: Overwrite) {
        await ensurePermission(location.permissionHandle, interactive);
        await withSaveLock(location, () => this.conflicts.checkAndWrite(location, text, overwrite, this.backups));
    }

    save(text: string, method: SaverCapability, callback: TWSaverCB) {
        setupLogging(this.wiki);
        const overwrite = this.overwriteNext;
        this.overwriteNext = null;
        if (!isEnabled(this.wiki)) {
            logDebug("Not saving since this saver is not enabled.");
            return false;
        }

        logDebug("Saving with method %o", method);
        const written = this.changes.rendered();
        const interactive = method !== SaverCapability.AutoSave;
        const run = () => this.saveToDisk(text, interactive, overwrite);
        const resets = this.resets;
        const result = this.queue.then(run, run);
        this.queue = result.catch(() => {});

        result.then(() => {
            this.saveSettled = true;
            this.dialogShownFor = null;
            this.changes.saved(written);
            logDebug("Successfully saved to file system");
            if (resets === this.resets) {
                this.updateStatus({ state: "ready", permission: "granted", "last-saved": $tw.utils.stringifyDate(new Date()), error: "", "can-reload": "", "website-version": "" });
            }
            callback(null);
        }, err => {
            // Not calling back leaves the wiki unsaved, without an alert.
            const message = this.reportFailure(err, interactive);
            if (message !== null) {
                callback(message);
            }
        });

        // Always true once we have tried: returning false makes TiddlyWiki also try the next saver.
        return true;
    }

    // Shows why a save, or choosing the file, failed. What the user can act on goes in the status
    // and, unless they cancelled, in the dialog; autosaves show the dialog once per situation, so
    // that "Not now" holds; `onReturn` when the tab found it coming back into view. Returns null
    // then, else the message for TiddlyWiki's alert, which already says "Error while saving".
    private reportFailure(err: unknown, interactive: boolean, onReturn = false): string | null {
        this.saveSettled = true;
        logDebug("Encountered error while saving: %o", err);
        const message = err instanceof SaveError ? err.message : errorText(err);
        const needs = err instanceof SaveError ? err.needs : undefined;
        if (needs) {
            const help = needs === "conflict" && err instanceof SaveError ? err.help : undefined;
            const state: SaverState = needs === "cancelled" ? "choose" : needs === "declined" || needs === "ask" ? "error" : needs;
            this.updateStatus({
                state, error: message,
                "can-reload": needs === "conflict" ? (help && help.reload ? "yes" : "no") : "",
                "website-version": help && help.website ? "yes" : "", "on-return": onReturn ? "yes" : ""
            });
            this.changes.describe(help, interactive);
            if (needs !== "cancelled" && needs !== "declined" && (interactive || this.dialogShownFor !== this.situation())) {
                this.showDialog(interactive);
            }
            return null;
        }
        this.updateStatus({ state: "error", error: message });
        this.refreshPermission();
        return message;
    }

    // Without "Remember the wiki file between visits", what is remembered is deleted: every page
    // opened from disk could read it. This visit keeps its file.
    private forgetIfNotAllowed() {
        if (!canUseIndexedDB(this.wiki)) {
            this.queue = this.queue.then(forgetRememberedHandle);
            this.updateStatus({ remembered: "no" });
        }
    }

    // After the choice of the file or the folder: the status shows what the next save uses, the
    // file in use if it suits the new mode, with the status it had, else nothing chosen yet.
    // "Keep backups" changes only whether the backups are listed.
    private styleChanged() {
        const style = getSaverStyle(this.wiki);
        // On a server that takes PUT, saves go to its file whatever the choice.
        const sameKind = !!this.status.server || usesFolder(style) === usesFolder(this.shownStyle);
        this.shownStyle = style;
        if (style !== SaverStyle.SingleFileVersionBackup) {
            this.backups.clear();
        } else {
            this.listBackups();
        }
        if (sameKind) {
            return;
        }
        const location = this.location && usesFolder(this.location.style) === usesFolder(style) ? this.location : null;
        const left = this.left && this.left.location === location ? this.left.status : { state: "ready" as SaverState };
        const { state, error, "can-reload": canReload, "website-version": websiteVersion } = this.status;
        this.left = location || !this.location ? null : { location: this.location, status: { state, error, "can-reload": canReload, "website-version": websiteVersion } };
        this.updateStatus(location ? { ...left, file: locationName(location) }
            : { state: "choose", file: "", error: "", "can-reload": "", "website-version": "" });
    }

    // With "Keep backups" enabled: lists the backups on the server, in the folder in use, or in
    // the remembered one.
    private async listBackups() {
        const server = await this.server;
        const place = server ? server.backupPlace : this.location ? this.location.dirHandle && placeOf(this.location) : this.rememberedPlace;
        if (place) {
            await this.backups.listRemembered(place);
        }
    }

    // "Forget the file": forgets the file or folder remembered for this wiki, and the next save
    // asks for one, even if forgetting failed. Saves wait until it is forgotten.
    reset() {
        setupLogging(this.wiki);
        logDebug("Forgetting the file...");
        this.overwriteNext = null;
        this.resets++;
        this.queue = this.queue.then(forgetRememberedHandle);
        this.location = null;
        this.askForLocation = true;
        this.rememberedPlace = null;
        this.backups.clear();
        this.updateStatus(statusAfterReset(this.status));
        this.changes.forget();
        logDebug("The next save asks for a file.");
    }
}

// TiddlyWiki asks this once, when the wiki opens. The saver is created whenever the browser
// can save files, even with the plugin turned off: save() then passes saves on to the other
// savers, and turning the plugin on works without reloading.
export const canSave = (handler: SaverHandler) => canSaveHere(handler.wiki);

export const create = (wiki: TWWiki) => {
    const result = new FileSystemSaver(wiki);
    result.ready = result.startup();
    return result;
};
