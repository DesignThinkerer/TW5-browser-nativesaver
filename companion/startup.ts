/*\
title: $:/plugins/theophile.dev/nativesaver-files/startup.js
type: application/javascript
module-type: startup

Starts File Uploads when the wiki's folder can be written to, and tells the settings whether it can.

\*/
import { name as UPLOADER, wikiFolder } from "./uploader";

export const name = "nativesaver-files";
export const platforms = ["browser"];
export const after = ["startup"];
export const synchronous = true;

const ENABLED_CONFIG = "$:/config/nativesaver-files/enabled";
const UPLOADER_CONFIG = "$:/config/fileUploader";
const FILTER_CONFIG = "$:/config/fileUploadFilter";
const SAVER_STATUS = "$:/temp/plugins/slaymaker1907/browser-nativesaver/status";
// "yes" when files can be moved, else "no": the settings say so.
const CAN_MOVE = "$:/temp/plugins/theophile.dev/nativesaver-files/can-move";
// How long the wiki is left alone before a look: changes come in bursts, e.g. while typing.
const DELAY_MS = 300;

// File Uploads sends files when the wiki changes, whether or not they can be written: an
// uploader that cannot write gets an alert at every change, or a loop if it keeps quiet. So its
// automatic mode stays off, and this sends it the tiddlers of its own filter, only when the
// wiki's folder can be written to.
export function startup() {
    // The tiddlers already sent, with the change they had then. One that File Uploads could not
    // move is not sent again at every change of the wiki: only when it changes, or when the
    // saver's status does (another folder, access allowed).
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
            if (await wikiFolder() && !handler.isDirty()) {
                for (const title of waiting) {
                    sent.set(title, $tw.wiki.getChangeCount(title));
                }
                $tw.rootWidget.dispatchEvent({ type: "tm-upload-tiddlers", param: $tw.utils.stringifyList(waiting) });
            }
        } finally {
            looking = false;
        }
    };

    const tell = async () => {
        const text = await wikiFolder() ? "yes" : "no";
        if ($tw.wiki.getTiddlerText(CAN_MOVE) !== text) {
            $tw.wiki.addTiddler({ title: CAN_MOVE, text });
        }
    };

    $tw.wiki.addEventListener("change", (changes: Record<string, unknown>) => {
        if (changes[SAVER_STATUS]) {
            sent.clear();
            tell();
        }
        clearTimeout(timer);
        timer = setTimeout(look, DELAY_MS);
    });
}
