/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/merge.js
type: application/javascript
module-type: library

What changed between this page and the wiki file, for a conflict: the tiddlers each side added,
changed or deleted since this page last had the file's version.

\*/
import { uncompressedText } from "./compressed";
import { logDebug, PLUGIN_SETTINGS_DATA, TWWiki } from "./config";
import { ConflictHelp, errorText, SaveError } from "./errors";
import { markSaverDirty, SaverStatus } from "./status";

declare const $tw: any;

// Tiddlers that are not the wiki's content: those of one tab (what it shows, its state, and
// whether it has the password, which TiddlyWiki keeps in $:/isEncrypted), a pending import, and
// the code a save writes beside the tiddlers (the boot files, JavaScript libraries), which
// TiddlyWiki's own save filter leaves out.
const NOT_CONTENT = /^\$:\/(temp\/|state\/|StoryList$|HistoryList$|Import$|isEncrypted$|boot\/)/;
export const isContent = (title: string, tiddler: any) => !NOT_CONTENT.test(title)
    && !(tiddler && tiddler.fields.type === "application/javascript" && tiddler.fields.library === "yes");

// Whether a change event is only of a plugin's shadow tiddler, as TiddlyWiki tells since 5.4: no
// save writes it.
export function isShadowChange(change: unknown): boolean {
    const entry = change as { shadow?: boolean, normal?: boolean } | null;
    return !!entry && !!entry.shadow && !entry.normal;
}

// The template TiddlyWiki saves the wiki with, as its save button and autosaves take it.
const SAVE_TEMPLATE = "$:/config/SaveWikiButton/Template";

// The text of the macro `name` defined in the parse tree `nodes`, or null.
function definition(nodes: any[] | undefined, name: string): string | null {
    for (const node of nodes || []) {
        if (node.type === "set" && node.attributes && node.attributes.name && node.attributes.name.value === name) {
            return node.attributes.value.value;
        }
        const found = definition(node.children, name);
        if (found !== null) {
            return found;
        }
    }
    return null;
}

// The filter of the tiddlers a save writes, from the save template's own macro, e.g. without
// the core for the template that loads it from a file of its own. Without what a button may
// add to it. Null when it cannot be told, e.g. for a template without that macro.
function saveFilter(wiki: TWWiki): string | null {
    try {
        const configured = wiki.getTiddler(SAVE_TEMPLATE);
        const template = (configured && configured.getFieldString("text").trim()) || "$:/core/save/all";
        const parser = wiki.parseTiddler(template);
        const filter = parser && definition(parser.tree, "saveTiddlerFilter");
        return filter ? filter.split("$(publishFilter)$").join("") : null;
    } catch (err) {
        logDebug("Could not tell what a save writes: %o", err);
        return null;
    }
}

// The tiddlers of the wiki file `html`, by title, as TiddlyWiki reads them: a later store
// replaces an earlier one, and an encrypted one is read with this page's password. Null for a
// file it cannot read, e.g. one with another password, or a page that is not a wiki.
export function fileTiddlers(html: string): Map<string, any> | null {
    const found: any[] | null = $tw.wiki.deserializeTiddlers("text/html", html);
    // A page that is not a wiki gives one tiddler without a title: the page itself.
    if (!found || (found.length === 1 && !found[0].title)) {
        return null;
    }
    const tiddlers = new Map<string, any>();
    for (const fields of found) {
        if (fields && fields.title) {
            tiddlers.set(fields.title, new $tw.Tiddler(fields));
        }
    }
    return tiddlers;
}

// The wiki's tiddlers as this page last had the file's version: as it was opened, then as each
// save wrote it. TiddlyWiki replaces a tiddler's object at each change: the objects tell what
// this page changed since.
export class Baseline {
    tiddlers: Map<string, any> | null = null;
    // The file's version that "Combine and save" took in, until the save over it.
    combined: Map<string, any> | null = null;

    // The file's tiddlers, as far as this page took them in.
    inFile(): Map<string, any> | null {
        return this.combined || this.tiddlers;
    }

