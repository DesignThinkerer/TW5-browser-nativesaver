/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/peer-save.js
type: application/javascript
module-type: library

What the tabs tell each other, and what a tab makes of another tab's save: whether it went to
this page's file, whether it was made with this page's password, whether it has this page's
drafts, and what the file holds after it. TiddlyWiki keeps the password to itself: a tab tells
the others a mark encrypted with its own, which only a tab with the same one can read.

\*/
import { logDebug, PLUGIN_SETTINGS_DATA, TWWiki } from "./config";
import { tiddlerFilesActive } from "./folder";
import { isCode, same } from "./merge";
import { markSaverDirty } from "./status";

declare const $tw: any;

export interface TabSaverState {
    revision: string | null;
    // After "Combine and save" took the file's version in, the revision this page had before.
    combinedFrom?: string | null;
    conflict: boolean;
    onServer: boolean;
    locationFile: string | null;
    statusFile: string;
    remembered: boolean;
}

export interface PeerSaveInfo {
    revision: string | null;
    stamp: { lastModified: number, size: number } | null;
    serverVersion: { etag: string | null, size: number | null } | null;
    file: string;
    remembered: boolean;
    canReload: boolean;
    savedAt: string;
}

export interface PreparedTabSave {
    fromRevision: string | null;
    combinedFrom: string | null | undefined;
    // For the tabs with the version that "Combine and save" took in.
    sync: TabMessage | null;
    mark: number;
    seq: number;
    ack: Record<string, number>;
    codeChanged: boolean;
    codeSeqAtSave: number;
    lock: string | null | undefined;
    unsent: Record<string, string> | undefined;
}

// What the tabs tell each other.
export type TabMessage =
    | { type: "hello", sender: string, opened?: number }
    | { type: "bye", sender: string }
    | { type: "drafts", sender: string, titles: string[] }
    | { type: "changes", sender: string, prevSeq: number, seq: number, upserts: Record<string, string>[], deletes: string[] }
    | { type: "sync", sender: string, seq: number, revision: string | null, combinedFrom?: string | null, upserts: Record<string, string>[], deletes: string[], drafts: string[], ack?: Record<string, number> }
    | ({ type: "saved", sender: string, fromRevision: string | null, combinedFrom?: string | null, seq: number, ack: Record<string, number>, codeChanged: boolean, lock?: string | null, unsent?: Record<string, string> } & PeerSaveInfo);

// Whether the tab that sent `msg` has the same version of the file as this one, or had it until
// "Combine and save".
export function sharesVersion(msg: Extract<TabMessage, { type: "sync" }>, current: TabSaverState): boolean {
    return [current.revision, current.combinedFrom].some(mine => mine !== undefined && (mine === msg.revision || mine === msg.combinedFrom));
}

const MARK = "nativesaver";
const ownCrypto = () => typeof $tw !== "undefined" && $tw.crypto && typeof $tw.crypto.hasPassword === "function" ? $tw.crypto : null;

// Whether the save `info` tells of went to the file this page saves to.
export function matchesPeerTarget(info: PeerSaveInfo, current: TabSaverState): boolean {
    if (current.onServer || info.serverVersion !== null) {
        return current.onServer && info.serverVersion !== null;
    }
    if (current.locationFile !== null) {
        return current.locationFile === info.file;
    }
    if (!info.remembered) {
        return false;
    }
    return current.statusFile === "" || (current.remembered && current.statusFile === info.file);
}

// The mark encrypted with this page's password, null without one, and undefined when it cannot
// be told: no save ever fails for it.
export function passwordLock(): string | null | undefined {
    try {
        const crypto = ownCrypto();
        return crypto && crypto.hasPassword() ? crypto.encrypt(MARK) || undefined : null;
    } catch (err) {
        return undefined;
    }
}

