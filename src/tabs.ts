/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/tabs.js
type: application/javascript
module-type: library

Keeps open tabs of the same wiki in sync over http(s) with BroadcastChannel: tiddler edits,
open drafts, and the file baseline after a save.

\*/
import { isBackupCopy, isUnansweredBackup, onAnswer } from "./backups";
import { ENABLE_SAVER_FIELD, isEnabled, onSettingChange, PLUGIN_SETTINGS_DATA, setting, SYNC_TABS_FIELD, TWWiki, UNIQUE_PLUGIN_ID, YES } from "./config";
import { Baseline, isCode, isContent, isShadowChange, same } from "./merge";
import { isServedFromWeb, pageAddress, pageOpened } from "./page";
import { FilePassword, LastEdits, matchesPeerTarget, OwnSaves, OwnUnsent, passwordLock, PeerAcks, PeerSaveInfo, PreparedTabSave, savedCodeChanged, sharesVersion, TabMessage, TabSaverState, unsentMarks } from "./peer-save";

declare const $tw: any;

export const EDITING_ELSEWHERE_TIDDLER = "$:/temp/plugins/slaymaker1907/browser-nativesaver/editing-elsewhere";
export const RELOAD_NEEDED_TIDDLER = "$:/temp/plugins/slaymaker1907/browser-nativesaver/reload-needed";

const CHANNEL_PREFIX = `browser-nativesaver-tabs:${UNIQUE_PLUGIN_ID}:`;

function canSyncTabs(): boolean {
    return isServedFromWeb()
        && typeof window.BroadcastChannel === "function"
        && typeof $tw !== "undefined"
        && typeof $tw.Tiddler === "function";
}

function ackRecord(peers: Map<string, number>): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [peer, seq] of peers) {
        out[peer] = seq;
    }
    return out;
}

// Coordinates open tabs of the same wiki address over BroadcastChannel.
export class TabSync {
    private readonly tabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    private channel: BroadcastChannel | null = null;
    private dispatchingRemote: Map<string, any> | null = null;

    // True while a peer edit or deletion of `title` is being applied or dispatched to "change" listeners.
    isPeerChange(title: string): boolean {
        return (this.dispatchingRemote !== null && this.isRemoteUnchanged(this.dispatchingRemote, title))
            || this.isRemoteUnchanged(this.remoteTouched, title);
    }
    // Titles written into this wiki from a peer message in the current tick, mapped to the remote
    // tiddler value (or undefined on delete), so this tab neither echoes them back nor counts them
    // as local unsaved edits in SaverHandler unless a local edit overwrote them in the same tick.
    private remoteTouched = new Map<string, any>();
    // Local edits flushed synchronously before TiddlyWiki's nextTick change event fires.
    private preFlushed = new Map<string, any>();
    private pendingRemoteDiscount = 0;
    private localSeq = 0;
    private codeSeq = 0;
    private savedCodeSeq = 0;
    private pendingSaves = 0;
    private reloadNeeded = false;
    private readonly password = new FilePassword();
    private readonly unsent = new OwnUnsent();
    private readonly peerAcks = new PeerAcks();
    private readonly ownSaves = new OwnSaves();
    private readonly lastEdits = new LastEdits();
    private afterSaverAttached = false;
    private started = false;
    private readonly peerSeq = new Map<string, number>();
    private readonly ownDrafts = new Map<string, string>();
    private readonly peerDrafts = new Map<string, string[]>();
    private readonly knownCodeTitles = new Set<string>();
    private lastSentDrafts = "";

    constructor(
        private readonly wiki: TWWiki,
        private readonly baseline: Baseline,
        private readonly state: () => TabSaverState,
        private readonly onPeerSaved: (info: PeerSaveInfo, allLocalSaved: boolean, file: Map<string, any> | null) => void,
        private readonly inFilesBefore: (title: string, tiddler: any, time: unknown) => boolean = () => false
    ) {
        this.scanWiki();
        // Registered during saver construction, before TiddlyWiki attaches SaverHandler's change
        // listener: records which changes are remote and broadcasts local ones.
        this.wiki.addEventListener("change", changes => this.onWikiChange(changes));
    }