    // The wiki's content now, the tiddlers a save writes, or null when it cannot be told: no
    // save ever fails for it.
    snapshot(wiki: TWWiki): Map<string, any> | null {
        try {
            const tiddlers = new Map<string, any>();
            const add = (title: string) => {
                const tiddler = wiki.getTiddler(title);
                if (tiddler && isContent(title, tiddler)) {
                    tiddlers.set(title, tiddler);
                }
            };
            const filter = saveFilter(wiki);
            if (filter === null) {
                wiki.each((tiddler, title) => add(title));
            } else {
                wiki.filterTiddlers(filter).forEach(add);
            }
            return tiddlers;
        } catch (err) {
            logDebug("Could not take the wiki's tiddlers: %o", err);
            return null;
        }
    }

    take(wiki: TWWiki) {
        this.tiddlers = this.snapshot(wiki);
    }

    // The tiddlers of a save, once it is written.
    use(tiddlers: Map<string, any> | null) {
        this.tiddlers = tiddlers;
        this.combined = null;
    }
}

// Titles, in order: in the file only, on this page only, and on both sides differently. Of
// those, the ones the base does not have, and those the file or this page deleted.
export interface Changes {
    file: string[];
    page: string[];
    both: string[];
    added: string[];
    deletedInFile: string[];
    deletedOnPage: string[];
}

// The last comparison of each version of a tiddler: the lists are made again at each edit
// during a conflict, with the same base and the same file.
const compared = new WeakMap<object, { other: object, same: boolean }>();

// Whether `a` and `b` are the same version of a tiddler, as a save writes it: each field as
// text, e.g. a number or a date as the file has it.
export function same(a: any, b: any): boolean {
    if (a === b) {
        return true;
    }
    if (!a || !b) {
        return false;
    }
    const last = compared.get(a);
    if (last && last.other === b) {
        return last.same;
    }
    const fieldsA = a.getFieldStrings(), fieldsB = b.getFieldStrings();
    const names = Object.keys(fieldsA);
    const result = names.length === Object.keys(fieldsB).length && names.every(name => fieldsA[name] === fieldsB[name]);
    compared.set(a, { other: b, same: result });
    return result;
}

// What each side added, changed or deleted since `baseline`, the file's version being `theirs`,
// and this page's `ours`.
// A change made alike on both sides is no difference. A tiddler open in edit mode on this page
// counts as changed here: saving it there would replace the file's version.
export function changesSince(baseline: Baseline, wiki: TWWiki, theirs: Map<string, any>, ours = baseline.snapshot(wiki) || new Map<string, any>()): Changes {
    const base = baseline.tiddlers || new Map<string, any>();
    const editing = new Set<string>();
    wiki.each(tiddler => {
        if (tiddler.fields["draft.of"]) {
            editing.add(tiddler.fields["draft.of"]).add(tiddler.fields["draft.title"]);
        }
    });
    const titles = new Set([...base.keys(), ...ours.keys(), ...[...theirs].filter(([title, tiddler]) => isContent(title, tiddler)).map(([title]) => title)]);
    const changes: Changes = { file: [], page: [], both: [], added: [], deletedInFile: [], deletedOnPage: [] };
    for (const title of [...titles].sort()) {
        const was = base.get(title), mine = ours.get(title), file = theirs.get(title);
        const inFile = !same(was, file);
        const onPage = !same(was, mine) || (inFile && editing.has(title));
        const list = inFile && onPage ? (same(mine, file) ? null : changes.both) : inFile ? changes.file : onPage ? changes.page : null;
        if (list) {
            list.push(title);
            if (!was) {
                changes.added.push(title);
            }
            if (was && inFile && !file) {
                changes.deletedInFile.push(title);
            }
            if (was && onPage && !mine) {
                changes.deletedOnPage.push(title);
            }
        }
    }
    return changes;
}

