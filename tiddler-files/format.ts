/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/format.js
type: application/javascript
module-type: library

Tiddler groups, .tid and .json files and their names, the manifest in <head>, and the test for a
folder of TiddlyWiki on Node.js, for keeping tiddlers as separate files beside the wiki snapshot.

\*/

// Native Saver's own rules for what is code. Without Native Saver in the wiki, or with a version
// from before these, this plugin does nothing: it must still load, since TiddlyWiki runs its
// modules as it starts.
const saverMerge = (() => {
    try { return require("$:/plugins/slaymaker1907/browser-nativesaver/merge.js"); } catch { return null; }
})();
export const hasSaver = Boolean(saverMerge && typeof saverMerge.isCode === "function" && typeof saverMerge.isContent === "function");
const { isCode, isContent } = hasSaver ? saverMerge : { isCode: () => false, isContent: () => true };

export const MANIFEST_ID = "nativesaver-tiddlers-manifest";

// What Native Saver puts in the backups it writes, and a save of the wiki does not have: the page is
// a backup, opened from its own file or put back in place of the wiki file.
export const BACKUP_MARK = '<meta name="tw-nativesaver-backup" content="yes">';

export type TiddlerGroup = "ephemeral" | "code" | "draft-of-code" | "draft" | "content";

export type TiddlerExtension = ".tid" | ".json";

// TiddlyWiki on Node.js also keeps tiddlers in ways this plugin does not read: a file with its
// fields in a .meta file beside it, e.g. an image, a subfolder, tiddlywiki.files. It writes them
// in place of this plugin's .json files, too. The plugin would then delete those tiddlers from
// the wiki, or write a second file for each: it is not compatible, and stops in such a folder.
export class NodeFolderError extends Error {
    constructor(readonly file: string) {
        super(`The tiddlers folder has "${file}", which only TiddlyWiki on Node.js reads.`);
        this.name = "NodeFolderError";
    }
}

// Fails with NodeFolderError when a listing of tiddlers/ has such an entry. Sync tools keep
// hidden folders of their own, e.g. Syncthing's .stfolder. The opening script has the same test.
export function refuseNodeFolder(entries: { kind: string; name: string }[]) {
    const found = entries.find(entry =>
        entry.kind === "directory" ? !entry.name.startsWith(".") : /\.meta$/i.test(entry.name) || entry.name === "tiddlywiki.files");
    if (found) {
        throw new NodeFolderError(found.name);
    }
}

export type ManifestTuple = [title: string, size: number, mtime: number, hash: string | null];

export interface TiddlerFilesManifest {
    version: 1;
    tiddlers: Record<string, ManifestTuple>;
    drafts: Record<string, ManifestTuple>;
    snapshot?: string;
    // The page that saved the wiki file writes the tiddler files too.
    files?: true;
}

export interface ManifestEntry {
    file: string;
    title: string;
    size: number;
    mtime: number;
    hash: string | null;
}

export interface FileNameOptions {
    currentFile?: string | null;
    taken?: Iterable<string>;
}

const MAX_STEM_CHARS = 200;
const MAX_FILENAME_BYTES = 255;

// Settings and config tiddlers that stay in the HTML snapshot alongside plugins, modules, raw
// markup and startup actions: changing one changes how TiddlyWiki or the saver plugins run.
const SNAPSHOT_ONLY_TITLES = new Set([
    "$:/plugins/slaymaker1907/browser-nativesaver/settings-data",
    "$:/plugins/theophile.dev/nativesaver-tiddlers/settings-data",
    "$:/config/nativesaver-files/enabled",
    "$:/config/nativesaver-files/folder",
    "$:/config/fileUploader",
    "$:/config/fileUploadFilter",
    "$:/config/fileUploads/uploadsEnabled"
]);

export function isSnapshotOnlyTitle(title: string): boolean {
    return SNAPSHOT_ONLY_TITLES.has(title)
        || /^\$:\/(core(\/|$)|config\/(Plugins\/Disabled\/|Sync|nativesaver-tiddlers\/))/.test(title);
}