    // Called right after TiddlyWiki has finished attaching SaverHandler's change listener.
    attachAfterSaver() {
        if (!this.afterSaverAttached) {
            this.afterSaverAttached = true;
            this.wiki.addEventListener("change", () => this.afterSaverHandler());
        }
    }

    // Called once startup has checked the server or remembered file and settled initial status.
    start() {
        this.attachAfterSaver();
        if (!this.started) {
            this.started = true;
            onSettingChange(this.wiki, SYNC_TABS_FIELD, () => this.refreshConnection());
            onSettingChange(this.wiki, ENABLE_SAVER_FIELD, () => this.refreshConnection());
            onAnswer(this.wiki, () => this.refreshConnection());
            window.addEventListener("pagehide", () => this.disconnect());
            // Not at "beforeunload": the user can still stay on the page. The browser can also bring
            // a page back that it has left.
            window.addEventListener("pageshow", () => this.refreshConnection());
        }
        this.refreshConnection();
    }

    followsAnother(): boolean {
        return this.peerSeq.size > 0;
    }

    private shouldSync(): boolean {
        return canSyncTabs() && !isBackupCopy() && !isUnansweredBackup(this.wiki) && isEnabled(this.wiki) && setting(this.wiki, SYNC_TABS_FIELD) === YES;
    }

    private scanWiki() {
        this.ownDrafts.clear();
        this.knownCodeTitles.clear();
        if (!canSyncTabs()) {
            return;
        }
        this.wiki.each((tiddler, title) => {
            if (tiddler && tiddler.fields["draft.of"]) {
                this.ownDrafts.set(title, String(tiddler.fields["draft.of"]));
            }
            if (isCode(tiddler)) {
                this.knownCodeTitles.add(title);
            }
        });
    }

    private refreshConnection() {
        if (this.shouldSync()) {
            if (!this.channel) {
                this.connect();
            }
        } else {
            this.disconnect();
        }
    }

    private connect() {
        this.flushQueuedChanges();
        this.scanWiki();
        this.lastSentDrafts = this.ownDraftTitles().join("\n");
        this.channel = new window.BroadcastChannel(CHANNEL_PREFIX + pageAddress());
        this.channel.onmessage = event => this.onMessage(event.data);
        this.greet();
    }

    // Each tab answers with its "sync".
    private greet() {
        this.post({ type: "hello", sender: this.tabId, opened: pageOpened() });
        this.postSync();
    }

    // Until "Combine and save" is saved, only the drafts: this tab has the edits of tabs that have
    // another version than the file, and would be followed without following.
    private postSync(opened?: unknown) {
        this.post(this.state().combinedFrom === undefined ? this.syncMessage(opened)
            : { type: "drafts", sender: this.tabId, titles: this.ownDraftTitles() });
    }

    // The edits that the file does not have, for the tabs with the same version of the file.
    private syncMessage(opened?: unknown): TabMessage {
        this.flushQueuedChanges();
        const { upserts, deletes } = this.unsavedDelta(opened);
        return {
            type: "sync",
            sender: this.tabId,
            seq: this.localSeq,
            revision: this.state().revision,
            combinedFrom: this.state().combinedFrom,
            upserts,
            deletes,
            drafts: this.ownDraftTitles(),
            ack: ackRecord(this.peerSeq)
        };
    }

    private disconnect() {
        if (!this.channel) {
            return;
        }
        this.post({ type: "bye", sender: this.tabId });
        this.channel.close();
        this.channel = null;
        this.peerDrafts.clear();
        this.peerSeq.clear();
        this.peerAcks.forget();
        this.writePeerDrafts();
    }

    private post(message: TabMessage) {
        if (this.channel) {
            this.channel.postMessage(message);
        }
    }

    private ownDraftTitles(): string[] {
        return [...new Set(this.ownDrafts.values())].sort();
    }

