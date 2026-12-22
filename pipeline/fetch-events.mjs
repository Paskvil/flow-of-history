// fetch events (wars, battles, sieges, treaties) with our polities as participants into data/wd-events/<century>.json
// usage: node pipeline/fetch-events.mjs   (after fetch.mjs - it reads the polities from data/wd/)
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { batched, query } from "./wdqs.mjs";
import { byTime, parseDate, wdDate } from "./lib.mjs";

const MIN_SITELINKS = 5; // fetch floor - the build applies its own cut
// most specific kind wins (a battle is also an armed conflict)
const KINDS = [
	["battle", "Q178561"],
	["siege", "Q188055"],
	["treaty", "Q131569"],
	["war", "Q350604"], // armed conflict, war Q198 is under it
];
const IN = new URL("../data/wd/", import.meta.url);
const OUT = new URL("../data/wd-events/", import.meta.url);
const log = (...a) => console.log(...a);

const slugOf = new Map();
for (const f of await readdir(IN)) slugOf.set(JSON.parse(await readFile(new URL(f, IN), "utf8")).wd, f.replace(/\.json$/, ""));
log(`${slugOf.size} polities`);

// 1. event classes
const kindOf = new Map();
for (const [kind, root] of [...KINDS].reverse()) for (const r of await query(`SELECT ?c WHERE { ?c wdt:P279* wd:${root} }`)) kindOf.set(r.c, kind);
log(`${kindOf.size} event classes`);

// 2. events with our polities as participants (P710) or signatories (P1891)
const found = await batched([...slugOf.keys()], 300, (v) => `SELECT ?ev ?p ?cls ?sl WHERE { VALUES ?p { ${v} }
	VALUES ?via { wdt:P710 wdt:P1891 } ?ev ?via ?p ; wdt:P31 ?cls ; wikibase:sitelinks ?sl . FILTER(?sl >= ${MIN_SITELINKS}) }`);
const events = new Map();
for (const r of found) {
	const kind = kindOf.get(r.cls);
	if (!kind) continue;
	const e = events.get(r.ev) ?? { wd: r.ev, importance: Number(r.sl), kinds: new Set(), parts: new Set() };
	e.kinds.add(kind);
	e.parts.add(slugOf.get(r.p));
	events.set(r.ev, e);
}
const ids = [...events.keys()];
log(`${ids.length} events`);

// 3. names, English article, part of
for (const r of await batched(ids, 800, (v) => `SELECT ?ev ?label ?title WHERE { VALUES ?ev { ${v} }
	OPTIONAL { ?ev rdfs:label ?label FILTER(LANG(?label) = "en") }
	OPTIONAL { ?w schema:about ?ev ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?title } }`)) {
	const e = events.get(r.ev);
	e.name ??= r.label ?? r.title;
	if (r.title) e.wiki = r.title.replaceAll(" ", "_");
}
for (const r of await batched(ids, 800, (v) => `SELECT ?ev ?of WHERE { VALUES ?ev { ${v} } ?ev wdt:P361 ?of }`)) {
	const e = events.get(r.ev);
	if (events.has(r.of)) (e.partOf ??= new Set()).add(r.of);
}

// 4. dates with precision: start/end, else point in time (treaties: also inception)
const dates = await batched(ids, 500, (v) => `SELECT ?ev ?which ?t ?prec ?rank WHERE { VALUES ?ev { ${v} }
	VALUES (?prop ?psv ?which) { (p:P580 psv:P580 "from") (p:P582 psv:P582 "to") (p:P585 psv:P585 "at") (p:P571 psv:P571 "inc") }
	?ev ?prop ?st . ?st ?psv ?val ; wikibase:rank ?rank . ?val wikibase:timeValue ?t ; wikibase:timePrecision ?prec .
	FILTER(?rank != wikibase:DeprecatedRank) }`);
const byEv = new Map();
for (const r of dates) (byEv.get(r.ev) ?? byEv.set(r.ev, []).get(r.ev)).push(r);
const pick = (rows, which) => {
	const pool = rows.filter((r) => r.which === which).sort((a, b) => (b.rank.endsWith("PreferredRank") ? 1 : 0) - (a.rank.endsWith("PreferredRank") ? 1 : 0) || byTime(a.t, b.t));
	return pool.length ? wdDate(pool[0].t, pool[0].prec) : null;
};
for (const [id, rows] of byEv) {
	const e = events.get(id);
	e.from = pick(rows, "from") ?? pick(rows, "at") ?? pick(rows, "inc");
	e.to = pick(rows, "to");
	if (e.to && e.from && parseDate(e.to).y < parseDate(e.from).y) e.to = null;
}

// 5. one file per century, by date - human-readable, stable diffs
const order = ["war", "battle", "siege", "treaty"];
const byCentury = new Map();
let undated = 0;
for (const e of events.values()) {
	if (!e.from || !e.name) {
		undated++;
		continue;
	}
	const kind = KINDS.map(([k]) => k).find((k) => e.kinds.has(k));
	const doc = { wd: e.wd, name: e.name, wiki: e.wiki, importance: e.importance, kind, from: e.from, to: e.to ?? undefined, parts: [...e.parts].sort(), partOf: e.partOf && [...e.partOf].sort() };
	const c = Math.floor(parseDate(e.from).y / 100) * 100;
	(byCentury.get(c) ?? byCentury.set(c, []).get(c)).push(doc);
}
await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
for (const [c, list] of byCentury) {
	list.sort((a, b) => parseDate(a.from).y - parseDate(b.from).y || order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name));
	const name = (c < 0 ? "-" : "") + String(Math.abs(c)).padStart(4, "0");
	await writeFile(new URL(`${name}.json`, OUT), JSON.stringify(list, null, "\t") + "\n");
}
log(`wrote ${events.size - undated} events in ${byCentury.size} century files to data/wd-events/ (${undated} undated or unnamed skipped)`);
