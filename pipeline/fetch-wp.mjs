// the Wikipedia layer: rulers for polities Wikidata has none for, from ruler lists, categories or a hand-filled CSV
//   node pipeline/fetch-wp.mjs map [--min-importance 50] [--region asia.china,asia.korea]   seed data/curated/wp-sources.json (existing entries are kept, added ones get "new": true)
//   node pipeline/fetch-wp.mjs fetch [polity-id ...]        "ok" (from the page) and "manual" (from the note) entries -> data/wp/<polity>.json, all or only the given ones
// requests are cached in .cache/wp/ and paced (WP_PAUSE ms, default 2000)
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { circaDecades, linkProblems, markShared, sectionsOf } from "./checks.mjs";
import { byTime, inRegion, leafRegions, parseDate, wdDate } from "./lib.mjs";
import { noteRulers } from "./notes.mjs";
import { batched } from "./wdqs.mjs";
import { api, existing, infoboxReign, pageWikitext, parsePage, reign, rulersFromPage, wikidataIds } from "./wikipedia.mjs";

const root = new URL("../", import.meta.url);
const SOURCES = new URL("data/curated/wp-sources.json", root);
const OUT = new URL("data/wp/", root);
const arg = (name, dflt) => {
	const i = process.argv.indexOf(`--${name}`);
	return i > 0 ? process.argv[i + 1] : dflt;
};
const readJson = async (u, dflt) => {
	try {
		return JSON.parse(await readFile(u, "utf8"));
	} catch {
		return dflt;
	}
};
/** one entry per line, keys sorted by polity id - stable diffs, easy to edit by hand */
const writeSources = (s) =>
	writeFile(
		SOURCES,
		"{\n" +
			Object.keys(s)
				.sort()
				.map((k) => `\t${JSON.stringify(k)}: { ${Object.entries(s[k]).map(([f, v]) => `${JSON.stringify(f)}: ${JSON.stringify(v).replaceAll('","', '", "')}`).join(", ")} }`)
				.join(",\n") +
			"\n}\n",
	);

/** the polities of data/wd/ that have no rulers there and show on the timeline, optionally only those of some leaf regions */
async function gaps(minImportance, regions) {
	const out = [];
	const leaves = leafRegions((await readJson(new URL("data/regions.json", root))).regions).filter((l) => regions?.includes(l.id));
	if (regions && leaves.length < regions.length) throw new Error(`no such region: ${regions.filter((r) => !leaves.some((l) => l.id === r)).join(", ")}`);
	for (const f of await readdir(new URL("data/wd/", root))) {
		const p = { ...JSON.parse(await readFile(new URL(`data/wd/${f}`, root), "utf8")), ...(await readJson(new URL(`data/overrides/${f}`, root), {})) };
		if (p.exclude || (!p.to && !p.state && !p.keep)) continue; // a city today (Hong Kong): the build leaves it out
		if (regions && !leaves.some((l) => (p.regions ? p.regions.includes(l.id) : p.point && inRegion(p.point, l)))) continue;
		if (!p.rulers?.length && p.from && p.importance >= minImportance) out.push({ id: f.slice(0, -5), ...p });
	}
	return out.sort((a, b) => b.importance - a.importance);
}

// --- map: guess a list page per polity -----------------------------------------------
const KINDS = ["rulers", "kings", "monarchs", "emperors", "khans", "sultans"];
const PREFIX = /^(the )?(kingdom|empire|principality|duchy|grand duchy|khanate|sultanate|caliphate|republic|county|emirate|tsardom|despotate) of /i;
const SUFFIX = / (empire|kingdom|khaganate|caliphate|dynasty|sultanate)$/i;

