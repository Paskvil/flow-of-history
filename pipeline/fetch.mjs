// fetch polities + rulers from Wikidata into data/wd/<slug>.json (one source file per polity)
// usage: node pipeline/fetch.mjs   (results are cached in .cache/wdqs/, delete it to refetch)
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { batched, query } from "./wdqs.mjs";
import { byTime, inRegion, leafRegions, moreExact, parseDate, parsePoint, polityId, wdDate } from "./lib.mjs";

const MIN_SITELINKS = 10; // fetch floor - the build applies its own (higher) cut
const ROOT_CLASSES = ["Q3024240", "Q3624078", "Q48349", "Q417175", "Q133442", "Q1250464"]; // historical country, sovereign state, empire, kingdom, city-state, realm
const EXTRA_CLASSES = ["Q154547", "Q208500", "Q6256", "Q1778834"]; // duchy, principality, country, koinon (Greek leagues)
// P1001 offices of a historical polity: keep only head-of-state-like ones (the rest are MPs, parishes, ...)
const HEAD_OF_STATE =
	/^(the )?(king|queen|emperor|empress|sultan|caliph|shah|khan|khagan|tsar|czar|doge|duke|grand duke|grand prince|prince|pharaoh|monarch|president|head of state|chief of state|emir|basileus|despot|voivode|captains? regent|tetrarch|count|margrave|landgrave|archduke|stadtholder|ruler|lord|sovereign|grand master|co-prince|exarch|prince-bishop|bey|dey|hetman)s?\b|\b(monarch|emperor|king|sultan|caliph|doge|shah|khan) of\b|byzantine emperor|roman emperor/i;

const CONSORT = /consort|jure uxoris|^(queen|empress)\b/i;
// "President of the Chamber of Deputies", "President of the Reichstag", "... of the Council of Ministers": parliament and government
const NOT_HEAD = /\b(chamber|senate|parliament|assembly|congress|deputies|diet|court|council|legislat|cortes|sejm|duma|reichstag|landtag)\b/i;
const OUT = new URL("../data/wd/", import.meta.url);
const regions = JSON.parse(await readFile(new URL("../data/regions.json", import.meta.url), "utf8")).regions;
const boxes = leafRegions(regions);
// curated placement: regions for items without any point, include for items outside our polity classes
const places = Object.fromEntries(
	Object.entries(JSON.parse(await readFile(new URL("../data/curated/places.json", import.meta.url), "utf8"))).filter(([k]) => k !== "_"),
);

const log = (...a) => console.log(...a);
const group = (rows, key) => rows.reduce((m, r) => (m.get(r[key]) ?? m.set(r[key], []).get(r[key])).push(r) && m, new Map());

// 1. polity classes
log("classes");
const roots = ROOT_CLASSES.map((c) => `wd:${c}`).join(" ");
const classes = [...new Set([...(await query(`SELECT DISTINCT ?cls WHERE { VALUES ?root { ${roots} } ?cls wdt:P279* ?root }`)).map((r) => r.cls), ...EXTRA_CLASSES])];
log(`  ${classes.length}`);

// 2. polities with enough sitelinks and an English article
log("polities");
const found = await batched(classes, 25, (v) => `SELECT DISTINCT ?item ?n WHERE { VALUES ?cls { ${v} } ?item wdt:P31 ?cls ; wikibase:sitelinks ?n . FILTER(?n >= ${MIN_SITELINKS}) }`);
const included = Object.keys(places).filter((id) => places[id].include);
if (included.length)
	found.push(...(await query(`SELECT ?item ?n WHERE { VALUES ?item { ${included.map((id) => `wd:${id}`).join(" ")} } ?item wikibase:sitelinks ?n }`)));
const sitelinks = new Map(found.map((r) => [r.item, Number(r.n)]));
const named = await batched([...sitelinks.keys()], 800, (v) => `SELECT ?item ?label ?title WHERE { VALUES ?item { ${v} }
	?w schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?title .
	OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label) = "en") } }`);
const polities = new Map(named.map((r) => [r.item, { wd: r.item, name: r.label ?? r.title, wiki: r.title.replaceAll(" ", "_"), importance: sitelinks.get(r.item) }]));
log(`  ${polities.size} (of ${sitelinks.size} with >= ${MIN_SITELINKS} sitelinks)`);

