/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/accessible-dialog.js
type: application/javascript
module-type: library

Opens the plugin's dialog, and makes it work as a modal dialog for the keyboard and screen
readers.

\*/
import { logDebug } from "./config";

// TiddlyWiki gives every module its $tw object.
declare const $tw: any;

// Opened when saving needs the user: to choose the file, allow saving again, or resolve a conflict.
const DIALOG_PAGE = "$:/plugins/slaymaker1907/browser-nativesaver/dialog";
// The page's story, for the tiddlers the dialog opens: a modal opened without a click has none.
const STORY = { "tv-story-list": "$:/StoryList", "tv-history-list": "$:/HistoryList" };

// Opens the dialog, unless it is already open. `asked` says whether the user's own action, e.g.
// a click or a save, opened it. A dialog closed by a click stays on screen while it animates
// away: if a save fails meanwhile, it opens once that one has gone, if `stillNeeded` says so then.
export function openDialog(stillNeeded: () => boolean, asked: boolean, retry = true) {
    if (window.document && window.document.querySelector(".tc-nativesaver-dialog")) {
        if (retry) {
            window.setTimeout(() => {
                if (stillNeeded()) {
                    openDialog(stillNeeded, asked, false);
                }
            }, $tw.utils.getAnimationDuration() + 50);
        }
        return;
    }
    $tw.modal.display(DIALOG_PAGE, { variables: STORY });
    try {
        makeDialogAccessible(asked);
    } catch (err) {
        logDebug("Could not set up the dialog for the keyboard: %o", err);
    }
}

// TiddlyWiki's modal is a plain overlay. This gives the plugin's dialog, just opened, what a native
// modal dialog has: it is announced as a dialog, by its title; the focus moves into it and Tab
// keeps it there; Esc closes it; and the focus then goes back to where it was.
let dialogTitles = 0;
export function makeDialogAccessible(asked: boolean) {
    const document = window.document;
    if (!document || typeof document.querySelectorAll !== "function") {
        return;
    }
    const content = Array.from(document.querySelectorAll<HTMLElement>(".tc-modal-wrapper .tc-nativesaver-dialog")).pop();
    const wrapper = content && content.closest(".tc-modal-wrapper");
    const modal = wrapper && wrapper.querySelector(".tc-modal");
    const backdrop = wrapper && wrapper.querySelector<HTMLElement>(".tc-modal-backdrop");
    if (!wrapper || !modal || !backdrop) {
        return;
    }

    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    const title = modal.querySelector(".tc-modal-header h3");
    if (title) {
        title.id = title.id || `tc-nativesaver-dialog-title-${++dialogTitles}`;
        modal.setAttribute("aria-labelledby", title.id);
    }

    const focusable = () => Array.from(modal.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea"))
        .filter(element => !(element as HTMLButtonElement).disabled && element.getClientRects().length > 0);
    // Opened by the user's action, the focus goes to the first action. Opened by itself, e.g. by
    // an autosave, to the text: Enter or Space typed meanwhile acts on nothing, and Tab reaches
    // the actions. The modal slides in from above the window: don't scroll to it.
    const previous = document.activeElement as HTMLElement | null;
    if (!asked) {
        content.tabIndex = -1;
    }
    const first = asked ? modal.querySelector<HTMLElement>(".tc-nativesaver-actions button") || focusable()[0] : content;
    if (first) {
        first.focus({ preventScroll: true });
    }

    let closing = false;
    const onKeyDown = (event: KeyboardEvent) => {
        if (!wrapper.isConnected) {
            stop();
        } else if (event.key === "Escape") {
            // The footer's button closes the modal: "Not now" or "Close".
            const close = wrapper.querySelector<HTMLElement>(".tc-modal-footer button");
            if (close) {
                event.preventDefault();
                event.stopPropagation();
                close.click();
            }
        } else if (event.key === "Tab") {
            const items = focusable();
            const at = items.indexOf(document.activeElement as HTMLElement);
            const wrapTo = event.shiftKey ? (at <= 0 ? items.length - 1 : -1) : (at === -1 || at === items.length - 1 ? 0 : -1);
            if (items.length && wrapTo !== -1) {
                event.preventDefault();
                items[wrapTo].focus();
            }
        }
    };
    // While the modal slides away, its buttons do nothing more: a second click, or a key held
    // down, would close it twice.
    const onClick = (event: Event) => {
        if (closing) {
            event.preventDefault();
            event.stopPropagation();
        }
    };
    // TiddlyWiki fades the backdrop out when the modal closes, however it was closed.
    const observer = new MutationObserver(() => {
        if (!closing && backdrop.style.opacity === "0") {
            closing = true;
            stop();
            if (previous && previous !== document.body && previous.isConnected && typeof previous.focus === "function") {
                previous.focus({ preventScroll: true });
            }
        }
    });
    const stop = () => {
        document.removeEventListener("keydown", onKeyDown, true);
        observer.disconnect();
    };
    document.addEventListener("keydown", onKeyDown, true);
    wrapper.addEventListener("click", onClick, true);
    observer.observe(backdrop, { attributes: true, attributeFilter: ["style"] });
}
