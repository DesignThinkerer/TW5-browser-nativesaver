/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/backup-copy.js
type: application/javascript
module-type: saver

In a backup opened in a tab over http(s): takes the saves, so that TiddlyWiki's other savers do
not save the copy over the backup, as its saver for http(s) does where the server takes PUT at
every address, e.g. a WebDAV server. The saves after edits save nothing, and the save button
downloads the copy, with TiddlyWiki's own download saver.

\*/
import { isBackupCopy } from "./backups";
import { SaverCapability, SaverHandler, SaverInfo, TWSaver, TWSaverCB } from "./config";

// A saver of TiddlyWiki's, as its handler holds them once they are created.
interface OtherSaver {
    info?: { name?: string };
    save(text: string, method: string, callback: TWSaverCB, options?: unknown): boolean;
}
type Handler = SaverHandler & { savers?: OtherSaver[] };

class BackupCopySaver implements TWSaver {
    // Asked before TiddlyWiki's own savers, as the plugin's saver is.
    public info: SaverInfo = {
        name: "nativesaver-backup-copy",
        priority: 100000,
        capabilities: [SaverCapability.Save, SaverCapability.AutoSave]
    };

    constructor(private readonly handler: Handler | null) {}

    // True in every case: no other saver is asked. Without a call to `callback`, the wiki stays
    // unsaved, as after an edit where TiddlyWiki only downloads.
    save(text: string, method: SaverCapability, callback: TWSaverCB, options?: unknown): boolean {
        if (method === SaverCapability.Save) {
            const download = (this.handler && this.handler.savers || []).find(saver => !!saver.info && saver.info.name === "download");
            if (download) {
                download.save(text, method, callback, options);
            } else {
                callback("This browser cannot download the copy.");
            }
        }
        return true;
    }
}

// The handler that asked, which holds the other savers by the time one saves.
let handler: Handler | null = null;

export const canSave = (asked: Handler) => {
    handler = asked;
    try {
        return isBackupCopy() && /^https?:$/.test(window.location.protocol);
    } catch (err) {
        return false;
    }
};

export const create = () => new BackupCopySaver(handler);
