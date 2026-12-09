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

// The stores of a wiki file, from TiddlyWiki 5.2.0 on: JSON, with "<" escaped.
const STORE = '<script class="tiddlywiki-tiddler-store" type="application/json">([\\s\\S]*?)</script>';

// The tiddlers of the wiki file `html`, by title, as TiddlyWiki reads them: a later store
// replaces an earlier one. Null for a file without a store, e.g. an encrypted wiki.
export function fileTiddlers(html: string): Map<string, any> | null {
    const stores = new RegExp(STORE, "g");
    const tiddlers = new Map<string, any>();
    let found = false;
    for (let match = stores.exec(html); match; match = stores.exec(html)) {
        found = true;
        for (const fields of ([] as any[]).concat(JSON.parse(match[1]))) {
            if (fields && fields.title) {
                tiddlers.set(fields.title, new $tw.Tiddler(fields));
            }
        }
    }
    return found ? tiddlers : null;
}

// The wiki's tiddlers as this page last had the file's version: as it was opened, then as each
// save wrote it. TiddlyWiki replaces a tiddler's object at each change: the objects tell what
// this page changed since.
export class Baseline {
    tiddlers: Map<string, any> | null = null;

    // The wiki's content now, or null when it cannot be told: no save ever fails for it.
    snapshot(wiki: TWWiki): Map<string, any> | null {
        try {
            const tiddlers = new Map<string, any>();
            wiki.each((tiddler, title) => {
                if (isContent(title, tiddler)) {
                    tiddlers.set(title, tiddler);
                }
            });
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

// What each side added, changed or deleted since `baseline`, the file's version being `theirs`.
// A change made alike on both sides is no difference.
export function changesSince(baseline: Baseline, wiki: TWWiki, theirs: Map<string, any>): Changes {
    const base = baseline.tiddlers || new Map<string, any>();
    const ours = baseline.snapshot(wiki) || new Map<string, any>();
    const same = (a: any, b: any) => a === b || (!!a && !!b && a.isEqual(b));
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

// No lists: before the file is read, or when it cannot be.
export const NO_CHANGES: Partial<SaverStatus> = { "changed-in-file": "", "changed-on-page": "", "changed-on-both": "" };

// For the status: what each side changed, as TiddlyWiki lists of titles, once `read` gives the
// file. Nothing when it gives none, or the file has no store, e.g. an encrypted wiki: any
// failure leaves the lists out.
export async function describeChanges(baseline: Baseline, wiki: TWWiki, read: () => Promise<Blob | null>): Promise<Partial<SaverStatus>> {
    try {
        const file = await read();
        const theirs = file && baseline.tiddlers && fileTiddlers(await file.text());
        if (!theirs) {
            return {};
        }
        const { file: inFile, page, both } = changesSince(baseline, wiki, theirs);
        const list = (titles: string[]) => $tw.utils.stringifyList(titles);
        return { "changed-in-file": list(inFile), "changed-on-page": list(page), "changed-on-both": list(both) };
    } catch (err) {
        logDebug("Could not tell what changed: %o", err);
        return {};
    }
}

// What each side changed, in the status, for the saver: the base, taken on opening and at
// each save, and the lists, made once for each conflict, as the dialog shows once, so that the
// autosaves during a conflict do not read the file again.
export class ChangeReport {
    readonly baseline = new Baseline();
    // The conflict the lists are for: the state and the file.
    private describedFor: string | null = null;

    constructor(private wiki: TWWiki, private status: () => SaverStatus, private update: (changes: Partial<SaverStatus>) => void) {}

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
        this.describedFor = null;
    }

    // For a conflict the status shows: the lists, once the file is read, unless made already.
    describe(help?: ConflictHelp) {
        const situation = this.situation();
        if (!help || !help.file || this.describedFor === situation) {
            return;
        }
        this.describedFor = situation;
        this.update(NO_CHANGES);
        describeChanges(this.baseline, this.wiki, help.file).then(changes => {
            if (this.situation() === situation) {
                this.update(changes);
            }
        });
    }
}
