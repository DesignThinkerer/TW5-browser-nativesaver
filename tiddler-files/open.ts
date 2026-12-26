/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/open.js
type: application/javascript
module-type: library

Pre-boot <head> opening script: suppresses TiddlyWiki autoboot when folder or server storage is
already accessible, lists tiddlers/ and drafts/, reads files differing from the <head> manifest,
and hands off to th-boot-tiddlers-loaded before plugins unpack.

\*/

import { isWikiEncrypted, TiddlerFilesManifest } from "./format";
import { applyPrebootHook, PrebootHandoff, PrebootReadFile, PrebootScan } from "./open-hook";
import { StorageEntry } from "./store";

export { applyPrebootHook, PrebootHandoff, PrebootReadFile, PrebootScan };

export const OPEN_SCRIPT_ID = "nativesaver-tiddlers-open";
export const PREBOOT_KEY = "__nativesaverTiddlersPreboot";

const markIn = (win: any): { remove(): void } | null => {
    const doc = win && win.document;
    return doc && typeof doc.querySelector === "function" ? doc.querySelector('meta[name="tw-nativesaver-backup"]') : null;
};

// Whether the page has BACKUP_MARK, which an answer takes away.
export const isBackup = (win: any): boolean => markIn(win) !== null;

// BACKUP_MARK in the page while the user has not chosen between the backup's tiddlers and the newer
// files, or null. A page without the opening script has no tiddler files to ask about.
export function backupMark(win: any): { remove(): void } | null {
    const mark = markIn(win);
    return mark && win.document.querySelector(`#${OPEN_SCRIPT_ID}`) ? mark : null;
}

export function consumePrebootHandoff(tw?: any): PrebootHandoff | null {
    const target = tw || (typeof $tw !== "undefined" ? $tw : null);
    if (!target || !target[PREBOOT_KEY]) {
        return null;
    }
    const handoff = target[PREBOOT_KEY] as PrebootHandoff;
    delete target[PREBOOT_KEY];
    return handoff;
}

// For a draft in the wiki file: the version of its target that file had, before the script took the
// folder's version in.
export function prebootDraftBaseLookup(
    preboot: PrebootHandoff | null
): ((draftTitle: string, target: string) => { hash: string | null, tiddler: any | null, existed: boolean } | null) | undefined {
    if (!preboot || !preboot.appliedInBoot) {
        return undefined;
    }
    const mHashByTitle = new Map<string, string | null>();
    for (const [title, , , hash] of Object.values(preboot.manifest.tiddlers)) {
        mHashByTitle.set(title, hash);
    }
    const mDraftTitles = new Set<string>(Object.values(preboot.manifest.drafts).map(([draftTitle]) => draftTitle));
    return (draftTitle, target) => mDraftTitles.has(draftTitle)
        ? {
            hash: mHashByTitle.has(target) ? (mHashByTitle.get(target) ?? null) : null,
            tiddler: preboot.snapshotTiddlers.get(target) || null,
            existed: mHashByTitle.has(target) || preboot.snapshotTiddlers.has(target)
        }
        : null;
}