    private broadcastDrafts() {
        const titles = this.ownDraftTitles();
        const key = titles.join("\n");
        if (key !== this.lastSentDrafts) {
            this.lastSentDrafts = key;
            this.post({ type: "drafts", sender: this.tabId, titles });
        }
    }

    private setPeerDrafts(peerId: string, titles: string[]) {
        if (titles.length > 0) {
            this.peerDrafts.set(peerId, titles);
        } else {
            this.peerDrafts.delete(peerId);
        }
        this.writePeerDrafts();
    }

    private writePeerDrafts() {
        if (typeof $tw === "undefined" || typeof $tw.Tiddler !== "function") {
            return;
        }
        const titles = [...new Set(([] as string[]).concat(...this.peerDrafts.values()))].sort();
        const existing = this.wiki.getTiddler(EDITING_ELSEWHERE_TIDDLER);
        if (titles.length === 0) {
            if (existing) {
                this.wiki.deleteTiddler(EDITING_ELSEWHERE_TIDDLER);
            }
            return;
        }
        const current = existing && Array.isArray(existing.fields.list) ? (existing.fields.list as string[]) : [];
        if (current.length !== titles.length || current.some((title, i) => title !== titles[i])) {
            this.wiki.addTiddler(new $tw.Tiddler({ title: EDITING_ELSEWHERE_TIDDLER, list: titles }));
        }
    }

    // The wiki's own tiddler: a plugin's shadow tiddlers are not sent, each tab has them.
    private ownTiddler(title: string) {
        return this.wiki.tiddlerExists(title) ? this.wiki.getTiddler(title) : undefined;
    }

    private isRemoteUnchanged(remote: Map<string, any>, title: string): boolean {
        if (!remote.has(title)) {
            return false;
        }
        const expected = remote.get(title);
        const actual = this.ownTiddler(title);
        return expected === undefined ? !actual : same(expected, actual);
    }

    // Takes the local changes TiddlyWiki has still queued, so that a save sends them before "saved".
    private flushQueuedChanges() {
        const queued = (this.wiki as unknown as { changedTiddlers?: Record<string, unknown> }).changedTiddlers;
        if (queued) {
            this.processLocalChanges(queued, true, this.remoteTouched);
        }
    }

    private onWikiChange(changes: Record<string, unknown>) {
        const remote = this.remoteTouched;
        this.remoteTouched = new Map<string, any>();
        this.dispatchingRemote = remote.size > 0 ? remote : null;
        if (remote.size > 0) {
            Promise.resolve().then(() => {
                if (this.dispatchingRemote === remote) {
                    this.dispatchingRemote = null;
                }
            });
        }
        this.pendingRemoteDiscount = 0;

        const handler = typeof $tw !== "undefined" && $tw.saverHandler;
        if (remote.size > 0 && handler && typeof handler.filterFn === "function") {
            const countFor = (onlyRemote: boolean): number => handler.filterFn.call(this.wiki, (iterator: (tiddler: any, title: string) => void) => {
                for (const [title, change] of Object.entries(changes)) {
                    if ((!onlyRemote || this.isRemoteUnchanged(remote, title)) && !isShadowChange(change)) {
                        iterator(this.wiki.getTiddler(title), title);
                    }
                }
            }).length;
            const remoteCount = countFor(true);
            this.pendingRemoteDiscount = remoteCount;
            if (remoteCount > 0 && handler.pendingAutoSave && handler.numChanges === 0 && countFor(false) === remoteCount) {
                handler.pendingAutoSave = false;
            }
        }

        this.processLocalChanges(changes, false, remote);
        this.preFlushed.clear();
    }

