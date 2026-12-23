// everything we know about a polity: as built, and which files it comes from (run the build first)
// usage: node pipeline/show.mjs <Q id | slug | part of a name> ... [--rulers]
//   a ruler's Q id or name works too, if no polity matches
import { readDir, readJson, root } from "./build/common.mjs";
import { range, readBuilt } from "./built.mjs";
import { normalize } from "../src/search.ts";

const args = process.argv.slice(2);
const withRulers = args.includes("--rulers");
const asked = args.filter((a) => !a.startsWith("--"));
if (!asked.length) {
	console.log("usage: node pipeline/show.mjs <Q id | slug | part of a name> ... [--rulers]");
	process.exit(1);
}
const MAX = 12; // matches shown in full

const built = await readBuilt(root);
const report = await readJson(".cache/build-report.json").catch(() => ({ dropped: [] }));
const unplaced = await readJson(".cache/unplaced.json").catch(() => []);
const wpSources = await readJson("data/curated/wp-sources.json");
const load = async (dir) => new Map(await Promise.all((await readDir(dir)).map(async (f) => [f.slice(0, -5), await readJson(dir + f)])));
const [wd, wp, overrides] = await Promise.all([load("data/wd/"), load("data/wp/"), load("data/overrides/")]);
const idOf = new Map([...wd].map(([id, p]) => [p.wd, id]));

const cut = (t) => (t.length > 300 ? `${t.slice(0, 300)} ...` : t);
const line = (k, v) => v && console.log(`  ${k.padEnd(12)}${v}`);

function show(id) {
	const src = wd.get(id);
	const o = overrides.get(id);
	const s = wpSources[id];
	const p = built.polities.get(id);
	const parent = o?.periodOf ?? s?.period;
	console.log(`\n${id}  ${src.wd}  ${src.name}  (${src.importance} languages)`);
	if (p) {
		const inName = p.nominalTo ? `, in name until ${p.nominalTo}` : "";
		const was = range(p) !== range(src) ? `   [Wikidata: ${range(src)}]` : "";
		line("dates", range(p) + inName + was);
		line("regions", p.regions.join(", "));
		line("after", p.after?.join(", "));
		line("before", [...built.polities.values()].filter((q) => q.after?.includes(id)).map((q) => q.id).join(", "));
		line("ended", p.ended && `${p.ended.how}${p.ended.by ? ` by ${p.ended.by}` : ""}${p.ended.note ? ` (${p.ended.note})` : ""}`);
		line("ended these", [...built.polities.values()].filter((q) => q.ended?.by === id).map((q) => `${q.id} (${q.ended.how}, ${q.to})`).join(", "));
		line("periods", p.periods?.map((per) => `${per.name} (${range(per)})`).join("; "));
		const by = { Wikidata: 0, Wikipedia: 0, override: 0 };
		for (const r of p.rulers) by[r.src === "wp" ? "Wikipedia" : r.src === "fix" ? "override" : "Wikidata"]++;
		line("rulers", p.rulers.length ? `${p.rulers.length}: ${Object.entries(by).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(", ")}, ${p.rulers[0].from} .. ${p.rulers.at(-1).to ?? ""}` : "none");
		line("events", String(built.events.filter((e) => e.parts.includes(id)).length));
		if (withRulers) for (const r of p.rulers) console.log(`    ${range(r).padEnd(28)}${r.name}  ${/^Q/.test(r.wd) ? r.wd : "(no item)"}${r.src ? ` [${r.src}]` : ""}${r.via ? ` during ${r.via}` : ""}`);
	} else {
		const why = o?.exclude ? `excluded${o.why ? `: ${o.why}` : ""}` : parent && built.polities.has(parent) ? `a period of ${parent}` : (report.dropped.find((d) => d.startsWith(`${id}:`))?.slice(id.length + 2) ?? "below the build cut?");
		line("NOT SHOWN", why);
		line("dates", range(src));
	}
	line("override", o && JSON.stringify(o));
	line("wp-sources", s && cut(JSON.stringify(s)));
	line("data/wp", wp.has(id) && `${wp.get(id).rulers.length} rulers`);
}

for (const q of asked) {
	const key = normalize(q);
	const exact = idOf.get(q) ?? (wd.has(q) ? q : null);
	let ids = exact ? [exact] : /^Q\d+$/.test(q) ? [] : [...wd].filter(([id, p]) => id.includes(key) || normalize(p.name).includes(key)).map(([id]) => id);
	if (ids.length > MAX) {
		console.log(`\n"${q}": ${ids.length} matches`);
		ids.sort((a, b) => wd.get(b).importance - wd.get(a).importance);
		for (const id of ids) console.log(`  ${id}  ${wd.get(id).wd}  ${range(wd.get(id))}`);
		continue;
	}
	ids.forEach(show);
	if (ids.length) continue;
	const terms = [...built.polities.values()].flatMap((p) => p.rulers.filter((r) => r.wd === q || normalize(r.name).includes(key)).map((r) => `  ${r.name}  ${r.wd}  ${range(r)}  ${p.id}`));
	const lost = unplaced.find((p) => p.wd === q || normalize(p.name).includes(key));
	if (terms.length) console.log(`\n"${q}": no polity, but rulers\n${terms.slice(0, 40).join("\n")}`);
	else if (lost) console.log(`\n"${q}": ${lost.name} (${lost.wd}) was found on Wikidata but has no place - add it to data/curated/places.json`);
	else console.log(`\n"${q}": not fetched - outside our regions, under 10 languages, or no polity class (places.json can include it)`);
}