async function map() {
	const sources = await readJson(SOURCES, {});
	const todo = (await gaps(Number(arg("min-importance", 50)), arg("region")?.split(","))).filter((p) => !sources[p.id]);
	const stems = new Map(todo.map((p) => [p.id, [...new Set([p.name, p.name.replace(PREFIX, ""), p.name.replace(SUFFIX, ""), p.name.replace(SUFFIX, "").replace(PREFIX, "")])]]));
	const cands = new Map(); // title -> polity ids
	for (const p of todo) for (const st of stems.get(p.id)) for (const k of KINDS) (cands.get(`List of ${k} of ${st}`) ?? cands.set(`List of ${k} of ${st}`, []).get(`List of ${k} of ${st}`)).push(p.id);
	const found = await existing([...cands.keys()]);
	for (const [asked, page] of found)
		for (const id of cands.get(asked))
			// a guess that only redirects to an article (Colchis, King of Tyre) holds no list - someone has to look
			sources[id] ??= /^(list|rulers) of/i.test(page) ? { page: page.replaceAll(" ", "_"), status: "ok" } : { page: page.replaceAll(" ", "_"), status: "suggested", note: "not a list page - look for a list section" };
	for (const p of todo.filter((p) => !sources[p.id])) {
		const st = stems.get(p.id).sort((a, b) => b.length - a.length)[0];
		const hits = (await api({ action: "query", list: "search", srsearch: `intitle:"list of" "${st}"`, srlimit: "5" })).query.search;
		const hit = hits.find((h) => /list of (\w+ )?(rulers|kings|monarchs|emperors|khans|sultans|caliphs|dukes|princes|presidents|heads)/i.test(h.title));
		sources[p.id] = hit ? { page: hit.title.replaceAll(" ", "_"), status: "suggested", note: "search hit - check it" } : { status: "todo", note: "no list page found" };
	}
	markShared(sources, new Set(todo.map((p) => p.id)));
	// "new" marks what this run added, until someone has reviewed it and removes the key
	for (const { id } of todo) sources[id] = { new: true, ...sources[id] };
	await writeSources(sources);
	const count = (st) => Object.values(sources).filter((s) => s.status === st).length;
	console.log(`${todo.length} new polities mapped: ${Object.keys(sources).length} entries, ok ${count("ok")}, suggested ${count("suggested")}, todo ${count("todo")}, manual ${count("manual")}, none ${count("none")}`);
}

// --- fetch: "ok" and "manual" entries -> data/wp/ -------------------------------------
async function fetchAll(only) {
	const sources = await readJson(SOURCES, {});
	const unknown = only.filter((id) => !sources[id]);
	if (unknown.length) throw new Error(`not in wp-sources.json: ${unknown.join(", ")}`);
	await mkdir(OUT, { recursive: true });
	const done = [];
	for (const [id, s] of Object.entries(sources)) {
		if (only.length && !only.includes(id)) continue;
		const file = new URL(`${id}.json`, OUT);
		const old = await readJson(file, null);
		if (s.status !== "ok" && s.status !== "manual") {
			if (old) await rm(file); // no longer has a list
			continue;
		}
		let rulers = s.status === "manual" ? fromNote(id, s) : await fromPages(s);
		// "ends": "next": the page gives only the start of each reign (Mitanni) - without an end the build runs a term to the next one
		if (s.ends === "next") for (const r of rulers) if (r.to === r.from) delete r.to;
		if (s.ends === "decade") rulers = circaDecades(rulers);
		await patch(id, s, rulers);
		done.push({ id, s, file, rulers, old: old?.rulers ?? [] });
	}
	// one lookup for everyone, so the queries (and their cache) don't depend on the polity
	await withWikidata(done);
	for (const { id, file, rulers, old } of done) {
		if (!rulers.length) console.warn(`  warning: ${id}: no rulers found`);
		await writeFile(file, JSON.stringify({ rulers }, null, "\t") + "\n");
		if (only.length || rulers.length !== old.length) console.log(`  ${id}: ${rulers.length} rulers${old.length ? ` (was ${old.length})` : ""}`);
	}
	console.log(`wrote ${done.length} polities to data/wp/`);
}

