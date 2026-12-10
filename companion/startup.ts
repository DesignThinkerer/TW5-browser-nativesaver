/*\
title: $:/plugins/theophile.dev/nativesaver-files/startup.js
type: application/javascript
module-type: startup

Starts File Uploads when the files beside the wiki can be written, in the folder of the settings,
and tells the settings whether they can.

\*/
import { canMove, name as UPLOADER } from "./uploader";
import { askPutBack, forgetFound, listUnused, putBack } from "./files";

export const name = "nativesaver-files";
export const platforms = ["browser"];
export const after = ["startup"];
export const synchronous = true;

const ENABLED_CONFIG = "$:/config/nativesaver-files/enabled";
const UPLOADER_CONFIG = "$:/config/fileUploader";
const FILTER_CONFIG = "$:/config/fileUploadFilter";
const SAVER_STATUS = "$:/temp/plugins/slaymaker1907/browser-nativesaver/status";
// What canMove() gives: "yes", "no", or "folder". The settings say so.
const CAN_MOVE = "$:/temp/plugins/theophile.dev/nativesaver-files/can-move";
const FOLDER_CONFIG = "$:/config/nativesaver-files/folder";
// How long the wiki is left alone before a look: changes come in bursts, e.g. while typing.
const DELAY_MS = 300;

// File Uploads sends files when the wiki changes, whether or not they can be written: an
// uploader that cannot write gets an alert at every change, or a loop if it keeps quiet. So its
// automatic mode is off, by this plugin's shadow of $:/config/fileUploads/uploadsEnabled, and
// this sends it the tiddlers of its own filter, only when the files beside the wiki can be
// written: in the wiki's folder, or by PUT on the server that saves the wiki, when it takes files
// in the folder of the settings.
export function startup() {
    // The tiddlers already sent, with the change they had then. One that File Uploads could not
    // move is not sent again at every change of the wiki: only when it changes, or when the
    // saver's status does (another folder, access allowed, the server reached).
    const sent = new Map<string, number>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let looking = false;

    const look = async () => {
        const handler = $tw.uploadHandler;
        if (looking || !handler || handler.isDirty() || !$tw.rootWidget) {
            return;
        }
        if ($tw.wiki.getTiddlerText(ENABLED_CONFIG, "yes").trim() !== "yes" || $tw.wiki.getTiddlerText(UPLOADER_CONFIG, "").trim() !== UPLOADER) {
            return;
        }
        const waiting: string[] = $tw.wiki.filterTiddlers($tw.wiki.getTiddlerText(FILTER_CONFIG, ""), $tw.rootWidget)
            .filter((title: string) => sent.get(title) !== $tw.wiki.getChangeCount(title));
        if (!waiting.length) {
            return;
        }
        looking = true;
        try {
            if (await canMove() === "yes" && !handler.isDirty()) {
                for (const title of waiting) {
                    sent.set(title, $tw.wiki.getChangeCount(title));
                }
                $tw.rootWidget.dispatchEvent({ type: "tm-upload-tiddlers", param: $tw.utils.stringifyList(waiting) });
            }
        } finally {
            looking = false;
        }
    };

    // The last answer wins: the folder's name changes at each key typed in the settings.
    let asked = 0;
    const tell = async () => {
        const ask = ++asked;
        const text = await canMove();
        if (ask === asked && $tw.wiki.getTiddlerText(CAN_MOVE) !== text) {
            $tw.wiki.addTiddler({ title: CAN_MOVE, text });
        }
    };

    // The wiki file, from the saver's status. What the settings show about the files beside it is
    // forgotten when it changes, or the files' folder does: not at each save.
    const wikiFile = () => ($tw.wiki.getTiddler(SAVER_STATUS) || { fields: {} }).fields.file || "";
    let foundFor = wikiFile();

    // The buttons of the settings.
    $tw.rootWidget.addEventListener("nsf-list-unused", () => {
        listUnused().catch(err => console.error(err));
        return false;
    });
    $tw.rootWidget.addEventListener("nsf-ask-put-back", () => {
        askPutBack().catch(err => console.error(err));
        return false;
    });
    $tw.rootWidget.addEventListener("nsf-put-back", () => {
        putBack().catch(err => console.error(err));
        return false;
    });

    $tw.wiki.addEventListener("change", (changes: Record<string, unknown>) => {
        if (changes[SAVER_STATUS]) {
            sent.clear();
        }
        if (changes[SAVER_STATUS] || changes[FOLDER_CONFIG]) {
            tell();
        }
        if ((changes[SAVER_STATUS] && wikiFile() !== foundFor) || changes[FOLDER_CONFIG]) {
            foundFor = wikiFile();
            forgetFound();
        }
        clearTimeout(timer);
        timer = setTimeout(look, DELAY_MS);
    });
}
