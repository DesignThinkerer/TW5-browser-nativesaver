/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/errors.js
type: application/javascript
module-type: library

Errors with a message for the user, and what a failed save needs from them.

\*/
// What a failed save needs from the user, if anything:
// - cancelled: nothing, the user chose not to save;
// - choose: a click to choose the file;
// - allow: a click to give Chrome's permission again;
// - conflict: a decision, because the file was changed elsewhere;
// - declined: nothing, the user said no to a question; the save failed, the location stays;
// - ask: a save, to ask a question that an autosave doesn't ask, or once the user has acted
//   elsewhere, e.g. added the folder again in the loader.
type NeedsUser = "cancelled" | "choose" | "allow" | "conflict" | "declined" | "ask";

// An error whose message is written for the user and shown as is.
export class SaveError extends Error {
    constructor(message: string, public readonly cause?: unknown, public readonly needs?: NeedsUser, public readonly help?: ConflictHelp) {
        super(message);
        this.name = "SaveError";
    }
}

// For a conflict, what the page is next to the file, which decides what the user is told:
// - reload: reloading the page shows the file's version. The page was opened from that file on
//   disk, or a web server serves it from that file.
// - website: the page is a website's own version of the wiki, and the file holds the version the
//   user saved from it before. To carry on, the user opens the file.
export interface ConflictHelp {
    reload: boolean;
    website: boolean;
    // The file as it is now, to tell what changed: null when it is gone.
    file?: () => Promise<Blob | null>;
}

export function errorName(err: unknown): string | undefined {
    return err ? (err as { name?: string }).name : undefined;
}

export function errorText(err: unknown): string {
    const message = err ? (err as { message?: string }).message : undefined;
    return message || String(err);
}

// Turns an error from choosing the file into one that says what happened and what to do.
export function locationError(err: unknown): SaveError {
    if (err instanceof SaveError) {
        return err;
    }
    switch (errorName(err)) {
        case "AbortError":
            return new SaveError("Not saved: no file was chosen.", err, "cancelled");
        case "SecurityError":
            return new SaveError("Choosing where to save the wiki needs a click.", err, "choose");
        default:
            return new SaveError(`Could not open the wiki file: ${errorText(err)}`, err);
    }
}

// The message when the user refused Chrome's permission prompt, or Chrome blocks it.
export function notAllowedMessage(name: string): string {
    return `Your browser did not allow saving to "${name}".`;
}

// The message when the remembered file or folder `name` no longer exists.
export function goneMessage(name?: string): string {
    return name ? `"${name}" was moved or deleted.` : "The wiki file was moved or deleted.";
}