// Code TiddlyWiki runs as the wiki opens, which only a reload takes in: a plugin, the core, a
// module, whether a plugin is disabled, raw markup for the page, or a startup action.
const CODE_TAG = /^\$:\/tags\/(RawMarkup(Wikified)?|StartupAction)(\/|$)/;
export const isCode = (tiddler: any) => {
    if (!tiddler) {
        return false;
    }
    const { fields } = tiddler;
    const tags: string[] = Array.isArray(fields.tags) ? fields.tags : [];
    return !!(fields["plugin-type"] || fields["module-type"]
        || /^\$:\/(core(\/|$)|config\/Plugins\/Disabled\/)/.test(fields.title)
        || tags.some(tag => CODE_TAG.test(tag)));
};

// Settings of this plugin, TiddlyWiki's core and disabled-plugin markers, and every
// $:/config/Sync* setting ($:/config/SyncFilter, SyncPollingInterval, SyncThrottleInterval, ...):
// other plugins declare their own snapshot-only titles via registerTiddlerFiles({ isSnapshotOnly }).
const isSnapshotOnlyTitle = (title: string) => title === PLUGIN_SETTINGS_DATA
    || /^\$:\/(core(\/|$)|config\/(Plugins\/Disabled\/|Sync))/.test(title);

function isDirectSnapshotOnly(tiddler: any): boolean {
    if (!tiddler || !tiddler.fields) {
        return false;
    }
    const { fields } = tiddler;
    const tags: string[] = Array.isArray(fields.tags) ? fields.tags : [];
    return isCode(tiddler)
        || (typeof fields.title === "string" && isSnapshotOnlyTitle(fields.title))
        || tags.includes("$:/core/wiki/rawmarkup");
}

// Whether `tiddler` lives only in the HTML snapshot (code, raw markup, startup actions, plugin or
// sync settings, or a draft of one) rather than in tiddlers/ or drafts/.
export function isSnapshotOnly(tiddler: any, lookup?: (title: string) => any): boolean {
    if (!tiddler || !tiddler.fields) {
        return false;
    }
    if (isDirectSnapshotOnly(tiddler)) {
        return true;
    }
    const { fields } = tiddler;
    if (fields["draft.of"] === undefined) {
        return false;
    }
    for (const target of [fields["draft.of"], fields["draft.title"]]) {
        if (typeof target === "string" && target.length > 0) {
            if (isSnapshotOnlyTitle(target)) {
                return true;
            }
            const existing = lookup && lookup(target);
            if (existing && isDirectSnapshotOnly(existing)) {
                return true;
            }
        }
    }
    return false;
}

// Whether `title` is part of the saved wiki rather than tab-local or transient boot/import state.
export const isSavedTiddler = (title: string, tiddler: any) => isContent(title, tiddler)
    && !title.startsWith("$:/HistoryList")
    && !title.startsWith("$:/status/")
    && !(tiddler && tiddler.fields && tiddler.fields.status === "pending" && tiddler.fields["plugin-type"] === "import");

// Whether any code or snapshot-only tiddler differs between `base` (the last snapshot this page
// knew) and `theirs` (the tiddlers of the wiki file on disk).
export function snapshotCodeDiffers(
    base: Map<string, any>,
    theirs: Map<string, any>,
    check: (tiddler: any, lookup?: (title: string) => any) => boolean = isSnapshotOnly
): boolean {
    const lookup = (name: string) => theirs.get(name) || base.get(name);
    for (const [title, was] of base) {
        if (isSavedTiddler(title, was) && check(was, lookup) && !same(was, theirs.get(title))) {
            return true;
        }
    }
    for (const [title, now] of theirs) {
        if (isSavedTiddler(title, now) && check(now, lookup) && !same(base.get(title), now)) {
            return true;
        }
    }
    return false;
}

// The uncompressed HTML and parsed tiddlers of `file`, or null when it cannot be read as a wiki.
export async function readSnapshotFile(file: Blob): Promise<{ html: string, tiddlers: Map<string, any> } | null> {
    try {
        const html = await uncompressedText(await file.text());
        const tiddlers = fileTiddlers(html);
        return tiddlers ? { html, tiddlers } : null;
    } catch (err) {
        logDebug("Could not read the snapshot's tiddlers: %o", err);
        return null;
    }
}