// 3. placement: own point, else the capital's, else (Delian League, Khazars, Angevin Empire ...) the point of its
// location, terrain feature, administrative entity, country or headquarters; keep only polities inside our region boxes
log("places");
const ids = [...polities.keys()];
const own = await batched(ids, 1000, (v) => `SELECT ?item ?c WHERE { VALUES ?item { ${v} } ?item wdt:P625 ?c }`);
const via = (prop) => batched(ids, 1000, (v) => `SELECT ?item ?c WHERE { VALUES ?item { ${v} } ?item wdt:${prop} ?o . ?o wdt:P625 ?c }`);
// weakest first: later ones win
const FALLBACKS = [["P159", "headquarters"], ["P17", "country"], ["P131", "admin"], ["P706", "terrain"], ["P276", "location"], ["P36", "capital"]];
for (const [prop, name] of FALLBACKS)
	for (const r of await via(prop)) {
		const p = parsePoint(r.c);
		const q = polities.get(r.item);
		if (p && q.pointFrom !== name) Object.assign(q, { point: p, pointFrom: name }); // several values: the first one
	}
for (const r of own) {
	const p = parsePoint(r.c);
	if (p) Object.assign(polities.get(r.item), { point: p, pointFrom: "own" });
}
const unplaced = [];
for (const [id, p] of polities) {
	if (places[id]?.regions) {
		Object.assign(p, { regions: places[id].regions, pointFrom: "curated" });
		continue;
	}
	if (!p.point) unplaced.push(p);
	if (!p.point || !boxes.some((b) => inRegion(p.point, b))) polities.delete(id);
}
for (const id of Object.keys(places)) if (!polities.has(id)) log(`  warning: ${id} in places.json not found (no English article, or under ${MIN_SITELINKS} sitelinks)`);
log(`  ${polities.size} in our regions, ${unplaced.length} without any point (see .cache/unplaced.json)`);
await writeFile(new URL("../.cache/unplaced.json", import.meta.url), JSON.stringify(unplaced.sort((a, b) => b.importance - a.importance), null, 1));
const scope = [...polities.keys()];

// 4. start/end dates with precision (preferred rank wins, deprecated ones are skipped)
// inception/dissolved first, start/end time (P580/P582) as a fallback - the Roman Empire only has those
log("dates");
const dates = await batched(scope, 800, (v) => `SELECT ?item ?which ?t ?prec ?rank ?circa WHERE { VALUES ?item { ${v} }
	VALUES (?prop ?psv ?which) { (p:P571 psv:P571 "from") (p:P576 psv:P576 "to") (p:P580 psv:P580 "from2") (p:P582 psv:P582 "to2") }
	?item ?prop ?st . ?st ?psv ?v ; wikibase:rank ?rank . ?v wikibase:timeValue ?t ; wikibase:timePrecision ?prec .
	FILTER(?rank != wikibase:DeprecatedRank) OPTIONAL { ?st pq:P1480 ?circa } }`);
for (const [id, rows] of group(dates, "item")) {
	for (const which of ["from", "to"]) {
		let cands = rows.filter((r) => r.which === which);
		if (!cands.length) cands = rows.filter((r) => r.which === which + "2");
		const pref = cands.filter((r) => r.rank.endsWith("PreferredRank"));
		const pool = pref.length ? pref : cands;
		if (!pool.length) continue;
		// several normal-rank values: take the widest span
		pool.sort((a, b) => (which === "from" ? 1 : -1) * byTime(a.t, b.t));
		const d = wdDate(pool[0].t, pool[0].prec, !!pool[0].circa);
		if (d) polities.get(id)[which] = d;
	}
}

// 4b. current states: without an end date, only these are polities (the rest are cities that also carry a polity class)
const sovereign = new Set(
	(await batched(scope, 800, (v) => `SELECT DISTINCT ?item WHERE { VALUES ?item { ${v} } VALUES ?c { wd:Q3624078 wd:Q6256 } ?item wdt:P31 ?c }`)).map((r) => r.item),
);
for (const id of sovereign) polities.get(id).state = true;

// 5. succession
log("relations");
const rel = await batched(scope, 800, (v) => `SELECT ?item ?p ?other WHERE { VALUES ?item { ${v} }
	VALUES ?p { wdt:P1365 wdt:P1366 wdt:P155 wdt:P156 } ?item ?p ?other }`);
const REL = { P1365: "replaces", P1366: "replacedBy", P155: "follows", P156: "followedBy" };
for (const r of rel) (polities.get(r.item).rel ??= []).push({ type: REL[r.p.split("/").pop()], wd: r.other });

