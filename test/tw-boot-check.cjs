// Boot a real TiddlyWiki (from the tiddlywiki npm package, or the one named by
// TIDDLYWIKI_PACKAGE) on a wiki folder and print, as JSON, what it made of the plugin. Run in its
// own process: TiddlyWiki sets globals.
// Usage: node test/tw-boot-check.cjs WIKI_FOLDER [VARIANTS_JSON]
// VARIANTS_JSON lists {name, status, settings, tiddlers} objects: for each, the status tiddler is
// set to `status`, the settings and extra tiddlers are added, and the settings page and the dialog
// are rendered again, as text.
const wikiFolder = process.argv[2];
const variantsFile = process.argv[3];
const $tw = require(process.env.TIDDLYWIKI_PACKAGE || 'tiddlywiki').TiddlyWiki();
$tw.boot.argv = [wikiFolder];
$tw.boot.boot(() => {
	const P = '$:/plugins/slaymaker1907/browser-nativesaver';
	const fromPlugin = type => Object.keys($tw.modules.types[type] || {}).filter(title => title.startsWith(P + '/'));
	const render = title => {
		const html = $tw.wiki.renderTiddler('text/html', title);
		return { length: html.length, undefinedWidget: /Undefined widget/.test(html), html };
	};
	const plugin = $tw.wiki.getTiddler(P);
	const result = {
		tiddlywikiVersion: $tw.version,
		pluginVersion: plugin ? plugin.fields.version : null,
		pluginList: plugin ? plugin.fields.list : null,
		savers: fromPlugin('saver'),
		libraries: fromPlugin('library'),
		widgets: fromPlugin('widget'),
		syncadaptors: fromPlugin('syncadaptor'),
		saverExports: Object.keys($tw.modules.execute(P + '/saver.js')),
		pluginLibraries: $tw.wiki.filterTiddlers('[all[shadows+tiddlers]tag[$:/tags/PluginLibrary]]').filter(title => title.startsWith(P + '/')),
		shadowTiddlers: $tw.wiki.allShadowTitles().filter(title => title.startsWith(P + '/')).sort(),
		settings: render(P + '/settings'),
		dialog: render(P + '/dialog'),
		readme: render(P + '/readme'),
		variants: {}
	};
	// The start of the saved wiki, rendered twice by TiddlyWiki's own save template.
	const savedHead = () => $tw.wiki.renderTiddler('text/plain', '$:/core/save/all').slice(0, 4096);
	const firstSave = savedHead();
	for (const until = Date.now() + 5; Date.now() < until;) {}
	result.savedHeads = [firstSave, savedHead()];
	const markTiddlers = $tw.wiki.filterTiddlers('[all[shadows+tiddlers]tag[$:/tags/RawMarkupWikified/TopHead]prefix[' + P + '/]]');
	result.markTiddler = markTiddlers.length ? $tw.wiki.getTiddler(markTiddlers[0]).fields : null;
	// The same with another TopHead tiddler whose title sorts before the mark's.
	$tw.wiki.addTiddler({ title: '$:/aaa/head', tags: '$:/tags/RawMarkupWikified/TopHead', text: '\\rules only macrocallinline\n<meta name="aaa-first">' });
	result.savedHeadWithOther = savedHead();
	$tw.wiki.deleteTiddler('$:/aaa/head');
	// The plugin page's settings tab, rendered with TiddlyWiki's own tab template.
	const tabHtml = $tw.wiki.renderText('text/html', 'text/vnd.tiddlywiki',
		'<$tiddler tiddler="' + P + '">\n\n<$vars currentTab="settings">\n\n<$transclude tiddler="$:/core/ui/PluginInfo" mode="block"/>\n\n</$vars>\n\n</$tiddler>\n');
	result.settingsTab = { html: tabHtml, undefinedWidget: /Undefined widget/.test(tabHtml) };
	const text = html => html.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
	const buttons = html => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map(match => text(match[1]));
	const renderField = (title, field) => {
		const tiddler = $tw.wiki.getTiddler(title);
		return tiddler && tiddler.fields[field] ? $tw.wiki.renderText('text/html', 'text/vnd.tiddlywiki', tiddler.fields[field]) : '';
	};
	const stylesheets = $tw.wiki.filterTiddlers('[all[shadows+tiddlers]tag[$:/tags/Stylesheet]prefix[' + P + '/]]');
	if (stylesheets.length) {
		result.stylesheet = {
			text: $tw.wiki.getTiddlerText(stylesheets[0]),
			css: $tw.wiki.renderTiddler('text/plain', stylesheets[0])
		};
	}
	const variants = variantsFile ? JSON.parse(require('fs').readFileSync(variantsFile, 'utf8')) : [];
	const defaultSettings = $tw.wiki.getTiddler(P + '/settings-data');
	const links = html => [...html.matchAll(/<a ([^>]*)>([\s\S]*?)<\/a>/g)].map(match => ({
		href: (/href="([^"]*)"/.exec(match[1]) || [])[1] || '',
		target: (/target="([^"]*)"/.exec(match[1]) || [])[1] || '',
		rel: (/rel="([^"]*)"/.exec(match[1]) || [])[1] || '',
		title: (/title="([^"]*)"/.exec(match[1]) || [])[1] || '',
		text: text(match[2])
	}));
	for (const { name, status, settings, tiddlers } of variants) {
		$tw.wiki.addTiddler(new $tw.Tiddler({ title: '$:/temp/plugins/slaymaker1907/browser-nativesaver/status' }, status));
		$tw.wiki.addTiddler(new $tw.Tiddler(defaultSettings, settings || {}));
		for (const fields of tiddlers || []) {
			$tw.wiki.addTiddler(new $tw.Tiddler(fields));
		}
		// As on a page, where TiddlyWiki's global macros are in reach.
		const settingsHtml = $tw.wiki.renderText('text/html', 'text/vnd.tiddlywiki',
			'<$importvariables filter="[all[shadows+tiddlers]tag[$:/tags/Macro]!has[draft.of]]">\n\n<$transclude tiddler="' + P + '/settings" mode="block"/>\n\n</$importvariables>\n');
		const dialogHtml = $tw.wiki.renderTiddler('text/html', P + '/dialog');
		// As another plugin shows it, outside the saver's settings.
		const folderHtml = $tw.wiki.renderText('text/html', 'text/vnd.tiddlywiki', '{{' + P + '/ui/folder}}');
		const titleHtml = renderField(P + '/dialog', 'subtitle');
		const footerHtml = renderField(P + '/dialog', 'footer');
		result.variants[name] = {
			settings: text(settingsHtml),
			settingsButtons: buttons(settingsHtml),
			settingsLinks: links(settingsHtml),
			settingsHtml,
			settingsUndefinedWidget: /Undefined widget/.test(settingsHtml),
			dialogTitle: text(titleHtml),
			dialog: text(dialogHtml),
			dialogHtml,
			dialogButtons: buttons(dialogHtml).concat(buttons(footerHtml)),
			dialogFooter: text(footerHtml),
			folder: text(folderHtml),
			folderButtons: buttons(folderHtml),
			folderUndefinedWidget: /Undefined widget/.test(folderHtml) || !folderHtml.trim(),
			dialogUndefinedWidget: /Undefined widget/.test(dialogHtml + titleHtml + footerHtml)
		};
		for (const fields of tiddlers || []) {
			$tw.wiki.deleteTiddler(fields.title);
		}
	}
	// What the saver reads from a settings tiddler of the wiki's own that holds only some
	// settings, as a wiki may: it replaces the plugin's whole.
	const config = $tw.modules.execute(P + '/config.js');
	const read = fields => {
		$tw.wiki.addTiddler(new $tw.Tiddler({ title: P + '/settings-data' }, fields));
		const fieldsRead = {};
		for (const field of ['enable-saver?', 'show-welcome-modal?', 'check-consistency?', 'allow-indexedDB?', 'enable-logging?', 'save-style', 'backups-to-keep', 'wiki-file-name']) {
			fieldsRead[field] = config.setting($tw.wiki, field);
		}
		return { fields: fieldsRead, enabled: config.isEnabled($tw.wiki), style: config.getSaverStyle($tw.wiki) };
	};
	result.partialSettings = read({ 'show-welcome-modal?': 'no' });
	result.emptySettings = read({ 'enable-saver?': '', 'show-welcome-modal?': '' });
	$tw.wiki.deleteTiddler(P + '/settings-data');
	// A button of the action macro, in a view shown through ui/state, clicked: the messages that
	// reach the root widget, with nativeSaverClose set to yes (the dialog) and not (the settings).
	const clicked = close => {
		$tw.wiki.addTiddler({ title: '$:/temp/test/view', text: '<<action "ns-test" "Label">>' });
		const text = '<$vars nativeSaverView="$:/temp/test/view"' + (close ? ' nativeSaverClose="yes"' : '') + '><$transclude tiddler="' + P + '/ui/state" mode="inline"/></$vars>';
		const widget = $tw.wiki.makeWidget($tw.wiki.parseText('text/vnd.tiddlywiki', text, { parseAsInline: true }), { parentWidget: $tw.rootWidget, document: $tw.fakeDocument });
		widget.render($tw.fakeDocument.createElement('div'), null);
		const find = node => node.parseTreeNode.type === 'button' ? node : node.children.map(find).find(Boolean);
		const button = find(widget);
		const received = [];
		const listen = type => $tw.rootWidget.addEventListener(type, event => { received.push(event.type); });
		listen('tm-close-tiddler');
		listen('ns-test');
		button.invokeActionString(button.actions, button, {}, {});
		delete $tw.rootWidget.eventListeners['tm-close-tiddler'];
		delete $tw.rootWidget.eventListeners['ns-test'];
		$tw.wiki.deleteTiddler('$:/temp/test/view');
		return { label: button.domNodes[0].textContent, received };
	};
	result.actionMacro = { dialog: clicked(true), settings: clicked(false) };
	// "Export this page's changes" in a conflict, clicked: the message, and the tiddlers its filter
	// gives. Delta and T5 exist on this page, T9 was deleted here.
	$tw.wiki.addTiddler({ title: 'Delta', text: 'd' });
	$tw.wiki.addTiddler({ title: 'T5', text: 't' });
	$tw.wiki.addTiddler(new $tw.Tiddler({ title: '$:/temp/plugins/slaymaker1907/browser-nativesaver/status', state: 'conflict', file: 'wiki.html', 'changed-in-file': 'Alpha', 'changed-on-page': 'Delta', 'changed-on-both': 'T5 T9' }));
	const conflictWidget = $tw.wiki.makeWidget($tw.wiki.parseText('text/vnd.tiddlywiki', '<$vars nativeSaverView="' + P + '/ui/conflict"><$transclude tiddler="' + P + '/ui/state" mode="inline"/></$vars>', { parseAsInline: true }), { parentWidget: $tw.rootWidget, document: $tw.fakeDocument });
	conflictWidget.render($tw.fakeDocument.createElement('div'), null);
	const exportButton = (function find(node) {
		return node.parseTreeNode.type === 'button' && node.domNodes[0] && node.domNodes[0].textContent === "Export this page's changes" ? node : node.children.map(find).find(Boolean);
	})(conflictWidget);
	if (exportButton) {
		$tw.rootWidget.addEventListener('tm-download-file', event => {
			result.exportChanges = { type: event.type, param: event.param, filename: event.paramObject.filename, exported: $tw.wiki.filterTiddlers(event.paramObject.exportFilter) };
			return false;
		});
		exportButton.invokeActionString(exportButton.actions, exportButton, {}, {});
		delete $tw.rootWidget.eventListeners['tm-download-file'];
	}
	// When a tiddler in changed-on-both is untouched on this page (only open as a draft, or named by
	// a new draft's draft.title), exporting exports the draft without the stale base tiddler and does
	// not warn that tiddlers were deleted on this page.
	$tw.wiki.addTiddler({ title: 'UntouchedBase', text: 'stale' });
	$tw.wiki.addTiddler({ title: "Draft of 'UntouchedBase'", text: 'my draft', 'draft.of': 'UntouchedBase', 'draft.title': 'AddedInFile' });
	$tw.wiki.addTiddler(new $tw.Tiddler({
		title: '$:/temp/plugins/slaymaker1907/browser-nativesaver/status',
		state: 'conflict', file: 'wiki.html', 'can-reload': 'yes', changes: 'read',
		'changed-in-file': '', 'changed-on-page': "[[Draft of 'UntouchedBase']]",
		'changed-on-both': 'AddedInFile UntouchedBase', 'draft-only': 'AddedInFile UntouchedBase'
	}));
	const draftConflictContainer = $tw.fakeDocument.createElement('div');
	const draftConflictWidget = $tw.wiki.makeWidget($tw.wiki.parseText('text/vnd.tiddlywiki', '<$vars nativeSaverView="' + P + '/ui/conflict"><$transclude tiddler="' + P + '/ui/state" mode="inline"/></$vars>', { parseAsInline: true }), { parentWidget: $tw.rootWidget, document: $tw.fakeDocument });
	draftConflictWidget.render(draftConflictContainer, null);
	const draftExportButton = (function find(node) {
		return node.parseTreeNode.type === 'button' && node.domNodes[0] && node.domNodes[0].textContent === "Export this page's changes" ? node : node.children.map(find).find(Boolean);
	})(draftConflictWidget);
	if (draftExportButton) {
		$tw.rootWidget.addEventListener('tm-download-file', event => {
			result.exportDraftOnly = { text: draftConflictContainer.textContent, exported: $tw.wiki.filterTiddlers(event.paramObject.exportFilter) };
			return false;
		});
		draftExportButton.invokeActionString(draftExportButton.actions, draftExportButton, {}, {});
		delete $tw.rootWidget.eventListeners['tm-download-file'];
	}
	// In a conflict, a button of ui/conflict clicked, in the dialog (`close`) or the settings: the
	// messages that reach the root widget, in order, or null when no button has `label`. Delta is
	// on this page; the lists leave out 3 tiddlers and 2 system ones.
	$tw.wiki.addTiddler(new $tw.Tiddler({ title: '$:/temp/plugins/slaymaker1907/browser-nativesaver/status', state: 'conflict', file: 'wiki.html', 'changed-in-file': '', 'changed-on-page': 'Delta', 'changed-on-both': Array.from({ length: 13 }, (_, i) => 'T' + (i + 1)).join(' ') + ' $:/sys/a $:/sys/b' }));
	const clickInConflict = (label, close) => {
		const text = '<$vars nativeSaverView="' + P + '/ui/conflict"' + (close ? ' nativeSaverClose="yes"' : '') + '><$transclude tiddler="' + P + '/ui/state" mode="inline"/></$vars>';
		const widget = $tw.wiki.makeWidget($tw.wiki.parseText('text/vnd.tiddlywiki', text, { parseAsInline: true }), { parentWidget: $tw.rootWidget, document: $tw.fakeDocument });
		widget.render($tw.fakeDocument.createElement('div'), null);
		const button = (function find(node) {
			return node.parseTreeNode.type === 'button' && node.domNodes[0] && node.domNodes[0].textContent === label ? node : node.children.map(find).find(Boolean);
		})(widget);
		if (!button) {
			return null;
		}
		// TiddlyWiki's navigation asks the clicked element where it is, which a fake one cannot tell.
		button.domNodes[0].getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 });
		const received = [];
		for (const type of ['tm-navigate', 'tm-close-tiddler']) {
			$tw.rootWidget.addEventListener(type, event => { received.push(event.navigateTo ? [type, event.navigateTo] : [type]); return false; });
		}
		button.invokeActionString(button.actions, button, {}, {});
		delete $tw.rootWidget.eventListeners['tm-navigate'];
		delete $tw.rootWidget.eventListeners['tm-close-tiddler'];
		return received;
	};
	result.conflictClicks = {
		dialogTitle: clickInConflict('Delta', true),
		settingsTitle: clickInConflict('Delta', false),
		dialogRest: clickInConflict('3 more and 2 system tiddlers', true)
	};
	// How many titles the filters of the conflict in the settings enlist, for a long list.
	const enlisted = count => {
		$tw.wiki.addTiddler(new $tw.Tiddler({ title: '$:/temp/plugins/slaymaker1907/browser-nativesaver/status', state: 'conflict', file: 'wiki.html', changes: 'read', 'changed-in-file': Array.from({ length: count }, (_, i) => 'T' + i).join(' '), 'changed-on-page': '', 'changed-on-both': '' }));
		const operators = $tw.wiki.getFilterOperators();
		const enlist = operators.enlist;
		let titles = 0;
		operators.enlist = function() { const list = enlist.apply(this, arguments); titles += list.length; return list; };
		try {
			$tw.wiki.renderText('text/html', 'text/vnd.tiddlywiki', '<$vars nativeSaverView="' + P + '/ui/conflict"><$transclude tiddler="' + P + '/ui/state" mode="inline"/></$vars>');
		} finally {
			operators.enlist = enlist;
		}
		return titles;
	};
	result.enlisted = [enlisted(50), enlisted(100)];
	// Multi-tab draft notice (in ViewTemplate and EditTemplate) and reload banner (in AboveStory).
	$tw.wiki.addTiddler({ title: 'Kept', text: 'hello' });
	$tw.wiki.addTiddler({ title: 'Other', text: 'world' });
	$tw.wiki.addTiddler({ title: "Draft of 'Kept'", text: 'editing', 'draft.of': 'Kept', 'draft.title': 'Kept' });
	const renderView = title => $tw.wiki.renderTiddler('text/html', '$:/core/ui/ViewTemplate', { variables: { currentTiddler: title } });
	const renderEdit = title => $tw.wiki.renderTiddler('text/html', '$:/core/ui/EditTemplate', { variables: { currentTiddler: title } });
	const viewClean = renderView('Kept');
	const storyClean = $tw.wiki.renderTiddler('text/html', '$:/core/ui/PageTemplate/story');
	$tw.wiki.addTiddler(new $tw.Tiddler({ title: '$:/temp/plugins/slaymaker1907/browser-nativesaver/editing-elsewhere', list: ['Kept'] }));
	$tw.wiki.addTiddler({ title: '$:/temp/plugins/slaymaker1907/browser-nativesaver/reload-needed', text: 'yes', 'can-reload': 'yes' });
	const storyReload = $tw.wiki.renderTiddler('text/html', '$:/core/ui/PageTemplate/story');
	$tw.wiki.addTiddler({ title: '$:/temp/plugins/slaymaker1907/browser-nativesaver/reload-needed', text: 'yes', 'can-reload': 'no', file: 'notes/my-wiki.html' });
	const storyReloadFile = $tw.wiki.renderTiddler('text/html', '$:/core/ui/PageTemplate/story');
	const passwordChanged = reload => {
		$tw.wiki.addTiddler({ title: '$:/temp/plugins/slaymaker1907/browser-nativesaver/reload-needed', text: 'yes', reason: 'password', 'can-reload': reload, file: 'notes/my-wiki.html' });
		return $tw.wiki.renderTiddler('text/html', '$:/core/ui/PageTemplate/story');
	};
	result.tabNotices = {
		storyPassword: passwordChanged('yes'),
		storyPasswordFile: passwordChanged('no'),
		viewClean,
		viewEditing: renderView('Kept'),
		otherEditing: renderView('Other'),
		editEditing: renderEdit("Draft of 'Kept'"),
		storyClean,
		storyReload,
		storyReloadFile
	};
	process.stdout.write(JSON.stringify(result));
});
