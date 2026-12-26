/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/put.js
type: application/javascript
module-type: library

Saving the wiki by PUT, where the page's web server takes it: the loader, TiddlyStow, a WebDAV
server. The server holds the wiki's folder: the files beside the wiki go by HTTP too.

\*/
import { logDebug } from "./config";
import { ConflictHelp, SaveError } from "./errors";
import { pageAddress, pageName } from "./page";
import { ConflictCheck, Overwrite, REVISION_SEARCH_BYTES, startRevision, textRevision } from "./conflict";
import { answersDone, etagOf, RedirectError, serverAnswer, serverTakesPut, statusAnd, statusOf } from "./server";
import { SaverStatus } from "./status";
import { BackupPlace, Backups } from "./backups";
import { fetchStorage, fileOf, WikiStorage } from "./storage";

// What the start of the file tells: the server's ETag for it, without the W/ of a weak one, or
// null when it gives none; and the file's revision mark, or null.
interface FileStart {
    etag: string | null;
    revision: string | null;
}

// On such a server, reloading the page shows the file's version.
const HELP: ConflictHelp = { reload: true, website: false };

// The first 64 kB of the answer's body, as text: the revision mark is near the top of the file.
// The rest is not read.
async function readStart(response: Response): Promise<string> {
    const reader = response.body && response.body.getReader();
    if (!reader) {
        return (await response.text()).slice(0, REVISION_SEARCH_BYTES);
    }
    const decoder = new TextDecoder();
    let text = "";
    let ended = false;
    try {
        while (!ended && text.length < REVISION_SEARCH_BYTES) {
            const { value, done } = await reader.read();
            ended = done;
            if (value) {
                text += decoder.decode(value, { stream: true });
            }
        }
    } finally {
        if (!ended) {
            reader.cancel().catch(() => {});
        }
    }
    return text;
}

// The wiki file on a server that takes PUT. The server serialises the saves of the tabs, and
// refuses one over a version it was not told of: no lock, no picker, no permission prompt.
export class ServerWiki {
    // The file's name, for messages.
    readonly name = pageName();
    // The files beside the wiki.
    readonly storage: WikiStorage;
    // The server's ETag for the file as this page last read or wrote it, or null: not known, or
    // none given.
    etag: string | null = null;
    // Whether the server gives ETags, and so checks each save against the version this page
    // knows. Null until the file was read.
    checks: boolean | null = null;
    // Whether this tab has saved the file: the message of a conflict says so.
    private saved = false;
    // The size of the file as this tab last saved it, or as "Combine and save" took it in, in
    // bytes, or null before.
    private size: number | null = null;
    // Where the backups go: beside the wiki, under backups/.
    readonly backupPlace: BackupPlace;
    // The ETag and raw Content-Length of each version current() gave.
    private versions = new WeakMap<File, { etag: string | null, size: number | null }>();
    // The ETag of an external content-only snapshot verified by this tab before its own next write.
    private verifiedEtag: string | null = null;

    constructor(private readonly address: string) {
        this.storage = fetchStorage(address);
        this.backupPlace = { storage: this.storage, wikiFileName: this.name, folderName: "", linked: async () => true };
    }

    private async acceptContentOnly(conflicts: ConflictCheck): Promise<boolean> {
        if (!conflicts.canIgnoreContentChanges()) {
            return false;
        }
        const file = await this.current();
        if (!file || !(await conflicts.isContentOnlyChange(file))) {
            return false;
        }
        this.adopt(file);
        this.verifiedEtag = this.etag;
        await conflicts.adoptVerifiedFile(file);
        return true;
    }

    // On opening the wiki: reads the file, and gives what the status shows. Saves go to the
    // file, so the state is ready, unless `check` and the file has changes this page does not
    // have. Then the ETag is not kept: the next save reads the file again, and finds the
    // conflict too.
    async open(conflicts: ConflictCheck, check: boolean): Promise<Partial<SaverStatus> & { state: SaverStatus["state"] }> {
        const start = await this.start();
        let conflict = check ? conflicts.revisionConflict(this.name, start.revision) : null;
        if (conflict && await this.acceptContentOnly(conflicts)) {
            conflict = null;
        }
        if (!conflict && this.etag === null) {
            this.etag = start.etag;
        }
        // One that the tiddler files may settle soon is left to the check before the first save.
        const shown = conflicts.filesDue ? null : conflict;
        return {
            state: shown ? "conflict" : "ready", file: this.name, remembered: "no", permission: "granted", server: this.checksStatus(),
            ...(shown ? { error: shown, "can-reload": "yes", "website-version": "" } : {})
        };
    }