// 6. head-of-state offices: polity P1906, plus office P1001 (historical polities only - modern ones have thousands)
log("offices");
const viaHos = await batched(scope, 800, (v) => `SELECT ?item ?office WHERE { VALUES ?item { ${v} } ?item wdt:P1906 ?office }`);
const historical = scope.filter((id) => polities.get(id).to);
const viaJur = await batched(historical, 300, (v) => `SELECT DISTINCT ?item ?office WHERE { VALUES ?item { ${v} } ?office wdt:P1001 ?item }`);
const officeIds = [...new Set([...viaHos, ...viaJur].map((r) => r.office))];
const officeLabels = new Map(
	(await batched(officeIds, 2000, (v) => `SELECT ?o ?l WHERE { VALUES ?o { ${v} } ?o rdfs:label ?l FILTER(LANG(?l) = "en") }`)).map((r) => [r.o, r.l]),
);
// a polity that names its head-of-state office (P1906) gets only that one; the P1001 offices are a fallback
// (they also pull in sub-offices, e.g. the prince-electors for the Holy Roman Empire)
const offices = new Map(); // office -> Set(polity)
const add = (office, id, via) => {
	(offices.get(office) ?? offices.set(office, new Set()).get(office)).add(id);
	const list = (polities.get(id).offices ??= []);
	if (!list.some((o) => o.wd === office)) list.push({ wd: office, name: officeLabels.get(office) ?? office, via });
};
const hasOwn = new Set(viaHos.map((r) => r.item));
for (const r of viaHos) add(r.office, r.item, "P1906");
for (const r of viaJur)
	if (!hasOwn.has(r.item) && HEAD_OF_STATE.test(officeLabels.get(r.office) ?? "") && !CONSORT.test(officeLabels.get(r.office) ?? "") && !NOT_HEAD.test(officeLabels.get(r.office) ?? ""))
		add(r.office, r.item, "P1001");
// offices added by hand where Wikidata's own link is broken (data/curated/offices.json, each with the reason - fixes to submit later)
const curated = JSON.parse(await readFile(new URL("../data/curated/offices.json", import.meta.url), "utf8").catch(() => "{}"));
const bySlug = new Map(scope.map((id) => [polityId(polities.get(id).wiki, id), id]));
for (const [slug, { add: extra = [] }] of Object.entries(curated)) {
	const id = bySlug.get(slug);
	if (!id) {
		log(`  offices.json: ${slug} isn't fetched`);
		continue;
	}
	for (const office of extra) {
		officeLabels.set(office.wd, office.name);
		add(office.wd, id, "curated");
	}
}
log(`  ${offices.size} offices`);

// 7. office holders with dated terms
log("rulers");
const holders = await batched([...offices.keys()], 150, (v) => `SELECT ?office ?person ?start ?sprec ?end ?eprec ?circa WHERE { VALUES ?office { ${v} }
	?person p:P39 ?st . ?st ps:P39 ?office ; wikibase:rank ?rank . FILTER(?rank != wikibase:DeprecatedRank)
	OPTIONAL { ?st pqv:P580 ?sv . ?sv wikibase:timeValue ?start ; wikibase:timePrecision ?sprec }
	OPTIONAL { ?st pqv:P582 ?ev . ?ev wikibase:timeValue ?end ; wikibase:timePrecision ?eprec }
	OPTIONAL { ?st pq:P1480 ?circa } }`);
const people = [...new Set(holders.map((r) => r.person))];
const personInfo = new Map();
for (const r of await batched(people, 500, (v) => `SELECT ?p ?label ?title ?n WHERE { VALUES ?p { ${v} }
	OPTIONAL { ?p wikibase:sitelinks ?n }
	OPTIONAL { ?p rdfs:label ?label FILTER(LANG(?label) = "en") }
	OPTIONAL { ?w schema:about ?p ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?title } }`))
	personInfo.set(r.p, { name: r.label ?? r.title ?? r.p, wiki: r.title?.replaceAll(" ", "_"), importance: Number(r.n ?? 0) });
// birth and death, with precision (several values: the preferred one, else the earliest, as exact as known)
const lifeRows = await batched(people, 500, (v) => `SELECT ?p ?which ?t ?prec ?rank WHERE { VALUES ?p { ${v} }
	VALUES (?prop ?psv ?which) { (p:P569 psv:P569 "born") (p:P570 psv:P570 "died") }
	?p ?prop ?st . ?st ?psv ?v ; wikibase:rank ?rank . ?v wikibase:timeValue ?t ; wikibase:timePrecision ?prec .
	FILTER(?rank != wikibase:DeprecatedRank) }`);
