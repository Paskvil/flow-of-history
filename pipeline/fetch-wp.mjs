// the Wikipedia layer: rulers for polities Wikidata has none for, from ruler lists, categories or a hand-filled CSV
//   node pipeline/fetch-wp.mjs map [--min-importance 50]   seed data/curated/wp-sources.json (existing entries are kept, added ones get "new": true)
//   node pipeline/fetch-wp.mjs fetch                        "ok" entries -> data/wp/<polity>.json
//   node pipeline/fetch-wp.mjs export [file.csv]            "manual" entries -> a CSV to fill in by hand
//   node pipeline/fetch-wp.mjs import [file.csv]            the filled CSV -> data/wp/<polity>.json
// requests are cached in .cache/wp/ and paced (WP_PAUSE ms, default 2000)
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { parseDate } from "./lib.mjs";
import { batched } from "./wdqs.mjs";
import { api, existing, infoboxReign, pageWikitext, parsePage, reign, rulersFromPage, wikidataIds } from "./wikipedia.mjs";

const root = new URL("../", import.meta.url);
const SOURCES = new URL("data/curated/wp-sources.json", root);
const OUT = new URL("data/wp/", root);
const CSV = new URL("not-for-git/wp/manual.csv", root);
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

/** the polities of data/wd/ that have no rulers there */
async function gaps(minImportance) {
	const out = [];
	for (const f of await readdir(new URL("data/wd/", root))) {
		const p = JSON.parse(await readFile(new URL(`data/wd/${f}`, root), "utf8"));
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
	const before = structuredClone(sources);
	const todo = (await gaps(Number(arg("min-importance", 50)))).filter((p) => !sources[p.id]);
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
	// a page shared by several polities needs section filters
	const byPage = new Map();
	for (const [id, s] of Object.entries(sources)) if (s.page && !s.sections) (byPage.get(s.page) ?? byPage.set(s.page, []).get(s.page)).push(id);
	for (const ids of byPage.values())
		if (ids.length > 1) for (const id of ids) if (sources[id].status !== "manual") Object.assign(sources[id], { status: "suggested", note: `shared with ${ids.filter((x) => x !== id).join(", ")} - add "sections"` });
	// "new" marks what this run added or changed, until someone has reviewed it and removes the key
	for (const [id, s] of Object.entries(sources)) if (JSON.stringify(s) !== JSON.stringify(before[id])) sources[id] = { new: true, ...s };
	await writeSources(sources);
	const count = (st) => Object.values(sources).filter((s) => s.status === st).length;
	console.log(`${todo.length} new polities mapped: ${Object.keys(sources).length} entries, ok ${count("ok")}, suggested ${count("suggested")}, todo ${count("todo")}, manual ${count("manual")}, none ${count("none")}`);
}

// --- fetch: "ok" entries -> data/wp/ -------------------------------------------------
async function fetchAll() {
	const sources = await readJson(SOURCES, {});
	await mkdir(OUT, { recursive: true });
	let n = 0;
	for (const [id, s] of Object.entries(sources)) {
		if (s.status !== "ok") {
			// no longer "ok": drop an earlier automatic result, keep a hand-filled one
			const old = await readJson(new URL(`${id}.json`, OUT), null);
			if (old && !old.manual) await rm(new URL(`${id}.json`, OUT));
			continue;
		}
		const rulers = [];
		// "also": more pages with their own sections/where, where one page ends and another goes on (Free State of Prussia)
		for (const src of [s, ...(s.also ?? [])].filter((x) => x.page)) {
			const p = await parsePage(src.page);
			for (const r of rulersFromPage(p.text, src.sections, src.where)) {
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
		const existingDoc = await readJson(new URL(`${id}.json`, OUT), {});
		if (existingDoc.manual) continue; // a hand-filled CSV wins over the automatic parse
		await patch(id, s, rulers);
		await withWikidata(rulers);
		await writeFile(new URL(`${id}.json`, OUT), JSON.stringify({ rulers }, null, "\t") + "\n");
		console.log(`  ${id}: ${rulers.length} rulers`);
		n++;
	}
	console.log(`wrote ${n} polities to data/wp/`);
}

// Wikimedia list article, dynasty, family, noble family, royal house, family name, given name, disambiguation page
const NOT_A_PERSON = "wd:Q13406463 wd:Q164950 wd:Q8436 wd:Q13417114 wd:Q2981234 wd:Q101352 wd:Q202444 wd:Q4167410";

/** "drop": names as the page writes them; "add": [{ name, from, to?, wiki?, why? }] for what the page leaves out
 * (Albert and Isabella in the Spanish Netherlands were sovereigns, not governors). an added name that is an article title gets linked */
async function patch(id, s, rulers) {
	for (const r of s.add ?? [])
		for (const d of [r.from, r.to].filter((d) => d !== undefined))
			try {
				parseDate(d);
			} catch {
				throw new Error(`${id}: add "${r.name}": bad date "${d}" (use 1535-10-24, 1535-10, 1535, -679?, 1530~d)`);
			}
	const missing = (s.drop ?? []).filter((n) => !rulers.some((r) => r.name === n));
	if (missing.length) console.warn(`${id}: drop matches no ruler: ${missing.join(", ")}`);
	const drop = new Set(s.drop ?? []);
	rulers.splice(0, rulers.length, ...rulers.filter((r) => !drop.has(r.name)));
	const added = (s.add ?? []).map(({ why, ...r }) => ({ ...r, ...(r.wiki && { wiki: r.wiki.replaceAll(" ", "_") }), src: { via: "added", ...(why && { why }) } }));
	const titles = await wikidataIds(added.filter((r) => !r.wiki).map((r) => r.name));
	for (const r of added) if (!r.wiki && titles.has(r.name)) r.wiki = r.name.replaceAll(" ", "_");
	rulers.push(...added);
}

/** the person's Wikidata item from their article (same person across sources); without an article none */
async function withWikidata(rulers) {
	const ids = await wikidataIds(rulers.flatMap((r) => (r.wiki ? [r.wiki] : [])));
	for (const r of rulers) if (ids.has(r.wiki)) r.wd = ids.get(r.wiki);
	// the person's common name, English or else the all-language "mul" label (Charlemagne has only that) ("Philip II of Spain", not Milan's "Philip I"): the build shows it, `name` stays as the page has it
	const wds = [...new Set(rulers.flatMap((r) => (r.wd ? [r.wd] : [])))];
	const rows = await batched(wds, 500, (values) => `SELECT ?p ?l ?bad WHERE { VALUES ?p { ${values} } OPTIONAL { ?p rdfs:label ?en FILTER(LANG(?en) = "en") } OPTIONAL { ?p rdfs:label ?mul FILTER(LANG(?mul) = "mul") } BIND(COALESCE(?en, ?mul) AS ?l)
		BIND(EXISTS { ?p wdt:P31 ?c VALUES ?c { ${NOT_A_PERSON} } } AS ?bad) }`);
	const labels = new Map(rows.flatMap((r) => (r.l ? [[r.p, r.l]] : [])));
	// a link to a list, a dynasty or a surname is no person (the Sealand kings all linked "First Sealand dynasty"): keep the link, drop the id
	const bad = new Set(rows.filter((r) => r.bad === "true").map((r) => r.p));
	for (const r of rulers) if (bad.has(r.wd)) delete r.wd;
	for (const r of rulers) if (labels.has(r.wd) && labels.get(r.wd) !== r.name) r.label = labels.get(r.wd);
	else delete r.label;
	// key order: wd first, like data/wd/
	rulers.splice(0, rulers.length, ...rulers.map(({ wd, ...r }) => ({ ...(wd && { wd }), ...r })));
}

// --- manual CSV ------------------------------------------------------------------------
const HEADER = ["polity_id", "polity_name", "source_page", "ruler_name", "ruler_wiki", "from", "to", "note"];
const csvCell = (v) => (/[",\n]/.test(v ?? "") ? `"${String(v).replaceAll('"', '""')}"` : (v ?? ""));
function parseCsv(text) {
	const rows = [];
	let row = [];
	let cell = "";
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quoted) {
			if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
			else if (c === '"') quoted = false;
			else cell += c;
		} else if (c === '"') quoted = true;
		else if (c === ",") row.push(cell), (cell = "");
		else if (c === "\n" || c === "\r") {
			if (c === "\r" && text[i + 1] === "\n") i++;
			row.push(cell), rows.push(row), (row = []), (cell = "");
		} else cell += c;
	}
	if (cell || row.length) row.push(cell), rows.push(row);
	return rows.filter((r) => r.some((c) => c.trim()));
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** one end of a hand-written range: "26 Mar 983", "Dec 949", "988/9", "1919" -> { d?, m?, y?, alt? } */
function handEnd(s) {
	const m = /^(?:(\d{1,2})\s+)?(?:([a-z]{3})[a-z]*\.?\s*)?(?:(\d{1,4})(?:\/(\d{1,4}))?)?$/i.exec(s.trim());
	if (!m || !(m[1] || m[2] || m[3])) return null;
	const mi = m[2] ? MONTHS.indexOf(m[2].toLowerCase()) + 1 : 0;
	if (m[2] && !mi) return null;
	// "988/9" = 988 or 989: the alternative takes the earlier year's leading digits
	const alt = m[4] && Number(m[3].slice(0, m[3].length - m[4].length) + m[4]);
	return { d: m[1] && Number(m[1]), m: mi || undefined, y: m[3] && Number(m[3]), alt };
}

const fmtEnd = ({ y, m, d }) => `${y}${m ? `-${String(m).padStart(2, "0")}` : ""}${m && d ? `-${String(d).padStart(2, "0")}` : ""}`;

/** "6-12 Apr 1919", "Dec 949-26 Mar 983", "983-988/9", "1187" -> { from, to } in our date format */
function handRange(s) {
	// our own format: "-679? - -629?" (astronomical years, "?" = circa)
	const own = /^\s*(-?\d+(?:~[dcm])?\??)\s*(?:[-–—−]\s*(-?\d+(?:~[dcm])?\??))?\s*$/.exec(s);
	if (own && own[1].startsWith("-")) return { from: own[1], to: own[2] ?? own[1] };
	// as Wikipedia writes it: "c. 680 – 630 BC", "27 BC – AD 14"
	if (/\b(BC|BCE|AD|CE)\b|c\.|\?/.test(s)) {
		const r = reign(s.replace(/\?/g, ""));
		const circa = (x) => (/c\.|\?/.test(x) ? "?" : "");
		if (r) {
			const [a, b = ""] = s.split(/\s+[-–—−]\s+|(?<=\d\??)\s*[-–—]\s*(?=c\.|\d|AD|CE)/);
			return { from: r.from.replace(/\?$/, "") + circa(a), to: r.to.replace(/\?$/, "") + circa(b || a) };
		}
	}
	const [a, b = a] = s.replace(/[–—−]/g, "-").split(/\s*-\s*/);
	const from = handEnd(a);
	if (from?.y && /-\s*$/.test(s.replace(/[–—−]/g, "-")) && !b.trim()) return { from: fmtEnd(from), to: "ongoing" }; // "17 nov 2026-"
	const to = handEnd(b);
	if (!to?.y || !from) return null;
	if (from.y && !from.m && !from.d && to.d && from.y <= 31) [from.d, from.y] = [from.y, undefined]; // "6-12 Apr 1919": 6 is a day
	from.y ??= to.y; // the start borrows the end's month and year
	if (from.y === to.y && !from.m && from.d) from.m = to.m;
	return { from: fmtEnd(from), to: fmtEnd({ ...to, y: Math.max(to.y, to.alt ?? 0) }) };
}

/** rulers written into a note by hand: "Name: dates, Name: dates" or "Name (dates), Name (dates)" (";" between entries if names hold commas), after any lead-in ("... -- ", "... - ") */
export function noteRulers(note = "") {
	const out = [];
	// entries separated by ";" may keep commas in their names ("Maurice, Prince of Orange (1585–1625); ...")
	if (note.includes(";")) {
		for (const part of note.split(/\s*;\s*/)) {
			const m = /^(.*?)\s*\(([^()]*\d[^()]*)\)\s*$/.exec(part) ?? /^(.*?):\s*([^:]*\d[^:]*)$/.exec(part); // the last bracket with a digit is the date
			const r = m && handRange(m[2]);
			if (r) out.push({ name: m[1].split(/\s+--?\s+/).at(-1).trim(), ...r });
		}
		return out;
	}
	const name = (s) => s.split(/\s+--?\s+/).at(-1).replace(/^[,;\s]+/, "").trim();
	// a name may hold brackets without digits, "Ekinchi (Khwarazm Shah) (1097)" - like a Wikipedia title
	for (const m of note.matchAll(/((?:[^,()]|\([^()\d]*\))+?)\s*\(([^()]*\d[^()]*)\)/g)) {
		const r = handRange(m[2]);
		if (r) out.push({ name: name(m[1]), ...r });
	}
	if (out.length) return out;
	for (const part of note.split(/,\s+(?=[^,]*:)/)) {
		const m = /^(.*?):\s*(.+)$/.exec(part);
		const r = m && handRange(m[2]);
		if (r) out.push({ name: name(m[1]), ...r });
	}
	return out;
}

async function exportCsv() {
	const sources = await readJson(SOURCES, {});
	const names = new Map((await gaps(0)).map((p) => [p.id, p.name]));
	const lines = [HEADER.join(",")];
	for (const [id, s] of Object.entries(sources)) {
		if (s.status !== "manual") continue;
		const row = (name = "", wiki = "", note = "") => lines.push([id, names.get(id) ?? "", s.page ?? s.category ?? "", name, wiki, "", "", note].map(csvCell).join(","));
		// rulers written into the note are taken as they are; else names pre-filled from the page (dates left for the reader), else one empty row
		const listed = noteRulers(s.note);
		if (listed.length) {
			for (const r of listed) lines.push([id, names.get(id) ?? "", s.page ?? "", r.name, "", r.from, r.to, "from the note in wp-sources.json"].map(csvCell).join(","));
			continue;
		}
		const found = s.page ? rulersFromPage((await parsePage(s.page)).text, s.sections, s.where) : [];
		if (!found.length) row("", "", s.note);
		for (const [i, r] of found.entries()) row(r.name, r.wiki, i ? "" : s.note);
	}
	const file = process.argv[3] ? new URL(process.argv[3], `file://${process.cwd()}/`) : CSV;
	await mkdir(new URL(".", file), { recursive: true });
	await writeFile(file, lines.join("\n") + "\n");
	console.log(`${new Set(lines.slice(1).map((l) => l.split(",")[0])).size} polities, ${lines.length - 1} rows: ${file.pathname}`);
}

/** a date as written by hand: our format ("-549?", "1100~d") or plain ("c. 550 BC", "1230s") */
function handDate(s, end) {
	s = s.trim();
	if (!s) return undefined;
	if (end && /^(ongoing|-)$/i.test(s)) return "ongoing";
	if (/^-?\d+(-\d\d){0,2}(~[dcm])?\??$/.test(s)) return s;
	const r = reign(s);
	if (!r) throw new Error(`can't read the date "${s}"`);
	return end ? r.to : r.from;
}

async function importCsv() {
	const file = process.argv[3] ? new URL(process.argv[3], `file://${process.cwd()}/`) : CSV;
	const [head, ...rows] = parseCsv(await readFile(file, "utf8"));
	const col = Object.fromEntries(head.map((h, i) => [h.trim(), i]));
	const byPolity = new Map();
	let skipped = 0;
	for (const r of rows) {
		const get = (k) => (r[col[k]] ?? "").trim();
		if (!get("ruler_name")) continue;
		const ruler = { name: get("ruler_name"), ...(get("ruler_wiki") && { wiki: get("ruler_wiki").replaceAll(" ", "_") }), from: handDate(get("from"), false), to: handDate(get("to"), true) };
		if (!ruler.from) {
			skipped++; // not filled in yet
			continue;
		}
		ruler.to ??= ruler.from; // a single date: that year
		if (ruler.to === "ongoing") delete ruler.to; // still in office: the build runs it to today
		ruler.src = { page: get("source_page"), via: "manual", ...(get("note") && { note: get("note") }) };
		(byPolity.get(get("polity_id")) ?? byPolity.set(get("polity_id"), []).get(get("polity_id"))).push(ruler);
	}
	// rows without an article: try the name itself as a title ("Baldwin II of Jerusalem"), never a disambiguation page ("Louis II")
	const bare = [...byPolity.values()].flat().filter((r) => !r.wiki);
	const byName = await wikidataIds(bare.map((r) => r.name));
	for (const r of bare) if (byName.has(r.name)) r.wiki = r.name.replaceAll(" ", "_");
	await mkdir(OUT, { recursive: true });
	const sources = await readJson(SOURCES, {});
	for (const [id, rulers] of byPolity) await patch(id, sources[id] ?? {}, rulers), await withWikidata(rulers), await writeFile(new URL(`${id}.json`, OUT), JSON.stringify({ manual: true, rulers }, null, "\t") + "\n");
	if (skipped) console.log(`${skipped} rows without dates skipped`);
	console.log(`imported ${[...byPolity.values()].reduce((n, r) => n + r.length, 0)} rulers for ${byPolity.size} polities`);
}

const cmd = process.argv[2];
if (cmd === "map") await map();
else if (cmd === "fetch") await fetchAll();
else if (cmd === "export") await exportCsv();
else if (cmd === "import") await importCsv();
else console.log("usage: node pipeline/fetch-wp.mjs map|fetch|export|import [file]");
