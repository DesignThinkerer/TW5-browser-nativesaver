/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/saver.js
type: application/javascript
module-type: saver

Saves the wiki to a file on disk with the File System Access API, which Chromium browsers have.
Compiled from TypeScript, without its comments. The source is at
https://github.com/DesignThinkerer/TW5-browser-nativesaver

\*/
"use strict";
import { ALLOW_INDEXED_DB_FIELD, getSaverStyle, isEnabled, logDebug, onMessages, onSettingChange, PLUGIN_NAME, SAVER_STYLE_FIELD, SaverCapability, SaverHandler, SaverInfo, SaverStyle, setSaverStyle, setupLogging, TWSaver, TWSaverCB, TWWiki, usesFolder } from "./config";
import { SaveError } from "./errors";
import { promptReadWrite, queryReadWrite } from "./files";
import { canUseIndexedDB, forgetRememberedHandle } from "./remembered";
import { finishFolderOrSave, FolderSource, inFilesBefore, isContentOnlySnapshot, onSaverPeerSaved, onSaverSaveDone, onSaverSaveStart, provideWikiFolder, tiddlerFilesActive } from "./folder";
import { fileOfOtherStyle, fileToStartIn, findLocation, locationName, permissionHandleFor, pickerId, rememberIfAllowed, SaveLocation } from "./location";
import { ServerWiki, serverWiki } from "./put";
import { allowRefusedStatus, canSaveHere, clearSaverDirty, EMPTY_STATUS, failureOutcome, hasFilePickers, LeftLocation, pageStatus, readyStatus, savedStatus, SaverState, SaverStatus, shouldShowWelcome, statusAfterReset, statusOnStyleSwitch, tabSaverState, triggerSave, writeStatus } from "./status";
import { openDialog } from "./accessible-dialog";
import { installApp } from "./install";
import { ConflictCheck, onPageShown } from "./conflict";
import { Overwrite, prepareReplace } from "./replace";
import { BackupPlace, Backups } from "./backups";
import { ChangeReport } from "./merge";
import type { PeerSaveInfo } from "./peer-save";
import { TabSync } from "./tabs";

// TiddlyWiki gives every module its $tw object.
declare const $tw: any;

class FileSystemSaver implements TWSaver {
    public info: SaverInfo = {
        name: PLUGIN_NAME,
        priority: 100000,
        capabilities: [SaverCapability.Save, SaverCapability.AutoSave]
    };
    private readonly hasPickers = hasFilePickers();
    // Where saves go, with what this page knows of the file there. Null until it is found or
    // chosen, and again once it is forgotten or gone.
    private location: SaveLocation | null = null;
    // Saves run one after another, never interleaved.
    private queue: Promise<void> = Promise.resolve();
    private status: SaverStatus = { ...EMPTY_STATUS, state: this.hasPickers ? "" : "unsupported" };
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
    private pendingSnapshot: ((ok: boolean) => void) | null = null;
    private backups: Backups;
    private conflicts: ConflictCheck;
    private tabs: TabSync;
    // For a conflict: what each side changed.
    private changes = new ChangeReport(this.wiki, () => this.status, changes => this.updateStatus(changes), title => this.tabs.isPeerChange(title));
    // Whether a file is the one this page was opened from, or last saved.
    private isThisPage = (file: File) => this.conflicts.hasSameRevision(file);
    // The save style the status shows, until the setting changes.
    private shownStyle = getSaverStyle(this.wiki);
    // The wiki file on the page's web server, when the server takes PUT: saves go there, by
    // PUT, and nothing is chosen, remembered or asked.
    private server: Promise<ServerWiki | null>;
    private serverSettled = false;
    private serverKnown: ServerWiki | null = null;
    // The remembered folder, as the wiki opened with access to it: its backups, until a save
    // finds the location.
    private rememberedPlace: BackupPlace | null = null;
    // The location in use, and its status, when "Save to" changed to the other mode: shown again
    // when it comes back to that location.
    private left: LeftLocation | null = null;

    constructor(private wiki: TWWiki) {
        this.server = serverWiki().then(server => {
            this.serverSettled = true;
            this.serverKnown = server;
            return server;
        });
        this.backups = new Backups(wiki, changes => this.updateStatus(changes));
        this.conflicts = new ConflictCheck(wiki, tiddlerFilesActive, file => isContentOnlySnapshot(this.changes.baseline, file));
        this.changes.opened();
        this.tabs = new TabSync(wiki, this.changes.baseline, () =>
            tabSaverState(this.conflicts, this.status, !!this.serverKnown, this.location),
            (...saved) => this.onPeerSaved(...saved), inFilesBefore
        );
        provideWikiFolder(this.folderSource());
        setupLogging(wiki);
        logDebug("Constructing a FileSystemSaver");
    }

