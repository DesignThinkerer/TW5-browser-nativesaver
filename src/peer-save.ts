/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/peer-save.js
type: application/javascript
module-type: library

What a tab makes of another tab's save: whether it went to this page's file, and whether it
was made with this page's password. TiddlyWiki keeps the password to itself: a tab tells the
others a mark encrypted with its own, which only a tab with the same one can read.

\*/
import type { PeerSaveInfo, TabSaverState } from "./tabs";

declare const $tw: any;

const MARK = "nativesaver";
const ownCrypto = () => typeof $tw !== "undefined" && $tw.crypto && typeof $tw.crypto.hasPassword === "function" ? $tw.crypto : null;

// Whether the save `info` tells of went to the file this page saves to.
export function matchesPeerTarget(info: PeerSaveInfo, current: TabSaverState): boolean {
    if (current.onServer || info.serverVersion !== null) {
        return current.onServer && info.serverVersion !== null;
    }
    if (current.locationFile !== null) {
        return current.locationFile === info.file;
    }
    if (!info.remembered) {
        return false;
    }
    return current.statusFile === "" || (current.remembered && current.statusFile === info.file);
}

// The mark encrypted with this page's password, null without one, and undefined when it cannot
// be told: no save ever fails for it.
export function passwordLock(): string | null | undefined {
    try {
        const crypto = ownCrypto();
        return crypto && crypto.hasPassword() ? crypto.encrypt(MARK) || undefined : null;
    } catch (err) {
        return undefined;
    }
}

// Whether this page's password is the one of `lock`.
function hasPasswordOf(lock: string | null): boolean {
    try {
        const crypto = ownCrypto();
        const has = !!crypto && crypto.hasPassword();
        return lock === null ? !has : has && crypto.decrypt(lock) === MARK;
    } catch (err) {
        return false;
    }
}

// The password the wiki file was last saved with, as this page knows it: its own as it opened.
export class FilePassword {
    private lock = passwordLock();

    // This page saved with `lock`.
    saved(lock: string | null | undefined) {
        this.lock = lock;
    }

    // Another tab saved with `lock`: whether that tab changed the password and this page still
    // has the one before, so that its next save would put it back. A page whose own password
    // changed since is not in that case: its next save is the change. Nothing is concluded
    // without a lock, as a tab with an older version of the plugin sends none.
    changedElsewhere(lock: string | null | undefined): boolean {
        if (lock === undefined) {
            return false;
        }
        const stale = this.lock !== undefined && !hasPasswordOf(lock) && hasPasswordOf(this.lock);
        this.lock = lock;
        return stale;
    }
}