// Wraps plain field objects in $tw.Tiddler so tags are parsed and field helpers exist.
export function asTiddler(value: any): any | null {
    if (!value || typeof value !== "object") {
        return null;
    }
    if (value.fields && typeof value.getFieldStrings === "function") {
        return typeof value.fields.title === "string" && value.fields.title.length > 0 ? value : null;
    }
    if (typeof value.title !== "string" || value.title.length === 0) {
        return null;
    }
    return new $tw.Tiddler(value);
}

function isSnapshotOnly(twTiddler: any): boolean {
    const { fields } = twTiddler;
    const tags: string[] = Array.isArray(fields.tags) ? fields.tags : [];
    return isCode(twTiddler)
        || isSnapshotOnlyTitle(fields.title)
        || tags.includes("$:/core/wiki/rawmarkup");
}

function lookupPackedShadow(wiki: any, target: string): any | null {
    if (!wiki || typeof wiki.each !== "function" || !target.startsWith("$:/")) {
        return null;
    }
    let found: any | null = null;
    // getSubTiddler() reads each plugin as TiddlyWiki has parsed it. The tiddlers a plugin packs
    // can be without their title.
    wiki.each((tiddler: any, title: string) => {
        const packed = !found && tiddler.fields["plugin-type"] ? wiki.getSubTiddler(title, target) : null;
        if (packed) {
            found = new $tw.Tiddler(packed, { title: target });
        }
    });
    return found;
}

// Which bucket `tiddler` belongs to. Used both when writing edits and when reading files from
// disk, so a file in tiddlers/ or drafts/ can never load code or tab-local state.
export function tiddlerGroup(tiddler: any, getTiddler?: (title: string) => any, wiki?: any): TiddlerGroup {
    const twTiddler = asTiddler(tiddler);
    if (!twTiddler) {
        return "ephemeral";
    }
    const { fields } = twTiddler;
    const title: string = fields.title;
    if (!isContent(title, twTiddler)
        || title.startsWith("$:/HistoryList")
        || title.startsWith("$:/status/")
        || title === "$:/isEncrypted"
        || (fields.status === "pending" && fields["plugin-type"] === "import")) {
        return "ephemeral";
    }
    if (fields["draft.of"] !== undefined) {
        if (isSnapshotOnly(twTiddler)) {
            return "draft-of-code";
        }
        const targetWiki = wiki || (typeof $tw !== "undefined" ? $tw.wiki : null);
        const lookup = getTiddler || ((name: string) => targetWiki && targetWiki.getTiddler(name));
        for (const target of [fields["draft.of"], fields["draft.title"]]) {
            if (typeof target === "string" && target.length > 0) {
                if (isSnapshotOnlyTitle(target)) {
                    return "draft-of-code";
                }
                const existing = asTiddler(lookup(target)) || lookupPackedShadow(targetWiki, target);
                if (existing && isSnapshotOnly(existing)) {
                    return "draft-of-code";
                }
            }
        }
        return "draft";
    }
    return isSnapshotOnly(twTiddler) ? "code" : "content";
}

// Whether a tiddler deserialised from `folder` ("tiddlers" or "drafts") is allowed to be loaded.
export function canReadFromFolder(tiddler: any, folder: "tiddlers" | "drafts", getTiddler?: (title: string) => any, wiki?: any): boolean {
    const group = tiddlerGroup(tiddler, getTiddler, wiki);
    return folder === "drafts" ? group === "draft" : group === "content";
}

export function isSnapshotOnlyTiddler(tiddler: any, lookup?: (title: string) => any): boolean {
    const group = tiddlerGroup(tiddler, lookup);
    return group === "code" || group === "draft-of-code";
}