    private currentServer(): Promise<ServerWiki | null> {
        return this.serverSettled ? Promise.resolve(this.serverKnown) : this.server;
    }

    // Returns where to save for the current save style, asking the user if needed.
    // Nothing is cached on failure, so the next save asks again.
    async getLocation(interactive = true): Promise<SaveLocation> {
        const style = getSaverStyle(this.wiki);
        const startIn = fileOfOtherStyle(this.location, style);
        if (startIn) {
            logDebug("Save style changed to %o, choosing a new location.", style);
        } else if (this.location) {
            // With backups or not, in the same folder.
            this.location.style = style;
            return this.location;
        }
        // Until another one is found, the location in use stays, for when "Save to" changes back.
        const location = await this.findLocation(style, this.askForLocation, startIn, interactive);
        this.useLocation(location);
        return location;
    }

    // Saves go to `location` from now on.
    private useLocation(location: SaveLocation) {
        // A remembered location keeps the list made when the wiki opened; one just chosen, or one
        // that takes the place of another, may be another folder.
        if (location.picked || this.location) {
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

    private clearTarget() {
        this.location = this.left = null;
        this.askForLocation = true;
        this.rememberedPlace = null;
        this.backups.clear();
    }

    // The remembered file or folder no longer exists: saves ask for a new one, and it is forgotten
    // so that the next visit doesn't say so again.
    private async forgetGone(err?: unknown) {
        this.clearTarget();
        await forgetRememberedHandle();
        if (err !== undefined) {
            this.failed(err);
        }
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

    // The buttons in the settings and the dialog send these messages.
    private listenToButtons() {
        onMessages({
            "ns-choose-file": () => this.chooseFile(),
            // "Save to" turns to the folder once one is chosen: a cancelled picker changes nothing.
            "ns-choose-folder": () => this.chooseFile(usesFolder(getSaverStyle(this.wiki)) ? undefined : SaverStyle.SingleFileFolder),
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
    async allowAccess(knownHandle?: FileSystemHandle, skipQuery = false) {
        if (!this.hasPickers || await this.currentServer()) {
            return;
        }
        const handle = knownHandle || await permissionHandleFor(this.wiki, false, this.location, true);
        const permission = handle ? await promptReadWrite(handle, skipQuery) : null;
        if (permission && permission !== "granted" && handle) {
            // The user has just answered Chrome: the status says so, without a dialog.
            this.saveSettled = true;
            this.updateStatus(allowRefusedStatus(handle.name, permission));
            return;
        }
        await finishFolderOrSave(false, Boolean(handle && handle.kind === "directory" && usesFolder(getSaverStyle(this.wiki))), triggerSave);
    }

    // "Choose the wiki file", "Choose a different file": asks for it, even if one is remembered,
    // then saves. Asked now, not during the save, for the same reason as in allowAccess.
    async chooseFile(styleOverride?: SaverStyle) {
        // On a server that takes PUT, the wiki saves to its file there.
        if (!this.hasPickers || await this.currentServer()) {
            return;
        }
        const currentStyle = getSaverStyle(this.wiki);
        const style = styleOverride ?? currentStyle;
        let location: SaveLocation;
        try {
            location = await this.findLocation(style, true, await fileToStartIn(this.wiki, this.location, style), true);
        } catch (err) {
            // Cancelling leaves the file in use as it is. Anything else is shown; TiddlyWiki is
            // not saving, so its alert has to be replaced by the dialog.
            this.failAction(err);
            return;
        }
        this.overwriteNext = null;
        this.conflicts.forget();
        if (style !== currentStyle) {
            setSaverStyle(this.wiki, style);
            this.styleChanged();
        }
        // A save under way ends in the file it started with. From here on the status shows what
        // was chosen, not what the startup check finds. That save may have remembered its file.
        await this.enqueue(() => { this.useLocation(location); return rememberIfAllowed(this.wiki, location); });
        this.saveSettled = true;
        await finishFolderOrSave(true, Boolean(location.dirHandle), triggerSave);
    }

    // "Replace": the next save goes over the file's version, which is kept: as a backup, by that
    // save, or without backups downloaded now, on the click. If it cannot be, or if the file has
    // changed again by the time it is written, nothing is replaced.
    async overwrite() {
        const server = await this.currentServer();
        const found = this.rememberedPlace && this.rememberedPlace.wikiFileName;
        const noBackups = !!server && this.status["no-backups"] === "yes";
        try {
            this.overwriteNext = await prepareReplace(this.wiki, noBackups, server, this.location, this.isThisPage, found);
        } catch (err) {
            this.failed(err);
            return;
        }
        triggerSave();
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
            const server = await this.currentServer();
            // Chrome's prompt, if needed, on the click, before the file is read.
            const handle = await permissionHandleFor(this.wiki, Boolean(server), this.location, this.hasPickers);
            const noBackups = !!server && this.status["no-backups"] === "yes";
            if (await this.conflicts.prepareCombine(this.changes, noBackups, server, this.location, handle)) {
                this.overwriteNext = "combine";
                triggerSave();
            } else if (this.status.state === "conflict") {
                this.showDialog(true);
            }
        } catch (err) {
            this.failed(err);
        } finally {
            this.combining = false;
        }
    }

    // A button's action that failed: the dialog says why.
    private failed(err: unknown) {
        if (this.reportFailure(err, true) !== null) {
            this.showDialog(true);
        }
    }

    private enqueue<T>(run: () => Promise<T>): Promise<T> {
        const next = this.queue.then(run, run);
        this.queue = next.then(() => {}, () => {});
        return next;
    }

    // When the page comes back into view: whether the wiki file was changed elsewhere meanwhile,
    // shown as an autosave shows it. Only while the wiki saves as it is, and nothing is asked. A
    // look that fails stops nothing queued after it.
    private lookAtFile(): Promise<void> {
        return this.enqueue(async () => {
            if (this.status.state !== "ready" || !isEnabled(this.wiki) || !this.conflicts.shouldCheck()) {
                return;
            }
            const wikiFile = this.rememberedPlace && this.rememberedPlace.wikiFileName;
            const where = { server: await this.server, location: this.location, useRemembered: this.hasPickers && !this.askForLocation, wikiFile, isThisPage: this.isThisPage };
            const conflict = await this.conflicts.changedElsewhere(where, this.tabs);
            if (conflict && this.status.state === "ready") {
                this.reportFailure(conflict, false, true);
            }
        });
    }

    // Settles when the saves started so far are over.
    idle(): Promise<void> {
        return this.queue;
    }

    private async refreshPermission() {
        const permission = this.location && await queryReadWrite(this.location.permissionHandle);
        if (permission) {
            this.updateStatus({ permission });
        }
    }

    // On opening the wiki: show whether a file is remembered and whether Chrome will ask for
    // permission, and show the dialog only when the first save will need a click.
    async startup() {
        if (this.hasPickers) {
            pickerId();
        }
        // Let TiddlyWiki finish starting up: its root widget and modal manager come after the savers.
        await new Promise(resolve => window.setTimeout(resolve, 0));
        this.tabs.attachAfterSaver();
        this.listenToButtons();
        onPageShown(() => this.lookAtFile());
        onSettingChange(this.wiki, ALLOW_INDEXED_DB_FIELD, () => this.rememberIfAllowed());
        onSettingChange(this.wiki, SAVER_STYLE_FIELD, () => this.styleChanged());
        let state: SaverState = this.hasPickers ? "choose" : "unsupported";
        // Where to list the backups right away: on the server, or in the remembered folder.
        let backupsIn: BackupPlace | null = null;
        try {
            const where = await pageStatus(this.wiki);
            this.updateStatus(this.saveSettled ? where : { ...where, state });
            const found = await this.conflicts.inspectOpening(await this.server, this.hasPickers, this.isThisPage, () => !this.location && !this.saveSettled);
            state = found.state;
            if (!this.location) {
                this.rememberedPlace = found.rememberedPlace;
            }
            backupsIn = found.backupsIn;
            if (found.gone) {
                await this.forgetGone();
            }
            if (!this.saveSettled && found.changes) {
                this.updateStatus(found.changes);
                if (!found.gone) {
                    this.changes.describe(found.help);
                }
            }
            // Once the tiddler files are written, and before the other tabs are told what this one has.
            await (this.conflicts.filesDue && this.lookAtFile());
        } catch (err) {
            logDebug("Could not check the remembered file: %o", err);
        }
        this.tabs.start();

        if (shouldShowWelcome(this.wiki, state, this.saveSettled)) {
            this.showDialog(false);
        }
        if (backupsIn && (!this.location || Boolean(this.serverKnown)) && isEnabled(this.wiki)) {
            await this.backups.listRemembered(backupsIn);
        }
        // Left by an earlier visit, before the setting was disabled. Nothing stores one meanwhile.
        if (this.hasPickers && !canUseIndexedDB(this.wiki)) {
            await forgetRememberedHandle();
        }
    }

    // `interactive` is false for autosaves: they never open a picker, a permission prompt or a
    // question, so that declining one doesn't bring it back after every edit.
    async saveToDisk(text: string, interactive = true, overwrite: Overwrite = null) {
        const server = await this.server;
        if (server) {
            await this.conflicts.onceFilesWritten(() => server.checkAndWrite(text, overwrite, this.conflicts, this.backups, getSaverStyle(this.wiki) === SaverStyle.SingleFileVersionBackup));
            this.updateStatus({ server: server.checksStatus() });
            return;
        }
        const location = await this.getLocation(interactive);
        await this.conflicts.writeToLocation(
            location, text, interactive, overwrite, this.isThisPage, this.backups,
            followed => {
                this.location = followed;
                this.updateStatus({ file: locationName(followed) });
            },
            () => this.forgetGone()
        );
    }

    save(text: string, method: SaverCapability, callback: TWSaverCB) {
        setupLogging(this.wiki);
        const snapshotDone = this.pendingSnapshot;
        const finishSnapshot = (ok: boolean) => snapshotDone && snapshotDone(ok);
        this.pendingSnapshot = null;
        const overwrite = snapshotDone ? null : this.overwriteNext;
        if (!snapshotDone) {
            this.overwriteNext = null;
        }
        if (!isEnabled(this.wiki) || (!this.hasPickers && !this.serverKnown)) {
            logDebug("Not saving since this saver is disabled or unsupported here.");
            finishSnapshot(false);
            return false;
        }

        logDebug("Saving with method %o", method);
        const genAtStart = onSaverSaveStart();
        const written = this.changes.rendered();
        const preparedSave = this.tabs.prepareSave(written);
        const interactive = !snapshotDone && method !== SaverCapability.AutoSave;
        const resets = this.resets;
        const result = this.enqueue(() => this.saveToDisk(text, interactive, overwrite));

        result.then(() => {
            this.saveSettled = true;
            this.dialogShownFor = null;
            this.changes.saved(written);
            onSaverSaveDone(genAtStart);
            logDebug("Successfully saved to file system");
            const savedAt = $tw.utils.stringifyDate(new Date());
            if (resets === this.resets) {
                this.updateStatus(savedStatus(savedAt));
                this.conflicts.finishTabSave(this.tabs, preparedSave, this.serverKnown, this.location, this.status.file, savedAt);
            } else {
                this.tabs.finishSave(preparedSave, false);
            }
            callback(null);
            if (!tiddlerFilesActive()) {
                this.changes.recount();
            }
            finishSnapshot(true);
        }, err => {
            this.tabs.finishSave(preparedSave, false);
            // Not calling back leaves the wiki unsaved, without an alert.
            const message = this.reportFailure(err, interactive, false, Boolean(snapshotDone));
            if (!snapshotDone && message !== null) {
                callback(message);
            }
            finishSnapshot(false);
        });

        // Always true once we have tried: returning false makes TiddlyWiki also try the next saver.
        return true;
    }

    // Another tab saved: the file now holds `file`, with all of this tab's edits or not.
    private onPeerSaved(info: PeerSaveInfo, allLocalSaved: boolean, file: Map<string, any> | null) {
        this.conflicts.adoptPeerSave(info.revision, info.stamp, this.serverKnown, this.location, info.serverVersion);
        this.backups.invalidateKnown();
        onSaverPeerSaved(allLocalSaved);
        this.changes.saved(file);
        if (!allLocalSaved) {
            return;
        }
        if (this.status.state === "ready") {
            this.updateStatus({ "last-saved": info.savedAt });
        }
        clearSaverDirty();
    }

    // Shows why a save, or choosing the file, failed. What the user can act on goes in the status
    // and, unless they cancelled, in the dialog; autosaves show the dialog once per situation, so
    // that "Not now" holds; `onReturn` when the tab found it coming back into view. Returns null
    // then, else the message for TiddlyWiki's alert, which already says "Error while saving".
    private reportFailure(err: unknown, interactive: boolean, onReturn = false, silent = false): string | null {
        this.saveSettled = true;
        logDebug("Encountered error while saving: %o", err);
        const outcome = failureOutcome(err, onReturn);
        this.updateStatus(outcome.changes);
        if (outcome.alert === null) {
            this.changes.describe(outcome.help, interactive);
            if (!silent && outcome.askInModal && (interactive || this.dialogShownFor !== this.situation())) {
                this.showDialog(interactive);
            }
            return null;
        }
        this.refreshPermission();
        return silent ? null : outcome.alert;
    }

    // "Remember the wiki file between visits" changed: the file in use is remembered or forgotten.
    private rememberIfAllowed() {
        if (this.hasPickers) {
            this.enqueue(async () => {
                const location = this.location, changes = await rememberIfAllowed(this.wiki, location);
                // Unless it was forgotten meanwhile, by "Forget the file".
                this.updateStatus(location === this.location ? changes : {});
            });
        }
    }

    // After the choice of the file or the folder: the status shows what the next save uses, the
    // file in use if it suits the new mode, with the status it had, else nothing chosen yet.
    // "Keep backups" changes only whether the backups are listed.
    private styleChanged() {
        if (!this.hasPickers && !this.status.server) {
            return;
        }
        const style = getSaverStyle(this.wiki);
        const switched = statusOnStyleSwitch(this.status, this.location, style, this.shownStyle, this.left);
        this.shownStyle = style;
        if (style !== SaverStyle.SingleFileVersionBackup) {
            this.backups.clear();
        } else {
            this.listBackups();
        }
        if (switched) {
            this.left = switched.left;
            this.updateStatus(switched.changes);
        }
    }

    // With "Keep backups" enabled: lists the backups on the server, in the folder in use, or in
    // the remembered one.
    private async listBackups() {
        await this.backups.listFor(await this.currentServer(), this.location, this.rememberedPlace);
    }

    private async markFolderReady() {
        this.saveSettled = true;
        this.dialogShownFor = null;
        this.updateStatus(readyStatus());
        if (getSaverStyle(this.wiki) === SaverStyle.SingleFileVersionBackup) {
            await this.listBackups();
        }
    }

    private failAction(err: unknown) {
        if (!(err instanceof SaveError && err.needs === "cancelled" && this.location)) {
            this.failed(err);
        }
    }

    private folderSource(): FolderSource {
        return {
            wiki: this.wiki,
            hasPickers: this.hasPickers,
            askForLocation: () => this.askForLocation,
            location: () => this.location,
            wikiFileName: () => this.location ? this.location.fileHandle.name : (this.rememberedPlace ? this.rememberedPlace.wikiFileName : null),
            isThisPage: this.isThisPage,
            server: () => this.currentServer(),
            isPeerChange: title => this.tabs.isPeerChange(title),
            readyState: () => this.status.state === "ready",
            allowAccess: (handle, skipQuery) => this.allowAccess(handle, skipQuery),
            chooseFile: styleOverride => this.chooseFile(styleOverride),
            forgetGoneFolder: err => this.forgetGone(err),
            idle: () => this.idle(),
            ensureLocation: () => this.enqueue(() => this.getLocation(true)),
            checkFolderConflict: loc => this.conflicts.checkFolderLocation(loc, this.isThisPage),
            markFolderReady: () => this.markFolderReady(),
            failAction: err => this.failAction(err),
            saveNow: triggerSave,
            canTakeSnapshot: again => isEnabled(this.wiki) && (this.hasPickers || !!this.serverKnown) && (this.status.state === "ready" || (again && this.status.state === "error")),
            armSnapshot: done => {
                this.pendingSnapshot = done;
            },
            clearArmedSnapshot: done => {
                if (this.pendingSnapshot === done) {
                    this.pendingSnapshot = null;
                }
            }
        };
    }

    // "Forget the file": forgets the file or folder remembered for this wiki, and the next save
    // asks for one, even if forgetting failed. Saves wait until it is forgotten.
    reset() {
        if (!this.hasPickers) {
            return;
        }
        setupLogging(this.wiki);
        logDebug("Forgetting the file...");
        this.overwriteNext = null;
        this.resets++;
        this.queue = this.queue.then(forgetRememberedHandle);
        this.clearTarget();
        this.conflicts.forget();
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
