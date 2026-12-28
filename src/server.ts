/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/server.js
type: application/javascript
module-type: library

What the web server that sent this page does: whether it takes PUT at the page's address, and
whether it serves the wiki file, and so the folder it is in. Also what its answers say: whether
it did what was asked, and why not.

\*/
import { logDebug } from "./config";
import { hasFile } from "./files";
import { hasFilePath, isServedFromFS, isServedFromWeb, pageAddress, pageFileName } from "./page";

// How long the server gets to answer about this page.
const SERVER_ANSWER_MS = 3000;
// A save waits for the answer, so a request gives up after a while (Chrome 103 and later).
const answerSignal = () => typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(SERVER_ANSWER_MS) : undefined;

let takesPut: Promise<boolean> | null = null;

// Whether the web server that sent this page takes PUT at the page's address, as the loader,
// TiddlyStow and WebDAV servers do: its answer to OPTIONS has a DAV header, which TiddlyWiki's
// own saver for http(s) looks for too. Asked once per visit. A page opened from disk has no
// server.
export function serverTakesPut(): Promise<boolean> {
    if (!takesPut) {
        takesPut = askTakesPut();
    }
    return takesPut;
}

async function askTakesPut(): Promise<boolean> {
    if (!isServedFromWeb()) {
        return false;
    }
    try {
        const response = await window.fetch(pageAddress(), { method: "OPTIONS", cache: "no-store", signal: answerSignal() });
        const takes = response.ok && response.headers.get("dav") !== null;
        logDebug("The server %s PUT", takes ? "takes" : "does not take");
        return takes;
    } catch (err) {
        logDebug("Could not ask the server whether it takes PUT: %o", err);
        return false;
    }
}

// The ETag of the file that `response` gives, as If-Match takes it: without what Apache, or Caddy,
// adds to it when it compresses the file, e.g. "-gzip".
export function etagOf(response: Response): string | null {
    const etag = stripWeakEtag(response.headers.get("etag"));
    return etag && response.headers.get("content-encoding") ? etag.replace(/-(?:gzip|br|zstd|deflate)"$/, '"') : etag;
}

// Strips the leading W/ of a weak ETag so it can be compared and sent in If-Match.
export function stripWeakEtag(etag: string | null | undefined): string | null {
    return etag ? etag.replace(/^W\//, "") : null;
}

// The answers to a PUT or a DELETE that say it was done. Not 202, which only accepts it.
const DONE = [200, 201, 204];

// Whether `response` says that the file was written or deleted. An answer from another address,
// e.g. a login page once the session ended, does not say so.
export function answersDone(response: Response): boolean {
    return DONE.includes(response.status) && !response.redirected;
}

export function statusOf(response: Response): string {
    return `${response.status} ${response.statusText}`.trim();
}

// The server's answer to a request that failed: its text when it is short and plain, else the
// status it gave.
export async function serverAnswer(response: Response): Promise<string> {
    const text = (await response.text().catch(() => "")).trim();
    return text && text.length <= 300 && !/[<>]/.test(text) ? text : statusOf(response);
}

// The status of an answer, once, and the server's text.
export async function statusAnd(response: Response): Promise<string> {
    const answer = await serverAnswer(response);
    return answer.startsWith(String(response.status)) ? answer : `${response.status} ${answer}`;
}

// The server sent a request on to another address, `url`.
export class RedirectError extends Error {
    constructor(what: string, public readonly url: string) {
        super(`${what}: the server sent it to another address: ${url}`);
        this.name = "RedirectError";
    }
}

// The error of a request that was not done, `what`.
export async function notDone(what: string, response: Response): Promise<Error> {
    return response.redirected ? new RedirectError(what, response.url) : new Error(`${what}: ${await statusAnd(response)}`);
}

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
        const response = await window.fetch(pageAddress(), { method: "HEAD", cache: "no-store", signal: answerSignal() });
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