    // What the status says of the server: whether it checks saves.
    checksStatus(): SaverStatus["server"] {
        return this.checks === false ? "no-checks" : "checks";
    }

    // Reads the start of the file: its ETag and its revision mark. A file that is gone has
    // neither.
    async start(): Promise<FileStart> {
        const response = await window.fetch(this.address, { cache: "no-store" });
        if (response.status === 404) {
            return { etag: null, revision: null };
        }
        if (!response.ok) {
            throw await this.refused(response);
        }
        const etag = etagOf(response);
        this.checks = etag !== null;
        return { etag, revision: await startRevision(await readStart(response)) };
    }

    // Before a save: whether the file is as this page knows it, by its ETag. When it is not,
    // the start of the file is read: a file with this page's mark, rewritten unchanged e.g. by a
    // sync tool, is known again; one with another mark is a conflict. After a save, another
    // size is another content, whatever the mark says: a text editor or a script leaves the mark
    // as it was. A compressed page gives no size: then the whole file is read, where its ETag
    // says that it changed. An answer that is not the file's, such as an error, gives none either.
    // A file that is gone has nothing to lose: the save creates it again. Gives whether the file
    // is as this tab last wrote it.
    async check(conflicts: ConflictCheck): Promise<boolean> {
        const response = await window.fetch(this.address, { method: "HEAD", cache: "no-store" });
        if (response.status === 404) {
            logDebug("The wiki file is gone from the server: the save creates it");
            this.etag = null;
            this.verifiedEtag = null;
            return false;
        }
        const etag = response.ok ? etagOf(response) : null;
        if (etag !== null && etag === this.etag) {
            return !(this.verifiedEtag !== null && etag === this.verifiedEtag);
        }
        if (etag !== null && etag === this.verifiedEtag && conflicts.canIgnoreContentChanges()) {
            this.etag = etag;
            return false;
        }
        const compressed = response.ok && response.headers.get("content-encoding");
        const whole = compressed && etag !== null && this.size !== null ? await this.current() : null;
        const size = whole ? whole.size : response.ok && !compressed ? Number(response.headers.get("content-length")) : 0;
        if (this.size !== null && size && size !== this.size) {
            if (await this.acceptContentOnly(conflicts)) {
                return false;
            }
            logDebug("The wiki file has %o bytes, this tab saved %o", size, this.size);
            throw this.conflict();
        }
        const start = await this.start();
        if (!conflicts.sameRevision(start.revision) && (this.saved || conflicts.revisionConflict(this.name, start.revision))) {
            if (await this.acceptContentOnly(conflicts)) {
                return false;
            }
            throw this.conflict();
        }
        this.etag = start.etag;
        return false;
    }

    // Saves `text` over the file. `ifKnown`: only over the version this page knows, where the
    // server gives ETags; a save that another tab beat to the file is a conflict.
    async save(text: string, ifKnown: boolean): Promise<void> {
        const headers: Record<string, string> = { "content-type": "text/html;charset=UTF-8" };
        if (ifKnown && this.etag !== null) {
            headers["if-match"] = this.etag;
        }
        const response = await window.fetch(this.address, { method: "PUT", headers, body: text });
        if (response.status === 412) {
            throw this.conflict();
        }
        if (!response.ok) {
            throw await this.refused(response);
        }
        if (response.redirected) {
            throw this.sentElsewhere(response.url);
        }
        if (!answersDone(response)) {
            throw new SaveError(`The server did not save "${this.name}" (${statusOf(response)})`);
        }
        const size = new TextEncoder().encode(text).length;
        let etag = etagOf(response);
        if (etag === null) {
            // The answer has none: the file is asked for. An answer that was not the server's,
            // e.g. a login page in front of it, wrote nothing: the file has the ETag it had, or
            // none, and not the size of what was sent. A new ETag is a file that changed,
            // whatever the size: Tiddlyhost gives none for HEAD.
            const head = await window.fetch(this.address, { method: "HEAD", cache: "no-store" }).catch(() => null);
            etag = head && head.ok ? etagOf(head) : null;
            const compressed = head && head.ok && head.headers.get("content-encoding");
            const length = head && head.ok && !compressed ? head.headers.get("content-length") : null;
            if ((etag === null || etag === this.etag) && length && Number(length) !== size) {
                logDebug("After the save, the wiki file has %o bytes, not the %o sent", length, size);
                throw new SaveError(`The server did not save "${this.name}": the file there does not have the size of what was sent`, undefined, "ask");
            }
            if (etag !== null && (compressed || (Number(length) && Number(length) !== size))) {
                // Another version may have come right after the save: the file's mark tells. Without
                // its ETag, the next save finds another size, and stops as a conflict.
                const start = await this.start().catch(() => null);
                etag = start && start.revision === textRevision(text) ? start.etag : null;
            }
        }
        this.saved = true;
        this.verifiedEtag = null;
        this.size = size;
        this.etag = etag;
    }

