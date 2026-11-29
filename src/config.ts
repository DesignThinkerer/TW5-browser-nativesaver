/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/config.js
type: application/javascript
module-type: library

The plugin's settings, as the saver reads them, and its debug log.

\*/
export enum SaverStyle {
    SingleFileVersionBackup = "single-file-version-backup",
    SingleFile = "single-file"
}

interface Tiddler {
    // Always returns a string, but may be blank.
    getFieldString(field: string): string;
}

export interface TWWiki {
    getTiddler(name: string): Tiddler|undefined;
    addTiddler(tiddler: any): void;
    deleteTiddler(title: string): void;
}

export const PLUGIN_NAME = "slaymaker1907/browser-nativesaver";
const BASE_TIDDLER_PATH = `$:/plugins/${PLUGIN_NAME}`;
const PLUGIN_SETTINGS_DATA = `${BASE_TIDDLER_PATH}/settings-data`
const ENABLE_LOGGING_FIELD = "enable-logging?";
const ENABLE_SAVER_FIELD = "enable-saver?";
export const CHECK_CONSISTENCY_FIELD = "check-consistency?";
const SAVER_STYLE_FIELD = "save-style";
export const ALLOW_INDEXED_DB_FIELD = "allow-indexedDB?";
export const WIKI_FILENAME_FIELD = "wiki-file-name";
export const SHOW_WELCOME_MODAL_FIELD = "show-welcome-modal?";
export const YES = "yes";
export const UNIQUE_PLUGIN_ID = "QqiTNHy4qkN9TtIYbd5i";

// A field of the plugin's settings tiddler; "" when it is not set.
export function setting(wiki: TWWiki, field: string): string {
    return wiki.getTiddler(PLUGIN_SETTINGS_DATA)!.getFieldString(field);
}

// Debug messages go to the console while "enable-logging?" is on; the setting is read again at
// each save.
export let logDebug: (...data: unknown[]) => void = () => {};

export const setupLogging = (wiki: TWWiki) => {
    logDebug = setting(wiki, ENABLE_LOGGING_FIELD) === YES ? console.log : () => {};
};

export const isEnabled = (wiki: TWWiki) => setting(wiki, ENABLE_SAVER_FIELD) === YES;

// "One file", unless the setting says "One file, with backups".
export function getSaverStyle(wiki: TWWiki): SaverStyle {
    return setting(wiki, SAVER_STYLE_FIELD) === SaverStyle.SingleFileVersionBackup ? SaverStyle.SingleFileVersionBackup : SaverStyle.SingleFile;
}