    private processLocalChanges(changes: Record<string, unknown>, isPreFlush: boolean, remote: Map<string, any>) {
        if (!canSyncTabs()) {
            return;
        }

        this.unsent.changed(changes, this.wiki);
        const upserts: Record<string, string>[] = [];
        const deletes: string[] = [];
        let draftsTouched = false;

        for (const title of Object.keys(changes)) {
            if (this.isRemoteUnchanged(remote, title) || title === PLUGIN_SETTINGS_DATA || !isContent(title, null) || isShadowChange(changes[title])) {
                continue;
            }
            const tiddler = this.ownTiddler(title);
            if (this.preFlushed.has(title)) {
                const seen = this.preFlushed.get(title);
                if (seen === undefined ? !tiddler : same(seen, tiddler)) {
                    continue;
                }
            }
            if (isPreFlush) {
                this.preFlushed.set(title, tiddler);
            }
            const draftOf = tiddler && tiddler.fields["draft.of"];
            if (draftOf) {
                const target = String(draftOf);
                if (this.ownDrafts.get(title) !== target) {
                    this.ownDrafts.set(title, target);
                    draftsTouched = true;
                }
                continue;
            }
            if (this.ownDrafts.delete(title)) {
                draftsTouched = true;
                if (!tiddler) {
                    continue;
                }
            }
            const wasCode = this.knownCodeTitles.has(title);
            const nowCode = isCode(tiddler);
            if (nowCode) {
                this.knownCodeTitles.add(title);
            } else {
                this.knownCodeTitles.delete(title);
            }
            if (wasCode || nowCode) {
                this.codeSeq = ++this.localSeq;
                continue;
            }
            if (!isContent(title, tiddler)) {
                continue;
            }
            if (tiddler) {
                upserts.push(tiddler.getFieldStrings());
            } else {
                deletes.push(title);
            }
        }

        if (upserts.length > 0 || deletes.length > 0) {
            const prevSeq = this.localSeq;
            const seq = ++this.localSeq;
            this.lastEdits.note([...upserts.map(fields => fields.title), ...deletes], this.tabId, seq);
            this.post({ type: "changes", sender: this.tabId, prevSeq, seq, upserts, deletes });
        }
        if (draftsTouched) {
            this.broadcastDrafts();
        }
    }

    private afterSaverHandler() {
        if (this.pendingRemoteDiscount <= 0) {
            return;
        }
        const discount = this.pendingRemoteDiscount;
        this.pendingRemoteDiscount = 0;
        const handler = typeof $tw !== "undefined" && $tw.saverHandler;
        if (handler && typeof handler.updateDirtyStatus === "function") {
            handler.numChanges = Math.max(0, handler.numChanges - discount);
            handler.updateDirtyStatus();
        }
    }

    private applyRemoteChanges({ sender, seq, upserts, deletes }: { sender: string, seq: number, upserts: Record<string, string>[], deletes: string[] }) {
        const syncer = typeof $tw !== "undefined" && $tw.syncer && $tw.syncer.wiki === this.wiki ? $tw.syncer : null;
        let touchedSyncer = false;
        for (const fields of upserts) {
            if (!fields || !fields.title || fields.title === PLUGIN_SETTINGS_DATA || !isContent(fields.title, null)) continue;
            const incoming = new $tw.Tiddler(fields);
            if (incoming.fields["draft.of"] || isCode(incoming) || !isContent(fields.title, incoming)) continue;
            const existing = this.wiki.getTiddler(fields.title);
            if (isCode(existing) || (this.wiki.tiddlerExists(fields.title) && same(existing, incoming))) continue;
            this.remoteTouched.set(fields.title, incoming);
            this.lastEdits.note([fields.title], sender, seq);
            // Keeps the syncer's changeCount in step so the peer edit is not written again; the
            // adaptor records the new file revision once written.
            if (syncer && syncer.syncadaptor && typeof syncer.storeTiddler === "function") {
                syncer.storeTiddler(fields);
                touchedSyncer = true;
            } else {
                this.wiki.addTiddler(incoming);
            }
        }
        for (const title of deletes) {
            if (!title || title === PLUGIN_SETTINGS_DATA || !isContent(title, null) || this.knownCodeTitles.has(title)) continue;
            const existing = this.ownTiddler(title);
            if (!existing || existing.fields["draft.of"] || isCode(existing)) continue;
            this.remoteTouched.set(title, undefined);
            this.lastEdits.note([title], sender, seq);
            if (syncer && syncer.tiddlerInfo) {
                delete syncer.tiddlerInfo[title];
                touchedSyncer = true;
            }
            this.wiki.deleteTiddler(title);
        }
        if (touchedSyncer && typeof syncer.updateDirtyStatus === "function") syncer.updateDirtyStatus();
    }

