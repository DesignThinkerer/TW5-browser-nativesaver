/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/conflicts.js
type: application/javascript
module-type: library

Per-tiddler conflict helpers: semantic equality, neutralized conflict copies, sync-tool conflict
filename detection, alert notices, and draft base-revision tracking.

\*/

let alertCounter = 0;

function asTiddler(value: any): any | null {
    if (!value || typeof value !== "object") {
        return null;
    }
    if (value.fields && typeof value.getFieldStrings === "function") {
        return typeof value.fields.title === "string" && value.fields.title.length > 0 ? value : null;
    }
    if (typeof value.title !== "string" || value.title.length === 0) {
        return null;
    }
    return new $tw.Tiddler(value);
}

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

export function showConflictAlert(wiki: any, message: string): string {
    const title = `$:/temp/alerts/nativesaver-tiddlers-${++alertCounter}`;
    const fields: Record<string, any> = {
        title,
        tags: "$:/tags/Alert",
        component: "Native Saver Tiddlers",
        text: message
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
}

interface ActiveDraft {
    originalTarget: string;
    originalBaseHash: string | null;
    currentTarget: string;
    currentTargetBaseHash: string | null;
}

// Tracks the disk hash each draft was opened from across draft edits, target renames, commits,
// and cancellations so commits check conflicts against the revision the draft actually started with.
export class DraftRevisions {
    private active = new Map<string, ActiveDraft>();
    private pendingSaves = new Map<string, PendingBase>();
    private pendingDeletes = new Map<string, PendingBase>();

    seedExisting(wiki: any, getBaseHash: (title: string) => string | null) {
        wiki.each((tiddler: any, title: string) => {
            if (tiddler.fields["draft.of"] !== undefined) {
                this.recordDraft(title, tiddler, getBaseHash);
            }
        });
    }

    private recordDraft(draftTitle: string, draft: any, getBaseHash: (title: string) => string | null) {
        const draftOf = String(draft.fields["draft.of"] || "").trim();
        const draftTarget = String(draft.fields["draft.title"] || "").trim() || draftOf;
        const existing = this.active.get(draftTitle);
        if (!existing) {
            const origHash = draftOf ? getBaseHash(draftOf) : null;
            const targetHash = draftTarget === draftOf ? origHash : (draftTarget ? getBaseHash(draftTarget) : null);
            this.active.set(draftTitle, {
                originalTarget: draftOf,
                originalBaseHash: origHash,
                currentTarget: draftTarget,
                currentTargetBaseHash: targetHash
            });
            return;
        }
        if (existing.currentTarget !== draftTarget) {
            existing.currentTarget = draftTarget;
            existing.currentTargetBaseHash = draftTarget === existing.originalTarget
                ? existing.originalBaseHash
                : (draftTarget ? getBaseHash(draftTarget) : null);
        }
    }

    observeChanges(changes: Record<string, any>, wiki: any, getBaseHash: (title: string) => string | null) {
        const deleted: string[] = [];
        for (const title of Object.keys(changes)) {
            if (changes[title] && changes[title].deleted) {
                if (this.active.has(title)) {
                    deleted.push(title);
                }
                continue;
            }
            const tiddler = wiki.getTiddler(title);
            if (tiddler && tiddler.fields["draft.of"] !== undefined) {
                this.recordDraft(title, tiddler, getBaseHash);
            }
        }
        for (const draftTitle of deleted) {
            const entry = this.active.get(draftTitle)!;
            this.active.delete(draftTitle);
            if (entry.currentTarget && changes[entry.currentTarget] && !changes[entry.currentTarget].deleted && wiki.tiddlerExists(entry.currentTarget)) {
                this.pendingSaves.set(entry.currentTarget, { tracked: true, baseHash: entry.currentTargetBaseHash });
                if (entry.originalTarget && entry.originalTarget !== entry.currentTarget
                    && changes[entry.originalTarget] && changes[entry.originalTarget].deleted) {
                    this.pendingDeletes.set(entry.originalTarget, { tracked: true, baseHash: entry.originalBaseHash });
                }
            }
        }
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

    clear() {
        this.active.clear();
        this.pendingSaves.clear();
        this.pendingDeletes.clear();
    }
}
