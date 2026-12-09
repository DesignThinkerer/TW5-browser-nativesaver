/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/merge.js
type: application/javascript
module-type: library

What changed between this page and the wiki file, for a conflict: the tiddlers each side added,
changed or deleted since this page last had the file's version.

\*/
import { logDebug, TWWiki } from "./config";
import { ConflictHelp } from "./errors";
import { SaverStatus } from "./status";

declare const $tw: any;

// Tiddlers that are not the wiki's content: those of one tab (what it shows, its state), a
// pending import, and the code a save writes beside the tiddlers (the boot files, JavaScript
// libraries), which TiddlyWiki's own save filter leaves out.
const NOT_CONTENT = /^\$:\/(temp\/|state\/|StoryList$|HistoryList$|Import$|boot\/)/;
const isContent = (title: string, tiddler: any) => !NOT_CONTENT.test(title)
    && !(tiddler && tiddler.fields.type === "application/javascript" && tiddler.fields.library === "yes");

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
    }
}

// Titles, in order: in the file only, on this page only, and on both sides differently.
export interface Changes {
    file: string[];
    page: string[];
    both: string[];
}

// The last comparison of each version of a tiddler: the lists are made again at each edit
// during a conflict, with the same base and the same file.
const compared = new WeakMap<object, { other: object, same: boolean }>();

// Whether `a` and `b` are the same version of a tiddler, as a save writes it: each field as
// text, e.g. a number or a date as the file has it.
function same(a: any, b: any): boolean {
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

// What each side added, changed or deleted since `baseline`, the file's version being `theirs`.
// A change made alike on both sides is no difference.
export function changesSince(baseline: Baseline, wiki: TWWiki, theirs: Map<string, any>): Changes {
    const base = baseline.tiddlers || new Map<string, any>();
    const ours = baseline.snapshot(wiki) || new Map<string, any>();
    const titles = new Set([...base.keys(), ...ours.keys(), ...[...theirs].filter(([title, tiddler]) => isContent(title, tiddler)).map(([title]) => title)]);
    const changes: Changes = { file: [], page: [], both: [] };
    for (const title of [...titles].sort()) {
        const was = base.get(title), mine = ours.get(title), file = theirs.get(title);
        const inFile = !same(was, file);
        const onPage = !same(was, mine);
        if (inFile && onPage) {
            if (!same(mine, file)) {
                changes.both.push(title);
            }
        } else if (inFile) {
            changes.file.push(title);
        } else if (onPage) {
            changes.page.push(title);
        }
    }
    return changes;
}

type Lists = Pick<SaverStatus, "changed-in-file" | "changed-on-page" | "changed-on-both">;

// No lists: before the file is read, or when it cannot be.
const NO_CHANGES: Lists = { "changed-in-file": "", "changed-on-page": "", "changed-on-both": "" };

// The tiddlers of the file `read` gives, or null when it gives none or they cannot be read,
// e.g. for an encrypted wiki with another password.
async function readTiddlers(read: () => Promise<Blob | null>): Promise<Map<string, any> | null> {
    try {
        const file = await read();
        return file && fileTiddlers(await file.text());
    } catch (err) {
        logDebug("Could not read what the file changed: %o", err);
        return null;
    }
}

// What each side changed, in the status, for the saver. The base is taken on opening and at
// each save. The file is read once for a conflict, and again at each save the user starts, not
// at the autosaves. This page's side follows its edits as they are made.
export class ChangeReport {
    readonly baseline = new Baseline();
    // The latest read of the file, for a conflict: its state and file, and the file's tiddlers,
    // undefined until they are read.
    private read: { situation: string, tiddlers?: Map<string, any> | null } | null = null;

    constructor(private wiki: TWWiki, private status: () => SaverStatus, private update: (changes: Partial<SaverStatus>) => void) {
        wiki.addEventListener("change", changes => {
            if (this.read && Object.keys(changes).some(title => isContent(title, null))) {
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
        const reading: { situation: string, tiddlers?: Map<string, any> | null } = { situation, tiddlers: known ? known.tiddlers : undefined };
        this.read = reading;
        readTiddlers(help.file).then(tiddlers => {
            if (this.read === reading) {
                reading.tiddlers = tiddlers;
                this.refresh();
            }
        });
    }

    // The lists, from the file as read and this page as it is now, while the conflict shows.
    private refresh() {
        const read = this.read;
        if (!read || read.tiddlers === undefined || read.situation !== this.situation()) {
            return;
        }
        let lists = NO_CHANGES;
        try {
            if (read.tiddlers) {
                const { file, page, both } = changesSince(this.baseline, this.wiki, read.tiddlers);
                const list = (titles: string[]) => $tw.utils.stringifyList(titles);
                lists = { "changed-in-file": list(file), "changed-on-page": list(page), "changed-on-both": list(both) };
            }
        } catch (err) {
            logDebug("Could not tell what changed: %o", err);
        }
        this.show(lists);
    }

    // Writes the lists into the status, unless it has them already.
    private show(lists: Lists) {
        const status = this.status();
        if ((Object.keys(lists) as (keyof Lists)[]).some(field => status[field] !== lists[field])) {
            this.update(lists);
        }
    }
}
