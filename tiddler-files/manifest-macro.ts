/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/manifest-macro.js
type: application/javascript
module-type: macro

Renders <script id="nativesaver-tiddlers-manifest"> and <script id="nativesaver-tiddlers-open"> into
<head> when tiddler-files is active (or preserving the last disk manifest across saves made by
another browser or saver such as Firefox or Timimi) and unencrypted. Turned off, or where another
sync adaptor has the wiki, only the last manifest stays, so that turning on again checks the
wiki's edits against the files. A backup keeps its mark and its manifest until the user has chosen
between its tiddlers and the newer files. With the setting cleared, a backup has no manifest: once
the setting is selected again, the plugin asks before newer files change the wiki. Without Native
Saver, nothing.

\*/

import { hasOtherSyncAdaptor, isPluginEnabled } from "./switch";
import { BACKUP_MARK, hasSaver, isWikiEncrypted, renderManifestScript, snapshotFingerprint, TiddlerFilesManifest } from "./format";
import { backupMark, isBackup, renderOpenScript } from "./open";
import { getStore, readHeadManifest } from "./store";

export const name = "nativesaver-tiddlers-manifest";
export const params: any[] = [];

export function run(this: any): string {
    const wiki = (this && this.wiki) || (typeof $tw !== "undefined" && $tw.wiki);
    if (!hasSaver || !wiki || isWikiEncrypted(wiki)) {
        return "";
    }
    const enabled = isPluginEnabled(wiki) && !hasOtherSyncAdaptor();
    const asks = enabled && typeof window !== "undefined" && backupMark(window) !== null;
    const store = asks ? null : getStore(wiki);
    if (!asks && !(enabled && store) && typeof window !== "undefined" && isBackup(window)) {
        return "";
    }
    let manifest: TiddlerFilesManifest | null = null;
    if (enabled && store && store.isManifestActive()) {
        const base: TiddlerFilesManifest = { ...store.manifest(), ...(store.filesReached() ? { files: true } : {}) };
        manifest = store.isWikiSynced() ? { ...base, snapshot: snapshotFingerprint(wiki) } : base;
    } else if (store && store.hasPreservedManifest()) {
        manifest = store.manifest();
    } else if (!store) {
        const head = readHeadManifest();
        manifest = head ? { version: 1, tiddlers: head.tiddlers, drafts: head.drafts } : null;
    }
    if (!manifest) {
        return "";
    }
    return (asks ? `${BACKUP_MARK}\n` : "") + renderManifestScript(manifest, wiki) + (enabled ? `\n${renderOpenScript(wiki)}` : "");
}