// Whether this page's password is the one of `lock`.
function hasPasswordOf(lock: string | null): boolean {
    try {
        const crypto = ownCrypto();
        const has = !!crypto && crypto.hasPassword();
        return lock === null ? !has : has && crypto.decrypt(lock) === MARK;
    } catch (err) {
        return false;
    }
}

// The password the wiki file was last saved with, as this page knows it: its own as it opened.
export class FilePassword {
    private lock = passwordLock();

    // This page saved with `lock`.
    saved(lock: string | null | undefined) {
        this.lock = lock;
    }

    // Another tab saved with `lock`: whether that tab changed the password and this page still
    // has the one before, so that its next save would put it back. A page whose own password
    // changed since is not in that case: its next save is the change. Nothing is concluded
    // without a lock, as a tab with an older version of the plugin sends none.
    changedElsewhere(lock: string | null | undefined): boolean {
        if (lock === undefined) {
            return false;
        }
        const stale = this.lock !== undefined && !hasPasswordOf(lock) && hasPasswordOf(this.lock);
        this.lock = lock;
        return stale;
    }
}

// Whether a save writes code that the file before it did not have so.
export function savedCodeChanged(before: Map<string, any> | null, written: Map<string, any> | null): boolean {
    if (!before || !written) {
        return false;
    }
    for (const [title, tiddler] of written) {
        const was = before.get(title);
        if ((isCode(tiddler) || isCode(was)) && !same(was, tiddler)) {
            return true;
        }
    }
    for (const [title, was] of before) {
        if (!written.has(title) && isCode(was)) {
            return true;
        }
    }
    return false;
}

// A tab's drafts and its settings of the saver are sent to no other tab: a file has them as
// the tab that wrote it does.
const isUnsent = (title: string, tiddler: any) => Boolean(tiddler) && (title === PLUGIN_SETTINGS_DATA || Boolean(tiddler.fields["draft.of"]));

function mark(tiddler: any): string {
    const fields = tiddler.getFieldStrings();
    const text = Object.keys(fields).sort().map(name => name + "\n" + fields[name]).join("\n");
    return text.length + ":" + $tw.utils.hashString(text);
}

// A mark for each of them in `written`, the tiddlers of a save, for the other tabs.
export function unsentMarks(written: Map<string, any> | null): Record<string, string> | undefined {
    try {
        const marks: Record<string, string> = {};
        for (const [title, tiddler] of written || []) {
            if (isUnsent(title, tiddler)) {
                marks[title] = mark(tiddler);
            }
        }
        return marks;
    } catch (err) {
        logDebug("Could not mark the drafts of the save: %o", err);
        return undefined;
    }
}

// The drafts and the settings that this tab changed.
export class OwnUnsent {
    private readonly titles = new Set<string>();

    changed(changes: Record<string, unknown>, wiki: TWWiki) {
        for (const title of Object.keys(changes)) {
            if (isUnsent(title, wiki.getTiddler(title))) {
                this.titles.add(title);
            }
        }
    }

    // Whether the file another tab saved, with `marks`, lacks one of them as `own` has it, the
    // tiddlers this tab would save. TiddlyWiki then counts a change, so that the tab is not
    // closed as saved. Not with tiddler files: a draft has its own file there.
    lostIn(marks: Record<string, string> | undefined, own: () => Map<string, any> | null): boolean {
        try {
            if (this.titles.size === 0 || tiddlerFilesActive()) {
                return false;
            }
            const mine = own() || new Map<string, any>(), theirs = marks || {};
            const lost = [...this.titles].some(title => isUnsent(title, mine.get(title)) && mark(mine.get(title)) !== theirs[title]);
            if (lost) {
                markSaverDirty();
            }
            return lost;
        } catch (err) {
            logDebug("Could not compare the drafts with the save of another tab: %o", err);
            return false;
        }
    }
}

// The tab that made the last edit of each tiddler edited during this visit, and the number of that
// edit there.
export class LastEdits {
    private readonly edits = new Map<string, { tab: string, seq: number }>();

