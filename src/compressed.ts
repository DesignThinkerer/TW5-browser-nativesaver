/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/compressed.js
type: application/javascript
module-type: library

Backups as small pages: the wiki compressed, and a script that unzips it as the page opens.

\*/
import { logDebug } from "./config";

declare const $tw: any;

// What the page runs: writes the wiki, unzipped, in place of itself. In ES5, so that any browser
// can say why it cannot open it.
const OPEN = `(function () {
	var show = function (text) { document.body.textContent = text; };
	if (!window.DecompressionStream) {
		show("This browser cannot open this backup. It opens in Chrome 80, Firefox 113, Safari 16.4 and later versions.");
		return;
	}
	var fail = function (error) { show("This backup cannot be opened: " + error); };
	try {
		var data = atob(document.getElementById("nativesaver-backup").textContent);
		var bytes = new Uint8Array(data.length);
		for (var i = 0; i < data.length; i++) {
			bytes[i] = data.charCodeAt(i);
		}
		new Response(new Blob([bytes]).stream().pipeThrough(new window.DecompressionStream("gzip"))).text().then(function (html) {
			document.open();
			document.write(html);
			document.close();
		}, fail);
	} catch (error) {
		fail(error);
	}
})();`;

// Bytes encoded at a time: a multiple of 3, so that the parts join.
const CHUNK = 3 * 8192;

export const REVISION_META = "tw-nativesaver-revision";
const REVISION_PATTERN = /<meta name="tw-nativesaver-revision" content="([^"]*)">/;
// In a backup, after its revision mark. Put back in place of the wiki file, the page then knows
// that it is one: see the tiddler files plugin, which reads it too.
const BACKUP_MARK = '<meta name="tw-nativesaver-backup" content="yes">';
// How much of the file is read to find the mark; TiddlyWiki writes it near the top of <head>.
export const REVISION_SEARCH_BYTES = 64 * 1024;

const BACKUP_TAG = '<script id="nativesaver-backup" type="application/octet-stream">';
const BACKUP_START = /<script id="nativesaver-backup" type="application\/octet-stream">([A-Za-z0-9+/=]*)/;
const BACKUP_SCRIPT = /<script id="nativesaver-backup" type="application\/octet-stream">([A-Za-z0-9+/=]*)<\/script>/;

const isBackupPage = (text: string) => text.slice(0, 1024).includes(BACKUP_TAG);
const decompression = () => window && "DecompressionStream" in window ? window.DecompressionStream
    : typeof DecompressionStream === "function" ? DecompressionStream : undefined;
const ResponseOf = () => (window && window.Response) || Response;

// The revision mark in the text of a save, or at the start of a file, or null if it has none.
export function textRevision(text: string): string | null {
    const match = REVISION_PATTERN.exec(text.slice(0, REVISION_SEARCH_BYTES));
    return match ? match[1] : null;
}

