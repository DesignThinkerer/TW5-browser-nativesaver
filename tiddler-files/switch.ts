/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/switch.js
type: application/javascript
module-type: library

The setting that turns tiddler files on and off, which the user selects, the state the settings
show, and "Save to" set to the folder the first time.

\*/

import { isWikiEncrypted } from "./format";
import { SAVER_SETTINGS, saverSetting } from "./conflicts";
import { readHeadManifest } from "./store";

export const ENABLED_CONFIG = "$:/config/nativesaver-tiddlers/enabled";
export const STATE = "$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state";

// What the settings say: files are written ("yes"), the folder is not reached yet ("wait"), the
// folder has files to load or not ("ask"), the user kept the wiki's version for this visit
// ("keep"), or the wiki stays one file, for its password ("password") or where tiddler files
// cannot be written or listed ("refused"). Without the tiddler, the wiki was opened with the
// setting cleared, as the plugin ships it, or the plugin is installed and the wiki not reloaded.
export type FilesState = "yes" | "wait" | "ask" | "keep" | "password" | "refused";

// The plugin ships the setting cleared: the user selects it. Up to 0.49.2 the plugin started once
// installed, with no tiddler for its setting: such a wiki has its manifest in the page, and goes on.
export function isPluginEnabled(wiki: any): boolean {
    if (!wiki) {
        return false;
    }
    return wiki.tiddlerExists(ENABLED_CONFIG) ? wiki.getTiddlerText(ENABLED_CONFIG, "").trim() === "yes" : Boolean(readHeadManifest());
}

// Writes the setting of such a wiki, so that its settings show it selected.
export function keepSelected(wiki: any) {
    if (!wiki.tiddlerExists(ENABLED_CONFIG)) {
        wiki.addTiddler({ title: ENABLED_CONFIG, text: "yes" });
    }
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
