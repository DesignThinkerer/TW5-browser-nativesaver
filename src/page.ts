/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/page.js
type: application/javascript
module-type: library

What the page's address, and the server it came from, tell about the wiki file.

\*/
import { logDebug, setting, TWWiki, WIKI_FILENAME_FIELD } from "./config";

// Whether the page came from a web server. Any other page is a file on the device: at a
// file:// address on a computer, at a content:// one on Android.
export const isServedFromWeb = () => /^https?:$/.test(window.location.protocol);
export const isServedFromFS = () => !isServedFromWeb();
// Whether the page's address is its file's path, so that a file beside it has an address too.
export const hasFilePath = () => window.location.protocol === "file:";

// The file name the wiki was opened from, if its address ends with one. On Android, a file's
// address (content://) ends with its whole path as one encoded part, such as
// "primary:Documents/notes.html", or with a number.
export function pageFileName(): string | null {
    try {
        const last = decodeURIComponent(window.location.pathname.split("/").pop() || "");
        const name = last.split(window.location.protocol === "content:" ? /[\/:]/ : "/").pop() || "";
        return /\.html?$/i.test(name) ? name : null;
    } catch (err) {
        return null;
    }
}

// The folder of a wiki opened from disk, as the page's address gives it, or "".
export function pageFolder(): string {
    if (!hasFilePath()) {
        return "";
    }
    try {
        const path = decodeURIComponent(window.location.pathname);
        const folder = path.slice(0, path.lastIndexOf("/")) || "/";
        // file:///C:/Users/... has the path /C:/Users/...
        return /^\/[A-Za-z]:/.test(folder) ? folder.slice(1) : folder;
    } catch (err) {
        return "";
    }
}

// A file name made from the wiki's title. What file systems refuse in a name is replaced, as
// TiddlyWiki does for tiddler files; a title with nothing left gives TiddlyWiki's download name.
function fileNameFromTitle(title: string): string {
    const name = title.replace(/[<>:"\/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");
    return `${name || "tiddlywiki"}.html`;
}

// The wiki's file name when the page's address has none: the "Wiki file name" setting, else the
// name set for TiddlyWiki's save button, else one made from the wiki's title.
export async function getWikiFileName(wiki: TWWiki): Promise<string> {
    const explicitName = setting(wiki, WIKI_FILENAME_FIELD).trim();
    if (explicitName) {
        return explicitName;
    }
    const wikiButtonFilename = wiki.getTiddler("$:/config/SaveWikiButton/Filename");
    const buttonName = wikiButtonFilename ? wikiButtonFilename.getFieldString("text").trim() : "";
    if (buttonName) {
        return buttonName;
    }
    const siteTitle = wiki.getTiddler("$:/SiteTitle");
    return fileNameFromTitle(siteTitle ? siteTitle.getFieldString("text") : "");
}

// The wiki file in the folder, in versioned-backup mode: the "Wiki file name" setting, else the
// file this page was opened from, else the name TiddlyWiki gives downloads.
export async function folderWikiFileName(wiki: TWWiki): Promise<string> {
    return setting(wiki, WIKI_FILENAME_FIELD).trim() || pageFileName() || await getWikiFileName(wiki);
}

// How long the server gets to answer about this page.
const SERVER_ANSWER_MS = 3000;

// Whether the web server that sent this page serves `wikiFile`, the wiki file in the chosen
// folder, as a local server run in that folder does. Its answer for this page's address then
// has that file's size and time, which the answer of a website with a copy of its own does not.
// Only this page's headers are asked for, so the server learns nothing new.
export async function pageIsServedFrom(wikiFile: File): Promise<boolean> {
    try {
        // A save that finds a conflict waits for the answer, so the request gives up after a
        // while (Chrome 103 and later).
        const signal = typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(SERVER_ANSWER_MS) : undefined;
        const response = await window.fetch(window.location.href.split("#")[0], { method: "HEAD", cache: "no-store", signal });
        const size = response.headers.get("content-length");
        // HTTP gives the time to the second.
        const modified = Date.parse(response.headers.get("last-modified") || "");
        return response.ok && size !== null && Number(size) === wikiFile.size && Math.abs(modified - wikiFile.lastModified) < 2000;
    } catch (err) {
        logDebug("Could not ask the server about this page: %o", err);
        return false;
    }
}

// Whether reloading this page opens the file `name`: the page was opened from disk, from a file
// with that name. The folder cannot be told (Chrome only gives the file's name), so this is a
// best guess; if it is wrong, the conflict simply shows again when the page opens.
export function reloadOpensFile(name: string): boolean {
    return isServedFromFS() && (pageFileName() || "").toLowerCase() === name.toLowerCase();
}