    // A tab that takes these edits has them from this one, whichever made them, and says so in its
    // saves.
    private unsavedDelta(opened?: unknown): { upserts: Record<string, string>[], deletes: string[] } {
        const base = this.baseline.inFile() || new Map<string, any>();
        const now = this.baseline.snapshot(this.wiki) || new Map<string, any>();
        const upserts: Record<string, string>[] = [];
        const deletes: string[] = [];
        for (const [title, tiddler] of now) {
            if (title === PLUGIN_SETTINGS_DATA || tiddler.fields["draft.of"] || isCode(tiddler) || isCode(base.get(title))) {
                continue;
            }
            if (!same(base.get(title), tiddler)) {
                this.lastEdits.note([title], this.tabId, this.localSeq);
                if (!this.inFilesBefore(title, tiddler, opened)) {
                    upserts.push(tiddler.getFieldStrings());
                }
            }
        }
        for (const [title, was] of base) {
            if (title === PLUGIN_SETTINGS_DATA || was.fields["draft.of"] || isCode(was)) {
                continue;
            }
            if (!now.has(title)) {
                this.lastEdits.note([title], this.tabId, this.localSeq);
                if (!this.inFilesBefore(title, was, opened)) {
                    deletes.push(title);
                }
            }
        }
        return { upserts, deletes };
    }

    private onMessage(raw: unknown) {
        if (!this.channel || !raw || typeof raw !== "object") {
            return;
        }
        const msg = raw as TabMessage;
        if (!msg.sender || msg.sender === this.tabId) {
            return;
        }
        if (msg.type === "hello") {
            this.postSync(msg.opened);
            return;
        }
        if (msg.type === "bye") {
            if (this.peerDrafts.delete(msg.sender)) {
                this.writePeerDrafts();
            }
            return;
        }
        if (msg.type === "drafts") {
            this.setPeerDrafts(msg.sender, msg.titles);
            return;
        }
        if (msg.type === "changes") {
            // During a conflict too: a tab with a gap in what it took would refuse each later save.
            if (this.peerSeq.has(msg.sender)) {
                this.applyRemoteChanges(msg);
                if (this.peerSeq.get(msg.sender) === msg.prevSeq) {
                    this.peerSeq.set(msg.sender, msg.seq);
                }
            }
            return;
        }
        if (msg.type === "sync") {
            this.setPeerDrafts(msg.sender, msg.drafts);
            const current = this.state();
            const prev = this.peerSeq.get(msg.sender);
            // After "Combine and save", tabs are followed once it is saved. A tab that comes back is, in
            // a conflict or with code that is not saved: it follows this one, and would lose edits.
            const taken = (!current.conflict || prev === undefined || prev < msg.seq) && msg.revision === current.revision && current.combinedFrom === undefined
                && !this.lastEdits.wouldLose(msg, this.baseline.inFile(), title => this.ownTiddler(title));
            if (taken) {
                this.applyRemoteChanges(msg);
                if (prev === undefined || msg.seq >= prev) {
                    this.peerSeq.set(msg.sender, msg.seq);
                    this.peerAcks.synced(msg.sender, msg.ack);
                }
            } else if (prev === undefined || prev < msg.seq || !sharesVersion(msg, current)) {
                // Not where this tab has all its edits already, e.g. in a conflict as a third tab opens.
                this.peerSeq.delete(msg.sender);
                this.peerAcks.forget(msg.sender);
                if (prev !== undefined) {
                    this.greet(); // That tab may be about to take a save of this one: each looks again.
                }
            }
            return;
        }
        if (msg.type === "saved") {
            this.handlePeerSaved(msg);
        }
    }

