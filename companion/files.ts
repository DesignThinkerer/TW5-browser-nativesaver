/*\
title: $:/plugins/theophile.dev/nativesaver-files/files.js
type: application/javascript
module-type: library

The files moved out of the wiki: those no tiddler points to any more, and putting them back into
their tiddlers.

\*/
import { filesFolderName, wikiStorage } from "./uploader";

const ENABLED_CONFIG = "$:/config/nativesaver-files/enabled";
// What the settings show: the files no tiddler points to, or why they are not known; and what
// putting the files back did.
const UNUSED = "$:/temp/plugins/theophile.dev/nativesaver-files/unused";
const PUT_BACK = "$:/temp/plugins/theophile.dev/nativesaver-files/put-back";
const NO_STORAGE = "The files beside the wiki cannot be read now.";

// The files beside the wiki, as the saver plugin gives them (its storage.js).
interface Storage {
    list(path: string): Promise<{ kind: "file" | "directory", name: string }[]>;
    read(path: string): Promise<File>;
}

// The path from the wiki's folder of the file at `uri`, an address relative to the wiki as the
// uploader gives, when it is in `folder`. Null for any other address.
function pathIn(uri: string, folder: string): string | null {
    if (/^[a-z][a-z0-9+.-]*:|^[\/?#]/i.test(uri)) {
        return null;
    }
    try {
        const path = uri.split(/[?#]/)[0].split("/").map(decodeURIComponent).join("/");
        return path.startsWith(folder + "/") ? path : null;
    } catch (err) {
        return null;
    }
}

// The tiddlers that point to a file of `folder`, by the file's path.
function pointedTo(folder: string): Map<string, string[]> {
    const found = new Map<string, string[]>();
    for (const title of $tw.wiki.filterTiddlers("[has[_canonical_uri]]") as string[]) {
        const path = pathIn($tw.wiki.getTiddler(title).fields._canonical_uri, folder);
        if (path) {
            found.set(path, (found.get(path) || []).concat(title));
        }
    }
    return found;
}

// The paths of the files under `path`, in its folders too. None when it is not there.
async function filesUnder(storage: Storage, path: string): Promise<string[]> {
    let entries;
    try {
        entries = await storage.list(path);
    } catch (err) {
        if (err && (err as { name?: string }).name === "NotFoundError") {
            return [];
        }
        throw err;
    }
    const paths: string[] = [];
    for (const entry of entries) {
        const at = `${path}/${entry.name}`;
        paths.push(...(entry.kind === "directory" ? await filesUnder(storage, at) : [at]));
    }
    return paths;
}

// For the settings: the files of the folder that no tiddler points to, or why they are not known.
export async function listUnused() {
    let fields;
    try {
        const storage = await wikiStorage() as Storage | null;
        if (!storage) {
            throw new Error(NO_STORAGE);
        }
        const folder = filesFolderName();
        const used = pointedTo(folder);
        const unused = (await filesUnder(storage, folder)).filter(path => !used.has(path)).sort();
        fields = { list: $tw.utils.stringifyList(unused), text: "" };
    } catch (err) {
        fields = { list: "", text: (err as Error).message || String(err) };
    }
    $tw.wiki.addTiddler({ title: UNUSED, ...fields });
}

// A file's bytes as base64, as TiddlyWiki keeps an image in its tiddler. Written out: TiddlyWiki's
// own base64 is for text, and its sandbox on a server has no btoa().
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64Of(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let text = "";
    for (let at = 0; at < bytes.length; at += 3) {
        const n = (bytes[at] << 16) | ((bytes[at + 1] || 0) << 8) | (bytes[at + 2] || 0);
        text += BASE64[n >> 18] + BASE64[(n >> 12) & 63] + (at + 1 < bytes.length ? BASE64[(n >> 6) & 63] : "=") + (at + 2 < bytes.length ? BASE64[n & 63] : "=");
    }
    return text;
}

// Puts the files of the folder back into the tiddlers that point to them, after disabling moving
// files out: File Uploads would move them out again. The files stay where they are.
export async function putBack() {
    $tw.wiki.addTiddler({ title: ENABLED_CONFIG, text: "no" });
    const storage = await wikiStorage() as Storage | null;
    if (!storage) {
        $tw.wiki.addTiddler({ title: PUT_BACK, text: NO_STORAGE });
        return;
    }
    let count = 0;
    const failed: string[] = [];
    for (const [path, titles] of pointedTo(filesFolderName())) {
        try {
            const file = await storage.read(path);
            for (const title of titles) {
                const tiddler = $tw.wiki.getTiddler(title);
                const binary = ($tw.config.contentTypeInfo[tiddler.fields.type] || {}).encoding === "base64";
                const text = binary ? base64Of(await file.arrayBuffer()) : await file.text();
                $tw.wiki.addTiddler(new $tw.Tiddler(tiddler, { text, _canonical_uri: undefined }));
            }
            count++;
        } catch (err) {
            failed.push(path);
        }
    }
    const told = count === 1 ? "Put 1 file back into its tiddler. It stays beside the wiki." : `Put ${count} files back into their tiddlers. They stay beside the wiki.`;
    $tw.wiki.addTiddler({ title: PUT_BACK, text: told + (failed.length ? ` Could not read: ${failed.join(", ")}` : "") });
}