    note(titles: string[], tab: string, seq: number) {
        for (const title of titles) {
            this.edits.set(title, { tab, seq });
        }
    }

    // Whether taking the edits of `msg` would replace one that this page has, from any tab, and that
    // their sender does not have, nor `base`, the file.
    wouldLose(msg: { sender: string, seq: number, upserts: Record<string, string>[], deletes: string[], ack?: Record<string, number> }, base: Map<string, any> | null, own: (title: string) => any): boolean {
        const loses = (title: string, incoming: any) => {
            const edit = this.edits.get(title), now = own(title);
            return edit !== undefined && edit.seq > (edit.tab === msg.sender ? msg.seq : (msg.ack || {})[edit.tab] ?? -1)
                && !same(now, incoming) && !same(now, base && base.get(title));
        };
        return msg.upserts.some(fields => loses(fields.title, new $tw.Tiddler(fields))) || msg.deletes.some(title => loses(title, undefined));
    }

    // The file's tiddlers, as far as this page can tell, once another tab wrote the save `msg` over
    // `before`: this page's own, `now`, without what the save lacks, i.e. an edit made since in any
    // tab. This tab's drafts and settings, which no tab is sent, are there if the save has their mark.
    fileAfter(msg: { sender: string, seq: number, ack: Record<string, number>, unsent?: Record<string, string> }, before: Map<string, any> | null, now: Map<string, any> | null): Map<string, any> | null {
        if (!before || !now) {
            return now;
        }
        const marks = msg.unsent || {};
        const versionIn = (title: string) => {
            const own = now.get(title), was = before.get(title);
            if (isUnsent(title, own || was)) {
                // With another mark, it is a version of the other tab, e.g. of the settings.
                return marks[title] && ([own, was].find(tiddler => tiddler && mark(tiddler) === marks[title]) || was);
            }
            const edit = this.edits.get(title);
            return edit !== undefined && edit.seq > (edit.tab === msg.sender ? msg.seq : msg.ack[edit.tab] ?? -1) ? was : own;
        };
        const file = new Map<string, any>();
        for (const title of new Set([...before.keys(), ...now.keys()])) {
            const tiddler = versionIn(title);
            if (tiddler) {
                file.set(title, tiddler);
            }
        }
        return file;
    }
}

// What each tab that this one follows had taken from the others at the last "sync" this tab took
// from it: this tab took that too, from the file or with what that tab sent. So a save that holds
// the edits of a tab this one never followed, e.g. one closed or reloaded before this one
// opened, can still be this tab's version. Edits that came later cannot.
export class PeerAcks {
    private readonly acks = new Map<string, Record<string, number>>();

    synced(sender: string, ack: Record<string, number> | undefined) {
        this.acks.set(sender, ack || {});
    }

    // Without `sender`: every tab.
    forget(sender?: string) {
        if (sender === undefined) {
            this.acks.clear();
        } else {
            this.acks.delete(sender);
        }
    }

    // Whether this tab has what `sender` had taken from `peer`, up to its edit `seq`.
    has(sender: string, peer: string, seq: number): boolean {
        const ack = this.acks.get(sender);
        return ack !== undefined && ack[peer] !== undefined && ack[peer] >= seq;
    }
}

// The revision each save of this tab goes over. Two saves can overlap: the second is rendered,
// and prepared, before the first is written, and then goes over the revision of the first.
export class OwnSaves {
    private done = 0;
    private revision: string | null = null;

    // Taken when a save is prepared.
    mark(): number {
        return this.done;
    }

    // Once a save is written as `revision`: the revision it went over. `mark` and `prepared`
    // are from when it was prepared.
    wentOver(mark: number, prepared: string | null, revision: string | null): string | null {
        const over = mark === this.done ? prepared : this.revision;
        this.done++;
        this.revision = revision;
        return over;
    }
}