// Self-contained browser entry point serialized into <head>. Must not reference outer module
// bindings, require() calls, or for-await-of (__asyncValues in ES2017 output).
function prebootMain(
    win: any,
    hookImpl: (w: any, m: TiddlerFilesManifest, s: PrebootScan) => void
): Promise<void> | undefined {
    if (!win || !win.document || !win.location || !win.crypto || !win.crypto.subtle) {
        return undefined;
    }
    const protocol = String(win.location.protocol || "");
    if (protocol !== "http:" && protocol !== "https:" && protocol !== "file:") {
        return undefined;
    }
    const doc = win.document;
    // A backup put back: the adaptor asks before its newer files change it.
    if (typeof doc.querySelector === "function" && doc.querySelector('meta[name="tw-nativesaver-backup"]')) {
        return undefined;
    }
    const el = typeof doc.getElementById === "function"
        ? doc.getElementById("nativesaver-tiddlers-manifest")
        : (typeof doc.querySelector === "function" ? doc.querySelector("#nativesaver-tiddlers-manifest") : null);
    const rawManifest = el && typeof el.textContent === "string" ? el.textContent : "";
    if (!rawManifest) {
        return undefined;
    }

    const validSection = (val: any): boolean => {
        if (!val || typeof val !== "object" || Array.isArray(val)) {
            return false;
        }
        for (const [file, tuple] of Object.entries(val)) {
            if (!file || file === "." || file === ".." || /[/\\]/.test(file) || !Array.isArray(tuple) || tuple.length !== 4) {
                return false;
            }
            const [title, size, mtime, hash] = tuple;
            if (typeof title !== "string" || !title
                || typeof size !== "number" || !Number.isFinite(size) || size < 0
                || typeof mtime !== "number" || !Number.isFinite(mtime)
                || (hash !== null && (typeof hash !== "string" || !/^[0-9a-f]{32}$/.test(hash)))) {
                return false;
            }
        }
        return true;
    };

    let parsedManifest: any;
    try {
        parsedManifest = JSON.parse(rawManifest);
    } catch {
        return undefined;
    }
    if (!parsedManifest || typeof parsedManifest !== "object" || Array.isArray(parsedManifest)
        || parsedManifest.version !== 1
        || !validSection(parsedManifest.tiddlers)
        || !validSection(parsedManifest.drafts)) {
        return undefined;
    }
    const manifest: TiddlerFilesManifest = {
        version: 1,
        tiddlers: parsedManifest.tiddlers,
        drafts: parsedManifest.drafts,
        ...(typeof parsedManifest.snapshot === "string" && /^[0-9a-f]{16}$/.test(parsedManifest.snapshot)
            ? { snapshot: parsedManifest.snapshot }
            : {})
    };

    const tw = win.$tw = win.$tw || Object.create(null);
    tw.boot = tw.boot || Object.create(null);
    if (tw.boot.suppressBoot) {
        return undefined;
    }
    tw.boot.suppressBoot = true;

    let booted = false;
    const finishBoot = (onLoaded?: () => void) => {
        if (booted) {
            return;
        }
        booted = true;
        const runBoot = () => {
            const activeTw = win.$tw;
            if (onLoaded && activeTw && activeTw.hooks && typeof activeTw.hooks.addHook === "function") {
                activeTw.hooks.addHook("th-boot-tiddlers-loaded", onLoaded);
            }
            if (activeTw && activeTw.boot && typeof activeTw.boot.boot === "function") {
                activeTw.boot.boot();
            }
        };
        const currentTw = win.$tw;
        if (currentTw && currentTw.boot && typeof currentTw.boot.boot === "function") {
            runBoot();
            return;
        }
        if (!onLoaded && currentTw && currentTw.boot) {
            currentTw.boot.suppressBoot = false;
            return;
        }
        if (doc && typeof doc.addEventListener === "function" && doc.readyState === "loading") {
            doc.addEventListener("DOMContentLoaded", runBoot, { once: true });
        } else if (typeof win.addEventListener === "function") {
            win.addEventListener("load", runBoot, { once: true });
        }
    };

    const nameKey = (name: string) => name.normalize("NFC").toLowerCase();
    const stripWeak = (raw: string | null): string | undefined =>
        raw ? raw.trim().replace(/^W\//, "") || undefined : undefined;
    const isSyncConflict = (filename: string): boolean =>
        /\.(tid|json)$/i.test(filename) && (
            /\([^)]*conflicted copy[^)]*\)\.(tid|json)$/i.test(filename)
            || /\.sync-conflict-\d{8}-\d{6}-[^/\\]+\.(tid|json)$/i.test(filename)
            || /\s+\(SFConflict\s+[^)]+\)\.(tid|json)$/i.test(filename)
        );
    const matchesManifestStamp = (entry: StorageEntry, mTuple: [string, number, number, string | null]): boolean => {
        const [, mSize, mTime, mHash] = mTuple;
        if (mHash === null || entry.size !== mSize) {
            return false;
        }
        if (entry.etag && /^"[0-9a-f]{64}"$/.test(entry.etag)) {
            return entry.etag.slice(1, 33) === mHash;
        }
        return mTime > 0 && entry.lastModified === mTime;
    };
    const hashBytes128 = async (bytes: Uint8Array): Promise<string> => {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const digest = new Uint8Array(await win.crypto.subtle.digest("SHA-256", copy));
        let hex = "";
        for (let i = 0; i < 16; i++) {
            hex += digest[i].toString(16).padStart(2, "0");
        }
        return hex;
    };
    const sha256Hex = async (text: string): Promise<string> => {
        const digest = new Uint8Array(await win.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
        let hex = "";
        for (let i = 0; i < digest.length; i++) {
            hex += digest[i].toString(16).padStart(2, "0");
        }
        return hex;
    };
    const timeoutSignal = () => {
        const AbortSig = win.AbortSignal || (typeof AbortSignal !== "undefined" ? AbortSignal : null);
        return AbortSig && typeof AbortSig.timeout === "function" ? AbortSig.timeout(3000) : undefined;
    };

    // What only TiddlyWiki on Node.js reads, as refuseNodeFolder has it: the page then takes
    // nothing in before it starts, and the adaptor finds the same once it has.
    const refuseForNode = (folder: string, kind: unknown, name: unknown) => {
        const forNode = typeof name === "string"
            && (kind === "directory" ? name.charAt(0) !== "." : /\.meta$/i.test(name) || name === "tiddlywiki.files");
        if (folder === "tiddlers" && forNode) {
            throw new Error("A folder of TiddlyWiki on Node.js");
        }
    };

    interface Reader {
        backend: "server" | "handle";
        list(folder: "tiddlers" | "drafts"): Promise<StorageEntry[]>;
        read(folder: "tiddlers" | "drafts", entry: StorageEntry): Promise<{ bytes: Uint8Array, lastModified: number, etag?: string } | null>;
    }

    const openRememberedHandle = async (address: string): Promise<any | null> => {
        if (!win.indexedDB) {
            return null;
        }
        const key = "CURRENT_FILE_HANDLE" + (await sha256Hex(address));
        const db: IDBDatabase = await new Promise((resolve, reject) => {
            const req = win.indexedDB.open("FileHandles-QqiTNHy4qkN9TtIYbd5i", 1);
            req.onupgradeneeded = () => {
                if (!req.result.objectStoreNames.contains("FileHandles")) {
                    req.result.createObjectStore("FileHandles");
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        db.onversionchange = () => db.close();
        try {
            if (!db.objectStoreNames.contains("FileHandles")) {
                return null;
            }
            const tx = db.transaction(["FileHandles"], "readonly");
            const handle: any = await new Promise((resolve, reject) => {
                const getReq = tx.objectStore("FileHandles").get(key);
                getReq.onsuccess = () => resolve(getReq.result);
                getReq.onerror = () => reject(getReq.error);
            });
            return handle && typeof handle === "object" && handle.kind === "directory" ? handle : null;
        } finally {
            db.close();
        }
    };

    const connectReader = async (): Promise<Reader | null> => {
        const address = String(win.location.href || "").split("#")[0];
        if ((protocol === "http:" || protocol === "https:") && typeof win.fetch === "function") {
            let takesPut = false;
            try {
                const opt = await win.fetch(address, { method: "OPTIONS", cache: "no-store", signal: timeoutSignal() });
                takesPut = Boolean(opt.ok && opt.headers.get("dav") !== null);
            } catch {
                takesPut = false;
            }
            if (takesPut) {
                const folderBase = new URL("./", address).href;
                const probe = await win.fetch(new URL("tiddlers/probe.tid", folderBase).href, {
                    method: "OPTIONS",
                    cache: "no-store",
                    signal: timeoutSignal()
                });
                const allow = probe.headers.get("allow");
                if (allow !== null && !allow.split(",").some((m: string) => m.trim().toUpperCase() === "PUT")) {
                    return null;
                }
                return {
                    backend: "server",
                    async list(folder) {
                        const res = await win.fetch(new URL(folder + "/", folderBase).href, {
                            headers: { Accept: "application/json" },
                            cache: "no-store",
                            signal: timeoutSignal()
                        });
                        if (res.status === 404) {
                            return [];
                        }
                        if (!res.ok || !(res.headers.get("content-type") || "").toLowerCase().includes("application/json")) {
                            throw new Error("Folder listing unavailable");
                        }
                        const items = JSON.parse(await res.text());
                        if (!Array.isArray(items)) {
                            throw new Error("Invalid folder listing");
                        }
                        const out: StorageEntry[] = [];
                        for (const item of items) {
                            refuseForNode(folder, item && item.kind, item && item.name);
                            if (item && item.kind === "file" && typeof item.name === "string" && /\.(tid|json)$/i.test(item.name)) {
                                const etag = stripWeak(typeof item.etag === "string" ? item.etag : null);
                                out.push({
                                    kind: "file",
                                    name: item.name,
                                    size: typeof item.size === "number" ? item.size : 0,
                                    lastModified: typeof item.lastModified === "number" ? item.lastModified : 0,
                                    ...(etag ? { etag } : {})
                                });
                            }
                        }
                        return out;
                    },
                    async read(folder, entry) {
                        const url = new URL(folder + "/" + encodeURIComponent(entry.name), folderBase).href;
                        const res = await win.fetch(url, { cache: "no-store", signal: timeoutSignal() });
                        if (res.status === 404) {
                            return null;
                        }
                        if (!res.ok) {
                            throw new Error("File read failed");
                        }
                        const buf = typeof res.arrayBuffer === "function"
                            ? await res.arrayBuffer()
                            : await (await res.blob()).arrayBuffer();
                        const parsedMod = Date.parse(res.headers.get("last-modified") || "");
                        const etag = stripWeak(res.headers.get("etag")) || entry.etag;
                        return {
                            bytes: new Uint8Array(buf),
                            lastModified: isNaN(parsedMod) ? entry.lastModified : parsedMod,
                            ...(etag ? { etag } : {})
                        };
                    }
                };
            }
        }

        const dir = await openRememberedHandle(address).catch(() => null);
        if (!dir || typeof dir.queryPermission !== "function" || await dir.queryPermission({ mode: "readwrite" }) !== "granted") {
            return null;
        }
        let pageFile: string | null = null;
        try {
            const parts = String(win.location.pathname || "").split("/").map((p: string) => decodeURIComponent(p));
            const last = parts[parts.length - 1] || "";
            pageFile = /\.html?$/i.test(last) ? last : null;
        } catch {
            pageFile = null;
        }
        if (!pageFile) {
            return null;
        }
        if (protocol === "file:") {
            try {
                await dir.getFileHandle(pageFile);
            } catch {
                return null;
            }
        } else {
            if (typeof win.fetch !== "function") {
                return null;
            }
            try {
                const wf = await (await dir.getFileHandle(pageFile)).getFile();
                if (!(wf.size > 0)) {
                    return null;
                }
                const head = await win.fetch(address, { method: "HEAD", cache: "no-store", signal: timeoutSignal() });
                const len = head.headers.get("content-length");
                const mod = Date.parse(head.headers.get("last-modified") || "");
                if (!head.ok || len === null || Number(len) !== wf.size || !(Math.abs(mod - wf.lastModified) < 2000)) {
                    return null;
                }
            } catch {
                return null;
            }
        }

        return {
            backend: "handle",
            async list(folder) {
                let sub: any;
                try {
                    sub = await dir.getDirectoryHandle(folder, { create: false });
                } catch (err: any) {
                    if (err && err.name === "NotFoundError") {
                        return [];
                    }
                    throw err;
                }
                const handles: [string, any][] = [];
                const iter = sub.entries();
                for (;;) {
                    const step = await iter.next();
                    if (step.done) {
                        break;
                    }
                    const [name, handle] = step.value;
                    refuseForNode(folder, handle && handle.kind, name);
                    if (handle && handle.kind === "file" && /\.(tid|json)$/i.test(name)) {
                        handles.push([name, handle]);
                    }
                }
                const out: StorageEntry[] = [];
                for (let at = 0; at < handles.length; at += 64) {
                    const batch = await Promise.all(handles.slice(at, at + 64).map(async ([name, handle]) => {
                        const f = await handle.getFile().catch(() => null);
                        return f ? { kind: "file" as const, name, size: f.size, lastModified: f.lastModified } : null;
                    }));
                    for (const item of batch) {
                        if (item) {
                            out.push(item);
                        }
                    }
                }
                return out;
            },
            async read(folder, entry) {
                try {
                    const sub = await dir.getDirectoryHandle(folder, { create: false });
                    const f = await (await sub.getFileHandle(entry.name, { create: false })).getFile();
                    return { bytes: new Uint8Array(await f.arrayBuffer()), lastModified: f.lastModified };
                } catch (err: any) {
                    if (err && err.name === "NotFoundError") {
                        return null;
                    }
                    throw err;
                }
            }
        };
    };

    const runPreboot = async (): Promise<(() => void) | undefined> => {
        const reader = await connectReader();
        if (!reader) {
            return undefined;
        }
        const [tiddlersList, draftsList] = await Promise.all([
            reader.list("tiddlers"),
            reader.list("drafts")
        ]);
        const decoder = new TextDecoder();
        const readChanged = async (
            folder: "tiddlers" | "drafts",
            listing: StorageEntry[],
            mSection: Record<string, [string, number, number, string | null]>,
            checkSyncConflicts: boolean
        ): Promise<{ alive: StorageEntry[], readMap: Record<string, PrebootReadFile> }> => {
            const mByKey = new Map<string, [string, number, number, string | null]>();
            for (const [file, tuple] of Object.entries(mSection)) {
                mByKey.set(nameKey(file), tuple);
            }
            // By the name itself too: Linux allows two that differ by case only.
            Object.entries(mSection).forEach(([file, tuple]) => mByKey.set(file, tuple));
            const toRead: StorageEntry[] = [];
            for (const entry of listing) {
                const mTuple = mByKey.get(entry.name) || mByKey.get(nameKey(entry.name));
                if ((checkSyncConflicts && isSyncConflict(entry.name)) || !mTuple || !matchesManifestStamp(entry, mTuple)) {
                    toRead.push(entry);
                }
            }
            const vanished = new Set<string>();
            const readMap: Record<string, PrebootReadFile> = Object.create(null);
            for (let at = 0; at < toRead.length; at += 64) {
                await Promise.all(toRead.slice(at, at + 64).map(async entry => {
                    const loaded = await reader.read(folder, entry);
                    if (!loaded) {
                        vanished.add(entry.name);
                        return;
                    }
                    const hash = await hashBytes128(loaded.bytes);
                    const updatedEntry: StorageEntry = {
                        kind: "file",
                        name: entry.name,
                        size: loaded.bytes.byteLength,
                        lastModified: loaded.lastModified,
                        ...(loaded.etag ? { etag: loaded.etag } : {})
                    };
                    readMap[entry.name] = {
                        entry: updatedEntry,
                        bytes: loaded.bytes,
                        text: decoder.decode(loaded.bytes),
                        hash,
                        ...(loaded.etag ? { etag: loaded.etag } : {})
                    };
                }));
            }
            const alive = listing
                .filter(e => !vanished.has(e.name))
                .map(e => (readMap[e.name] ? readMap[e.name].entry : e));
            return { alive, readMap };
        };

        const [tiddlersRes, draftsRes] = await Promise.all([
            readChanged("tiddlers", tiddlersList, manifest.tiddlers, true),
            readChanged("drafts", draftsList, manifest.drafts, false)
        ]);
        const scan: PrebootScan = {
            backend: reader.backend,
            tiddlers: tiddlersRes.alive,
            drafts: draftsRes.alive,
            readTiddlers: tiddlersRes.readMap,
            readDrafts: draftsRes.readMap
        };
        return () => hookImpl(win, manifest, scan);
    };

    return runPreboot().then(
        hook => finishBoot(hook),
        () => finishBoot()
    );
}

export function prebootOpen(win: any): Promise<void> | undefined {
    return prebootMain(win, applyPrebootHook);
}

export function renderOpenScript(wiki?: any): string {
    if (isWikiEncrypted(wiki)) {
        return "";
    }
    return `<script id="${OPEN_SCRIPT_ID}">(${prebootMain.toString()})(window,${applyPrebootHook.toString()});</script>`;
}
