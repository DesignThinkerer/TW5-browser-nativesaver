/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/listing.js
type: application/javascript
module-type: library

The list of a folder on the page's server: as the loader gives it, in JSON at the folder's
address, else as a WebDAV server gives it to PROPFIND.

\*/
import type { StorageEntry, WikiStorage } from "./storage";

export interface FolderLister {
    // The entries of the folder at the address `url`, in no order: 404 where the server has no
    // such folder, null where it does not list it.
    list(url: string): Promise<StorageEntry[] | 404 | null>;
    // Whether the server lists by PROPFIND. Null until it has listed a folder, or refused to.
    webDav: boolean | null;
}

const DAV = "DAV:";
// What an entry is made of. Without Depth: 1, Apache refuses, and others list every folder below.
const PROPERTIES = '<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><resourcetype/><getcontentlength/><getlastmodified/><getetag/></prop></propfind>';

// An ETag without the W/ of a weak one.
function etagOf(etag: unknown): { etag?: string } {
    const tag = typeof etag === "string" ? etag.trim().replace(/^W\//, "") : "";
    return tag ? { etag: tag } : {};
}

function fromJson(text: string): StorageEntry[] {
    return (JSON.parse(text) as Partial<StorageEntry>[]).map((entry): StorageEntry => ({
        kind: entry.kind === "directory" ? "directory" : "file",
        name: String(entry.name),
        size: Number(entry.size) || 0,
        lastModified: Number(entry.lastModified) || 0,
        ...etagOf(entry.etag)
    }));
}

// The names on the way to `address`, decoded. A server may leave a "%" as it is.
function namesIn(address: string): string[] {
    return new URL(address).pathname.split("/").filter(name => name !== "").map(name => {
        try {
            return decodeURIComponent(name);
        } catch (err) {
            return name;
        }
    });
}

// The entries in a WebDAV server's answer for the folder at `url`: those directly in it. Null for
// an answer that is not about this folder, e.g. from a server that names it by another address.
function fromMultistatus(text: string, url: string): StorageEntry[] | null {
    const answer = new window.DOMParser().parseFromString(text, "application/xml");
    if (answer.getElementsByTagName("parsererror").length > 0 || answer.getElementsByTagNameNS(DAV, "multistatus").length === 0) {
        return null;
    }
    const folder = namesIn(url).join("/");
    const items = Array.from(answer.getElementsByTagNameNS(DAV, "response"));
    const entries: StorageEntry[] = [];
    let known = items.length === 0;
    for (const item of items) {
        const textOf = (tag: string): string => {
            const found = item.getElementsByTagNameNS(DAV, tag)[0];
            return found ? (found.textContent || "").trim() : "";
        };
        const names = namesIn(new URL(textOf("href"), url).href);
        // The folder itself comes with its entries.
        if (names.join("/") === folder) {
            known = true;
            continue;
        }
        const name = names.pop() as string;
        if (names.join("/") !== folder) {
            continue;
        }
        known = true;
        const time = Date.parse(textOf("getlastmodified"));
        // In its quotes, as with the file itself: WsgiDAV lists an ETag without them.
        const { etag } = etagOf(textOf("getetag"));
        entries.push(item.getElementsByTagNameNS(DAV, "collection").length > 0
            ? { kind: "directory", name, size: 0, lastModified: 0 }
            : {
                kind: "file", name, size: Number(textOf("getcontentlength")) || 0, lastModified: isNaN(time) ? 0 : time,
                ...(etag ? { etag: etag.startsWith('"') ? etag : `"${etag}"` } : {})
            });
    }
    return known ? entries : null;
}

const listers = new WeakMap<WikiStorage, FolderLister>();

// Whether `storage` is on a WebDAV server: one that lists a folder by PROPFIND, and not as the
// loader does. Where no folder was listed yet, the wiki's own is, and its failure is this one's
// while the server has not shown which it is.
export async function onWebDav(storage: WikiStorage): Promise<boolean> {
    const lister = listers.get(storage);
    if (lister && lister.webDav === null) {
        await storage.list("").catch(err => {
            if (lister.webDav === null) {
                throw err;
            }
        });
    }
    return !!lister && lister.webDav === true;
}

// Lists the folders of the server behind `storage`: as the loader first, until the server has
// shown which it is.
export function folderLister(storage: WikiStorage): FolderLister {
    const lister: FolderLister = {
        webDav: null,
        async list(url) {
            let missing = false;
            if (!lister.webDav) {
                const response = await window.fetch(url, { headers: { accept: "application/json" }, cache: "no-store" });
                if (response.ok && (response.headers.get("content-type") || "").split(";")[0].trim() === "application/json") {
                    lister.webDav = false;
                    return fromJson(await response.text());
                }
                // Not yet the answer: Apache finds no page at the address of a folder it has.
                missing = response.status === 404;
                if (lister.webDav === false) {
                    return missing ? 404 : null;
                }
            }
            const response = await window.fetch(url, {
                method: "PROPFIND", cache: "no-store", body: PROPERTIES,
                headers: { depth: "1", "content-type": "application/xml; charset=utf-8" }
            });
            if (response.status === 207) {
                let entries: StorageEntry[] | null = null;
                try {
                    entries = fromMultistatus(await response.text(), url);
                } catch (err) {
                    entries = null;
                }
                if (entries) {
                    lister.webDav = true;
                }
                return entries;
            }
            // The loader, as any server that is not a WebDAV server, does not take the method:
            // what it said of the address stands.
            if (response.status === 405 || response.status === 501) {
                lister.webDav = false;
                return missing ? 404 : null;
            }
            // No such folder: a WebDAV server says so here; a server not known yet, when it said
            // so of the address too.
            return response.status === 404 && (missing || lister.webDav) ? 404 : null;
        }
    };
    listers.set(storage, lister);
    return lister;
}
