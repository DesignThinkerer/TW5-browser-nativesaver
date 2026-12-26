/*\
title: $:/plugins/theophile.dev/nativesaver-files/startup.js
type: application/javascript
module-type: startup

Starts File Uploads when the files beside the wiki can be written, in the folder of the settings,
and tells the settings whether they can. Tells the user that these files are not encrypted, in a
wiki with a password.

\*/
import { canMove, forgetNotMoved, isPeerChange, name as UPLOADER } from "./uploader";
import { askPutBack, forgetFound, hasFiles, hasPassword, listUnused, putBack } from "./files";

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
const NOT_ENCRYPTED = "The files beside the wiki are not encrypted: they open without its password. To put them back into the wiki, see the settings of [[Native Saver Companion|$:/plugins/theophile.dev/nativesaver-files]].";
// In a wiki that was told so: not told again at its next opening.
const TOLD_NOT_ENCRYPTED = "$:/config/nativesaver-files/told-not-encrypted";
// A filter that gives `titles`: File Uploads runs what it is sent as one. A title with both kinds
// of quotes and a "]" cannot be written in a filter, and is left out: it would stop the others.
const filterOf = (titles: string[]) => titles
    .map(title => title.indexOf('"') < 0 ? `"${title}"` : title.indexOf("'") < 0 ? `'${title}'` : title.indexOf("]") < 0 ? `[[${title}]]` : "")
    .filter(Boolean).join(" ");
// How long the wiki is left alone before a look: changes come in bursts, e.g. while typing.
const DELAY_MS = 300;

// File Uploads sends files when the wiki changes, whether or not they can be written: an
// uploader that cannot write gets an alert at every change, or a loop if it keeps quiet. So its
// automatic mode is off, by this plugin's shadow of $:/config/fileUploads/uploadsEnabled, and
// this sends it the tiddlers of its own filter, only when the files beside the wiki can be
// written: in the wiki's folder, or by PUT on the server that saves the wiki, when it takes files
// in the folder of the settings.
export function startup() {
    // The tiddlers already sent, with the change they had then. One whose file could not be
    // moved is not sent again at every change of the wiki, nor at each save: only when it
    // changes, when the wiki file or the files' folder does, when files can be moved again
    // (access allowed, the server reached), or on "Try again" in the settings.
    const sent = new Map<string, number>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let looking = false;
    // The last answer of canMove(), and the question under way: a look waits for it.
    let canNow = "";
    let telling: Promise<void> = Promise.resolve();

    const look = async () => {
        const handler = $tw.uploadHandler;
        if (looking || !handler || handler.isDirty() || !$tw.rootWidget) {
            return;
        }
        if ($tw.wiki.getTiddlerText(ENABLED_CONFIG, "yes").trim() !== "yes" || $tw.wiki.getTiddlerText(UPLOADER_CONFIG, "").trim() !== UPLOADER) {
            return;
        }
        looking = true;
        try {
            await telling;
            const wanted: string[] = $tw.wiki.filterTiddlers($tw.wiki.getTiddlerText(FILTER_CONFIG, ""), $tw.rootWidget);
            // The settings list a file that was not moved while its tiddler still waits.
            forgetNotMoved(title => wanted.indexOf(title) < 0);
            const waiting = wanted.filter(title => sent.get(title) !== $tw.wiki.getChangeCount(title));
            if (waiting.length && await canMove() === "yes" && !handler.isDirty()) {
                for (const title of waiting) {
                    sent.set(title, $tw.wiki.getChangeCount(title));
                }
                $tw.rootWidget.dispatchEvent({ type: "tm-upload-tiddlers", param: filterOf(waiting) });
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
        if (ask !== asked) {
            return;
        }
        if (text === "yes" && canNow !== "yes") {
            sent.clear();
        }
        canNow = text;
        if ($tw.wiki.getTiddlerText(CAN_MOVE) !== text) {
            $tw.wiki.addTiddler({ title: CAN_MOVE, text });
        }
    };

    const tellNotEncrypted = () => {
        if (hasPassword() && !$tw.wiki.tiddlerExists(TOLD_NOT_ENCRYPTED) && hasFiles()) {
            $tw.wiki.addTiddler({ title: TOLD_NOT_ENCRYPTED, text: "yes" });
            new $tw.utils.Logger(name).alert(NOT_ENCRYPTED);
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
    $tw.rootWidget.addEventListener("nsf-try-again", () => {
        sent.clear();
        look();
        return false;
    });

    $tw.wiki.addEventListener("change", (changes: Record<string, unknown>) => {
        if (changes[SAVER_STATUS] || changes[FOLDER_CONFIG]) {
            telling = tell().catch(err => console.error(err));
        }
        if ((changes[SAVER_STATUS] && wikiFile() !== foundFor) || changes[FOLDER_CONFIG]) {
            foundFor = wikiFile();
            forgetFound();
            sent.clear();
            forgetNotMoved();
        }
        // The tab where the image was added moves it: two would write two files, or fail.
        for (const title of Object.keys(changes).filter(isPeerChange)) {
            sent.set(title, $tw.wiki.getChangeCount(title));
        }
        clearTimeout(timer);
        timer = setTimeout(() => {
            tellNotEncrypted();
            look();
        }, DELAY_MS);
    });
}
