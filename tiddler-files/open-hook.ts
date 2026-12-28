/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/open-hook.js
type: application/javascript
module-type: library

Synchronous th-boot-tiddlers-loaded hook invoked by the <head> opening script: checks settings and
snapshot fingerprint, applies clean tiddlers/ and drafts/ deltas before plugins unpack, or defers
external-snapshot / conflict cases to TiddlerFilesAdaptor.

\*/

import { TiddlerFilesManifest } from "./format";
import { StorageEntry, TrackedFile } from "./store";

export interface PrebootReadFile {
    entry: StorageEntry;
    bytes: Uint8Array;
    text: string;
    hash: string;
    etag?: string;
}

export interface PrebootScan {
    backend: "server" | "handle";
    tiddlers: StorageEntry[];
    drafts: StorageEntry[];
    readTiddlers: Record<string, PrebootReadFile>;
    readDrafts: Record<string, PrebootReadFile>;
}

export interface PrebootHandoff {
    manifest: TiddlerFilesManifest;
    scan: PrebootScan;
    snapshotTiddlers: Map<string, any>;
    snapshotDrafts: Map<string, any>;
    appliedInBoot: boolean;
    trackedTiddlers?: TrackedFile[];
    trackedDrafts?: TrackedFile[];
}

// Self-contained hook serialized alongside prebootOpen into <head>. Must not reference outer
// module bindings or require() calls because it runs before TiddlyWiki defines any modules.
// Only the boot-time $tw.Wiki and $tw.Tiddler APIs exist here: no getTiddlerText or getFieldStrings.
export function applyPrebootHook(win: any, manifest: TiddlerFilesManifest, scan: PrebootScan): void {
    const activeTw = win && win.$tw;
    const wiki = activeTw && activeTw.wiki;
    if (!wiki) {
        return;
    }
    const textOf = (title: string): string | undefined => {
        const t = wiki.getTiddler(title);
        return t && t.fields && typeof t.fields.text === "string" ? t.fields.text : undefined;
    };
    if ((activeTw.crypto && typeof activeTw.crypto.hasPassword === "function" && activeTw.crypto.hasPassword())
        || textOf("$:/isEncrypted") === "yes") {
        return;
    }
    // No tiddler for the setting: a page that has this script was saved with tiddler files.
    const selected = textOf("$:/config/nativesaver-tiddlers/enabled");
    if (selected !== undefined && selected.trim() !== "yes") {
        return;
    }

    const protocol = String((win.location && win.location.protocol) || "");
    const SAVER_ID = "$:/plugins/slaymaker1907/browser-nativesaver";
    const SETTINGS_ID = SAVER_ID + "/settings-data";
    let packedSettings: Record<string, any> | null | undefined;
    const getSaverSetting = (field: string, fallback: string): string => {
        const own = wiki.tiddlerExists(SETTINGS_ID) ? wiki.getTiddler(SETTINGS_ID) : null;
        if (own && own.fields && Object.prototype.hasOwnProperty.call(own.fields, field)) {
            return String(own.fields[field] ?? "");
        }
        const sub = typeof wiki.getSubTiddler === "function" ? wiki.getSubTiddler(SAVER_ID, SETTINGS_ID) : null;
        if (sub && sub.fields && Object.prototype.hasOwnProperty.call(sub.fields, field)) {
            return String(sub.fields[field] ?? "");
        }
        if (packedSettings === undefined) {
            packedSettings = null;
            const plug = wiki.tiddlerExists(SAVER_ID) ? wiki.getTiddler(SAVER_ID) : null;
            if (plug && plug.fields && typeof plug.fields.text === "string") {
                try {
                    const parsed = JSON.parse(plug.fields.text);
                    packedSettings = (parsed && parsed.tiddlers && parsed.tiddlers[SETTINGS_ID]) || null;
                } catch {
                    packedSettings = null;
                }
            }
        }
        if (packedSettings && Object.prototype.hasOwnProperty.call(packedSettings, field)) {
            return String(packedSettings[field] ?? "");
        }
        return fallback;
    };

    if (getSaverSetting("enable-saver?", "yes") !== "yes") {
        return;
    }
    if (scan.backend === "handle") {
        const style = getSaverSetting("save-style", "single-file");
        if (style !== "single-file-folder" && style !== "single-file-version-backup") {
            return;
        }
        if (protocol === "file:" && getSaverSetting("allow-indexedDB?", "no") !== "yes") {
            return;
        }
    }

    const nameKey = (name: string) => name.normalize("NFC").toLowerCase();
    const isSyncConflict = (filename: string): boolean =>
        /\.(tid|json)$/i.test(filename) && (
            /\([^)]*conflicted copy[^)]*\)\.(tid|json)$/i.test(filename)
            || /\.sync-conflict-\d{8}-\d{6}-[^/\\]+\.(tid|json)$/i.test(filename)
            || /\s+\(SFConflict\s+[^)]+\)\.(tid|json)$/i.test(filename)
        );
    const SNAPSHOT_TITLES = new Set([
        SETTINGS_ID,
        "$:/plugins/theophile.dev/nativesaver-tiddlers/settings-data",
        "$:/config/nativesaver-files/enabled",
        "$:/config/nativesaver-files/folder",
        "$:/config/fileUploader",
        "$:/config/fileUploadFilter",
        "$:/config/fileUploads/uploadsEnabled"
    ]);
    const isSnapshotTitle = (title: string): boolean =>
        SNAPSHOT_TITLES.has(title) || /^\$:\/(core(\/|$)|config\/(Plugins\/Disabled\/|Sync|nativesaver-tiddlers\/))/.test(title);
    const NOT_CONTENT = /^\$:\/(temp\/|state\/|StoryList$|HistoryList$|Import$|boot\/)/;
    const CODE_TAG = /^\$:\/tags\/(RawMarkup(Wikified)?|StartupAction)(\/|$)/;
    const asTw = (v: any): any | null => {
        if (!v || typeof v !== "object") {
            return null;
        }
        if (v instanceof activeTw.Tiddler || (v.fields && typeof v.fields === "object" && typeof v.title !== "string")) {
            return v.fields && typeof v.fields.title === "string" && v.fields.title.length > 0 ? v : null;
        }
        return typeof v.title === "string" && v.title.length > 0 ? new activeTw.Tiddler(v) : null;
    };
    const isSnapOnly = (twTiddler: any): boolean => {
        const f = twTiddler.fields;
        const tags: string[] = Array.isArray(f.tags) ? f.tags : [];
        return Boolean(f["plugin-type"] || f["module-type"]
            || /^\$:\/(core(\/|$)|config\/Plugins\/Disabled\/)/.test(f.title)
            || tags.some(t => CODE_TAG.test(t))
            || isSnapshotTitle(f.title)
            || tags.includes("$:/core/wiki/rawmarkup"));
    };

    let packedShadows: Map<string, any> | null = null;
    const fullLookup = (name: string): any => {
        if (wiki.tiddlerExists(name)) {
            return wiki.getTiddler(name);
        }
        if (typeof wiki.getTiddler === "function") {
            const direct = wiki.getTiddler(name);
            if (direct) {
                return direct;
            }
        }
        if (!packedShadows) {
            packedShadows = new Map();
            wiki.each((t: any) => {
                if (t && t.fields && t.fields["plugin-type"] && typeof t.fields.text === "string") {
                    try {
                        const p = JSON.parse(t.fields.text);
                        if (p && p.tiddlers && typeof p.tiddlers === "object") {
                            for (const [subTitle, subFields] of Object.entries(p.tiddlers)) {
                                if (!packedShadows!.has(subTitle) && subFields && typeof subFields === "object") {
                                    packedShadows!.set(subTitle, new activeTw.Tiddler({ title: subTitle, ...(subFields as any) }));
                                }
                            }
                        }
                    } catch {
                    }
                }
            });
        }
        return packedShadows.get(name);
    };
    const realLookup = (name: string): any => (wiki.tiddlerExists(name) ? wiki.getTiddler(name) : undefined);

    const classify = (val: any, lookup: (n: string) => any): string => {
        const twTiddler = asTw(val);
        if (!twTiddler) {
            return "ephemeral";
        }
        const f = twTiddler.fields;
        const title: string = f.title;
        if (NOT_CONTENT.test(title)
            || (f.type === "application/javascript" && f.library === "yes")
            || title.startsWith("$:/HistoryList")
            || title.startsWith("$:/status/")
            || title === "$:/isEncrypted"
            || (f.status === "pending" && f["plugin-type"] === "import")) {
            return "ephemeral";
        }
        if (f["draft.of"] !== undefined) {
            if (isSnapOnly(twTiddler)) {
                return "draft-of-code";
            }
            for (const target of [f["draft.of"], f["draft.title"]]) {
                if (typeof target === "string" && target.length > 0) {
                    if (isSnapshotTitle(target)) {
                        return "draft-of-code";
                    }
                    const ex = asTw(lookup(target));
                    if (ex && isSnapOnly(ex)) {
                        return "draft-of-code";
                    }
                }
            }
            return "draft";
        }
        return isSnapOnly(twTiddler) ? "code" : "content";
    };

    const parseFile = (filename: string, text: string): any | null => {
        const lower = filename.toLowerCase();
        if (lower.endsWith(".tid")) {
            const list = wiki.deserializeTiddlers(".tid", text, Object.create(null));
            const first = Array.isArray(list) && list.length > 0 ? list[0] : null;
            return first && typeof first.title === "string" && first.title.length > 0 ? new activeTw.Tiddler(first) : null;
        }
        if (lower.endsWith(".json")) {
            let parsed: any;
            try {
                parsed = JSON.parse(text);
            } catch {
                return null;
            }
            const entry = Array.isArray(parsed) ? (parsed.length === 1 ? parsed[0] : null) : parsed;
            if (!entry || typeof entry !== "object" || Array.isArray(entry) || typeof entry.title !== "string" || !entry.title) {
                return null;
            }
            for (const k of Object.keys(entry)) {
                if (typeof entry[k] !== "string") {
                    return null;
                }
            }
            return new activeTw.Tiddler(entry);
        }
        return null;
    };

    const snapshotTiddlers = new Map<string, any>();
    const snapshotDrafts = new Map<string, any>();
    const fpItems: any[] = [];
    wiki.each((t: any, title: string) => {
        const rg = classify(t, realLookup);
        if (rg === "content" || rg === "draft") {
            fpItems.push(t);
        }
        const fg = classify(t, fullLookup);
        if (fg === "content") {
            snapshotTiddlers.set(title, t);
        } else if (fg === "draft") {
            snapshotDrafts.set(title, t);
        }
    });

    fpItems.sort((a, b) => (a.fields.title < b.fields.title ? -1 : a.fields.title > b.fields.title ? 1 : 0));
    let h1 = 0x811c9dc5;
    let h2 = 0xcbf29ce4;
    const feed = (str: string) => {
        h1 = Math.imul(h1 ^ str.length, 0x01000193);
        h2 = Math.imul(h2 ^ (str.length ^ 0x55), 0x01000193);
        for (let i = 0; i < str.length; i++) {
            const c = str.charCodeAt(i);
            h1 = Math.imul(h1 ^ (c & 0xff), 0x01000193);
            h2 = Math.imul(h2 ^ ((c >>> 8) ^ (i & 0xff)), 0x01000193);
        }
    };
    const fieldModules = (activeTw.Tiddler && activeTw.Tiddler.fieldModules) || {};
    const fieldStrings = (item: any): Record<string, string> => {
        const out: Record<string, string> = {};
        for (const field of Object.keys(item.fields)) {
            const value = item.fields[field];
            if (field === "bag") {
                continue;
            }
            const mod = fieldModules[field];
            out[field] = value === undefined || value === null ? ""
                : mod && mod.stringify ? mod.stringify.call(item, value) : value.toString();
        }
        return out;
    };
    for (const item of fpItems) {
        const fields = fieldStrings(item);
        const keys = Object.keys(fields).sort();
        feed(item.fields.title);
        h1 = Math.imul(h1 ^ keys.length, 0x01000193);
        for (const k of keys) {
            feed(k);
            feed(fields[k]);
        }
    }
    const currentStamp = (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");

    const deferToAdaptor = () => {
        activeTw.__nativesaverTiddlersPreboot = {
            manifest,
            scan,
            snapshotTiddlers,
            snapshotDrafts,
            appliedInBoot: false
        } as PrebootHandoff;
    };

    // None of the manifest's files is in the folder: the wiki file came here without them, and
    // its tiddlers are not to be deleted.
    const ownFiles = new Set(Object.keys(manifest.tiddlers).map(nameKey));
    const withoutFiles = ownFiles.size > 0 && !scan.tiddlers.some(e => ownFiles.has(nameKey(e.name)));
    if (withoutFiles || !manifest.snapshot || manifest.snapshot !== currentStamp || scan.tiddlers.some(e => isSyncConflict(e.name))) {
        deferToAdaptor();
        return;
    }

    const planFolder = (
        expectedGroup: "content" | "draft",
        mSection: Record<string, [string, number, number, string | null]>,
        listing: StorageEntry[],
        readMap: Record<string, PrebootReadFile>
    ): { deletes: string[], adds: any[], tracked: TrackedFile[] } | null => {
        const mEntries = Object.entries(mSection).map(([file, [title, size, mtime, hash]]) => ({ file, title, size, mtime, hash }));
        // By the name itself too: Linux allows two that differ by case only.
        const mByKey = new Map<string, typeof mEntries[0]>();
        mEntries.forEach(e => mByKey.set(nameKey(e.file), e));
        mEntries.forEach(e => mByKey.set(e.file, e));

        const tracked: TrackedFile[] = [];
        const adds: any[] = [];
        const survivingTitles = new Set<string>();
        const claimedTitles = new Set<string>();

        for (const diskEntry of listing) {
            const mEntry = mByKey.get(diskEntry.name) || mByKey.get(nameKey(diskEntry.name));
            const rf = readMap[diskEntry.name];
            if (!rf) {
                if (!mEntry || mEntry.hash === null || claimedTitles.has(mEntry.title)) {
                    return null;
                }
                claimedTitles.add(mEntry.title);
                survivingTitles.add(mEntry.title);
                tracked.push({
                    file: diskEntry.name,
                    title: mEntry.title,
                    size: diskEntry.size,
                    mtime: diskEntry.lastModified,
                    hash: mEntry.hash,
                    ...(diskEntry.etag ? { etag: diskEntry.etag } : {})
                });
                continue;
            }
            const parsed = parseFile(rf.entry.name, rf.text);
            if (!parsed || classify(parsed, fullLookup) !== expectedGroup) {
                if (mEntry) {
                    return null;
                }
                continue;
            }
            const title: string = parsed.fields.title;
            if ((wiki.tiddlerExists(title) && classify(wiki.getTiddler(title), fullLookup) !== expectedGroup)
                || claimedTitles.has(title)) {
                return null;
            }
            claimedTitles.add(title);
            if (mEntry && mEntry.title === title) {
                survivingTitles.add(title);
            }
            if (!mEntry || mEntry.title !== title || mEntry.hash !== rf.hash) {
                adds.push(parsed);
            }
            tracked.push({
                file: rf.entry.name,
                title,
                size: rf.entry.size,
                mtime: rf.entry.lastModified,
                hash: rf.hash,
                ...(rf.etag ? { etag: rf.etag } : {})
            });
        }

        const deletes: string[] = [];
        const countByKey = (files: string[]) => {
            const counts = new Map<string, number>();
            files.forEach(file => counts.set(nameKey(file), (counts.get(nameKey(file)) || 0) + 1));
            return counts;
        };
        const listed = countByKey(listing.map(e => e.name)), expected = countByKey(Object.keys(mSection));
        for (const mEntry of mEntries) {
            if (!survivingTitles.has(mEntry.title) && !claimedTitles.has(mEntry.title)
                && wiki.tiddlerExists(mEntry.title)
                && classify(wiki.getTiddler(mEntry.title), fullLookup) === expectedGroup) {
                // The folder has one of two such names, as on Windows: not a deletion.
                const found = listed.get(nameKey(mEntry.file)) || 0;
                if (found > 0 && found < expected.get(nameKey(mEntry.file))!) {
                    return null;
                }
                deletes.push(mEntry.title);
            }
        }
        return { deletes, adds, tracked };
    };

    const tiddlersPlan = planFolder("content", manifest.tiddlers, scan.tiddlers, scan.readTiddlers);
    const draftsPlan = tiddlersPlan ? planFolder("draft", manifest.drafts, scan.drafts, scan.readDrafts) : null;
    if (!tiddlersPlan || !draftsPlan) {
        deferToAdaptor();
        return;
    }

    for (const title of tiddlersPlan.deletes) {
        wiki.deleteTiddler(title);
    }
    for (const tiddler of tiddlersPlan.adds) {
        wiki.addTiddler(tiddler);
    }
    for (const title of draftsPlan.deletes) {
        wiki.deleteTiddler(title);
    }
    for (const draft of draftsPlan.adds) {
        wiki.addTiddler(draft);
    }

    activeTw.__nativesaverTiddlersPreboot = {
        manifest,
        scan,
        snapshotTiddlers,
        snapshotDrafts,
        appliedInBoot: true,
        trackedTiddlers: tiddlersPlan.tracked,
        trackedDrafts: draftsPlan.tracked
    } as PrebootHandoff;
}
