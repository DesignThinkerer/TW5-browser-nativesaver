/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/storage.js
type: application/javascript
module-type: library

The files beside the wiki, by path: through the folder's handle, or by HTTP where the page's
server takes PUT. One interface for the backups, and for other plugins.

\*/
import { hasFile, removeFile, writeFile } from "./files";

// A file or folder in a listing. A folder has no size, time or ETag.
export interface StorageEntry {
    kind: "file" | "directory";
    name: string;
    size: number;
    lastModified: number;
    etag?: string;
}

export interface StorageFile extends File {
    readonly etag?: string;
}

// The version of a file expected before replacing or deleting it: its ETag on a server that gives
// one, else its size, modification time (when > 0) and/or SHA-256 hex prefix (32 or 64 digits).
export interface ExpectedVersion {
    etag?: string | null;
    size?: number;
    lastModified?: number;
    sha256?: string;
}

// The files beside the wiki. A path is relative to the wiki's folder, with "/" between names:
// "backups/notes/notes.2026-01-01T00-00-00-000Z.html". A failure names itself, as the File
// System Access API's do:
// - NotFoundError: no such file or folder;
// - ExistsError: write() would replace a file, which it never does;
// - ConflictError: put() or delete() found a version other than `expected`;
// - NotSupportedError: the server does not list its files;
// - TypeError: a path that is not a list of names, or an empty/invalid `expected`.
export interface WikiStorage {
    // The entries of the folder at `path` ("" for the wiki's own): folders first, then files,
    // names in order. A file that cannot be read, e.g. one deleted meanwhile, is left out.
    list(path: string): Promise<StorageEntry[]>;
    // The file at `path` (with `etag` when read from a server that sends one).
    read(path: string): Promise<StorageFile>;
    // The entry of the file at `path`, as list() gives it, without its content.
    entry(path: string): Promise<StorageEntry>;
    // Writes a new file at `path`, and the folders on the way. Never replaces an existing file.
    write(path: string, content: Blob | string): Promise<void>;
    // Creates or replaces the file at `path`, creating folders on the way, and returns its new
    // entry. When `expected` is null, fails with ConflictError if the file already exists; when
    // `expected` is an ExpectedVersion, fails with ConflictError unless the file still matches it.
    put(path: string, content: Blob | string, expected?: ExpectedVersion | null): Promise<StorageEntry>;
    // Whether a new file can be written at `path`: false where the server says it does not take
    // one there. True through the folder's handle, and where the server does not say.
    canWrite(path: string): Promise<boolean>;
    // Deletes the file at `path`. When `expected` is given, fails with ConflictError unless the
    // file still matches it (and with NotFoundError if already gone).
    delete(path: string, expected?: ExpectedVersion | null): Promise<void>;
}

export function namedError(name: string, message: string): Error {
    const error = new Error(message);
    error.name = name;
    return error;
}

