/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/switch.js
type: application/javascript
module-type: library

Turning tiddler files on and off: the setting, the state the settings show, "Save to" set to the
folder the first time, and the edits not yet in their files when they are turned off.

\*/

import { isWikiEncrypted, tiddlerGroup } from "./format";
import { SAVER_SETTINGS, saverSetting } from "./conflicts";
import { getSyncer, hasUnsyncedLocalChange } from "./store";

export const ENABLED_CONFIG = "$:/config/nativesaver-tiddlers/enabled";
export const STATE = "$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state";

// What the settings say: files are written ("yes"), the folder is not reached yet ("wait"), the
// wiki stays one file, for its password ("password") or where tiddler files cannot be written
// or listed ("refused"), or the setting was cleared in this page ("off"). Without the tiddler, the
// page was opened with the setting cleared, or the plugin is installed and the wiki not reloaded.
export type FilesState = "yes" | "wait" | "password" | "refused" | "off";

export function isPluginEnabled(wiki: any): boolean {
    return !wiki || wiki.getTiddlerText(ENABLED_CONFIG, "yes").trim() !== "no";
}

export function writeState(wiki: any, state: FilesState) {
    if (wiki.getTiddlerText(STATE) !== state) {
        wiki.addTiddler({ title: STATE, text: state });
    }
}

// Tiddler files need the wiki's folder. A wiki that never had them, and saves to its file, is set
// to save to its folder: the dialog then asks for the folder.
export function saveToFolder(wiki: any) {
    const canPick = typeof window !== "undefined" && typeof (window as any).showDirectoryPicker === "function";
    if (!canPick || isWikiEncrypted(wiki) || saverSetting(wiki, "enable-saver?", "yes") !== "yes") {
        return;
    }
    if (saverSetting(wiki, "save-style", "single-file") === "single-file") {
        wiki.addTiddler(new $tw.Tiddler(wiki.getTiddler(SAVER_SETTINGS), { title: SAVER_SETTINGS, "save-style": "single-file-folder" }));
    }
}

// The content tiddlers and drafts the syncer has not passed on yet, and those it still has to
// delete.
export function pendingChanges(wiki: any): { saves: any[], deletes: string[] } {
    const syncer = getSyncer(wiki);
    const saves: any[] = [];
    const lookup = (name: string) => wiki.getTiddler(name);
    wiki.each((tiddler: any, title: string) => {
        const group = tiddlerGroup(tiddler, lookup);
        if ((group === "content" || group === "draft") && hasUnsyncedLocalChange(wiki, title)) {
            saves.push(tiddler);
        }
    });
    const known: string[] = syncer && syncer.tiddlerInfo ? Object.keys(syncer.tiddlerInfo) : [];
    return { saves, deletes: known.filter(title => !wiki.tiddlerExists(title)) };
}
