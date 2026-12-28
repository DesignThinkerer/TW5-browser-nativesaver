/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/password.js
type: application/javascript
module-type: startup

Tells the user, once, that the files written before the wiki had a password are not encrypted.

\*/

import { showConflictAlert } from "./conflicts";
import { hasSaver, isWikiEncrypted } from "./format";
import { getStore, readHeadManifest } from "./store";
import { hasOtherSyncAdaptor } from "./switch";

export const name = "nativesaver-tiddlers";
export const platforms = ["browser"];
export const after = ["startup"];
export const synchronous = true;

// In a wiki that was told so. Never deleted: of two open tabs, one that has no password yet would
// undo it in the other.
const TOLD_NOT_ENCRYPTED = "$:/config/nativesaver-tiddlers/told-not-encrypted";
const NOT_ENCRYPTED = 'The wiki has a password: it is saved as one file. The files already in "tiddlers" and "drafts" are not encrypted: they open without it.';

// Whether the wiki has tiddler files, as this page knows. With the setting cleared as it opened,
// only its manifest tells.
function hasFiles(): boolean {
    const store = getStore($tw.wiki);
    if (store) {
        return (["tiddlers", "drafts"] as const).some(folder => store.allTitles(folder).length > 0);
    }
    const manifest = readHeadManifest();
    return Boolean(manifest && !hasOtherSyncAdaptor() && Object.keys(manifest.tiddlers).length + Object.keys(manifest.drafts).length > 0);
}

export function startup() {
    if (!hasSaver) {
        return;
    }
    $tw.wiki.addEventListener("change", (changes: Record<string, unknown>) => {
        if (changes["$:/isEncrypted"] && isWikiEncrypted($tw.wiki) && !$tw.wiki.tiddlerExists(TOLD_NOT_ENCRYPTED) && hasFiles()) {
            $tw.wiki.addTiddler({ title: TOLD_NOT_ENCRYPTED, text: "yes" });
            showConflictAlert($tw.wiki, NOT_ENCRYPTED);
        }
    });
}
