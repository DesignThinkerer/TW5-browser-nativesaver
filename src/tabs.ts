/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/tabs.js
type: application/javascript
module-type: library

Keeps open tabs of the same wiki in sync over http(s) with BroadcastChannel: tiddler edits,
open drafts, and the file baseline after a save.

\*/
import { isBackupCopy } from "./backups";
import { ENABLE_SAVER_FIELD, isEnabled, onSettingChange, PLUGIN_SETTINGS_DATA, setting, SYNC_TABS_FIELD, TWWiki, UNIQUE_PLUGIN_ID, YES } from "./config";
import { Baseline, isCode, isContent, same } from "./merge";
import { isServedFromWeb, pageAddress } from "./page";

declare const $tw: any;

export const EDITING_ELSEWHERE_TIDDLER = "$:/temp/plugins/slaymaker1907/browser-nativesaver/editing-elsewhere";
export const RELOAD_NEEDED_TIDDLER = "$:/temp/plugins/slaymaker1907/browser-nativesaver/reload-needed";

const CHANNEL_PREFIX = `browser-nativesaver-tabs:${UNIQUE_PLUGIN_ID}:`;

export interface PeerSaveInfo {
    revision: string | null;
    stamp: { lastModified: number, size: number } | null;
    serverVersion: { etag: string | null, size: number | null } | null;
    savedAt: string;
}

export interface PreparedTabSave {
    seq: number;
    ack: Record<string, number>;
    codeChanged: boolean;
    codeSeqAtSave: number;
}

type TabMessage =
    | { type: "hello", sender: string }
    | { type: "bye", sender: string }
    | { type: "drafts", sender: string, titles: string[] }
    | { type: "changes", sender: string, seq: number, upserts: Record<string, string>[], deletes: string[] }
    | { type: "sync", sender: string, seq: number, revision: string | null, hasUnsavedCode: boolean, upserts: Record<string, string>[], deletes: string[], drafts: string[] }
    | ({ type: "saved", sender: string, seq: number, ack: Record<string, number>, codeChanged: boolean } & PeerSaveInfo);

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