/** the rulers written into an entry's note; a name that is an article title gets linked */
function fromNote(id, s) {
	const listed = noteRulers(s.note);
	const dated = (s.note?.match(/\([^()]*\d[^()]*\)/g) ?? []).length;
	if (listed.length < dated) console.warn(`  warning: ${id}: the note has ${dated} dated brackets, only ${listed.length} read as rulers`);
	return listed.map(({ name, from, to }) => ({ name, from, ...(to !== "ongoing" && { to }), src: { via: "note", ...(s.page && { page: s.page }) } }));
}

async function fromPages(s) {
	const rulers = [];
	// "also": more pages with their own sections/where, where one page ends and another goes on (Free State of Prussia)
	for (const src of [s, ...(s.also ?? [])].filter((x) => x.page)) {
		const p = await parsePage(src.page);
		for (const r of rulersFromPage(p.text, sectionsOf(src), src.where, src.name, p.title)) {
			const { section, ...rest } = r;
			rulers.push({ ...rest, src: { page: p.title.replaceAll(" ", "_"), rev: p.revid, ...(section && { section }) } });
		}
	}
	if (s.category) {
		const members = (await api({ action: "query", list: "categorymembers", cmtitle: s.category, cmlimit: "200", cmnamespace: "0" })).query.categorymembers;
		for (const m of members) {
			const w = await pageWikitext(m.title);
			const text = infoboxReign(w.wikitext);
			const span = text && reign(text);
			if (span) rulers.push({ name: m.title.replace(/ \(.*\)$/, ""), wiki: m.title.replaceAll(" ", "_"), ...span, src: { page: m.title.replaceAll(" ", "_"), rev: w.revid, via: "infobox" } });
		}
	}
	return rulers;
}

// Wikimedia list article, dynasty, family, noble family, royal house, family name, given name (also male, female, unisex), disambiguation page
const NOT_A_PERSON = "wd:Q13406463 wd:Q164950 wd:Q8436 wd:Q13417114 wd:Q2981234 wd:Q101352 wd:Q202444 wd:Q12308941 wd:Q11879590 wd:Q3409032 wd:Q4167410";

/** "drop": names as the page writes them; "add": [{ name, from, to?, wiki?, why? }] for what the page leaves out
 * (Albert and Isabella in the Spanish Netherlands were sovereigns, not governors) */
function patch(id, s, rulers) {
	for (const r of s.add ?? [])
		for (const d of [r.from, r.to].filter((d) => d !== undefined))
			try {
				parseDate(d);
			} catch {
				throw new Error(`${id}: add "${r.name}": bad date "${d}" (use 1535-10-24, 1535-10, 1535, -679?, 1530~d)`);
			}
	const missing = (s.drop ?? []).filter((n) => !rulers.some((r) => r.name === n));
	if (missing.length) console.warn(`  warning: ${id}: drop matches no ruler: ${missing.join(", ")}`);
	const drop = new Set(s.drop ?? []);
	rulers.splice(0, rulers.length, ...rulers.filter((r) => !drop.has(r.name)));
	for (const { why, ...r } of s.add ?? []) rulers.push({ ...r, ...(r.wiki && { wiki: r.wiki.replaceAll(" ", "_") }), src: { via: "added", ...(why && { why }) } });
}