lifeRows.sort((a, b) => Number(b.rank.endsWith("PreferredRank")) - Number(a.rank.endsWith("PreferredRank")) || byTime(a.t, b.t));
for (const r of lifeRows) {
	const info = personInfo.get(r.p);
	if (info) info[r.which] = moreExact(info[r.which], wdDate(r.t, r.prec) ?? undefined);
}
for (const h of holders) {
	const info = personInfo.get(h.person) ?? { name: h.person };
	const ruler = {
		wd: h.person,
		name: info.name,
		...(info.wiki && { wiki: info.wiki }),
		...(info.importance && { importance: info.importance }),
		...(info.born && { born: info.born }),
		...(info.died && { died: info.died }),
		office: h.office,
		...(h.start && { from: wdDate(h.start, h.sprec, !!h.circa) }),
		...(h.end && { to: wdDate(h.end, h.eprec, !!h.circa) }),
	};
	for (const id of offices.get(h.office)) (polities.get(id).rulers ??= []).push(ruler);
}
log(`  ${holders.length} terms, ${people.length} people`);

// 7b. memberships: member of (P463), and the reverse has part(s) (P527) - only of leagues, alliances and
// confederations, or of polities we have (Holy Roman Empire, Soviet Union); the UN agencies would drown the rest
log("memberships");
const ALLIANCES = ["Q170156", "Q1778834", "Q878249", "Q1127126", "Q100906234"]; // confederation, koinon, alliance, military alliance, multinational military coalition
const allianceCls = new Set(
	(await query(`SELECT DISTINCT ?c WHERE { VALUES ?r { ${ALLIANCES.map((c) => `wd:${c}`).join(" ")} } ?c wdt:P279* ?r }`)).map((r) => r.c),
);
const links = await batched(scope, 400, (v) => `SELECT ?item ?org ?start ?sprec ?end ?eprec WHERE { VALUES ?item { ${v} }
	{ ?item p:P463 ?st . ?st ps:P463 ?org } UNION { ?org p:P527 ?st . ?st ps:P527 ?item }
	OPTIONAL { ?st pqv:P580 ?sv . ?sv wikibase:timeValue ?start ; wikibase:timePrecision ?sprec }
	OPTIONAL { ?st pqv:P582 ?ev . ?ev wikibase:timeValue ?end ; wikibase:timePrecision ?eprec } }`);
const orgIds = [...new Set(links.map((r) => r.org))];
const orgInfo = new Map();
for (const r of await batched(orgIds, 800, (v) => `SELECT ?org ?cls ?label ?title WHERE { VALUES ?org { ${v} } OPTIONAL { ?org wdt:P31 ?cls }
	OPTIONAL { ?org rdfs:label ?label FILTER(LANG(?label) = "en") }
	OPTIONAL { ?w schema:about ?org ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?title } }`)) {
	const o = orgInfo.get(r.org) ?? orgInfo.set(r.org, { ok: polities.has(r.org) }).get(r.org);
	if (allianceCls.has(r.cls)) o.ok = true;
	o.name ??= r.label ?? r.title;
	if (r.title) o.wiki = r.title.replaceAll(" ", "_");
}
let nMember = 0;
for (const r of links) {
	const o = orgInfo.get(r.org);
	if (!o?.ok || !o.name || r.org === r.item) continue;
	const p = polities.get(r.item);
	const list = (p.memberOf ??= []);
	const from = r.start ? wdDate(r.start, r.sprec) : undefined;
	const to = r.end ? wdDate(r.end, r.eprec) : undefined;
	const prev = list.find((m) => m.wd === r.org && (!m.from || !from || m.from === from));
	if (prev) {
		prev.from ??= from;
		prev.to ??= to;
		continue;
	}
	list.push({ wd: r.org, name: o.name, ...(o.wiki && { wiki: o.wiki }), ...(from && { from }), ...(to && { to }) });
	nMember++;
}
log(`  ${nMember} memberships`);

// 8. write one file per polity, stable order so diffs stay readable
await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
const yearOf = (d) => (d ? parseDate(d).y : Infinity);
const byStart = (a, b) => yearOf(a.from) - yearOf(b.from) || a.name.localeCompare(b.name);
for (const p of polities.values()) {
	p.rulers?.sort(byStart);
	p.rel?.sort((a, b) => a.type.localeCompare(b.type) || a.wd.localeCompare(b.wd));
	p.offices?.sort((a, b) => a.wd.localeCompare(b.wd));
	p.memberOf?.sort((a, b) => yearOf(a.from) - yearOf(b.from) || a.name.localeCompare(b.name));
	const { wd, name, wiki, importance, state, from, to, point, pointFrom, regions: rg, offices: o, rel: r, memberOf, rulers } = p;
	const doc = { wd, name, wiki, importance, state, from, to, point, pointFrom, regions: rg, rel: r, memberOf, offices: o, rulers };
	await writeFile(new URL(`${polityId(wiki, wd)}.json`, OUT), JSON.stringify(doc, null, "\t") + "\n");
}
log(`wrote ${polities.size} polities to data/wd/`);