// The file's changes to take into this page, or null when they cannot be combined with its own:
// one was made on both sides, or is to code, or to the saver's settings, which the save that
// follows would obey.
function toCombine(changes: Changes, base: Map<string, any>, theirs: Map<string, any>): string[] | null {
    const kept = (title: string) => title === PLUGIN_SETTINGS_DATA || isCode(base.get(title)) || isCode(theirs.get(title));
    return changes.both.length || changes.file.some(kept) ? null : changes.file;
}

type Lists = Pick<SaverStatus, "changed-in-file" | "changed-on-page" | "changed-on-both" | "added" | "deleted-in-file" | "deleted-on-page" | "draft-only" | "can-combine" | "changes">;

// No lists: before the file is read, or when it cannot be.
const NO_CHANGES: Lists = { "changed-in-file": "", "changed-on-page": "", "changed-on-both": "", added: "", "deleted-in-file": "", "deleted-on-page": "", "draft-only": "", "can-combine": "", changes: "" };

// The tiddlers of the file `read` gives, or null when it gives none or they cannot be read,
// e.g. for an encrypted wiki with another password.
async function readTiddlers(read: () => Promise<Blob | null>): Promise<Map<string, any> | null> {
    const file = await read().catch(err => { logDebug("Could not read what the file changed: %o", err); return null; });
    const parsed = file && await readSnapshotFile(file);
    return parsed && parsed.tiddlers;
}

interface Read {
    situation: string;
    from?: () => Promise<File | null>;
    tiddlers?: Map<string, any> | null;
}

// What each side changed, in the status, for the saver. The base is taken on opening and at
// each save. The file is read once for a conflict, and again at each save the user starts, not
// at the autosaves. This page's side follows its edits as they are made.
export class ChangeReport {
    readonly baseline = new Baseline();
    // The latest read of the file, for a conflict: its state and file, how to read the file, and
    // its tiddlers, undefined until they are read.
    private read: Read | null = null;
    // The titles edited in this tab since a save was last written.
    private edited = new Set<string>();

    // `isPeerChange`: whether another tab made the change of a tiddler.
    constructor(private wiki: TWWiki, private status: () => SaverStatus, private update: (changes: Partial<SaverStatus>) => void, isPeerChange = (title: string) => false) {
        wiki.addEventListener("change", changes => {
            const titles = Object.keys(changes).filter(title => isContent(title, null));
            for (const title of titles) {
                if (isPeerChange(title)) {
                    this.edited.delete(title);
                } else {
                    this.edited.add(title);
                }
            }
            if (this.read && titles.length > 0) {
                this.refresh();
            }
        });
    }

    private situation(): string {
        const { state, file } = this.status();
        return `${state}\n${file}`;
    }

    // On opening the wiki.
    opened() {
        this.baseline.take(this.wiki);
    }

    // At a save: the tiddlers as TiddlyWiki has just rendered them, the file's once written.
    rendered(): Map<string, any> | null {
        return this.baseline.snapshot(this.wiki);
    }

    // Once a save is written: `tiddlers` are the file's, and a conflict is over.
    saved(tiddlers: Map<string, any> | null) {
        this.baseline.use(tiddlers);
        this.forget();
    }

    // TiddlyWiki counts no change once a save is written, also those made since it rendered the
    // save. The file lacks these: they count again, else the tab could be closed as saved.
    recount() {
        const written = this.baseline.tiddlers, now = this.edited.size > 0 ? this.rendered() : null;
        for (const title of [...this.edited]) {
            if (!written || !now || same(written.get(title), now.get(title))) {
                this.edited.delete(title);
            }
        }
        if (this.edited.size > 0) {
            markSaverDirty([...this.edited]);
        }
    }

