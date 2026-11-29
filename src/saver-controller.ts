/*\
title: $:/plugins/slaymaker1907/browser-nativesaver/saver-controller.js
type: application/javascript
module-type: widget

Provides a message catcher for manipulating the native saver.

\*/
"use strict";
const Widget: {new(): IWidget} = require("$:/core/modules/widgets/widget.js").widget;
const Saver: any = require("$:/plugins/slaymaker1907/browser-nativesaver/saver.js");
declare class IWidget {
	protected parentDomNode: IWidget;
	initialise(node: ParseTreeNode, options: WidgetOptions): void;
	render(parent: IWidget, nextSibling: IWidget): void;
	addEventListener(type: string, handler: (this: this, event: any) => boolean): void;
	refreshSelf(): void; // Seems to refresh underlying stuff for widget.
	computeAttributes(): {[attrName: string]: any};
	execute(): void;
	renderChildren(parent: IWidget, nextSibling: IWidget): void;
	makeChildWidgets(): void;
	refresh(changedTiddlers: any): boolean; // Return true if changed.
	refreshSelf(): void;
	refreshChildren(changedTiddlers: any): boolean; // Return true if changed.
}

interface ParseTreeNode {
}
interface WidgetOptions {
}
interface EventListener {
	type: string;
	handler: string;
}

// declare const module: {exports: any};
declare const require: (name: string) => any;
// declare const require: (name: "$:/core/modules/widgets/widget.js") => {widget: {new(): IWidget}}
// 	| ((name: "$:/plugins/slaymaker1907/browser-nativesaver/saver.js") => {widget: {new(): IWidget}});

// Messages and what they ask the saver to do. "ns-reset-file-saver" is the name used up to 0.9.
const ACTIONS: {[message: string]: (saver: any) => void} = {
	"ns-forget-file": saver => saver.reset(),
	"ns-choose-file": saver => saver.chooseFile(),
	"ns-allow-access": saver => saver.allowAccess(),
	"ns-overwrite": saver => saver.overwrite(),
	"ns-reset-file-saver": saver => saver.reset()
};

function isObjectEmpty(obj: {[attrName: string]: any}): boolean {
	for (let _key in obj) {
		return false;
	}

	return true;
}

class SaverControllerWidget extends Widget {
	constructor(parseTreeNode: ParseTreeNode, options: WidgetOptions) {
		super();
		this.initialise(parseTreeNode, options);
	}

	render(parent: IWidget, nextSibling: IWidget) {
		this.parentDomNode = parent;
		this.computeAttributes();
		this.execute();

		// Buttons in the settings and the dialog send these messages. There is no saver when
		// the plugin is off or the browser lacks the File System Access API.
		for (const [message, action] of Object.entries(ACTIONS)) {
			this.addEventListener(message, () => {
				const saver = Saver.getCurrentSaver();
				if (saver) {
					action(saver);
				}
				return false;
			});
		}

		// Only needed for listeners
		this.renderChildren(parent, nextSibling);
	}

	execute() {
		// Compute internal state here
		// this.actionMessage = this.getAttribute("$message");
		this.makeChildWidgets();
	}

	refresh(changedTiddlers: any) {
		const changed = this.computeAttributes();

		if (!isObjectEmpty(changed)) {
			this.refreshSelf();
			return true;
		} else {
			return this.refreshChildren(changedTiddlers);
		}
	}
}

module.exports ={
	nativesavercontroller: SaverControllerWidget
};
