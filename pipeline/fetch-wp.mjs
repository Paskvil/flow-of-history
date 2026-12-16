// the Wikipedia layer: rulers for polities Wikidata has none for, from ruler lists, categories or a hand-filled CSV
//   node pipeline/fetch-wp.mjs map [--min-importance 50]   seed data/curated/wp-sources.json (existing entries are kept)
//   node pipeline/fetch-wp.mjs fetch                        "ok" entries -> data/wp/<polity>.json
//   node pipeline/fetch-wp.mjs export [file.csv]            "manual" entries -> a CSV to fill in by hand
//   node pipeline/fetch-wp.mjs import [file.csv]            the filled CSV -> data/wp/<polity>.json
// requests are cached in .cache/wp/ and paced (WP_PAUSE ms, default 2000)
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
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
		if (s.page) {
			const p = await parsePage(s.page);
			for (const r of rulersFromPage(p.text, s.sections)) {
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
		await withWikidata(rulers);
		await writeFile(new URL(`${id}.json`, OUT), JSON.stringify({ rulers }, null, "\t") + "\n");
		console.log(`  ${id}: ${rulers.length} rulers`);
		n++;
	}
	console.log(`wrote ${n} polities to data/wp/`);
}

/** the person's Wikidata item from their article (same person across sources); without an article none */
async function withWikidata(rulers) {
	const ids = await wikidataIds(rulers.flatMap((r) => (r.wiki ? [r.wiki] : [])));
	for (const r of rulers) if (ids.has(r.wiki)) r.wd = ids.get(r.wiki);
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

async function exportCsv() {
	const sources = await readJson(SOURCES, {});
	const names = new Map((await gaps(0)).map((p) => [p.id, p.name]));
	const lines = [HEADER.join(",")];
	for (const [id, s] of Object.entries(sources)) {
		if (s.status !== "manual") continue;
		const row = (name = "", wiki = "", note = "") => lines.push([id, names.get(id) ?? "", s.page ?? s.category ?? "", name, wiki, "", "", note].map(csvCell).join(","));
		// names pre-filled from the page where the parser finds some (dates left for the reader), else one empty row
		const found = s.page ? rulersFromPage((await parsePage(s.page)).text, s.sections) : [];
		if (!found.length) row("", "", s.note);
		for (const [i, r] of found.entries()) row(r.name, r.wiki, i ? "" : s.note);
	}
	const file = process.argv[3] ? new URL(process.argv[3], `file://${process.cwd()}/`) : CSV;
	await mkdir(new URL(".", file), { recursive: true });
	await writeFile(file, lines.join("\n") + "\n");
	console.log(`${lines.length - 1} polities to fill in: ${file.pathname}`);
}

/** a date as written by hand: our format ("-549?", "1100~d") or plain ("c. 550 BC", "1230s") */
function handDate(s, end) {
	s = s.trim();
	if (!s) return undefined;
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
	for (const r of rows) {
		const get = (k) => (r[col[k]] ?? "").trim();
		if (!get("ruler_name")) continue;
		const ruler = { name: get("ruler_name"), ...(get("ruler_wiki") && { wiki: get("ruler_wiki").replaceAll(" ", "_") }), from: handDate(get("from"), false), to: handDate(get("to"), true) };
		if (!ruler.from) throw new Error(`${get("polity_id")} / ${ruler.name}: no start date`);
		ruler.to ??= ruler.from;
		ruler.src = { page: get("source_page"), via: "manual", ...(get("note") && { note: get("note") }) };
		(byPolity.get(get("polity_id")) ?? byPolity.set(get("polity_id"), []).get(get("polity_id"))).push(ruler);
	}
	await mkdir(OUT, { recursive: true });
	for (const [id, rulers] of byPolity) await withWikidata(rulers), await writeFile(new URL(`${id}.json`, OUT), JSON.stringify({ manual: true, rulers }, null, "\t") + "\n");
	console.log(`imported ${[...byPolity.values()].reduce((n, r) => n + r.length, 0)} rulers for ${byPolity.size} polities`);
}

const cmd = process.argv[2];
if (cmd === "map") await map();
else if (cmd === "fetch") await fetchAll();
else if (cmd === "export") await exportCsv();
else if (cmd === "import") await importCsv();
else console.log("usage: node pipeline/fetch-wp.mjs map|fetch|export|import [file]");