    // Captures which local and peer edits are in `written`, as TiddlyWiki rendered the save.
    prepareSave(written: Map<string, any> | null): PreparedTabSave {
        this.flushQueuedChanges();
        const { combinedFrom } = this.state();
        this.pendingSaves++;
        return {
            fromRevision: this.state().revision,
            combinedFrom,
            sync: combinedFrom === undefined ? null : this.syncMessage(),
            mark: this.ownSaves.mark(),
            seq: this.localSeq,
            ack: ackRecord(this.peerSeq),
            codeChanged: this.codeSeq > this.savedCodeSeq || savedCodeChanged(this.baseline.tiddlers, written),
            codeSeqAtSave: this.codeSeq,
            lock: passwordLock(),
            unsent: unsentMarks(written)
        };
    }

    finishSave(prepared: PreparedTabSave, ok: boolean, info?: PeerSaveInfo) {
        this.pendingSaves = Math.max(0, this.pendingSaves - 1);
        if (!ok || !info) {
            return;
        }
        this.savedCodeSeq = Math.max(this.savedCodeSeq, prepared.codeSeqAtSave);
        this.password.saved(prepared.lock);
        if (prepared.sync && prepared.mark === this.ownSaves.mark()) {
            // A tab opened during a conflict has the version that "Combine and save" took in here, and
            // did not follow this tab. It does with this, and takes the save. Once, if saves overlap.
            this.post(prepared.sync);
        }
        this.post({
            type: "saved",
            sender: this.tabId,
            fromRevision: this.ownSaves.wentOver(prepared.mark, prepared.fromRevision, info.revision),
            combinedFrom: prepared.combinedFrom,
            seq: prepared.seq,
            ack: prepared.ack,
            codeChanged: prepared.codeChanged,
            lock: prepared.lock,
            unsent: prepared.unsent,
            ...info
        });
        if (prepared.sync) {
            // This tab follows it too, from the version both have now, and sends the edits made since.
            this.greet();
        }
    }

    private handlePeerSaved(msg: Extract<TabMessage, { type: "saved" }>) {
        const current = this.state();
        if (!matchesPeerTarget(msg, current)) {
            return;
        }
        // A draft or a setting of this tab that the file does not have: the tab is not saved.
        const lost = this.unsent.lostIn(msg.unsent, () => this.baseline.snapshot(this.wiki));
        // Code this page does not run, or a password it does not have: it reloads to go on.
        const otherPassword = this.password.changedElsewhere(msg.lock);
        if (msg.codeChanged || otherPassword) {
            this.reloadNeeded = true;
            this.wiki.addTiddler(new $tw.Tiddler({
                title: RELOAD_NEEDED_TIDDLER,
                text: "yes",
                reason: msg.codeChanged ? "" : "password",
                "can-reload": msg.canReload ? "yes" : "no",
                file: msg.file
            }));
            return;
        }
        if (this.reloadNeeded || current.conflict || this.pendingSaves > 0 || this.codeSeq > this.savedCodeSeq) {
            return;
        }
        // "Combine and save" goes over the version it took in, which this tab does not know: it was
        // sent what that version changed as edits, over the version before.
        if (msg.fromRevision !== current.revision && (msg.combinedFrom === undefined || msg.combinedFrom !== current.revision)) {
            return;
        }
        const seen = this.peerSeq.get(msg.sender);
        if (seen === undefined || seen < msg.seq) {
            return;
        }
        for (const [peerId, ackSeq] of Object.entries(msg.ack)) {
            if (peerId !== this.tabId && ackSeq > 0 && (this.peerSeq.get(peerId) ?? -1) < ackSeq && !this.peerAcks.has(msg.sender, peerId, ackSeq)) {
                return;
            }
        }
        this.onPeerSaved(msg, !lost && (msg.ack[this.tabId] || 0) >= this.localSeq,
            this.lastEdits.fileAfter(msg, this.baseline.tiddlers, this.baseline.snapshot(this.wiki)));
    }
}
