// step 1: the source files, layered Wikidata < Wikipedia < overrides
import { inRegion, leafRegions } from "../lib.mjs";
import { readDir, readJson, report } from "./common.mjs";

/** -> { sources, overrides, wpSources, redirects, wpLost }: one source per polity that gets built (periods still among them) */
export async function loadSources(regions, MIN_IMPORTANCE) {
	const leaves = leafRegions(regions);
	// load source files, apply overrides (top-level keys replace, "exclude": true drops the polity)
	const overrides = new Map(await Promise.all((await readDir("data/overrides/")).map(async (f) => [f.slice(0, -5), await readJson(`data/overrides/${f}`)])));
	const wpSources = await readJson("data/curated/wp-sources.json").catch(() => ({}));
	const wpRulers = new Map(await Promise.all((await readDir("data/wp/")).map(async (f) => [f.slice(0, -5), (await readJson(`data/wp/${f}`)).rulers])));
	const sources = [];
	const wpLost = [];
	// an excluded umbrella item (Ancient Rome) can hand its event participations to its parts: "redirect": [ids] in its
	// override, each event goes to the part that exists at the event's start
	const redirects = new Map();
	for (const f of await readDir("data/wd/")) {
		const id = f.slice(0, -5);
		const wd = await readJson(`data/wd/${f}`);
		// Wikipedia rulers (data/wp/) fill polities Wikidata has none for, or join Wikidata's with "rulers": "merge" in
		// wp-sources.json (Duchy of Milan); a ruler without an article gets a local id
		const wpList = wpRulers.get(id)?.map((r) => ({ ...r, name: r.label ?? r.name, wd: r.wd ?? `wp:${id}/${r.name}`, wp: true }));
		const wp = wpList && (!wd.rulers?.length ? wpList : wpSources[id]?.rulers === "merge" ? [...wd.rulers, ...wpList] : null);
		const src = { id, ...wd, ...(wp && { rulers: wp }), ...overrides.get(id) };
		// Wikipedia rulers that can never show: the wp-sources.json entry likely sits on the wrong item (the city
		// `venice` instead of `republic-of-venice`) or lacks "rulers": "merge"
		const lost = (why) => wpList?.length && wpLost.push(`${id}: ${wpList.length} Wikipedia rulers never show - ${why}`);
		if (wpList?.length && !wp) lost(`Wikidata has rulers, add "rulers": "merge"`);
		if (src.redirect) redirects.set(id, { wd: src.wd, to: src.redirect });
		if (src.exclude) {
			lost("the polity is excluded");
			continue;
		}
		if (src.importance < MIN_IMPORTANCE && !src.keep) {
			lost(`under ${MIN_IMPORTANCE} languages, below the build cut`);
			continue;
		}
		if (!src.from) {
			report.dropped.push(`${id}: no start date`);
			lost("no start date");
			continue;
		}
		if (!src.to && !src.state && !src.keep) {
			report.dropped.push(`${id}: no end date and not a current state (a city?)`);
			lost("no end date and not a current state (a city? use the polity's own item, or give it a \"to\" override)");
			continue;
		}
		src.regions ??= leaves.filter((l) => src.point && inRegion(src.point, l)).map((l) => l.id);
		if (!src.regions.length) {
			report.dropped.push(`${id}: no region`);
			lost("no region");
			continue;
		}
		sources.push(src);
	}
	return { sources, overrides, wpSources, redirects, wpLost };
}
