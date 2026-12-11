/*\
title: $:/plugins/theophile.dev/nativesaver-tiddlers/manifest-macro.js
type: application/javascript
module-type: macro

Renders the <script id="nativesaver-tiddlers-manifest"> block into <head> when tiddler-files is
active and unencrypted.

\*/

import { isWikiEncrypted, renderManifestScript } from "./format";
import { getStore } from "./store";

export const name = "nativesaver-tiddlers-manifest";
export const params: any[] = [];

export function run(this: any): string {
    const wiki = (this && this.wiki) || (typeof $tw !== "undefined" && $tw.wiki);
    const store = wiki ? getStore(wiki) : null;
    if (!store || !store.isManifestActive() || isWikiEncrypted(wiki)) {
        return "";
    }
    return renderManifestScript(store.manifest(), wiki);
}
