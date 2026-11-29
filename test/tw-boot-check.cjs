// Boot a real TiddlyWiki (from the tiddlywiki npm package) on a wiki folder and print, as
// JSON, what it made of the plugin. Run in its own process: TiddlyWiki sets globals.
// Usage: node test/tw-boot-check.cjs WIKI_FOLDER
const wikiFolder = process.argv[2];
const $tw = require('tiddlywiki').TiddlyWiki();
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
		widgets: fromPlugin('widget'),
		syncadaptors: fromPlugin('syncadaptor'),
		saverExports: Object.keys($tw.modules.execute(P + '/saver.js')),
		widgetExports: Object.keys($tw.modules.execute(P + '/saver-controller.js')),
		shadowTiddlers: $tw.wiki.allShadowTitles().filter(title => title.startsWith(P + '/')).sort(),
		settings: render(P + '/settings'),
		welcome: render(P + '/welcome'),
		readme: render(P + '/readme')
	};
	process.stdout.write(JSON.stringify(result));
});
