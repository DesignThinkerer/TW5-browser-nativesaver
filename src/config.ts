/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/config.js
type: application/javascript
module-type: library

The plugin's settings, as the saver reads them, and its debug log.

\*/
declare const $tw: any;

// One file, or the folder that holds it, with or without backups.
export enum SaverStyle {
    SingleFileVersionBackup = "single-file-version-backup",
    SingleFileFolder = "single-file-folder",
    SingleFile = "single-file"
}

// Whether saves go through the wiki's folder.
export const usesFolder = (style: SaverStyle) => style !== SaverStyle.SingleFile;

interface Tiddler {
    fields: Record<string, unknown>;
    // Always returns a string, but may be blank.
    getFieldString(field: string): string;
    getFieldStrings(): Record<string, string>;
}

export interface TWWiki {
    // The wiki's own tiddler, else a plugin's shadow tiddler.
    getTiddler(name: string): Tiddler|undefined;
    // Whether the wiki has a tiddler of its own.
    tiddlerExists(title: string): boolean;
    // A tiddler of a plugin, as the plugin ships it.
    getSubTiddler(plugin: string, title: string): Tiddler|null;
    addTiddler(tiddler: any): void;
    deleteTiddler(title: string): void;
    addEventListener(type: "change", listener: (changes: Record<string, unknown>) => void): void;
    removeEventListener?(type: "change", listener: (changes: Record<string, unknown>) => void): void;
    // Each tiddler, but not the shadow tiddlers of plugins.
    each(callback: (tiddler: any, title: string) => void): void;
    filterTiddlers(filter: string): string[];
    parseTiddler(title: string): { tree: any[] } | null;
}

// What TiddlyWiki asks of a saver, and gives it.
export enum SaverCapability {
    Save = "save",
    AutoSave = "autosave"
}

export interface SaverInfo {
    name: string;
    priority: number;
    capabilities: SaverCapability[]
}

export type TWSaverCB = (err: string|null, info?: string) => void;

export interface TWSaver {
    info: SaverInfo;
    save(text: string, method: SaverCapability, callback: TWSaverCB): boolean;
}

export interface SaverHandler {
    wiki: TWWiki;
}

// Calls each action when its message reaches TiddlyWiki's root widget, as TiddlyWiki's own
// messages do, from the page or a modal. The message stops there.
export function onMessages(actions: {[message: string]: () => unknown}) {
    for (const [message, action] of Object.entries(actions)) {
        $tw.rootWidget.addEventListener(message, () => {
            // Choosing a file and allowing access wait for the user's answer.
            Promise.resolve(action()).catch(err => console.error("browser-nativesaver:", err));
            return false;
        });
    }
}

export const PLUGIN_NAME = "slaymaker1907/browser-nativesaver";
const BASE_TIDDLER_PATH = `$:/plugins/${PLUGIN_NAME}`;
export const PLUGIN_SETTINGS_DATA = `${BASE_TIDDLER_PATH}/settings-data`
const ENABLE_LOGGING_FIELD = "enable-logging?";
export const ENABLE_SAVER_FIELD = "enable-saver?";
export const CHECK_CONSISTENCY_FIELD = "check-consistency?";
export const SYNC_TABS_FIELD = "sync-tabs?";
export const SAVER_STYLE_FIELD = "save-style";
export const ALLOW_INDEXED_DB_FIELD = "allow-indexedDB?";
export const WIKI_FILENAME_FIELD = "wiki-file-name";
export const SHOW_WELCOME_MODAL_FIELD = "show-welcome-modal?";
export const YES = "yes";
export const UNIQUE_PLUGIN_ID = "QqiTNHy4qkN9TtIYbd5i";

// `name`, or "" when it is empty, names no file in the folder (it has / or \), or does not end
// with .html or .htm.
export function wikiFileNameOf(name: string): string {
    return /[\/\\]/.test(name) || !/\.html?$/i.test(name) ? "" : name;
}

// "Wiki filename", when it names a wiki file.
export function wikiFileNameSetting(wiki: TWWiki): string {
    return wikiFileNameOf(setting(wiki, WIKI_FILENAME_FIELD).trim());
}

// A field of the plugin's settings tiddler. A settings tiddler of the wiki's own replaces the
// plugin's whole, and may leave out some settings: those take the plugin's value, as the
// settings page shows them. One it holds is its own, even empty.
export function setting(wiki: TWWiki, field: string): string {
    const own = wiki.getTiddler(PLUGIN_SETTINGS_DATA);
    if (own && Object.prototype.hasOwnProperty.call(own.fields, field)) {
        return own.getFieldString(field);
    }
    const shipped = wiki.getSubTiddler(BASE_TIDDLER_PATH, PLUGIN_SETTINGS_DATA);
    return shipped ? shipped.getFieldString(field) : "";
}

// Calls `changed` each time the setting `field` changes, whatever changes it.
export function onSettingChange(wiki: TWWiki, field: string, changed: () => void) {
    let value = setting(wiki, field);
    wiki.addEventListener("change", changes => {
        if (changes[PLUGIN_SETTINGS_DATA] && setting(wiki, field) !== value) {
            value = setting(wiki, field);
            changed();
        }
    });
}

// Debug messages go to the console while "enable-logging?" is on; the setting is read again at
// each save.
export let logDebug: (...data: unknown[]) => void = () => {};

export const setupLogging = (wiki: TWWiki) => {
    logDebug = setting(wiki, ENABLE_LOGGING_FIELD) === YES ? console.log : () => {};
};

export const isEnabled = (wiki: TWWiki) => setting(wiki, ENABLE_SAVER_FIELD) === YES;

// "One file", unless the setting names the folder, with or without backups.
export function getSaverStyle(wiki: TWWiki): SaverStyle {
    const style = setting(wiki, SAVER_STYLE_FIELD);
    return style === SaverStyle.SingleFileVersionBackup || style === SaverStyle.SingleFileFolder ? style : SaverStyle.SingleFile;
}

export function setSaverStyle(wiki: TWWiki, style: SaverStyle) {
    const shipped = wiki.getSubTiddler(BASE_TIDDLER_PATH, PLUGIN_SETTINGS_DATA);
    const own = wiki.getTiddler(PLUGIN_SETTINGS_DATA);
    const fields = { ...(shipped ? shipped.fields : {}), ...(own ? own.fields : {}), title: PLUGIN_SETTINGS_DATA, [SAVER_STYLE_FIELD]: style };
    wiki.addTiddler(typeof $tw !== "undefined" && $tw && typeof $tw.Tiddler === "function" ? new $tw.Tiddler(fields) : fields);
}