// Whether a .tid file can hold `twTiddler` without losing any field name, field value or line
// break when TiddlyWiki 5.2.2+ reads it back: the test of 5.4.1's generateTiddlerFileInfo, plus
// guards for field-name whitespace/control characters and CRLF blank lines in text.
function fitsTid(twTiddler: any): boolean {
    const fieldStrings: Record<string, string> = twTiddler.getFieldStrings({ exclude: ["bag"] });
    for (const [name, value] of Object.entries(fieldStrings)) {
        if (name.trim() !== name || /[\x00-\x1f:#]/.test(name)) {
            return false;
        }
        if (name !== "text") {
            if (/[\x00-\x1f]/.test(value) || $tw.utils.trim(value) !== value) {
                return false;
            }
        } else if (/\r\n\r?\n|\n\r\n/.test(value)) {
            return false;
        }
    }
    return true;
}

// .tid for text of any type, e.g. a stylesheet or a Markdown note: Git and editors show it line by
// line. .json for what a .tid cannot hold, and for a type TiddlyWiki keeps as base64, e.g. an
// image in the wiki. TiddlyWiki on Node.js writes .tid for wikitext only: not followed.
export function tiddlerExtension(tiddler: any): TiddlerExtension {
    const twTiddler = asTiddler(tiddler);
    if (!twTiddler || !fitsTid(twTiddler)) {
        return ".json";
    }
    const types = ($tw.config && $tw.config.contentTypeInfo) || {};
    const typeInfo = types[twTiddler.fields.type || "text/vnd.tiddlywiki"];
    return typeInfo && typeInfo.encoding === "base64" && !twTiddler.hasField("_canonical_uri") ? ".json" : ".tid";
}

// Serialise `tiddler` as a .tid file or a one-element .json array, as TiddlyWiki on Node.js writes
// them, while preserving an empty `text: ""` field distinctly from an absent `text` field.
// `like`: the file the tiddler has, where the text is compared with that file's hash. Its format
// is kept, e.g. the .json file that 0.50 wrote for a stylesheet: the rule is for a file to write.
export function serializeTiddler(tiddler: any, like?: string | null): { extension: TiddlerExtension, text: string } {
    const twTiddler = asTiddler(tiddler);
    if (!twTiddler) {
        throw new TypeError("Cannot serialise a tiddler without a title.");
    }
    const kept: TiddlerExtension | null = !like ? null : /\.json$/i.test(like) ? ".json" : /\.tid$/i.test(like) && fitsTid(twTiddler) ? ".tid" : null;
    const extension = kept || tiddlerExtension(twTiddler);
    if (extension === ".tid") {
        const header: string = twTiddler.getFieldStringBlock({ exclude: ["text", "bag"] });
        const body = twTiddler.fields.text !== undefined ? "\n\n" + twTiddler.fields.text : "";
        return { extension, text: header + body };
    }
    const spaces = ($tw.config && $tw.config.preferences && $tw.config.preferences.jsonSpaces) ?? 4;
    return {
        extension,
        text: JSON.stringify([twTiddler.getFieldStrings({ exclude: ["bag"] })], null, spaces)
    };
}

function isPlainFieldsObject(value: unknown): value is Record<string, string> {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return false;
    }
    const record = value as Record<string, unknown>;
    if (typeof record.title !== "string" || record.title.length === 0) {
        return false;
    }
    for (const key of Object.keys(record)) {
        if (typeof record[key] !== "string") {
            return false;
        }
    }
    return true;
}

// Deserialise one .tid or .json file into a $tw.Tiddler, or null when the filename is not a
// tiddler file or its contents are invalid. Parses .json directly so field names with control
// characters round-trip at th-boot-tiddlers-loaded (before core/modules/deserializers.js loads)
// and corrupt JSON never produces a "JSON error: ..." tiddler.
export function deserializeTiddlerFile(filename: string, text: string): any | null {
    const lower = filename.toLowerCase();
    if (lower.endsWith(".tid")) {
        const list = $tw.wiki.deserializeTiddlers(".tid", text, Object.create(null));
        const first = Array.isArray(list) && list.length > 0 ? list[0] : null;
        return first && typeof first.title === "string" && first.title.length > 0 ? new $tw.Tiddler(first) : null;
    }
    if (lower.endsWith(".json")) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch {
            return null;
        }
        const entry = Array.isArray(parsed) ? (parsed.length === 1 ? parsed[0] : null) : parsed;
        return isPlainFieldsObject(entry) ? new $tw.Tiddler(entry) : null;
    }
    return null;
}