/** links every ruler to their person's Wikidata item (the same person across sources) through their article, and checks the links */
async function withWikidata(done) {
	// names written by hand carry no link: try the name itself as a title ("Baldwin II of Jerusalem"), never a disambiguation page ("Louis II")
	const byName = (r) => !r.wiki && (r.src.via === "note" || r.src.via === "added");
	const titles = await wikidataIds(done.flatMap((d) => d.rulers.filter(byName).map((r) => r.name)));
	const guessed = new Set();
	for (const { id, s, rulers } of done) {
		for (const r of rulers.filter(byName)) if (titles.has(r.name)) (r.wiki = r.name.replaceAll(" ", "_")), guessed.add(r);
		// "unlink": names whose article is someone (or something) else - Capys of Alba Longa is an article about several characters
		const missing = (s.unlink ?? []).filter((n) => !rulers.some((r) => r.name === n && r.wiki));
		if (missing.length) console.warn(`  warning: ${id}: unlink matches no linked ruler: ${missing.join(", ")}`);
		for (const r of rulers) if (s.unlink?.includes(r.name)) delete r.wiki;
	}
	const all = done.flatMap((d) => d.rulers);
	const ids = await wikidataIds(all.flatMap((r) => (r.wiki ? [r.wiki] : [])));
	for (const r of all) if (ids.has(r.wiki)) r.wd = ids.get(r.wiki);
	const people = await personInfo([...new Set(all.flatMap((r) => (r.wd ? [r.wd] : [])))]);
	for (const { id, rulers, old } of done) {
		const known = new Set(old.map((r) => `${r.name}|${r.wd}`));
		for (const r of rulers) {
			const p = people.get(r.wd);
			// a link to a list, a dynasty or a surname is no person (the Sealand kings all linked "First Sealand dynasty"): keep the link, drop the id
			if (p?.notPerson) delete r.wd;
			// only links that weren't there before: what's in data/wp/ has been looked at
			else if (p && !known.has(`${r.name}|${r.wd}`)) {
				const problems = linkProblems(r, p);
				if (problems.length) console.warn(`  check: ${id}: ${r.name} (${r.from}..${r.to ?? ""}) -> ${r.wd} ${p.label}: ${problems.join(", ")}${p.about ? ` - "${p.about}"` : ""}`);
				else if (guessed.has(r)) console.log(`  linked by name: ${id}: ${r.name} (${r.from}..${r.to ?? ""}) -> ${r.wd} ${p.about ?? p.label}`);
			}
			// the person's common name ("Philip II of Spain", not Milan's "Philip I"): the build shows it, `name` stays as the page has it
			if (r.wd && p?.label && p.label !== r.name) r.label = p.label;
		}
		// key order: wd first, like data/wd/
		rulers.splice(0, rulers.length, ...rulers.map(({ wd, ...r }) => ({ ...(wd && { wd }), ...r })));
	}
}

/** Q ids -> { label, about, human, notPerson, born, died }. the label is English or else the all-language "mul" one (Charlemagne has only that) */
async function personInfo(wds) {
	const rows = await batched(wds, 500, (values) => `SELECT ?p ?l ?about ?bad ?human WHERE { VALUES ?p { ${values} } OPTIONAL { ?p rdfs:label ?en FILTER(LANG(?en) = "en") } OPTIONAL { ?p rdfs:label ?mul FILTER(LANG(?mul) = "mul") } BIND(COALESCE(?en, ?mul) AS ?l)
		OPTIONAL { ?p schema:description ?about FILTER(LANG(?about) = "en") }
		BIND(EXISTS { ?p wdt:P31 wd:Q5 } AS ?human)
		BIND(EXISTS { ?p wdt:P31 ?c VALUES ?c { ${NOT_A_PERSON} } } AS ?bad) }`);
	const out = new Map(rows.map((r) => [r.p, { label: r.l, about: r.about, human: r.human === "true", notPerson: r.bad === "true" }]));
	const life = await batched(wds, 500, (values) => `SELECT ?p ?which ?t ?prec WHERE { VALUES ?p { ${values} }
		VALUES (?prop ?psv ?which) { (p:P569 psv:P569 "born") (p:P570 psv:P570 "died") }
		?p ?prop ?st . ?st ?psv ?v ; wikibase:rank ?rank . ?v wikibase:timeValue ?t ; wikibase:timePrecision ?prec . FILTER(?rank != wikibase:DeprecatedRank) }`);
	// several values: the widest life, so a check never fails on a doubtful date
	for (const r of life.sort((a, b) => byTime(a.t, b.t))) {
		const p = out.get(r.p);
		if (r.which === "born") p.born ??= wdDate(r.t, r.prec) ?? undefined;
		else p.died = wdDate(r.t, r.prec) ?? p.died;
	}
	return out;
}

const cmd = process.argv[2];
if (cmd === "map") await map();
else if (cmd === "fetch") await fetchAll(process.argv.slice(3));
else console.log("usage: node pipeline/fetch-wp.mjs map | fetch [polity-id ...]");
