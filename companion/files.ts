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
// How often putting the files back looks whether File Uploads has finished moving one out.
const WAIT_MS = 200;

// The files beside the wiki, as the saver plugin gives them (its storage.js).
interface Storage {
    list(path: string): Promise<{ kind: "file" | "directory", name: string }[]>;
    read(path: string): Promise<File>;
}

// The escapes of a part of an address decoded, as the browser does: a "%" that is no escape stays.
const decoded = (part: string) => part.replace(/(%[0-9a-f]{2})+/gi, escapes => {
    try {
        return decodeURIComponent(escapes);
    } catch (err) {
        return escapes;
    }
});

// The path from the wiki's folder of the file at `uri`, an address relative to the wiki, with
// "." and ".." resolved as the browser does. Null for an absolute address, or one above the folder.
function pathIn(uri: string): string | null {
    if (/^[a-z][a-z0-9+.-]*:|^[\/?#]/i.test(uri)) {
        return null;
    }
    const names: string[] = [];
    for (const name of uri.split(/[?#]/)[0].split("/").map(decoded)) {
        if (name === "..") {
            if (!names.length) {
                return null;
            }
            names.pop();
        } else if (name !== "." && name !== "") {
            names.push(name);
        }
    }
    return names.length ? names.join("/") : null;
}

// The files the system makes in a folder, which no wiki uses: hidden ones, Thumbs.db, desktop.ini.
const isSystemFile = (name: string) => /^\.|^(thumbs\.db|desktop\.ini)$/i.test(name);

// The tiddlers that point to a file beside the wiki, by the file's path; the shadow tiddlers too
// with `shadows`.
function pointedTo(shadows: boolean): Map<string, string[]> {
    const found = new Map<string, string[]>();
    for (const title of $tw.wiki.filterTiddlers(shadows ? "[all[tiddlers+shadows]has[_canonical_uri]]" : "[has[_canonical_uri]]") as string[]) {
        const path = pathIn($tw.wiki.getTiddler(title).fields._canonical_uri);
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
    for (const entry of entries.filter(entry => !isSystemFile(entry.name))) {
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
        // In any letter case, as Windows and macOS find a file: a file is listed only when no
        // tiddler can point to it.
        const used = new Set(Array.from(pointedTo(true).keys(), path => path.toLowerCase()));
        const unused = (await filesUnder(storage, filesFolderName())).filter(path => !used.has(path.toLowerCase())).sort();
        fields = { list: $tw.utils.stringifyList(unused), text: "" };
    } catch (err) {
        fields = { list: "", text: (err as Error).message || String(err) };
    }
    $tw.wiki.addTiddler({ title: UNUSED, ...fields });
}

// A file's bytes as base64, as TiddlyWiki keeps an image in its tiddler. Written out: TiddlyWiki's
// own base64 is for text, its readFileContent() needs a FileReader, and its sandbox on a server
// has neither FileReader nor btoa().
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

// A note of `sentences`: a full stop after each when there are several.
const note = (sentences: string[]) => sentences.length === 1 ? sentences[0] : sentences.map(sentence => sentence + ".").join(" ");

// Puts the files beside the wiki back into the tiddlers that point to them, after disabling moving
// files out: File Uploads would move them out again. One it is moving out now is put back once it
// is there. The files stay where they are.
export async function putBack() {
    const storage = await wikiStorage() as Storage | null;
    if (!storage) {
        $tw.wiki.addTiddler({ title: PUT_BACK, text: NO_STORAGE });
        return;
    }
    $tw.wiki.addTiddler({ title: ENABLED_CONFIG, text: "no" });
    while ($tw.uploadHandler && $tw.uploadHandler.isDirty()) {
        await new Promise(resolve => setTimeout(resolve, WAIT_MS));
    }
    let count = 0;
    const failed: string[] = [];
    for (const [path, titles] of pointedTo(false)) {
        // The file's content, once for each encoding its tiddlers need.
        const content: Record<string, string> = {};
        try {
            const file = await storage.read(path);
            for (const binary of new Set(titles.map(title => !!$tw.wiki.isBinaryTiddler(title)))) {
                content[String(binary)] = binary ? base64Of(await file.arrayBuffer()) : await file.text();
            }
        } catch (err) {
            failed.push(path);
            continue;
        }
        // The tiddlers as they are now: one deleted, or pointed elsewhere, meanwhile stays as it is.
        let put = false;
        for (const title of titles) {
            const tiddler = $tw.wiki.getTiddler(title);
            const text = tiddler && pathIn(tiddler.fields._canonical_uri || "") === path ? content[String(!!$tw.wiki.isBinaryTiddler(title))] : undefined;
            if (text !== undefined) {
                $tw.wiki.addTiddler(new $tw.Tiddler(tiddler, { text, _canonical_uri: undefined }));
                put = true;
            }
        }
        count += put ? 1 : 0;
    }
    const told: string[] = count === 0 ? [] : count === 1 ? ["Put 1 file back into its tiddler", "It stays beside the wiki"] : [`Put ${count} files back into their tiddlers`, "They stay beside the wiki"];
    if (failed.length) {
        told.push(`Could not read: ${failed.join(", ")}`);
    }
    $tw.wiki.addTiddler({ title: PUT_BACK, text: note(told.length ? told : ["No tiddler points to a file beside the wiki"]) });
}