// Canonical key for matching and deduplicating filenames across Linux, macOS (including NFD on
// HFS+) and Windows (case-insensitive).
export function fileNameKey(name: string): string {
    return name.normalize("NFC").toLowerCase();
}

// UTF-8 byte count of one Unicode scalar value (or unpaired UTF-16 surrogate, which encodes as
// 3-byte U+FFFD).
function codePointUtf8Bytes(cp: number): number {
    return cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
}

// Truncate `text` on Unicode code-point boundaries to at most `maxChars` UTF-16 code units and
// `maxBytes` UTF-8 bytes, never splitting a surrogate pair.
function cutCodePoints(text: string, maxChars: number, maxBytes: number): string {
    let chars = 0, bytes = 0, out = "";
    for (const ch of text) {
        const chBytes = codePointUtf8Bytes(ch.codePointAt(0)!);
        if (chars + ch.length > maxChars || bytes + chBytes > maxBytes) {
            break;
        }
        out += ch;
        chars += ch.length;
        bytes += chBytes;
    }
    return out;
}

function baseStem(title: string, extension: TiddlerExtension): string {
    let stem = title.replace(/\/|\\/g, "_");
    stem = stem.replace(/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i, "_$1_");
    stem = stem.replace(/^ +/, u => "_".repeat(u.length));
    if (!/^\.{1,2}[/\\]/.test(stem)) {
        stem = stem.replace(/^\.+/, u => "_".repeat(u.length));
    }
    stem = stem.replace(/[\x00-\x1f\x80-\x9f]/g, "_");
    stem = $tw.utils.transliterate(stem.replace(/<|>|~|:|"|\||\?|\*|\^/g, "_"));
    if (stem.endsWith(extension)) {
        stem = stem.slice(0, -extension.length);
        stem = stem.replace(/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i, "_$1_");
    }
    const maxBytes = MAX_FILENAME_BYTES - extension.length;
    stem = cutCodePoints(stem, MAX_STEM_CHARS, maxBytes);
    if (!stem || /^_+$/.test(stem)) {
        const codes: string[] = [];
        for (let i = 0; i < title.length; i++) {
            codes.push(String(title.charCodeAt(i)));
        }
        stem = cutCodePoints(codes.join("-") || "0", Infinity, maxBytes);
    }
    return stem;
}

// Filename for `title` with `extension` (".tid" or ".json"). Keeps `currentFile` when its
// extension still matches and no other tiddler took it; otherwise builds a Node.js-compatible
// name of at most 255 UTF-8 bytes (suffix and extension included), resolving NFC + lowercase
// collisions with _1, _2, ...
export function tiddlerFileName(title: string, extension: TiddlerExtension, options: FileNameOptions = {}): string {
    const takenKeys = new Set<string>();
    if (options.taken) {
        for (const used of options.taken) {
            takenKeys.add(fileNameKey(used));
        }
    }
    const current = options.currentFile;
    if (current
        && current.length > extension.length
        && !/[/\\]/.test(current)
        && current.toLowerCase().endsWith(extension)
        && !takenKeys.has(fileNameKey(current))) {
        return current;
    }
    const stem = baseStem(title, extension);
    for (let count = 0; ; count++) {
        const suffix = count === 0 ? "" : `_${count}`;
        const tail = suffix + extension;
        const candidate = cutCodePoints(stem, MAX_STEM_CHARS, MAX_FILENAME_BYTES - tail.length) + tail;
        if (!takenKeys.has(fileNameKey(candidate))) {
            return candidate;
        }
    }
}

function encodeUtf8(text: string): Uint8Array {
    if (typeof TextEncoder !== "undefined") {
        return new TextEncoder().encode(text);
    }
    const bytes: number[] = [];
    for (const ch of text) {
        const cp = ch.codePointAt(0)!;
        if (cp <= 0x7f) {
            bytes.push(cp);
        } else if (cp <= 0x7ff) {
            bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
        } else if (cp >= 0xd800 && cp <= 0xdfff) {
            bytes.push(0xef, 0xbf, 0xbd);
        } else if (cp <= 0xffff) {
            bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
        } else {
            bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
        }
    }
    return new Uint8Array(bytes);
}

// First 128 bits (32 lowercase hex characters) of the SHA-256 hash of `content`.
export async function hash128(content: string | Uint8Array): Promise<string> {
    const webCrypto = typeof window !== "undefined" && window.crypto ? window.crypto : crypto;
    const data = typeof content === "string" ? encodeUtf8(content) : content;
    const bytes = new Uint8Array(data.byteLength);
    bytes.set(data);
    const digest = new Uint8Array(await webCrypto.subtle.digest("SHA-256", bytes));
    let hex = "";
    for (let i = 0; i < 16; i++) {
        hex += digest[i].toString(16).padStart(2, "0");
    }
    return hex;
}

export function isWikiEncrypted(wiki?: any): boolean {
    if ($tw.crypto && typeof $tw.crypto.hasPassword === "function" && $tw.crypto.hasPassword()) {
        return true;
    }
    const target = wiki || $tw.wiki;
    return !!(target && typeof target.getTiddlerText === "function" && target.getTiddlerText("$:/isEncrypted") === "yes");
}

// The <script> element for <head>, with "<" escaped so titles or filenames cannot close the tag.
// Empty when the wiki has a password: <head> is not encrypted, so titles must not appear there.
export function renderManifestScript(manifest: TiddlerFilesManifest, wiki?: any): string {
    if (isWikiEncrypted(wiki)) {
        return "";
    }
    const json = JSON.stringify(manifest).replace(/</g, "\\u003c");
    return `<script id="${MANIFEST_ID}" type="application/json">${json}</script>`;
}

function isValidSection(value: unknown): value is Record<string, ManifestTuple> {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return false;
    }
    for (const [file, tuple] of Object.entries(value as Record<string, unknown>)) {
        if (!file || file === "." || file === ".." || /[/\\]/.test(file)) {
            return false;
        }
        if (!Array.isArray(tuple) || tuple.length !== 4) {
            return false;
        }
        const [title, size, mtime, hash] = tuple;
        if (typeof title !== "string" || title.length === 0) {
            return false;
        }
        if (typeof size !== "number" || !Number.isFinite(size) || size < 0) {
            return false;
        }
        if (typeof mtime !== "number" || !Number.isFinite(mtime)) {
            return false;
        }
        if (hash !== null && (typeof hash !== "string" || !/^[0-9a-f]{32}$/.test(hash))) {
            return false;
        }
    }
    return true;
}

export function parseManifest(jsonText: string): TiddlerFilesManifest | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(jsonText);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return null;
    }
    const candidate = parsed as Record<string, unknown>;
    if (candidate.version !== 1 || !isValidSection(candidate.tiddlers) || !isValidSection(candidate.drafts)) {
        return null;
    }
    const snapshot = typeof candidate.snapshot === "string" && /^[0-9a-f]{16}$/.test(candidate.snapshot)
        ? candidate.snapshot
        : undefined;
    return {
        version: 1, tiddlers: candidate.tiddlers, drafts: candidate.drafts,
        ...(snapshot ? { snapshot } : {}), ...(candidate.files === true ? { files: true } : {})
    };
}