function fromBase64(encoded: string): Uint8Array<ArrayBuffer> {
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

// The revision mark at the start of a file (`start` is its first REVISION_SEARCH_BYTES),
// including inside a compressed backup from 0.45.0 to 0.48.0 that had none in its <head>.
export async function startRevision(start: string): Promise<string | null> {
    const direct = textRevision(start);
    if (direct !== null) {
        return direct;
    }
    const Decompress = isBackupPage(start) ? decompression() : undefined;
    const match = Decompress && BACKUP_START.exec(start);
    if (!match || !Decompress) {
        return null;
    }
    const complete = start.slice(match.index + match[0].length).startsWith("</script>");
    const encoded = complete ? match[1] : match[1].slice(0, match[1].length & ~3);
    if (!encoded) {
        return null;
    }
    const Resp = ResponseOf();
    let text = "";
    try {
        const stream = new Resp(fromBase64(encoded)).body!.pipeThrough(new Decompress("gzip"));
        const reader = stream.getReader();
        const decoder = new TextDecoder();
        try {
            while (text.length < REVISION_SEARCH_BYTES) {
                const { value, done } = await reader.read();
                if (done) {
                    break;
                }
                if (value) {
                    text += decoder.decode(value, { stream: true });
                }
            }
        } catch (err) {
            // A 64 kB prefix cuts the gzip stream short once the start of the wiki is decoded.
        } finally {
            reader.cancel().catch(() => {});
        }
    } catch (err) {
        return null;
    }
    return textRevision(text);
}

// The revision mark at the start of `file`, or null if it has none.
export async function fileRevision(file: File): Promise<string | null> {
    return startRevision(await file.slice(0, REVISION_SEARCH_BYTES).text());
}

// `html` unzipped when it is a compressed backup page, else `html` itself.
export async function uncompressedText(html: string): Promise<string> {
    const Decompress = isBackupPage(html) ? decompression() : undefined;
    const match = Decompress && BACKUP_SCRIPT.exec(html);
    if (!match || !Decompress) {
        return html;
    }
    const Resp = ResponseOf();
    const stream = new Resp(fromBase64(match[1])).body!.pipeThrough(new Decompress("gzip"));
    return new Resp(stream).text();
}

// `content`, a wiki, as a backup when it has a revision mark: with BACKUP_MARK, and as another
// version than the save it is a copy of, so that a tab still open on that one does not take the
// backup, once put back, for its own save. A backup that is compressed already stays as it is.
export async function markedAsBackup(content: string | Blob): Promise<string | Blob> {
    // A file is taken as bytes, and read as one character for each: a place in the text is one in the file.
    const whole = typeof content === "string" ? content : new Uint8Array(await content.arrayBuffer());
    const start = typeof whole === "string" ? whole.slice(0, REVISION_SEARCH_BYTES)
        : new TextDecoder("latin1").decode(whole.subarray(0, REVISION_SEARCH_BYTES));
    const match = isBackupPage(start) ? null : REVISION_PATTERN.exec(start);
    if (!match) {
        return content;
    }
    const end = match.index + match[0].length;
    const at = end - '">'.length;
    const mark = ` backup">${start.includes(BACKUP_MARK) ? "" : BACKUP_MARK}`;
    return typeof whole === "string" ? whole.slice(0, at) + mark + whole.slice(end)
        : new window.Blob([whole.subarray(0, at), mark, whole.subarray(end)], { type: "text/html" });
}

// The size of `content` once written, in bytes.
export function sizeOf(content: string | Blob): number {
    return typeof content === "string" ? new TextEncoder().encode(content).length : content.size;
}

async function gzip(content: string | Blob): Promise<Uint8Array> {
    const body = typeof content === "string" ? content : new Uint8Array(await content.arrayBuffer());
    const stream = new window.Response(body).body!.pipeThrough(new window.CompressionStream("gzip"));
    return new Uint8Array(await new window.Response(stream).arrayBuffer());
}

function base64(bytes: Uint8Array): string {
    const parts: string[] = [];
    for (let start = 0; start < bytes.length; start += CHUNK) {
        parts.push(btoa(String.fromCharCode(...bytes.subarray(start, start + CHUNK))));
    }
    return parts.join("");
}

// `content`, a wiki, as the page named `name` that opens it, when the browser can compress it and
// the page is smaller. Else `content` itself.
export async function compressedPage(content: string | Blob, name: string): Promise<string | Blob> {
    if (!window.CompressionStream) {
        return content;
    }
    let page: string;
    try {
        const start = typeof content === "string" ? content.slice(0, REVISION_SEARCH_BYTES) : await content.slice(0, REVISION_SEARCH_BYTES).text();
        if (isBackupPage(start)) {
            return content;
        }
        const revision = textRevision(start);
        const mark = revision === null ? "" : `\n<meta name="${REVISION_META}" content="${$tw.utils.htmlEncode(revision)}">`;
        page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">${mark}
<title>${$tw.utils.htmlEncode(name)}</title>
</head>
<body>
<!-- A backup of a wiki, made by Native Saver. The script below holds the wiki, compressed with gzip and encoded in base64. The page unzips it as it opens. -->
<noscript>This backup opens only with JavaScript enabled</noscript>
<script id="nativesaver-backup" type="application/octet-stream">${base64(await gzip(content))}</script>
<script>${OPEN}</script>
</body>
</html>
`;
    } catch (err) {
        logDebug("Could not compress the backup: %o", err);
        return content;
    }
    return page.length < sizeOf(content) ? page : content;
}
