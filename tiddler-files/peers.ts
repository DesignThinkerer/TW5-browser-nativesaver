/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/peers.js
type: application/javascript
module-type: library

What the tabs of one wiki tell each other over http(s), by BroadcastChannel: the files each wrote
or deleted. A tab takes another's revision of a tiddler only when its page has had that version,
which tab sync gives it. Otherwise it keeps its own, and its next write finds the file changed.

\*/

import { hash128, serializeTiddler } from "./format";
import type { FolderSection, TrackedFile } from "./store";

// What a tab does with the files of another, in its own store.
export interface PeerTarget {
    revision(folder: FolderSection, title: string): string | null;
    take(folder: FolderSection, entry: TrackedFile): void;
    drop(folder: FolderSection, title: string): void;
    // `tiddler`, as this page has it, is what a file with that revision holds.
    note(tiddler: any, revision: string): void;
}

const VERSIONS_KEPT = 4;

async function revisionOf(tiddler: any): Promise<string | null> {
    try {
        return await hash128(serializeTiddler(tiddler).text);
    } catch {
        return null;
    }
}

export class Peers {
    private readonly tabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    private channel: BroadcastChannel | null = null;
    // For each title, the revisions of the versions tab sync brought into this page, oldest first.
    private readonly had = new Map<string, string[]>();
    // The titles whose deletion tab sync brought.
    private readonly gone = new Set<string>();
    // What another tab told of a file before this page had that version: its entry, or null for a deletion.
    private readonly told = new Map<string, TrackedFile | null>();
    // One step at a time, in the order things came: a revision takes a moment to compute.
    private queue: Promise<void> = Promise.resolve();

    constructor(private readonly wiki: any, private readonly target: PeerTarget) {
        if (typeof window === "undefined" || typeof window.BroadcastChannel !== "function" || !window.location) {
            return;
        }
        const { protocol, href, origin, pathname, search } = window.location;
        if (protocol !== "http:" && protocol !== "https:") {
            return;
        }
        try {
            const address = typeof href === "string" && href.length > 0
                ? href.split("#")[0]
                : `${origin}${pathname}${search || ""}`;
            this.channel = new window.BroadcastChannel(`tw-nativesaver-tiddlers:${address}`);
            this.channel.onmessage = (event: MessageEvent) => this.next(() => this.receive(event.data));
        } catch {
            this.channel = null;
        }
    }

    private next(step: () => Promise<void> | void) {
        this.queue = this.queue.then(step).catch(() => {});
    }

    // Resolves once everything that came so far is dealt with. A write waits for it.
    settled(): Promise<void> {
        return this.queue;
    }

    // This tab wrote or deleted a file, or read the version in the folder: it tells the others.
    post(type: "written" | "deleted", folder: FolderSection, title: string, entry?: TrackedFile) {
        if (!this.channel) {
            return;
        }
        if (folder === "tiddlers") {
            // What was told of the file before is out of date. The versions this page has had are not.
            this.next(() => {
                this.gone.delete(title);
                this.told.delete(title);
            });
        }
        try {
            this.channel.postMessage({ tabId: this.tabId, type, folder, title, entry });
        } catch {
        }
    }

    // Tab sync brought another tab's version of a tiddler into this page, or its deletion (null).
    delivered(title: string, tiddler: any | null) {
        if (!this.channel) {
            return;
        }
        this.next(async () => {
            const waiting = this.told.get(title);
            if (!tiddler) {
                this.forget(title);
                if (waiting === null) {
                    this.target.drop("tiddlers", title);
                } else {
                    this.gone.add(title);
                }
                return;
            }
            const revision = await revisionOf(tiddler);
            this.gone.delete(title);
            if (!revision) {
                return;
            }
            this.target.note(tiddler, revision);
            if (waiting && waiting.hash === revision) {
                this.forget(title);
                this.target.take("tiddlers", waiting);
                return;
            }
            this.had.set(title, [...(this.had.get(title) || []), revision].slice(-VERSIONS_KEPT));
        });
    }

    private forget(title: string) {
        this.had.delete(title);
        this.gone.delete(title);
        this.told.delete(title);
    }

    private async receive(msg: any) {
        if (!msg || msg.tabId === this.tabId || (msg.folder !== "tiddlers" && msg.folder !== "drafts")) {
            return;
        }
        const folder: FolderSection = msg.folder;
        if (msg.type === "written" && msg.entry && typeof msg.entry.title === "string") {
            const entry: TrackedFile = msg.entry;
            // Drafts are written without the check: the newest file is the one to know.
            if (folder === "drafts" || await this.hasHad(entry)) {
                this.target.take(folder, entry);
            } else {
                this.told.set(entry.title, entry);
            }
        } else if (msg.type === "deleted" && typeof msg.title === "string") {
            const title: string = msg.title;
            if (folder === "drafts") {
                this.target.drop(folder, title);
            } else if (this.gone.has(title) || !this.wiki.tiddlerExists(title)) {
                this.forget(title);
                this.target.drop(folder, title);
            } else {
                this.told.set(title, null);
            }
        }
    }

    // Whether this page has, or has had from another tab, the version of the tiddler in that file.
    private async hasHad(entry: TrackedFile): Promise<boolean> {
        const { title, hash } = entry;
        if (!hash) {
            return false;
        }
        this.told.delete(title);
        const versions = this.had.get(title);
        const at = versions ? versions.lastIndexOf(hash) : -1;
        if (versions && at !== -1) {
            const later = versions.slice(at + 1);
            if (later.length > 0) {
                this.had.set(title, later);
            } else {
                this.had.delete(title);
            }
            return true;
        }
        if (this.target.revision("tiddlers", title) === hash) {
            return true;
        }
        const tiddler = this.wiki.getTiddler(title);
        if (!tiddler || await revisionOf(tiddler) !== hash) {
            return false;
        }
        this.target.note(tiddler, hash);
        return true;
    }

    destroy() {
        if (this.channel) {
            try {
                this.channel.close();
            } catch {
            }
            this.channel = null;
        }
    }
}
