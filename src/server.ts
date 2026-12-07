/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/server.js
type: application/javascript
module-type: library

Whether the web server that sent this page serves the wiki file, and so the folder it is in.

\*/
import { logDebug } from "./config";
import { hasFile } from "./files";
import { loaderWiki } from "./loader";
import { hasFilePath, isServedFromFS, pageFileName } from "./page";

// How long the server gets to answer about this page.
const SERVER_ANSWER_MS = 3000;
// How many times the server is asked, at most, while it does not serve the file: a website with
// a copy of its own never does.
const MAX_SERVER_CHECKS = 2;

// The server's answer about the wiki file it was last asked about, by the file's stamp (its size
// and time), and how many times it was asked. Once it serves the file, the answer holds: the
// folder is the page's own. While it does not, it is asked again when the file changes.
let asked: { stamp: string, served: Promise<boolean> } | null = null;
let checks = 0;

// Asks the web server that sent this page whether it serves `wikiFile`, as a local server run
// in the wiki's folder does: its answer for this page's address then has that file's size and
// time, which the answer of a website with a copy of its own does not. Only this page's
// headers are asked for, so the server learns nothing new.
async function askServer(wikiFile: File): Promise<boolean> {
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

// Whether the web server that sent this page serves it from `wikiFile`, the wiki file in the
// chosen folder. The server is asked once for each state of the file, MAX_SERVER_CHECKS times
// at most, and no more once it does.
export async function pageIsServedFrom(wikiFile: File): Promise<boolean> {
    const stamp = `${wikiFile.size} ${wikiFile.lastModified}`;
    const last = asked;
    if (last && (last.stamp === stamp || await last.served)) {
        return last.served;
    }
    if (checks >= MAX_SERVER_CHECKS) {
        return false;
    }
    checks++;
    asked = { stamp, served: askServer(wikiFile) };
    return asked.served;
}

// Forgets the answers: the folder is forgotten, gone, or about to change.
export function forgetServerAnswers() {
    asked = null;
    checks = 0;
}

// Whether the page's address reaches the files of `folder`, the chosen folder, so that a file
// there has an address relative to the page. It does when the page is the wiki file
// `wikiFileName` in `folder`, since the folder is then the page's own:
// - for a wiki opened at a file:// address, when the page's file name is in the folder;
// - for a wiki from a web server, when the server serves the folder.
// A wiki from a website, or from a file whose address is not a path (Android), does not.
export async function pageIsIn(folder: FileSystemDirectoryHandle, wikiFileName: string | null): Promise<boolean> {
    // The loader serves the files beside the wiki.
    if (await loaderWiki()) {
        return true;
    }
    if (hasFilePath()) {
        const pageFile = pageFileName();
        return !!pageFile && await hasFile(folder, pageFile);
    }
    if (isServedFromFS() || !wikiFileName) {
        return false;
    }
    try {
        const wikiFile = await (await folder.getFileHandle(wikiFileName)).getFile();
        // A file just created has nothing to compare yet.
        return wikiFile.size > 0 && await pageIsServedFrom(wikiFile);
    } catch (err) {
        logDebug("Could not read the wiki file to compare: %o", err);
        return false;
    }
}
