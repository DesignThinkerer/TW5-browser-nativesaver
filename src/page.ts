/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/page.js
type: application/javascript
module-type: library

What the page's address tells about the wiki file.

\*/
import { TWWiki, wikiFileNameOf, wikiFileNameSetting } from "./config";

// Whether the page came from a web server. Any other page is a file on the device: at a
// file:// address on a computer, at a content:// one on Android.
export const isServedFromWeb = () => /^https?:$/.test(window.location.protocol);
export const isServedFromFS = () => !isServedFromWeb();
// Whether the page's address is its file's path, so that a file beside it has an address too.
export const hasFilePath = () => window.location.protocol === "file:";
// The page's address without its #hash: on a web server, the wiki file's own.
export const pageAddress = () => window.location.href.split("#")[0];

// The parts of the page's path, decoded, the last one first. On Android, a file's address
// (content://) ends with its whole path as one encoded part, such as
// "primary:Documents/notes.html", or with a number.
function pagePath(): string[] {
    try {
        const parts = window.location.pathname.split("/").map(decodeURIComponent);
        const last = parts.pop() || "";
        return (window.location.protocol === "content:" ? last.split(/[\/:]/) : parts.concat(last.split("/"))).reverse();
    } catch (err) {
        return [];
    }
}

// The file name the wiki was opened from, if its address ends with one.
export function pageFileName(): string | null {
    const name = pagePath()[0] || "";
    return /\.html?$/i.test(name) ? name : null;
}

// The page's name, for messages: the last part of its path, else its host.
export function pageName(): string {
    return pagePath().find(part => part !== "") || window.location.host;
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

// The name for a wiki file that does not exist yet: the "Wiki filename" setting, else the name
// set for TiddlyWiki's save button when it names a wiki file, else one made from the wiki's title.
export async function getWikiFileName(wiki: TWWiki): Promise<string> {
    const explicitName = wikiFileNameSetting(wiki);
    if (explicitName) {
        return explicitName;
    }
    const wikiButtonFilename = wiki.getTiddler("$:/config/SaveWikiButton/Filename");
    const buttonName = wikiButtonFilename ? wikiFileNameOf(wikiButtonFilename.getFieldString("text").trim()) : "";
    if (buttonName) {
        return buttonName;
    }
    const siteTitle = wiki.getTiddler("$:/SiteTitle");
    return fileNameFromTitle(siteTitle ? siteTitle.getFieldString("text") : "");
}

// When this page started to load, by this computer's clock as it is now.
export function pageOpened(): number {
    const clock = window.performance;
    return Date.now() - (clock && typeof clock.now === "function" ? clock.now() : 0);
}

// Whether reloading this page opens the file `name`, in the folder named `folder` if it is in
// a folder: the page was opened from disk, from a file with that name, in a folder with that
// name. Chrome gives names, not paths, so two folders with the same name cannot be told apart.
export function reloadOpensFile(name: string, folder?: string): boolean {
    const same = (a: string | null | undefined, b: string) => (a || "").toLowerCase() === b.toLowerCase();
    return isServedFromFS() && same(pageFileName(), name) && (folder === undefined || same(pagePath()[1], folder));
}
