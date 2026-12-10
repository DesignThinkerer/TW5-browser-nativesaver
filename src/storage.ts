/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/storage.js
type: application/javascript
module-type: library

The files beside the wiki, by path: through the folder's handle, or by HTTP where the page's
server takes PUT. One interface for the backups, and for other plugins.

\*/
import { hasFile, removeFile, writeFile } from "./files";

// A file or folder in a listing. A folder has no size or time.
export interface StorageEntry {
    kind: "file" | "directory";
    name: string;
    size: number;
    lastModified: number;
}

// The files beside the wiki. A path is relative to the wiki's folder, with "/" between names:
// "backups/notes/notes.2026-01-01T00-00-00-000Z.html". A failure names itself, as the File
// System Access API's do:
// - NotFoundError: no such file or folder;
// - ExistsError: a write would replace a file, which it never does;
// - NotSupportedError: the server does not list its files;
// - TypeError: a path that is not a list of names.
export interface WikiStorage {
    // The entries of the folder at `path` ("" for the wiki's own): folders first, then files,
    // names in order. A file that cannot be read, e.g. one deleted meanwhile, is left out.
    list(path: string): Promise<StorageEntry[]>;
    // The file at `path`.
    read(path: string): Promise<File>;
    // The entry of the file at `path`, as list() gives it, without its content.
    entry(path: string): Promise<StorageEntry>;
    // Writes a new file at `path`, and the folders on the way.
    write(path: string, content: Blob | string): Promise<void>;
    // Whether a new file can be written at `path`: false where the server says it does not take
    // one there. True through the folder's handle, and where the server does not say.
    canWrite(path: string): Promise<boolean>;
    // Deletes the file at `path`.
    delete(path: string): Promise<void>;
}

export function namedError(name: string, message: string): Error {
    const error = new Error(message);
    error.name = name;
    return error;
}

const notFound = (path: string) => namedError("NotFoundError", `There is no "${path}".`);
const exists = (path: string) => namedError("ExistsError", `"${path}" already exists.`);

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

// The storage of `folder`, through its handle.
export function handleStorage(folder: FileSystemDirectoryHandle): WikiStorage {
    const creating = new Set<string>();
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
            const key = names.join("/").toLowerCase();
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
        async canWrite(path) {
            namesOf(path, true);
            return true;
        },
        async delete(path) {
            const { dir, name } = await parentOf(path, false);
            await dir.getFileHandle(name);
            await dir.removeEntry(name);
        }
    };
}

// The server's answer to a request that failed: its text when it is short and plain, else the
// status it gave.
export async function serverAnswer(response: Response): Promise<string> {
    const text = (await response.text().catch(() => "")).trim();
    return text && text.length <= 300 && !/[<>]/.test(text) ? text : `${response.status} ${response.statusText}`.trim();
}

// The storage of the files beside the wiki at `address`, the page's own, on a server that takes
// PUT: the loader, TiddlyStow, a WebDAV server. Each file is at its path from the page. A write
// sends If-None-Match: *, after a HEAD for a server that ignores the header. A WebDAV server takes
// no file in a folder it lacks (409): the folders on the way are created with MKCOL, then the file
// is sent again. The listing is the loader's: a folder's address, with Accept: application/json.
export function fetchStorage(address: string): WikiStorage {
    const urlOf = (names: string[], folder: boolean) =>
        new URL(names.length ? names.map(encodeURIComponent).join("/") + (folder ? "/" : "") : "./", address).href;
    const failure = async (what: string, response: Response) => new Error(`${what}: ${response.status} ${await serverAnswer(response)}`);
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
            return entries.map((entry): StorageEntry => ({
                kind: entry.kind === "directory" ? "directory" : "file",
                name: String(entry.name),
                size: Number(entry.size) || 0,
                lastModified: Number(entry.lastModified) || 0
            })).sort(byKindAndName);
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
            const modified = file ? file.lastModified : fileOf(response, "", new Blob()).lastModified;
            return { kind: "file", name: names[names.length - 1], size: file ? file.size : Number(length), lastModified: modified };
        },
        async write(path, content) {
            const names = namesOf(path, true);
            const url = urlOf(names, false);
            if ((await window.fetch(url, { method: "HEAD", cache: "no-store" })).ok) {
                throw exists(path);
            }
            const put = () => window.fetch(url, { method: "PUT", headers: { "if-none-match": "*" }, body: content });
            let response = await put();
            if (response.status === 409 && names.length > 1) {
                // From the top: a folder is created only in one that exists. 405: it is there.
                for (let depth = 1; depth < names.length; depth++) {
                    const made = await window.fetch(urlOf(names.slice(0, depth), true), { method: "MKCOL" });
                    if (!made.ok && made.status !== 405) {
                        throw await failure(`Could not create the folder "${names.slice(0, depth).join("/")}"`, made);
                    }
                }
                response = await put();
            }
            if (response.status === 412) {
                throw exists(path);
            }
            if (!response.ok) {
                throw await failure(`Could not write "${path}"`, response);
            }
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
        async delete(path) {
            const response = await window.fetch(urlOf(namesOf(path, true), false), { method: "DELETE" });
            if (response.status === 404) {
                throw notFound(path);
            }
            if (!response.ok) {
                throw await failure(`Could not delete "${path}"`, response);
            }
        }
    };
    return storage;
}

// A file read from the server: its content, named, with the time the server gives.
export function fileOf(response: Response, name: string, content: Blob): File {
    const modified = Date.parse(response.headers.get("last-modified") || "");
    return new File([content], name, { lastModified: isNaN(modified) ? Date.now() : modified });
}
