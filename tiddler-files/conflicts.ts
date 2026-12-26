/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/conflicts.js
type: application/javascript
module-type: library

Per-tiddler conflict helpers: semantic equality, neutralized conflict copies, sync-tool conflict
filename detection, alert notices, and draft base-revision tracking.

\*/

import { asTiddler } from "./format";
import type { WikiStorage } from "./store";

let alertCounter = 0;

// Compares tiddler fields excluding bookkeeping metadata so modified-time/revision noise alone
// does not trigger false conflict copies.
export function sameContent(a: any, b: any): boolean {
    const first = asTiddler(a);
    const second = asTiddler(b);
    if (!first || !second) {
        return !first && !second;
    }
    const left: Record<string, string> = first.getFieldStrings({ exclude: ["bag", "revision", "modified"] });
    const right: Record<string, string> = second.getFieldStrings({ exclude: ["bag", "revision", "modified"] });
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) {
        return false;
    }
    for (const key of keys) {
        if (!Object.prototype.hasOwnProperty.call(right, key) || left[key] !== right[key]) {
            return false;
        }
    }
    return true;
}

export function formatConflictStamp(now = new Date()): string {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())} `
        + `${pad(now.getUTCHours())}-${pad(now.getUTCMinutes())}-${pad(now.getUTCSeconds())}`;
}

function cutPrefix(text: string, maxChars: number, maxBytes: number): string {
    let chars = 0, bytes = 0, out = "";
    for (const ch of text) {
        const cp = ch.codePointAt(0)!;
        const chBytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
        if (chars + ch.length > maxChars || bytes + chBytes > maxBytes) {
            break;
        }
        out += ch;
        chars += ch.length;
        bytes += chBytes;
    }
    return out || "tiddler";
}

// Builds a non-executable conflict copy tiddler preserving the conflicting fields while moving
// module-type, plugin-type, and system tags ($:/...) aside so the copy cannot run code.
export function makeConflictCopy(tiddler: any, hasTitle: (title: string) => boolean, now = new Date()): any {
    const twTiddler = asTiddler(tiddler);
    if (!twTiddler) {
        throw new TypeError("Cannot create conflict copy without a valid tiddler.");
    }
    const originalTitle: string = twTiddler.fields.title;
    const prefix = cutPrefix(originalTitle, 150, 175);
    const base = `${prefix} (conflict ${formatConflictStamp(now)})`;
    let title = base;
    for (let n = 2; hasTitle(title); n++) {
        title = `${base} (${n})`;
    }
    const overrides: Record<string, any> = {
        title,
        "conflict-of": originalTitle,
        revision: undefined
    };
    if (twTiddler.fields["module-type"] !== undefined) {
        overrides["conflict-module-type"] = twTiddler.fields["module-type"];
        overrides["module-type"] = undefined;
    }
    if (twTiddler.fields["plugin-type"] !== undefined) {
        overrides["conflict-plugin-type"] = twTiddler.fields["plugin-type"];
        overrides["plugin-type"] = undefined;
    }
    const tags: string[] = Array.isArray(twTiddler.fields.tags) ? twTiddler.fields.tags : [];
    const systemTags = tags.filter(tag => tag.startsWith("$:/"));
    if (systemTags.length > 0) {
        const plainTags = tags.filter(tag => !tag.startsWith("$:/"));
        const existingConflictTags: string[] = $tw.utils.parseStringArray(String(twTiddler.fields["conflict-tags"] || "")) || [];
        const merged = [...existingConflictTags];
        for (const tag of systemTags) {
            if (!merged.includes(tag)) {
                merged.push(tag);
            }
        }
        overrides.tags = plainTags.length > 0 ? plainTags : undefined;
        overrides["conflict-tags"] = $tw.utils.stringifyList(merged);
    }
    return new $tw.Tiddler(twTiddler, overrides);
}

// Writes `tiddlers` to one file that the user can import, and gives its path. No file is replaced:
// one written in the same millisecond, e.g. by another tab, has that name.
export async function keepInBackups(storage: WikiStorage, tiddlers: any[]): Promise<string> {
    const text = JSON.stringify(tiddlers.map(tiddler => tiddler.getFieldStrings()), null, 4);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    for (let n = 1; ; n++) {
        const path = `backups/replaced-tiddlers.${stamp}${n > 1 ? `-${n}` : ""}.json`;
        try {
            await storage.write(path, text);
            return path;
        } catch (err: any) {
            if (!err || err.name !== "ExistsError" || n > 9) {
                throw err;
            }
        }
    }
}

export function showConflictAlert(wiki: any, message: string): string {
    const title = `$:/temp/alerts/nativesaver-tiddlers-${++alertCounter}`;
    const clean = String(message).replace(/[\r\n]+/g, " ");
    const fields: Record<string, any> = {
        title,
        tags: "$:/tags/Alert",
        component: "Native Saver Tiddlers",
        message: clean,
        text: `\\rules only\n${clean}`
    };
    if (typeof $tw !== "undefined" && $tw.utils && typeof $tw.utils.stringifyDate === "function") {
        fields.modified = $tw.utils.stringifyDate(new Date());
    }
    wiki.addTiddler(fields);
    return title;
}

// Detects conflicted copies created by desktop sync tools (Dropbox, Nextcloud, Syncthing, Seafile).
export function isSyncToolConflictFile(filename: string): boolean {
    if (!/\.(tid|json)$/i.test(filename)) {
        return false;
    }
    return /\([^)]*conflicted copy[^)]*\)\.(tid|json)$/i.test(filename)
        || /\.sync-conflict-\d{8}-\d{6}-[^/\\]+\.(tid|json)$/i.test(filename)
        || /\s+\(SFConflict\s+[^)]+\)\.(tid|json)$/i.test(filename);
}

export interface PendingBase {
    tracked: boolean;
    baseHash: string | null;
    baseTiddler: any | null;
}

interface ActiveDraft {
    originalTarget: string;
    originalBaseHash: string | null;
    originalBaseTiddler: any | null;
    originalExisted: boolean;
    currentTarget: string;
    currentTargetBaseHash: string | null;
    currentTargetBaseTiddler: any | null;
    currentTargetExisted: boolean;
}

// Tracks the disk hash and baseline tiddler each draft opened from across draft edits, folder
// unlocks, target renames, commits, and cancellations so commits compare against the right base.
export class DraftRevisions {
    private active = new Map<string, ActiveDraft>();
    private pendingSaves = new Map<string, PendingBase>();
    private pendingDeletes = new Map<string, PendingBase>();

    seedExisting(
        wiki: any,
        getBaseHash: (title: string) => string | null,
        isTracked: (title: string) => boolean = () => false,
        draftBaseOverride?: (draftTitle: string, target: string) => { hash: string | null, tiddler: any | null, existed: boolean } | null
    ) {
        wiki.each((tiddler: any, title: string) => {
            if (tiddler.fields["draft.of"] !== undefined) {
                this.recordDraft(title, tiddler, wiki, getBaseHash, isTracked, draftBaseOverride);
            }
        });
    }

    private recordDraft(
        draftTitle: string,
        draft: any,
        wiki: any,
        getBaseHash: (title: string) => string | null,
        isTracked: (title: string) => boolean,
        draftBaseOverride?: (draftTitle: string, target: string) => { hash: string | null, tiddler: any | null, existed: boolean } | null
    ) {
        const draftOf = String(draft.fields["draft.of"] || "").trim();
        const draftTarget = String(draft.fields["draft.title"] || "").trim() || draftOf;
        const existing = this.active.get(draftTitle);
        if (!existing) {
            const origOverride = draftOf && draftBaseOverride ? draftBaseOverride(draftTitle, draftOf) : null;
            const origTiddler = origOverride ? origOverride.tiddler : (draftOf && wiki.tiddlerExists(draftOf) ? wiki.getTiddler(draftOf) : null);
            const origHash = origOverride ? origOverride.hash : (draftOf ? getBaseHash(draftOf) : null);
            const origExisted = origOverride ? origOverride.existed : Boolean(origTiddler || origHash !== null || (draftOf && isTracked(draftOf)));
            const sameTarget = draftTarget === draftOf;
            const targetOverride = !sameTarget && draftTarget && draftBaseOverride ? draftBaseOverride(draftTitle, draftTarget) : null;
            const targetTiddler = sameTarget ? origTiddler : (targetOverride ? targetOverride.tiddler : (draftTarget && wiki.tiddlerExists(draftTarget) ? wiki.getTiddler(draftTarget) : null));
            const targetHash = sameTarget ? origHash : (targetOverride ? targetOverride.hash : (draftTarget ? getBaseHash(draftTarget) : null));
            const targetExisted = sameTarget ? origExisted : (targetOverride ? targetOverride.existed : Boolean(targetTiddler || targetHash !== null || (draftTarget && isTracked(draftTarget))));
            this.active.set(draftTitle, {
                originalTarget: draftOf,
                originalBaseHash: origHash,
                originalBaseTiddler: origTiddler,
                originalExisted: origExisted,
                currentTarget: draftTarget,
                currentTargetBaseHash: targetHash,
                currentTargetBaseTiddler: targetTiddler,
                currentTargetExisted: targetExisted
            });
            return;
        }
        if (existing.originalBaseHash === null && existing.originalTarget) {
            existing.originalBaseHash = getBaseHash(existing.originalTarget);
        }
        if (existing.currentTarget !== draftTarget) {
            existing.currentTarget = draftTarget;
            if (draftTarget === existing.originalTarget) {
                existing.currentTargetBaseHash = existing.originalBaseHash;
                existing.currentTargetBaseTiddler = existing.originalBaseTiddler;
                existing.currentTargetExisted = existing.originalExisted;
            } else {
                const targetTiddler = draftTarget && wiki.tiddlerExists(draftTarget) ? wiki.getTiddler(draftTarget) : null;
                const targetHash = draftTarget ? getBaseHash(draftTarget) : null;
                existing.currentTargetBaseHash = targetHash;
                existing.currentTargetBaseTiddler = targetTiddler;
                existing.currentTargetExisted = Boolean(targetTiddler || targetHash !== null || (draftTarget && isTracked(draftTarget)));
            }
        } else if (existing.currentTargetBaseHash === null && existing.currentTarget) {
            existing.currentTargetBaseHash = getBaseHash(existing.currentTarget);
        }
    }

    refreshBaseHashes(getBaseHash: (title: string) => string | null) {
        for (const entry of this.active.values()) {
            if (entry.originalBaseHash === null && entry.originalTarget) {
                entry.originalBaseHash = getBaseHash(entry.originalTarget);
            }
            if (entry.currentTargetBaseHash === null && entry.currentTarget) {
                entry.currentTargetBaseHash = getBaseHash(entry.currentTarget);
            }
        }
    }

    hasActiveDraftFor(targetTitle: string, except?: Set<string>): boolean {
        for (const [draftTitle, entry] of this.active) {
            if ((entry.originalTarget === targetTitle || entry.currentTarget === targetTitle) && !(except && except.has(draftTitle))) {
                return true;
            }
        }
        return false;
    }

    observeChanges(
        changes: Record<string, any>,
        wiki: any,
        getBaseHash: (title: string) => string | null,
        isTracked: (title: string) => boolean = () => false
    ) {
        const deleted: string[] = [];
        for (const title of Object.keys(changes)) {
            if (changes[title] && changes[title].deleted) {
                this.pendingSaves.delete(title);
                if (this.active.has(title)) {
                    deleted.push(title);
                }
                continue;
            }
            const tiddler = wiki.getTiddler(title);
            if (tiddler) {
                this.pendingDeletes.delete(title);
                if (tiddler.fields["draft.of"] !== undefined) {
                    this.recordDraft(title, tiddler, wiki, getBaseHash, isTracked);
                }
            }
        }
        for (const draftTitle of deleted) {
            const entry = this.active.get(draftTitle)!;
            this.active.delete(draftTitle);
            if (entry.currentTarget && changes[entry.currentTarget] && !changes[entry.currentTarget].deleted && wiki.tiddlerExists(entry.currentTarget)) {
                const targetHash = entry.currentTargetBaseHash !== null ? entry.currentTargetBaseHash : getBaseHash(entry.currentTarget);
                // Of two drafts of it before it is saved, the first tells the version they come from.
                this.pendingSaves.set(entry.currentTarget, this.pendingSaves.get(entry.currentTarget) || {
                    tracked: Boolean(entry.currentTargetExisted || targetHash !== null || isTracked(entry.currentTarget)),
                    baseHash: targetHash,
                    baseTiddler: entry.currentTargetBaseTiddler
                });
                if (entry.originalTarget && entry.originalTarget !== entry.currentTarget
                    && changes[entry.originalTarget] && changes[entry.originalTarget].deleted) {
                    const origHash = entry.originalBaseHash !== null ? entry.originalBaseHash : getBaseHash(entry.originalTarget);
                    this.pendingDeletes.set(entry.originalTarget, {
                        tracked: Boolean(entry.originalExisted || origHash !== null || isTracked(entry.originalTarget)),
                        baseHash: origHash,
                        baseTiddler: entry.originalBaseTiddler
                    });
                }
            }
        }
    }

    // For a draft that the files take away: its tiddler, if it changes too, was not saved from it.
    forget(draftTitle: string) {
        this.active.delete(draftTitle);
    }

    consumeForSave(title: string): PendingBase | null {
        const entry = this.pendingSaves.get(title) || null;
        if (entry) {
            this.pendingSaves.delete(title);
        }
        return entry;
    }

    consumeForDelete(title: string): PendingBase | null {
        const entry = this.pendingDeletes.get(title) || null;
        if (entry) {
            this.pendingDeletes.delete(title);
        }
        return entry;
    }

    // TiddlyWiki's syncer tries a failed save or deletion again: it is then checked against the
    // same base, also where the tiddler was written again meanwhile. Not where it was deleted.
    keepForRetry(wiki: any, title: string, task: "save" | "delete", base: PendingBase | null) {
        const pending = task === "save" ? this.pendingSaves : this.pendingDeletes;
        if (base && wiki.tiddlerExists(title) === (task === "save")) {
            pending.set(title, base);
        }
    }
}

export const SAVER_PLUGIN = "$:/plugins/slaymaker1907/browser-nativesaver";
export const SAVER_SETTINGS = `${SAVER_PLUGIN}/settings-data`;
export const SAVER_STATUS = "$:/temp/plugins/slaymaker1907/browser-nativesaver/status";

export function saverSetting(wiki: any, field: string, fallback: string): string {
    const own = wiki.getTiddler(SAVER_SETTINGS);
    if (own && own.fields && Object.prototype.hasOwnProperty.call(own.fields, field)) {
        return String(own.fields[field] ?? "");
    }
    const shipped = typeof wiki.getSubTiddler === "function"
        ? wiki.getSubTiddler(SAVER_PLUGIN, SAVER_SETTINGS)
        : null;
    if (shipped && shipped.fields && Object.prototype.hasOwnProperty.call(shipped.fields, field)) {
        return String(shipped.fields[field] ?? "");
    }
    return fallback;
}

export function canAwaitFolderStorage(wiki: any): boolean {
    if (saverSetting(wiki, "enable-saver?", "yes") !== "yes") {
        return false;
    }
    const protocol = typeof window !== "undefined" && window.location ? window.location.protocol : "";
    if (protocol !== "file:" && protocol !== "http:" && protocol !== "https:") {
        return false;
    }
    const hasDirPicker = typeof window !== "undefined" && typeof (window as any).showDirectoryPicker === "function";
    if (protocol === "file:" && !hasDirPicker) {
        return false;
    }
    const style = saverSetting(wiki, "save-style", "single-file");
    const usesFolder = style === "single-file-folder" || style === "single-file-version-backup";
    const status = wiki.getTiddler(SAVER_STATUS);
    const fields = status && status.fields ? status.fields : null;
    const state = fields ? String(fields.state || "") : "";
    if (!state) {
        return (usesFolder && hasDirPicker) || protocol === "http:" || protocol === "https:";
    }
    if (fields && fields.server) {
        return false;
    }
    if (!usesFolder || state === "unsupported" || state === "copy" || state === "ready") {
        return false;
    }
    if (fields && fields.permission === "granted" && fields.file) {
        return false;
    }
    return true;
}

export function matchesDiskBase(
    tracked: { hash: string | null, size: number, mtime: number } | null,
    expectedHash: string | null,
    baseTiddler: any | null,
    diskHash: string,
    diskSize: number,
    diskMtime: number,
    parsedValid: any,
    allowStampWithoutHash = true
): boolean {
    if (expectedHash !== null) {
        return diskHash === expectedHash;
    }
    const stampMatches = Boolean(allowStampWithoutHash && tracked && tracked.hash === null && tracked.size >= 0
        && diskSize === tracked.size && (tracked.mtime === 0 || diskMtime === tracked.mtime));
    return stampMatches || Boolean(baseTiddler && sameContent(parsedValid, baseTiddler));
}

export class FallbackCoordinator {
    private codeSnapshotQueued = false;
    private codeEdited = false;
    private fallbackSaveQueued = false;
    private fallbackAutosaveWanted = false;
    private fallbackPendingCount = 0;
    private fallbackDirty = false;
    private lastObservedSave = "";
    // The last change of the wiki as the syncer handed over code: that code came no later.
    private codeChange = 0;
    // The last change before the tiddlers were first written to files, or the one before it when no
    // save had that one. Until the wiki file is saved with the files' manifest, the next opening
    // does not read what changed in them since.
    changeBeforeExport = Infinity;

    constructor(
        private readonly wiki: any,
        private readonly isActive: () => boolean,
        private readonly isDestroyed: () => boolean,
        private readonly changedSinceSave: (change?: number) => boolean,
        private readonly lastChange: () => number
    ) {
        const status = this.wiki.getTiddler(SAVER_STATUS);
        this.lastObservedSave = status && status.fields ? String(status.fields["last-saved"] || "") : "";
    }

    // `codeUnsaved`: while the tiddlers have their files, only an edit of code can be in none.
    unloadWarning(event: any, codeUnsaved: boolean): string | undefined {
        if (!this.isDestroyed() && (codeUnsaved || (!this.isActive() && this.isDirty()))) {
            const msg = typeof $tw !== "undefined" && $tw.language && typeof $tw.language.getString === "function"
                ? $tw.language.getString("UnsavedChangesWarning")
                : "You have unsaved changes";
            if (event) {
                event.returnValue = msg;
            }
            return msg;
        }
        return undefined;
    }

    // `edited`: for code, not for the files' manifest alone.
    triggerCodeSnapshot(edited: boolean, saveSnapshot: () => Promise<boolean>, onResult: (saved: boolean) => void) {
        this.codeEdited = this.codeEdited || edited;
        if (this.codeSnapshotQueued) {
            return;
        }
        this.codeSnapshotQueued = true;
        Promise.resolve().then(() => {
            this.codeSnapshotQueued = false;
            // Now that the saver has counted it.
            this.codeChange = this.codeEdited ? this.lastChange() : this.codeChange;
            this.codeEdited = false;
            if (this.isDestroyed() || !this.isActive()) {
                return;
            }
            void saveSnapshot().then(onResult);
        });
    }

    // Whether no save of the wiki file has the code that the syncer handed over last, or the first
    // manifest once something changed.
    codeUnsaved(): boolean {
        // Writing the files counted a change itself.
        const exported = this.changeBeforeExport + 1;
        return this.changedSinceSave(this.codeChange) || (this.changedSinceSave(exported) && this.lastChange() > exported);
    }

    isDirty(): boolean {
        const handler = typeof $tw !== "undefined" && $tw.saverHandler;
        return this.fallbackDirty || this.fallbackSaveQueued || Boolean(handler && handler.numChanges > 0);
    }

    clearDirty() {
        this.fallbackDirty = false;
        this.syncDirtyDom();
    }

    preserveDirtyDom() {
        if (!this.isActive() && this.isDirty()) {
            Promise.resolve().then(() => {
                if (!this.isDestroyed() && !this.isActive()) {
                    this.syncDirtyDom();
                }
            });
        }
    }

    // Returns whether the wiki file was saved since the last call.
    onStatusChange(): boolean {
        const status = this.wiki.getTiddler(SAVER_STATUS);
        const lastSaved = status && status.fields ? String(status.fields["last-saved"] || "") : "";
        if (!lastSaved || lastSaved === this.lastObservedSave) {
            return false;
        }
        this.lastObservedSave = lastSaved;
        this.fallbackDirty = !this.isActive() && this.changedSinceSave();
        const handler = typeof $tw !== "undefined" && $tw.saverHandler;
        if (handler) {
            handler.numChanges = 0;
        }
        this.syncDirtyDom();
        return true;
    }

    syncDirtyDom() {
        const handler = typeof $tw !== "undefined" && $tw.saverHandler;
        const dirty = !this.isActive() && this.isDirty();
        if (handler && typeof handler.updateDirtyStatus === "function") {
            if (dirty && !(handler.numChanges > 0)) {
                handler.numChanges = 1;
            }
            handler.updateDirtyStatus();
        }
        if (typeof window !== "undefined" && window.document && window.document.body
            && typeof $tw !== "undefined" && $tw.utils && typeof $tw.utils.toggleClass === "function") {
            $tw.utils.toggleClass(window.document.body, "tc-dirty", dirty);
        }
    }

    queueSave(autosave = true) {
        this.fallbackDirty = true;
        this.fallbackPendingCount++;
        if (autosave) {
            this.fallbackAutosaveWanted = true;
        }
        if (this.fallbackSaveQueued) {
            return;
        }
        this.fallbackSaveQueued = true;
        Promise.resolve().then(() => {
            this.fallbackSaveQueued = false;
            const count = this.fallbackPendingCount;
            const wantAutosave = this.fallbackAutosaveWanted;
            this.fallbackPendingCount = 0;
            this.fallbackAutosaveWanted = false;
            if (this.isDestroyed() || this.isActive()) {
                return;
            }
            const handler = typeof $tw !== "undefined" && $tw.saverHandler;
            if (handler) {
                handler.numChanges = (handler.numChanges || 0) + count;
            }
            if (wantAutosave && handler && typeof handler.saveWiki === "function") {
                const handled = handler.saveWiki({
                    method: "autosave",
                    downloadType: "text/plain",
                    callback: (err?: any) => {
                        if (!err) {
                            this.fallbackDirty = false;
                        }
                        this.syncDirtyDom();
                    }
                });
                if (handled) {
                    if (handler.numChanges === 0) {
                        this.fallbackDirty = false;
                    } else {
                        this.syncDirtyDom();
                    }
                    return;
                }
            }
            if (handler) {
                this.fallbackDirty = false;
            }
            this.syncDirtyDom();
        });
    }
}
