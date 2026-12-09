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
        page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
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