    // The lists are for no conflict now, e.g. after "Forget the file": the next one reads the
    // file, and a read under way is not used.
    forget() {
        this.read = null;
        this.show(NO_CHANGES);
    }

    // For a conflict the status shows, at a save or a check: the lists, once the file is read.
    // `reread` at a save the user starts: another tab may have saved meanwhile.
    describe(help: ConflictHelp | undefined, reread = false) {
        const situation = this.situation();
        const known = this.read && this.read.situation === situation ? this.read : null;
        if (known && !reread) {
            this.refresh();
            return;
        }
        if (!known) {
            this.forget();
        }
        if (!help || !help.file || !this.baseline.tiddlers) {
            return;
        }
        const reading: Read = { situation, from: help.file, tiddlers: known ? known.tiddlers : undefined };
        this.read = reading;
        if (reading.tiddlers === undefined) {
            this.show({ ...NO_CHANGES, changes: "reading" });
        }
        readTiddlers(help.file).then(tiddlers => {
            if (this.read === reading) {
                reading.tiddlers = tiddlers;
                this.refresh();
            }
        });
    }

    // The lists, from the file as read and this page as it is now, while the conflict shows. Gives
    // the file's changes to take into this page, when they can be combined with its own.
    private refresh(): string[] | null {
        const read = this.read;
        if (!read || read.tiddlers === undefined || read.situation !== this.situation()) {
            return null;
        }
        let lists = NO_CHANGES, take: string[] | null = null;
        try {
            if (read.tiddlers) {
                const base = this.baseline.tiddlers || new Map<string, any>();
                const ours = this.baseline.snapshot(this.wiki) || new Map<string, any>();
                const changes = changesSince(this.baseline, this.wiki, read.tiddlers, ours);
                const draftOnly = changes.both.filter(title => same(base.get(title), ours.get(title)));
                take = toCombine(changes, base, read.tiddlers);
                const list = (titles: string[]) => $tw.utils.stringifyList(titles);
                lists = {
                    "changed-in-file": list(changes.file), "changed-on-page": list(changes.page), "changed-on-both": list(changes.both),
                    added: list(changes.added), "deleted-in-file": list(changes.deletedInFile), "deleted-on-page": list(changes.deletedOnPage),
                    "draft-only": list(draftOnly), "can-combine": take ? "yes" : "",
                    changes: "read"
                };
            }
        } catch (err) {
            logDebug("Could not tell what changed: %o", err);
        }
        this.show(lists);
        return take;
    }

    // "Combine and save": reads the file again, for the conflict the status shows. When its
    // changes can still be combined with this page's, `keep` keeps its version first, then they
    // are taken in: gives the file as read. Else null, and the lists say why not.
    async combine(keep: (file: File) => Promise<void>): Promise<File | null> {
        const read = this.read;
        if (!read || !read.from || read.situation !== this.situation()) {
            return null;
        }
        let file: File | null, theirs: Map<string, any> | null;
        try {
            file = await read.from();
            theirs = file && fileTiddlers(await uncompressedText(await file.text()));
        } catch (err) {
            throw new SaveError(`Not combined: the file could not be read (${errorText(err)}).`, err);
        }
        if (!file || !theirs) {
            throw new SaveError("Not combined: the file could not be read.");
        }
        if (this.read !== read) {
            return null;
        }
        read.tiddlers = theirs;
        if (!this.refresh()) {
            return null;
        }
        await keep(file);
        // This page may have changed meanwhile.
        const take = this.read === read ? this.refresh() : null;
        if (take) {
            this.baseline.combined = theirs;
        }
        for (const title of take || []) {
            const tiddler = theirs.get(title);
            if (tiddler) {
                this.wiki.addTiddler(tiddler);
            } else {
                this.wiki.deleteTiddler(title);
            }
        }
        return take && file;
    }

    // Writes the lists into the status, unless it has them already.
    private show(lists: Lists) {
        const status = this.status();
        if ((Object.keys(lists) as (keyof Lists)[]).some(field => status[field] !== lists[field])) {
            this.update(lists);
        }
    }
}