const MANIFEST_SCRIPT_RE = /<script\b[^>]*\bid=["']nativesaver-tiddlers-manifest["'][^>]*>([\s\S]*?)<\/script>/i;

export function extractManifest(html: string): TiddlerFilesManifest | null {
    const match = MANIFEST_SCRIPT_RE.exec(html);
    return match ? parseManifest(match[1]) : null;
}

// Index a manifest section ("tiddlers" or "drafts") by NFC + lowercase filename so folder
// listings from case-insensitive or NFD filesystems match their manifest entry, and by the name
// itself: Linux allows two that differ by case only. Look a file up with manifestEntry().
export function manifestIndex(section: Record<string, ManifestTuple>): Map<string, ManifestEntry> {
    const entries = Object.entries(section).map(([file, [title, size, mtime, hash]]) => ({ file, title, size, mtime, hash }));
    return new Map<string, ManifestEntry>([...entries.map(e => [fileNameKey(e.file), e] as const), ...entries.map(e => [e.file, e] as const)]);
}

// The entries of a manifest section by title. On Windows and macOS, a folder has one of two files
// whose names differ by case only, with what either held. The tiddler that is in no file then
// (`held`: the titles in the files) was not deleted: it is left out, and is written to a file again.
export function manifestTitles(section: Record<string, ManifestTuple>, listing: { name: string }[], held: Map<string, unknown>): Map<string, ManifestEntry> {
    const listed = new Map<string, number>(), expected = new Map<string, number>();
    const count = (counts: Map<string, number>, file: string) => counts.set(fileNameKey(file), (counts.get(fileNameKey(file)) || 0) + 1);
    listing.forEach(({ name }) => count(listed, name));
    Object.keys(section).forEach(file => count(expected, file));
    const isLeftOut = ({ file, title }: ManifestEntry) => {
        const found = listed.get(fileNameKey(file)) || 0;
        return !held.has(title) && found > 0 && found < expected.get(fileNameKey(file))!;
    };
    return new Map([...manifestIndex(section).values()].filter(entry => !isLeftOut(entry)).map(entry => [entry.title, entry] as const));
}

export function manifestEntry(index: Map<string, ManifestEntry>, file: string): ManifestEntry | undefined {
    return index.get(file) || index.get(fileNameKey(file));
}

// 64-bit FNV-1a fingerprint over sorted "content" and "draft" tiddlers and their serialized field
// strings (excluding "bag"). Computed with real-tiddler lookup only so save time and pre-unpack
// th-boot-tiddlers-loaded produce the same 16-hex-character value.
export function snapshotFingerprintFromTiddlers(items: any[]): string {
    const wrapped: any[] = [];
    for (const item of items) {
        const tw = asTiddler(item);
        if (tw) {
            wrapped.push(tw);
        }
    }
    wrapped.sort((a, b) => (a.fields.title < b.fields.title ? -1 : a.fields.title > b.fields.title ? 1 : 0));
    let h1 = 0x811c9dc5;
    let h2 = 0xcbf29ce4;
    const feed = (str: string) => {
        h1 = Math.imul(h1 ^ str.length, 0x01000193);
        h2 = Math.imul(h2 ^ (str.length ^ 0x55), 0x01000193);
        for (let i = 0; i < str.length; i++) {
            const c = str.charCodeAt(i);
            h1 = Math.imul(h1 ^ (c & 0xff), 0x01000193);
            h2 = Math.imul(h2 ^ ((c >>> 8) ^ (i & 0xff)), 0x01000193);
        }
    };
    for (const tw of wrapped) {
        const fields: Record<string, string> = tw.getFieldStrings({ exclude: ["bag"] });
        const keys = Object.keys(fields).sort();
        feed(tw.fields.title);
        h1 = Math.imul(h1 ^ keys.length, 0x01000193);
        for (const key of keys) {
            feed(key);
            feed(fields[key]);
        }
    }
    return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

export function snapshotFingerprint(wiki: any): string {
    const realLookup = (name: string) =>
        wiki && typeof wiki.tiddlerExists === "function" && wiki.tiddlerExists(name)
            ? wiki.getTiddler(name)
            : undefined;
    const items: any[] = [];
    if (wiki && typeof wiki.each === "function") {
        wiki.each((tiddler: any) => {
            const group = tiddlerGroup(tiddler, realLookup);
            if (group === "content" || group === "draft") {
                items.push(tiddler);
            }
        });
    }
    return snapshotFingerprintFromTiddlers(items);
}