    // Checks and writes `text` on the server, keeping backups beside the wiki when `keepBackups`.
    async checkAndWrite(text: string, overwrite: Overwrite, conflicts: ConflictCheck, backups: Backups, keepBackups: boolean): Promise<void> {
        const check = conflicts.shouldCheck() && overwrite !== "replace";
        const untouched = check && await this.check(conflicts) && !overwrite;
        const write = async () => {
            try {
                await this.save(text, check);
            } catch (err) {
                if (check && err instanceof SaveError && err.needs === "conflict" && conflicts.canIgnoreContentChanges()) {
                    backups.invalidateKnown();
                    await this.check(conflicts);
                    await this.save(text, check);
                    return;
                }
                throw err;
            }
        };
        if (keepBackups) {
            try {
                await backups.saveWith(this.backupPlace, text, overwrite ? () => this.current() : null, untouched, write);
            } catch (err) {
                // The backup goes first: the user is told of the save.
                throw err instanceof RedirectError ? this.sentElsewhere(err.url) : err;
            }
        } else {
            await write();
        }
        conflicts.saved(text);
    }

    // The file as it is, to keep its version before "Replace": null when it is gone or empty.
    async current(): Promise<File | null> {
        const response = await window.fetch(this.address, { cache: "no-store" });
        if (response.status === 404) {
            return null;
        }
        if (!response.ok) {
            throw new SaveError(`Could not read "${this.name}": ${await serverAnswer(response)}`);
        }
        const content = await response.blob();
        const file = content.size ? fileOf(response, this.name, content) : null;
        if (file) {
            const length = !response.headers.get("content-encoding") ? response.headers.get("content-length") : null;
            this.versions.set(file, { etag: etagOf(response), size: length !== null ? Number(length) : null });
        }
        return file;
    }

    // After "Combine and save" took `file`, as current() gave it, into this page: the next save
    // goes over that version only.
    adopt(file: File) {
        const version = this.versions.get(file);
        this.etag = version ? version.etag : null;
        this.size = version ? version.size : null;
        this.verifiedEtag = null;
    }

    snapshotVersion(): { etag: string | null, size: number | null } {
        return { etag: this.etag, size: this.size };
    }

    // After another synced tab saved the wiki: this tab holds the same content.
    adoptPeer(etag: string | null, size: number | null) {
        this.etag = etag;
        this.size = size;
        this.verifiedEtag = null;
    }

    // E.g. to a login page, once the session ended.
    private sentElsewhere(url: string): SaveError {
        return new SaveError(`The server sent the save of "${this.name}" to another address: ${url}`, undefined, "ask");
    }

    private conflict(): SaveError {
        const message = this.saved
            ? `"${this.name}" was changed elsewhere since this tab last saved it.`
            : `"${this.name}" has changes that this page does not have.`;
        return new SaveError(message, undefined, "conflict", { ...HELP, file: () => this.current() });
    }

    // A save, or the read before it, that the server refused. Its text says what to do, e.g. that
    // Chrome asks again for access to the folder, or that the folder is gone: a save asks again
    // once the user has acted. A server that failed is reported, with its status.
    private async refused(response: Response): Promise<SaveError> {
        if (response.status >= 500) {
            return new SaveError(`The server did not save "${this.name}" (${await statusAnd(response)})`);
        }
        const answer = await serverAnswer(response);
        return new SaveError(/^\d{3}/.test(answer) ? `The server refused the save (${answer}).` : answer, undefined, "ask");
    }
}

let found: Promise<ServerWiki | null> | null = null;

// The wiki file on the page's server, when that server takes PUT, else null. Asked once per
// visit.
export function serverWiki(): Promise<ServerWiki | null> {
    if (!found) {
        found = serverTakesPut().then(takes => (takes ? new ServerWiki(pageAddress()) : null));
    }
    return found;
}