// Strips the leading W/ of a weak ETag so it can be compared and sent in If-Match.
export function stripWeakEtag(etag: string | null | undefined): string | null {
    return etag ? etag.replace(/^W\//, "") : null;
}

const notFound = (path: string) => namedError("NotFoundError", `There is no "${path}".`);
const exists = (path: string) => namedError("ExistsError", `"${path}" already exists.`);
const conflict = (path: string) => namedError("ConflictError", `"${path}" changed elsewhere.`);

interface CheckedExpected {
    etag: string | null;
    size?: number;
    lastModified?: number;
    sha256?: string;
}

function checkExpected(expected: ExpectedVersion): CheckedExpected {
    const etag = stripWeakEtag(expected.etag);
    const sha256 = expected.sha256 !== undefined ? String(expected.sha256).toLowerCase() : undefined;
    if (sha256 !== undefined && !/^[\da-f]{32}(?:[\da-f]{32})?$/.test(sha256)) {
        throw new TypeError(`Invalid ExpectedVersion sha256: "${expected.sha256}"`);
    }
    if (!etag && expected.size === undefined && expected.lastModified === undefined && sha256 === undefined) {
        throw new TypeError("ExpectedVersion must specify etag, size, lastModified or sha256.");
    }
    return { etag, size: expected.size, lastModified: expected.lastModified, sha256 };
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
    const hash = await window.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function matchesLocalVersion(
    actual: { size: number, lastModified: number },
    expected: CheckedExpected,
    readBytes: () => Promise<ArrayBuffer>
): Promise<boolean> {
    let checked = false;
    if (expected.size !== undefined) {
        if (actual.size !== expected.size) {
            return false;
        }
        checked = true;
    }
    if (expected.lastModified !== undefined && expected.lastModified > 0) {
        if (actual.lastModified !== expected.lastModified) {
            return false;
        }
        checked = true;
    }
    if (expected.sha256 !== undefined) {
        if (!(await sha256Hex(await readBytes())).startsWith(expected.sha256)) {
            return false;
        }
        checked = true;
    }
    return checked;
}

// The names in `path`: none empty, "." or "..", or with a slash or backslash. A file's path has
// at least one.
function namesOf(path: string, file: boolean): string[] {
    const names = path === "" ? [] : path.split("/");
    if ((file && !names.length) || names.some(name => name === "" || name === "." || name === ".." || /[\\/]/.test(name))) {
        throw new TypeError(`Not a path of names: "${path}"`);
    }
    return names;
}

const byKindAndName = (a: StorageEntry, b: StorageEntry) =>
    a.kind !== b.kind ? (a.kind === "directory" ? -1 : 1) : a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

const LIST_BATCH = 64;

interface FolderState {
    folder: FileSystemDirectoryHandle;
    creating: Set<string>;
    queues: Map<string, Promise<void>>;
}

const folderStates: FolderState[] = [];
let stateLookup: Promise<unknown> = Promise.resolve();

function folderStateFor(folder: FileSystemDirectoryHandle): Promise<FolderState> {
    const find = async (): Promise<FolderState> => {
        for (const entry of folderStates) {
            if (entry.folder === folder || (typeof folder.isSameEntry === "function" && await folder.isSameEntry(entry.folder).catch(() => false))) {
                return entry;
            }
        }
        const created: FolderState = { folder, creating: new Set(), queues: new Map() };
        folderStates.push(created);
        return created;
    };
    const next = stateLookup.then(find, find);
    stateLookup = next;
    return next;
}

function inQueue<T>(queues: Map<string, Promise<void>>, key: string, fn: () => Promise<T>): Promise<T> {
    const prev = queues.get(key) || Promise.resolve();
    const next = prev.then(fn, fn);
    const done = next.then(() => {}, () => {});
    queues.set(key, done);
    done.then(() => {
        if (queues.get(key) === done) {
            queues.delete(key);
        }
    });
    return next;
}

// The storage of `folder`, through its handle.
export function handleStorage(folder: FileSystemDirectoryHandle): WikiStorage {
    const stateReady = folderStateFor(folder);
    const pathKey = (names: string[]) => names.join("/").normalize("NFC").toLowerCase();
    const folderAt = async (names: string[], create: boolean) => {
        let dir = folder;
        for (const name of names) {
            dir = await dir.getDirectoryHandle(name, { create });
        }
        return dir;
    };
    // The folder of the file at `path`, and the file's name.
    const parentOf = async (path: string, create: boolean) => {
        const names = namesOf(path, true);
        return { dir: await folderAt(names.slice(0, -1), create), name: names[names.length - 1] };
    };
    const existingIn = async (dir: FileSystemDirectoryHandle, name: string): Promise<FileSystemFileHandle | null> => {
        try {
            return await dir.getFileHandle(name);
        } catch (err: any) {
            if (err && err.name === "NotFoundError") {
                return null;
            }
            throw err;
        }
    };
    return {
        async list(path) {
            const dir = await folderAt(namesOf(path, false), false);
            const entries: StorageEntry[] = [];
            const files: [string, FileSystemFileHandle][] = [];
            for await (const [name, handle] of dir.entries()) {
                if (handle.kind === "directory") {
                    entries.push({ kind: "directory", name, size: 0, lastModified: 0 });
                } else {
                    files.push([name, handle as FileSystemFileHandle]);
                }
            }
            for (let at = 0; at < files.length; at += LIST_BATCH) {
                const batch = await Promise.all(files.slice(at, at + LIST_BATCH).map(async ([name, handle]) => {
                    const file = await handle.getFile().catch(() => null);
                    return file ? { kind: "file" as const, name, size: file.size, lastModified: file.lastModified } : null;
                }));
                for (const entry of batch) {
                    if (entry) {
                        entries.push(entry);
                    }
                }
            }
            return entries.sort(byKindAndName);
        },
        async read(path) {
            const { dir, name } = await parentOf(path, false);
            return (await dir.getFileHandle(name)).getFile();
        },
        async entry(path) {
            const { dir, name } = await parentOf(path, false);
            const handle = await dir.getFileHandle(name);
            const file = await handle.getFile();
            return { kind: "file", name: handle.name, size: file.size, lastModified: file.lastModified };
        },
        async write(path, content) {
            const names = namesOf(path, true);
            const key = pathKey(names);
            const { creating } = await stateReady;
            if (creating.has(key)) {
                throw exists(path);
            }
            creating.add(key);
            try {
                const dir = await folderAt(names.slice(0, -1), true);
                const name = names[names.length - 1];
                if (await hasFile(dir, name)) {
                    throw exists(path);
                }
                const handle = await dir.getFileHandle(name, { create: true });
                try {
                    await writeFile(handle, content);
                } catch (err) {
                    // Not an empty file in the place of the one that was not written.
                    await removeFile(dir, name).catch(() => {});
                    throw err;
                }
            } finally {
                creating.delete(key);
            }
        },
        async put(path, content, expected) {
            const names = namesOf(path, true);
            const checked = expected !== undefined && expected !== null ? checkExpected(expected) : null;
            const key = pathKey(names);
            const name = names[names.length - 1];
            const { creating, queues } = await stateReady;
            return inQueue(queues, key, async () => {
                if (checked) {
                    let dir: FileSystemDirectoryHandle;
                    try {
                        dir = await folderAt(names.slice(0, -1), false);
                    } catch (err: any) {
                        if (err && err.name === "NotFoundError") {
                            throw conflict(path);
                        }
                        throw err;
                    }
                    const currentHandle = await existingIn(dir, name);
                    if (!currentHandle) {
                        throw conflict(path);
                    }
                    const currentFile = await currentHandle.getFile();
                    if (!(await matchesLocalVersion(currentFile, checked, () => currentFile.arrayBuffer()))) {
                        throw conflict(path);
                    }
                    await writeFile(currentHandle, content);
                    const written = await currentHandle.getFile();
                    return { kind: "file", name: currentHandle.name, size: written.size, lastModified: written.lastModified };
                }
                if (expected === null) {
                    if (creating.has(key)) {
                        throw conflict(path);
                    }
                    creating.add(key);
                }
                try {
                    const dir = await folderAt(names.slice(0, -1), true);
                    const currentHandle = await existingIn(dir, name);
                    if (expected === null && currentHandle) {
                        throw conflict(path);
                    }
                    const handle = currentHandle || await dir.getFileHandle(name, { create: true });
                    try {
                        await writeFile(handle, content);
                    } catch (err) {
                        if (!currentHandle) {
                            await removeFile(dir, name).catch(() => {});
                        }
                        throw err;
                    }
                    const written = await handle.getFile();
                    return { kind: "file", name: handle.name, size: written.size, lastModified: written.lastModified };
                } finally {
                    if (expected === null) {
                        creating.delete(key);
                    }
                }
            });
        },
        async canWrite(path) {
            namesOf(path, true);
            return true;
        },
        async delete(path, expected) {
            const names = namesOf(path, true);
            const checked = expected !== undefined && expected !== null ? checkExpected(expected) : null;
            const { queues } = await stateReady;
            return inQueue(queues, pathKey(names), async () => {
                const dir = await folderAt(names.slice(0, -1), false);
                const name = names[names.length - 1];
                const handle = await dir.getFileHandle(name);
                if (expected === null) {
                    throw conflict(path);
                }
                if (checked) {
                    const file = await handle.getFile();
                    if (!(await matchesLocalVersion(file, checked, () => file.arrayBuffer()))) {
                        throw conflict(path);
                    }
                }
                await removeFile(dir, name);
            });
        }
    };
}

// The server's answer to a request that failed: its text when it is short and plain, else the
// status it gave.
export async function serverAnswer(response: Response): Promise<string> {
    const text = (await response.text().catch(() => "")).trim();
    return text && text.length <= 300 && !/[<>]/.test(text) ? text : `${response.status} ${response.statusText}`.trim();
}

function byteSize(content: Blob | string): number {
    return typeof content === "string" ? new TextEncoder().encode(content).length : content.size;
}

// The storage of the files beside the wiki at `address`, the page's own, on a server that takes
// PUT: the loader, TiddlyStow, a WebDAV server. Each file is at its path from the page. write()
// sends If-None-Match: *, after a HEAD for a server that ignores the header; put() and delete()
// verify the ETag by HEAD and send If-Match when an ETag is expected (or check size, time and/or
// SHA-256 where the server gives none). A WebDAV server takes no file in a folder it lacks (409):
// the folders on the way are created with MKCOL, then the file is sent again. The listing is the
// loader's: a folder's address, with Accept: application/json.
export function fetchStorage(address: string): WikiStorage {
    const urlOf = (names: string[], folder: boolean) =>
        new URL(names.length ? names.map(encodeURIComponent).join("/") + (folder ? "/" : "") : "./", address).href;
    const failure = async (what: string, response: Response) => new Error(`${what}: ${response.status} ${await serverAnswer(response)}`);
    const putWithFolders = async (names: string[], headers: Record<string, string>, content: Blob | string): Promise<Response> => {
        const url = urlOf(names, false);
        const send = () => window.fetch(url, { method: "PUT", headers, body: content });
        const response = await send();
        if (response.status !== 409 || names.length <= 1) {
            return response;
        }
        // From the top: a folder is created only in one that exists. 405: it is there.
        for (let depth = 1; depth < names.length; depth++) {
            const made = await window.fetch(urlOf(names.slice(0, depth), true), { method: "MKCOL" });
            if (!made.ok && made.status !== 405) {
                throw await failure(`Could not create the folder "${names.slice(0, depth).join("/")}"`, made);
            }
        }
        return send();
    };
    const matchesServerEntry = async (path: string, checked: CheckedExpected): Promise<boolean> => {
        const current = await storage.entry(path);
        return matchesLocalVersion(current, checked, async () => (await storage.read(path)).arrayBuffer());
    };
    const verifyHeadEtag = async (path: string, url: string, checked: CheckedExpected, missing: (path: string) => Error): Promise<void> => {
        const head = await window.fetch(url, { method: "HEAD", cache: "no-store" });
        if (head.status === 404) {
            throw missing(path);
        }
        if (!head.ok) {
            throw await failure(`Could not read "${path}"`, head);
        }
        const currentEtag = stripWeakEtag(head.headers.get("etag"));
        if (currentEtag !== null) {
            if (currentEtag !== checked.etag) {
                throw conflict(path);
            }
            if (checked.sha256 !== undefined && !(await sha256Hex(await (await storage.read(path)).arrayBuffer())).startsWith(checked.sha256)) {
                throw conflict(path);
            }
        } else if (!(await matchesServerEntry(path, checked))) {
            throw conflict(path);
        }
    };
    const storage: WikiStorage = {
        async list(path) {
            const response = await window.fetch(urlOf(namesOf(path, false), true), { headers: { accept: "application/json" }, cache: "no-store" });
            if (response.status === 404) {
                throw notFound(path);
            }
            const type = (response.headers.get("content-type") || "").split(";")[0].trim();
            if (!response.ok || type !== "application/json") {
                throw namedError("NotSupportedError", "The server does not list its files.");
            }
            const entries = JSON.parse(await response.text()) as Partial<StorageEntry>[];
            return entries.map((entry): StorageEntry => {
                const etag = typeof entry.etag === "string" ? stripWeakEtag(entry.etag) : null;
                return {
                    kind: entry.kind === "directory" ? "directory" : "file",
                    name: String(entry.name),
                    size: Number(entry.size) || 0,
                    lastModified: Number(entry.lastModified) || 0,
                    ...(etag ? { etag } : {})
                };
            }).sort(byKindAndName);
        },
        async read(path) {
            const names = namesOf(path, true);
            const response = await window.fetch(urlOf(names, false), { cache: "no-store" });
            if (response.status === 404) {
                throw notFound(path);
            }
            if (!response.ok) {
                throw await failure(`Could not read "${path}"`, response);
            }
            return fileOf(response, names[names.length - 1], await response.blob());
        },
        // By HEAD. Where the server compresses the file, Content-Length is not its size: it is read.
        async entry(path) {
            const names = namesOf(path, true);
            const response = await window.fetch(urlOf(names, false), { method: "HEAD", cache: "no-store" });
            if (response.status === 404) {
                throw notFound(path);
            }
            if (!response.ok) {
                throw await failure(`Could not read "${path}"`, response);
            }
            const length = response.headers.get("content-length");
            const encoding = (response.headers.get("content-encoding") || "identity").trim().toLowerCase();
            const file = length !== null && encoding === "identity" ? null : await storage.read(path);
            const parsedTime = Date.parse(response.headers.get("last-modified") || "");
            const etag = (file && file.etag) || stripWeakEtag(response.headers.get("etag"));
            return {
                kind: "file", name: names[names.length - 1], size: file ? file.size : Number(length),
                lastModified: isNaN(parsedTime) ? 0 : parsedTime,
                ...(etag ? { etag } : {})
            };
        },
        async write(path, content) {
            const names = namesOf(path, true);
            const url = urlOf(names, false);
            if ((await window.fetch(url, { method: "HEAD", cache: "no-store" })).ok) {
                throw exists(path);
            }
            const response = await putWithFolders(names, { "if-none-match": "*" }, content);
            if (response.status === 412) {
                throw exists(path);
            }
            if (!response.ok) {
                throw await failure(`Could not write "${path}"`, response);
            }
        },
        async put(path, content, expected) {
            const names = namesOf(path, true);
            const url = urlOf(names, false);
            let response: Response;
            if (expected === null) {
                if ((await window.fetch(url, { method: "HEAD", cache: "no-store" })).ok) {
                    throw conflict(path);
                }
                response = await putWithFolders(names, { "if-none-match": "*" }, content);
            } else if (expected !== undefined) {
                const checked = checkExpected(expected);
                if (checked.etag) {
                    await verifyHeadEtag(path, url, checked, conflict);
                    response = await window.fetch(url, { method: "PUT", headers: { "if-match": checked.etag }, body: content });
                    if (response.status === 404) {
                        throw conflict(path);
                    }
                } else {
                    let matched: boolean;
                    try {
                        matched = await matchesServerEntry(path, checked);
                    } catch (err: any) {
                        if (err && err.name === "NotFoundError") {
                            throw conflict(path);
                        }
                        throw err;
                    }
                    if (!matched) {
                        throw conflict(path);
                    }
                    response = await window.fetch(url, { method: "PUT", body: content });
                }
            } else {
                response = await putWithFolders(names, {}, content);
            }
            if (response.status === 412) {
                throw conflict(path);
            }
            if (!response.ok) {
                throw await failure(`Could not write "${path}"`, response);
            }
            const etag = stripWeakEtag(response.headers.get("etag"));
            const modified = Date.parse(response.headers.get("last-modified") || "");
            if (!etag && isNaN(modified)) {
                return storage.entry(path).catch((): StorageEntry => ({
                    kind: "file", name: names[names.length - 1], size: byteSize(content), lastModified: 0
                }));
            }
            return {
                kind: "file", name: names[names.length - 1], size: byteSize(content),
                lastModified: isNaN(modified) ? 0 : modified,
                ...(etag ? { etag } : {})
            };
        },
        // By the methods its answer to OPTIONS allows, as the loader gives them for each address.
        async canWrite(path) {
            const url = urlOf(namesOf(path, true), false);
            try {
                const allow = (await window.fetch(url, { method: "OPTIONS", cache: "no-store" })).headers.get("allow");
                return allow === null || allow.split(",").some(method => method.trim().toUpperCase() === "PUT");
            } catch (err) {
                return true;
            }
        },
        async delete(path, expected) {
            const names = namesOf(path, true);
            const url = urlOf(names, false);
            const headers: Record<string, string> = {};
            if (expected === null) {
                const head = await window.fetch(url, { method: "HEAD", cache: "no-store" });
                if (head.status === 404) {
                    throw notFound(path);
                }
                if (head.ok) {
                    throw conflict(path);
                }
                throw await failure(`Could not delete "${path}"`, head);
            }
            if (expected !== undefined) {
                const checked = checkExpected(expected);
                if (checked.etag) {
                    await verifyHeadEtag(path, url, checked, notFound);
                    headers["if-match"] = checked.etag;
                } else if (!(await matchesServerEntry(path, checked))) {
                    throw conflict(path);
                }
            }
            const response = await window.fetch(url, { method: "DELETE", headers });
            if (response.status === 404) {
                throw notFound(path);
            }
            if (response.status === 412) {
                throw conflict(path);
            }
            if (!response.ok) {
                throw await failure(`Could not delete "${path}"`, response);
            }
        }
    };
    return storage;
}

// A file read from the server: its content, named, with the time and ETag the server gives.
export function fileOf(response: Response, name: string, content: Blob): StorageFile {
    const modified = Date.parse(response.headers.get("last-modified") || "");
    const file = new File([content], name, { lastModified: isNaN(modified) ? Date.now() : modified }) as StorageFile;
    const etag = stripWeakEtag(response.headers.get("etag"));
    if (etag) {
        Object.defineProperty(file, "etag", { value: etag, enumerable: true });
    }
    return file;
}