function savedCodeChanged(before: Map<string, any> | null, written: Map<string, any> | null): boolean {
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

// Coordinates open tabs of the same wiki address over BroadcastChannel.
export class TabSync {
    private readonly tabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    private channel: BroadcastChannel | null = null;
    // Titles written into this wiki from a peer message in the current tick, so this tab neither
    // echoes them back nor counts them as local unsaved edits in SaverHandler.
    private remoteTouched = new Set<string>();
    private pendingRemoteDiscount = 0;
    private localSeq = 0;
    private codeSeq = 0;
    private savedCodeSeq = 0;
    private pendingSaves = 0;
    private reloadNeeded = false;
    private readonly peerSeq = new Map<string, number>();
    private readonly ownDrafts = new Map<string, string>();
    private readonly peerDrafts = new Map<string, string[]>();
    private readonly knownCodeTitles = new Set<string>();
    private lastSentDrafts = "";

    constructor(
        private readonly wiki: TWWiki,
        private readonly baseline: Baseline,
        private readonly currentRevision: () => string | null,
        private readonly onPeerSaved: (info: PeerSaveInfo, allLocalSaved: boolean) => void
    ) {
        this.scanWiki();
        // Registered during saver construction, before TiddlyWiki attaches SaverHandler's change
        // listener: records which changes are remote and broadcasts local ones.
        this.wiki.addEventListener("change", changes => this.onWikiChange(changes));
    }

    // Called once TiddlyWiki has finished attaching SaverHandler's change listener.
    start() {
        this.wiki.addEventListener("change", () => this.afterSaverHandler());
        onSettingChange(this.wiki, SYNC_TABS_FIELD, () => this.refreshConnection());
        onSettingChange(this.wiki, ENABLE_SAVER_FIELD, () => this.refreshConnection());
        window.addEventListener("pagehide", () => this.disconnect());
        window.addEventListener("beforeunload", () => this.disconnect());
        this.refreshConnection();
    }

    private shouldSync(): boolean {
        return canSyncTabs() && !isBackupCopy() && isEnabled(this.wiki) && setting(this.wiki, SYNC_TABS_FIELD) === YES;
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
        this.scanWiki();
        const delta = this.unsavedDelta();
        const drafts = this.ownDraftTitles();
        this.lastSentDrafts = drafts.join("\n");
        this.channel = new window.BroadcastChannel(CHANNEL_PREFIX + pageAddress());
        this.channel.onmessage = event => this.onMessage(event.data);
        this.post({ type: "hello", sender: this.tabId });
        this.post({
            type: "sync",
            sender: this.tabId,
            seq: this.localSeq,
            revision: this.currentRevision(),
            hasUnsavedCode: this.codeSeq > this.savedCodeSeq,
            upserts: delta.upserts,
            deletes: delta.deletes,
            drafts
        });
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

    private onWikiChange(changes: Record<string, unknown>) {
        const remote = this.remoteTouched;
        this.remoteTouched = new Set<string>();
        this.pendingRemoteDiscount = 0;

        const handler = typeof $tw !== "undefined" && $tw.saverHandler;
        if (remote.size > 0 && handler && typeof handler.filterFn === "function") {
            const countFor = (onlyRemote: boolean): number => handler.filterFn.call(this.wiki, (iterator: (tiddler: any, title: string) => void) => {
                for (const [title, change] of Object.entries(changes)) {
                    const entry = change as { shadow?: boolean, normal?: boolean } | null;
                    if ((!onlyRemote || remote.has(title)) && (!entry || !entry.shadow || entry.normal)) {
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

        if (!canSyncTabs()) {
            return;
        }

        const upserts: Record<string, string>[] = [];
        const deletes: string[] = [];
        let draftsTouched = false;

        for (const title of Object.keys(changes)) {
            if (remote.has(title) || title === PLUGIN_SETTINGS_DATA || !isContent(title, null)) {
                continue;
            }
            const tiddler = this.wiki.getTiddler(title);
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
            const seq = ++this.localSeq;
            this.post({ type: "changes", sender: this.tabId, seq, upserts, deletes });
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

    private applyRemoteChanges(upserts: Record<string, string>[], deletes: string[]) {
        for (const fields of upserts) {
            if (!fields || !fields.title || fields.title === PLUGIN_SETTINGS_DATA || !isContent(fields.title, null)) {
                continue;
            }
            const incoming = new $tw.Tiddler(fields);
            if (incoming.fields["draft.of"] || isCode(incoming) || !isContent(fields.title, incoming)) {
                continue;
            }
            const existing = this.wiki.getTiddler(fields.title);
            if (isCode(existing) || (existing && same(existing, incoming))) {
                continue;
            }
            this.remoteTouched.add(fields.title);
            this.wiki.addTiddler(incoming);
        }
        for (const title of deletes) {
            if (!title || title === PLUGIN_SETTINGS_DATA || !isContent(title, null) || this.knownCodeTitles.has(title)) {
                continue;
            }
            const existing = this.wiki.getTiddler(title);
            if (!existing || existing.fields["draft.of"] || isCode(existing)) {
                continue;
            }
            this.remoteTouched.add(title);
            this.wiki.deleteTiddler(title);
        }
    }

    private unsavedDelta(): { upserts: Record<string, string>[], deletes: string[] } {
        const base = this.baseline.tiddlers || new Map<string, any>();
        const now = this.baseline.snapshot(this.wiki) || new Map<string, any>();
        const upserts: Record<string, string>[] = [];
        const deletes: string[] = [];
        for (const [title, tiddler] of now) {
            if (title === PLUGIN_SETTINGS_DATA || tiddler.fields["draft.of"] || isCode(tiddler) || isCode(base.get(title))) {
                continue;
            }
            if (!same(base.get(title), tiddler)) {
                upserts.push(tiddler.getFieldStrings());
            }
        }
        for (const [title, was] of base) {
            if (title === PLUGIN_SETTINGS_DATA || was.fields["draft.of"] || isCode(was)) {
                continue;
            }
            if (!now.has(title)) {
                deletes.push(title);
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
            const delta = this.unsavedDelta();
            this.post({
                type: "sync",
                sender: this.tabId,
                seq: this.localSeq,
                revision: this.currentRevision(),
                hasUnsavedCode: this.codeSeq > this.savedCodeSeq,
                upserts: delta.upserts,
                deletes: delta.deletes,
                drafts: this.ownDraftTitles()
            });
            return;
        }
        if (msg.type === "bye") {
            if (this.peerDrafts.delete(msg.sender)) {
                this.writePeerDrafts();
            }
            this.peerSeq.delete(msg.sender);
            return;
        }
        if (msg.type === "drafts") {
            this.setPeerDrafts(msg.sender, msg.titles);
            return;
        }
        if (msg.type === "changes") {
            this.applyRemoteChanges(msg.upserts, msg.deletes);
            const prev = this.peerSeq.get(msg.sender) || 0;
            if (msg.seq > prev) {
                this.peerSeq.set(msg.sender, msg.seq);
            }
            return;
        }
        if (msg.type === "sync") {
            this.setPeerDrafts(msg.sender, msg.drafts);
            if (msg.revision === this.currentRevision()) {
                this.applyRemoteChanges(msg.upserts, msg.deletes);
                if (!msg.hasUnsavedCode) {
                    const prev = this.peerSeq.get(msg.sender) || 0;
                    if (msg.seq > prev) {
                        this.peerSeq.set(msg.sender, msg.seq);
                    }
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
        this.pendingSaves++;
        return {
            seq: this.localSeq,
            ack: ackRecord(this.peerSeq),
            codeChanged: this.codeSeq > this.savedCodeSeq || savedCodeChanged(this.baseline.tiddlers, written),
            codeSeqAtSave: this.codeSeq
        };
    }

    finishSave(prepared: PreparedTabSave, ok: boolean, info?: PeerSaveInfo) {
        this.pendingSaves = Math.max(0, this.pendingSaves - 1);
        if (!ok || !info) {
            return;
        }
        this.savedCodeSeq = Math.max(this.savedCodeSeq, prepared.codeSeqAtSave);
        this.post({
            type: "saved",
            sender: this.tabId,
            seq: prepared.seq,
            ack: prepared.ack,
            codeChanged: prepared.codeChanged,
            ...info
        });
    }

    private handlePeerSaved(msg: Extract<TabMessage, { type: "saved" }>) {
        if (msg.codeChanged) {
            this.reloadNeeded = true;
            this.wiki.addTiddler(new $tw.Tiddler({ title: RELOAD_NEEDED_TIDDLER, text: "yes" }));
            return;
        }
        if (this.reloadNeeded || this.pendingSaves > 0 || this.codeSeq > this.savedCodeSeq) {
            return;
        }
        if ((this.peerSeq.get(msg.sender) || 0) < msg.seq) {
            return;
        }
        for (const [peerId, ackSeq] of Object.entries(msg.ack)) {
            if (peerId !== this.tabId && (this.peerSeq.get(peerId) || 0) < ackSeq) {
                return;
            }
        }
        const allLocalSaved = (msg.ack[this.tabId] || 0) >= this.localSeq;
        this.onPeerSaved(msg, allLocalSaved);
    }
}
