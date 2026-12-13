/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/switch.js
type: application/javascript
module-type: library

The setting that turns tiddler files on and off, which the user selects, the state the settings
show, "Save to" set to the folder the first time, and whether another sync adaptor has the wiki.

\*/

import { isWikiEncrypted } from "./format";
import { SAVER_SETTINGS, saverSetting } from "./conflicts";
import { readHeadManifest } from "./store";

export const ENABLED_CONFIG = "$:/config/nativesaver-tiddlers/enabled";
export const STATE = "$:/temp/plugins/theophile.dev/nativesaver-tiddlers/state";

// What the settings say: files are written ("yes"), the folder is not reached yet ("wait"), the
// folder has files to load or not ("ask"), the user kept the wiki's version for this visit
// ("keep"), or the wiki stays one file, for its password ("password"), where tiddler files
// cannot be written or listed ("refused"), or beside a tiddlers folder with what only TiddlyWiki
// on Node.js reads ("node", with one such name in the field `file`), or another sync adaptor has
// the wiki ("server").
// Without the tiddler, the wiki was opened with the setting cleared, as the plugin ships it, or
// the plugin is installed and the wiki not reloaded.
export type FilesState = "yes" | "wait" | "ask" | "keep" | "password" | "refused" | "node" | "server";

const OWN_ADAPTOR = "$:/plugins/theophile.dev/nativesaver-tiddlers/adaptor.js";

// Whether the wiki has another sync adaptor to offer TiddlyWiki, which uses the first one it
// finds, whatever the plugin: e.g. TiddlyWeb's, in a wiki that TiddlyWiki on Node.js serves. That
// wiki syncs each tiddler with its server, and this plugin does nothing there.
export function hasOtherSyncAdaptor(): boolean {
    let found = false;
    try {
        const modules = typeof $tw !== "undefined" && $tw.modules;
        if (modules && typeof modules.forEachModuleOfType === "function") {
            modules.forEachModuleOfType("syncadaptor", (title: string, module: any) => {
                found = found || (title !== OWN_ADAPTOR && Boolean(module && module.adaptorClass));
            });
        }
    } catch {
        // A module that does not load offers no sync adaptor.
    }
    return found;
}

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

export function writeState(wiki: any, state: FilesState, file?: string) {
    const said = wiki.getTiddler(STATE);
    if (!said || said.fields.text !== state || said.fields.file !== file) {
        wiki.addTiddler({ title: STATE, text: state, ...(file ? { file } : {}) });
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
