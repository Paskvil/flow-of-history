// Wikipedia API (cached, slow on purpose) and the parsing of ruler lists: tables, sections, infobox reigns
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const API = "https://en.wikipedia.org/w/api.php";
const USER_AGENT = "flow-of-history/0.1 (https://github.com/Paskvil/flow-of-history)"; // Wikimedia asks for a contact
const CACHE = new URL("../.cache/wp/", import.meta.url);
const PAUSE = Number(process.env.WP_PAUSE ?? 2000); // ms between requests - we're in no hurry, runs may take days
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** one API call, cached on disk; errors ("search too busy", 429) are waited out and never cached */
export async function api(params) {
	const url = `${API}?${new URLSearchParams({ format: "json", formatversion: "2", ...params })}`;
	const file = new URL(`${createHash("sha1").update(url).digest("hex")}.json`, CACHE);
	try {
		return JSON.parse(await readFile(file, "utf8"));
	} catch {}
	for (let attempt = 0; attempt < 8; attempt++) {
		try {
			const res = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(60_000) });
			if (res.status === 429 || res.status >= 500) {
				const wait = Number(res.headers.get("retry-after")) || 30 * (attempt + 1);
				console.warn(`  HTTP ${res.status}, waiting ${wait}s`);
				await sleep(wait * 1000);
				continue;
			}
			const data = await res.json();
			if (data.error) {
				console.warn(`  API error ${data.error.code}, waiting`);
				await sleep(20_000 * (attempt + 1));
				continue;
			}
			await mkdir(CACHE, { recursive: true });
			await writeFile(file, JSON.stringify(data));
			await sleep(PAUSE);
			return data;
		} catch (e) {
			console.warn(`  ${e.message}, retrying`);
			await sleep(10_000 * (attempt + 1));
		}
	}
	throw new Error(`giving up on ${url}`);
}

/** which of these titles exist -> Map(asked title -> final title, redirects followed) */
export async function existing(titles) {
	const out = new Map();
	for (let i = 0; i < titles.length; i += 50) {
		const chunk = titles.slice(i, i + 50);
		const q = (await api({ action: "query", titles: chunk.join("|"), redirects: "1" })).query;
		const norm = new Map((q.normalized ?? []).map((x) => [x.from, x.to]));
		const redir = new Map((q.redirects ?? []).map((x) => [x.from, x.to]));
		const ok = new Set(q.pages.filter((p) => !p.missing && !p.invalid).map((p) => p.title));
		for (const t of chunk) {
			const n = norm.get(t) ?? t;
			const f = redir.get(n) ?? n;
			if (ok.has(f)) out.set(t, f);
		}
	}
	return out;
}

/** Wikidata items of articles -> Map(title as asked -> Q id), redirects followed, disambiguation pages left out.
 * cached per title (.cache/wp/titles.json), so a new entry looks up only its own names */
export async function wikidataIds(titles) {
	const file = new URL("titles.json", CACHE);
	const known = JSON.parse(await readFile(file, "utf8").catch(() => "{}"));
	const uniq = [...new Set(titles)];
	const todo = uniq.filter((t) => !Object.hasOwn(known, t));
	for (let i = 0; i < todo.length; i += 50) {
		const chunk = todo.slice(i, i + 50);
		const q = (await api({ action: "query", prop: "pageprops", ppprop: "wikibase_item|disambiguation", titles: chunk.map((t) => t.replaceAll("_", " ")).join("|"), redirects: "1" })).query;
		const back = new Map(); // final title -> asked titles
		const step = (m) => new Map((m ?? []).map((x) => [x.from, x.to]));
		const norm = step(q.normalized);
		const redir = step(q.redirects);
		for (const t of chunk) {
			known[t] = null;
			const n = norm.get(t.replaceAll("_", " ")) ?? t.replaceAll("_", " ");
			const f = redir.get(n) ?? n;
			(back.get(f) ?? back.set(f, []).get(f)).push(t);
		}
		for (const pg of q.pages) if (pg.pageprops?.wikibase_item && !("disambiguation" in pg.pageprops)) for (const t of back.get(pg.title) ?? []) known[t] = pg.pageprops.wikibase_item;
		await writeFile(file, JSON.stringify(known)); // after every request, so an aborted run keeps what it has
	}
	return new Map(uniq.filter((t) => known[t]).map((t) => [t, known[t]]));
}

export const parsePage = async (title) => (await api({ action: "parse", page: title, prop: "text|revid", redirects: "1" })).parse;
export const pageWikitext = async (title) => (await api({ action: "parse", page: title, prop: "wikitext|revid", redirects: "1" })).parse;

// --- html -> text -----------------------------------------------------------------
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", thinsp: " " };
const decode = (s) =>
	s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
		e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e] ?? m),
	);
export const text = (html) =>
	decode(
		html
			.replace(/<sup[^>]*class="[^"]*reference[^"]*"[^>]*>[\s\S]*?<\/sup>/g, "") // footnote markers
			.replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/g, "")
			.replace(/<br\s*\/?>/g, "\n")
			.replace(/<[^>]+>/g, " "),
	)
		.replace(/[ \t  ]+/g, " ")
		.replace(/ *\n */g, "\n")
		.trim();

/** the first article link in a cell -> { wiki, name } */
const TITLE_LINK = /^(bl\.|blessed|st\.|saint|venerable|servant of god|king|queen|emperor|empress|tsar|tsaritsa|prince|princess|grand prince|duke|duchess|grand duke|sultan|khan|shah|emir|caliph|president|regent)(\s+of\s+[^,]+)?$/i;
function link(html) {
	for (const m of html.matchAll(/<a [^>]*href="\/wiki\/([^"#]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
		const wiki = decodeURIComponent(m[1]);
		if (/^(File|Category|Help|Wikipedia|Template|Special):/.test(wiki)) continue;
		const name = text(m[2]);
		if (TITLE_LINK.test(name)) continue; // "King of Serbia / Milan Obrenović IV": the title comes first
		return { wiki, name };
	}
	return null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MON = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";

// --- years ------------------------------------------------------------------------
const YEAR = /(c\.|ca\.|circa|fl\.)?\s*(AD|CE)?\s*(\d{1,4})(s)?(?:\/\d{1,4})?\s*(BCE|BC|CE|AD)?/g;

/**
 * "c. 1250 – 1230 BC" -> { from: "-1249?", to: "-1229" } in our source date format (astronomical years, "?" = circa),
 * "1230s BC" -> the decade, an era written once at the end applies to both ends. null if no year is found.
 * `bcHead`: the column says BC(E), the cells don't have to
 */
export function reign(s, bcHead = false) {
	const t = s
		.replace(/\n\s*Era\(s\)[\s\S]*/, "") // Chinese era names below the reign, with dates of their own
		.replace(/[–—−]/g, "-")
		.replace(/\[[^\]]*\]/g, "")
		.replace(/\(\s*MC\s*\)[\s\S]*/, "") // "c. 1335 BC (MC) / c. 1232 BC (SC)": one date in two chronologies, no span - the middle one counts
		.replace(/(\d)\s*-\s*(BCE?\b)/g, "$1 $2") // "1271- BC", an open end
		.replace(/\(?\s*(c\.\s*)?\d+\s+(years?|months?|days?)\)?/gi, "") // "(c. 21 years)" is a duration
		.replace(/\b(\d{1,2})(\s*-\s*\d{1,4}\s*(BCE|BC|CE|AD)\b)/g, "$1 $3$2") // "55-34 BC", "6-12 AD": the short start is a year too
		.replace(/\b(\d{3,4})(\s*-\s*)(\d{1,2})\b(?!\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|bc)|\d)/gi, (m, a, d, b) => {
			const e = a.slice(0, a.length - b.length) + b;
			return +e > +a ? a + d + e : m;
		}) // "1255-56" ends in 1256, "109-89 BC" is two years
		.replace(new RegExp(`((?<!\\d)\\d{1,2}\\s+${MON})\\s+(?=\\d{1,2}\\s+${MON}\\s+\\d{3,4})`, "gi"), "$1 - ") // "20 March 9 October 1619", the dash lost to a line break
		// "8 February - 2 September 421", "March 17 - May 31, 455", "c. April - 2 November 472": the start takes the
		// end's year (the one before if its month comes later, "November - February 1920"). AD only
		.replace(new RegExp(`\\b((?:\\d{1,2}\\s+)?${MON}|(?<!\\d\\s)${MON}\\s+\\d{1,2})(\\s*-\\s*)((?:\\d{1,2}\\s+)?${MON}\\s+|${MON}\\s+\\d{1,2},?\\s+)(\\d{3,4})\\b(?!\\s*BC)`, "gi"), (m, a, d, b, y) => {
			const mo = (x) => MONTHS.indexOf(/[a-z]{3}/i.exec(x)[0].toLowerCase()) + 1;
			return `${a} ${mo(a) > mo(b) ? +y - 1 : y}${d}${b}${y}`;
		});
	// a bare "12" is a day - unless no month is written anywhere ("1 – 58", Iberia); "2nd" is no year
	const dated = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*\d|\d\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(t);
	// in a BC cell a short number is a year unless a month follows ("c. March 51–13 January 47 BC": 13 is the day)
	const bcCell = bcHead || /\bBCE?\b/.test(t);
	const dayMonth = new RegExp(`\\b\\d{1,2}\\s+${MON}\\s*$`, "i"); // "5 August 25 – 29 March 57 CE": a short number after a day and month is a year
	const after = (m) => t.slice(m.index + m[0].length);
	const found = [...t.matchAll(YEAR)].filter(
		(m) =>
			m[3].length > 2 || m[2] || m[5] || m[4] || (dayMonth.test(t.slice(0, m.index + m[0].indexOf(m[3]))) && !/^(st|nd|rd|th)/i.test(after(m))) ||
			(!/^0/.test(m[3]) && !/^(st|nd|rd|th)/i.test(after(m)) && (!dated || (bcCell && !/^\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(after(m))))),
	);
	if (!found.length) return null;
	const era = [...found].reverse().find((m) => m[5])?.[5] ?? (bcHead ? "BC" : undefined);
	const ends = found.slice(0, 2).map((m) => {
		const bc = /^BC/.test(m[5] ?? (m[2] ? "AD" : era) ?? "");
		const y = Number(m[3]);
		const circa = !!m[1];
		if (m[4]) return { lo: bc ? 1 - (y + 9) : y, hi: bc ? 1 - y : y + 9, circa }; // a decade
		const a = bc ? 1 - y : y;
		// "21 March 1919", "March 21, 1919", "March 1919": keep the day and month (AD only)
		const before = t.slice(Math.max(0, m.index - 24), m.index + m[0].indexOf(m[3]));
		const eu = /(?<!\d)(\d{1,2})\s+\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s*$/i.exec(before); // "21 March", not the "76" of "November 1276 / December 1282" on two lines
		const us = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2}),?\s*$/i.exec(before); // "March 21,"
		const day = bc ? null : eu ? [eu[1], eu[2]] : us ? [us[2], us[1]] : null;
		const mon = (x) => MONTHS.indexOf(x.slice(0, 3).toLowerCase()) + 1;
		let exact = "";
		if (day && mon(day[1])) exact = `-${String(mon(day[1])).padStart(2, "0")}-${String(day[0]).padStart(2, "0")}`;
		else if (!bc) {
			const mo = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s*$/i.exec(before);
			if (mo && mon(mo[1]) && !/\d\s*$/.test(before)) exact = `-${String(mon(mo[1])).padStart(2, "0")}`;
		}
		return { lo: a, hi: a, circa, exact };
	});
	const a = ends[0];
	const b = ends[1] ?? ends[0];
	const [first, last] = a.lo <= b.hi ? [a, b] : [b, a];
	const fmt = (y, circa, exact = "") => `${y}${exact}${circa ? "?" : ""}`;
	return { from: fmt(first.lo, first.circa, first.exact), to: fmt(last.hi, last.circa, last.exact) };
}

// --- tables -----------------------------------------------------------------------
const NAME_HEAD = /^(name|ruler|signore|lord|king|queen|monarch|emperor|empress|khan|sultan|caliph|pope|doge|tsar|duke|prince|count|incumbent|reign name|personal name|sovereign|governor|president|chairman|leader|secretary|stadtholder|regent)/i;
const REIGN_HEAD = /(pontificate|reign|rule[ds]?\b|term|tenure|dates|years|period)/i;
const TITLE_ONLY = /^(bey|beg|khan|sultan|shah|king|queen|emperor|duke|prince|emir|caliph|tsar|regent|president)$/i; // a title column, not a name
const FROM_HEAD = /(from|start|began|accession|since|took office|assumed office|entered office)/i;
const UNTIL_HEAD = /(until|\bto\b|end|left office)/i;
const NOTES_HEAD = /(\bage\b|note|status|remark|comment|description|event|succession|relation|ref|birth|born|death|died|marriage|spouse|consort|issue)/i; // never the reign column (an overlord's reign in "vassal of X (r. ...)")

/** a table as a grid of { html, text } cells, rowspan/colspan expanded */
function grid(tableHtml) {
	const rows = [];
	const carry = []; // column -> { cell, left } from a rowspan above
	for (const tr of tableHtml.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
		const row = [];
		let col = 0;
		const cells = [...tr[1].matchAll(/<(t[hd])([^>]*)>([\s\S]*?)(?=<t[hd][\s>]|$)/g)];
		const take = () => {
			while (carry[col]?.left > 0) {
				row[col] = carry[col].cell;
				carry[col].left--;
				col++;
			}
		};
		for (const c of cells) {
			take();
			const attrs = c[2];
			const span = Number(/colspan="?(\d+)/.exec(attrs)?.[1] ?? 1);
			const down = Number(/rowspan="?(\d+)/.exec(attrs)?.[1] ?? 1);
			const cell = { head: c[1] === "th", html: c[3], text: text(c[3]), span };
			for (let k = 0; k < span; k++) {
				row[col] = cell;
				if (down > 1) carry[col] = { cell, left: down - 1 };
				col++;
			}
		}
		take();
		if (row.length) rows.push(row);
	}
	return rows;
}

/** without sidebars and other navigation tables ("History of Uzbekistan" lists khanates with dates), nested tables included */
function withoutNavigation(html) {
	for (let m; (m = /<table[^>]*(?:role="navigation"|class="[^"]*navbox)[^>]*>/.exec(html)); ) {
		let depth = 0;
		let end = html.length;
		for (const t of html.slice(m.index).matchAll(/<(\/?)table\b[^>]*>/g)) {
			depth += t[1] ? -1 : 1;
			if (!depth) {
				end = m.index + t.index + t[0].length;
				break;
			}
		}
		html = html.slice(0, m.index) + html.slice(end);
	}
	return html;
}

/** a table with headings in its rows ("Eastern Han" across the Han table) as one table per heading, each with the caption and header rows */
function splitTables(html) {
	return html.replace(/<table[^>]*>(?:(?!<table)[\s\S])*?<\/table>/g, (t) => {
		if (!t.includes('<div class="mw-heading')) return t;
		const [open, ...rows] = t.replace(/<\/table>$/, "").split(/(?=<tr[\s>])/);
		const first = rows.findIndex((r) => /<td[\s>]/.test(r));
		const top = open + rows.slice(0, first).join("");
		const heading = (r) => /<div class="mw-heading[^>]*>\s*<h\d[^>]*>[\s\S]*?<\/h\d>/.exec(r)?.[0];
		return `${top}${rows.slice(first).map((r) => (heading(r) ? `</table>${heading(r)}</div>${top}` : r)).join("")}</table>`;
	});
}

/** the page split into sections: [{ path: ["Golden Horde"], html }] (h2/h3 titles above each part) */
function sections(html) {
	html = splitTables(html);
	const out = [];
	const path = [];
	let last = 0;
	let current = [];
	const re = /<div class="mw-heading mw-heading([2-4])"[^>]*>\s*<h\d[^>]*>([\s\S]*?)<\/h\d>/g;
	for (const m of html.matchAll(re)) {
		out.push({ path: current, html: html.slice(last, m.index) });
		const level = Number(m[1]);
		path.length = level - 2;
		path[level - 2] = text(m[2]);
		current = [...path];
		last = m.index + m[0].length;
	}
	out.push({ path: current, html: html.slice(last) });
	return out;
}

/** does a section path match one of the filters (prefix match on any level)? */
const inSections = (path, filters) =>
	// a filter matches a heading or a nested run of them, "House of Ascania / Table of rulers"; "Dynasty I" isn't "Dynasty IX"
	!filters?.length || path.some((_, i) => filters.some((f) => {
		const p = path.slice(i).join(" / ");
		return p.toLowerCase().startsWith(f.toLowerCase()) && !/[\p{L}\p{N}]/u.test(p[f.length] ?? "");
	}));

const INTERLANG = /\s*\[\s*[a-z]{2,3}(?:\s*;\s*[a-z]{2,3})*\s*\]/g; // "Göran Boije [ et ; sv ]": links to other languages
const MONTH_BEFORE = /(?:\d{1,2} )?(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+$/i;
const NOT_RULERS = /^(references|sources|bibliography|see also|further reading|external links|notes|citations|footnotes|literature)/i;

/** "Antipatrid dynasty (310–294 BC)": the dates below may leave the BC out. the innermost heading with an era decides */
function bcHeading(path) {
	const h = path.findLast((x) => /\d\s*(BCE?|CE|AD)\b|\b(CE|AD)\s*\d/.test(x));
	return !!h && !/\b(CE|AD)\b/.test(h);
}

/** bullet lists ("Ziaelas 254–228 BC", "Hülëgü (1256–1265)"): a name first, then its reign */
function rulersFromList(html, bcHead = false) {
	const out = [];
	html = html.split(/<div[^>]*class="[^"]*(?:navbox|reflist)|<ol class="references"/)[0];
	for (const m of html.matchAll(/<li(?:\s[^>]*)?>([\s\S]*?)<\/li>/g)) {
		const item = m[1].replace(/<ul[\s\S]*$/, ""); // nested lists are their own items
		const t = text(item)
			.replace(/\n/g, " ")
			.replace(/\(\s*(?:(?:\d(?:st|nd|rd|th) (?:time|term|reign)|acting)\s*[,;]\s*)+/gi, "("); // "(2nd time, acting; 1600 – 1601)"
		const at = t.search(/\d/);
		if (at < 2 || at > 110) continue; // "King Ping of Chu (楚平王) (Xiong Qiji 熊弃疾, changed to Xiong Ju 熊居) ruled 528–516 BC"
		const open = t.lastIndexOf("(", at);
		const month = MONTH_BEFORE.exec(t.slice(0, at))?.index; // "Nikolay Matveyev December 1921 – ..."
		const from = open >= 0 && at - open < 14 ? open : (month ?? Math.max(at - 6, 0)); // "(November 1568 – 1570)" with its month
		const span = reign(t.slice(from, at + 60), bcHead);
		if (!span) continue;
		const l = link(item);
		const head = t.slice(0, open < 0 && month ? month : at).split(/\s,|,\s|\s\(|\sfl\.|\s–\s|\s-\s/)[0].replace(/[\s,(:–-]*(c\.|ca\.|fl\.|r\.|reigned|d\.)?\s*$/i, "").trim();
		const name = (l && t.startsWith(l.name) ? l.name : head).replace(INTERLANG, ""); // "Hipparinus [ de ]"
		if (!name || name.length > 60 || /^(unknown|interregnum)/i.test(name)) continue;
		out.push({ name, ...(l && t.startsWith(l.name) && { wiki: l.wiki }), ...span });
	}
	return out;
}

/** rulers from the wikitables of a page (optionally only some sections), bullet lists where a section has no table rows: [{ name, wiki?, from, to, section }] */
export function rulersFromPage(html, filters, where, nameHead, title = "") {
	const out = [];
	for (const sec of sections(withoutNavigation(html))) {
		// the page's own title names the part above the first heading (List of Kazakh khans)
		if (sec.path.some((h) => NOT_RULERS.test(h))) continue;
		const wanted = inSections(sec.path.length ? sec.path : [title], filters);
		const before = out.length;
		const bcSec = bcHeading(sec.path);
		// wikitables, and plain tables without a class (Athens' dynasties) - never navboxes or infoboxes; innermost only
		// (a layout table holds West and East Francia side by side)
		for (const t of sec.html.matchAll(/<table(?![^>]*class="(?![^"]*wikitable))[^>]*>((?:(?!<table)[\s\S])*?)<\/table>/g)) {
			// a table's caption works like a heading of its own ("Chen dynasty", one of five tables under "Southern dynasties")
			const caption = /<caption[^>]*>([\s\S]*?)<\/caption>/.exec(t[1]);
			if (!wanted && !(caption && inSections([...sec.path, text(caption[1])], filters))) continue;
			const rows = grid(t[1]);
			// header rows on top of each other ("Term of office" over "Took office" / "Left office") read as one per column
			const heads = rows.filter((r) => r.every((c) => c.head) && new Set(r).size > 1);
			const headRow = heads.length ? [...Array(Math.max(...heads.map((r) => r.length))).keys()].map((i) => ({ text: heads.map((r) => r[i]?.text ?? "").join(" ") })) : [];
			const body = rows.filter((r) => !r.every((c) => c.head) && new Set(r).size > 1); // a full-width cell is a dynasty caption
			if (!body.length) continue;
			const width = Math.max(...body.map((r) => r.length));
			// columns: by header, else by content (name = most cells with a link, reign = most cells with a year span)
			const score = (fn) => [...Array(width).keys()].map((i) => body.filter((r) => r[i] && fn(r[i])).length);
			// a column headed "Name" wins over a title ("President" can span the portrait and the name)
			// ("Title Name (Birth–Death)" is the name column - Montenegro, Serbia - but a "Title" column alone is not)
			let ni = nameHead ? headRow.findIndex((c) => c.text.toLowerCase().startsWith(nameHead.toLowerCase())) : -1; // "name": "Title" in wp-sources.json (Göktürks)
			if (ni < 0) ni = headRow.findIndex((c) => /\bname\b/i.test(c.text) && !/portrait|picture|image|titular/i.test(c.text));
			if (ni < 0) ni = headRow.findIndex((c) => NAME_HEAD.test(c.text) && !/portrait|picture|image|titular|title/i.test(c.text));
			let ri = headRow.findIndex((c, i) => i !== ni && REIGN_HEAD.test(c.text));
			// "Reigned from" + "Reigned until" in two columns
			const fi = headRow.findIndex((c) => FROM_HEAD.test(c.text));
			const ti = headRow.findIndex((c, i) => i > fi && UNTIL_HEAD.test(c.text));
			const notes = new Set(headRow.flatMap((c, i) => (NOTES_HEAD.test(c.text) ? [i] : [])));
			const bcCol = (i) => bcSec || (/\bBCE?\b/.test(headRow[i]?.text ?? "") && !/\b(CE|AD)\b/.test(headRow[i].text)); // "Tentative reign (BCE)"
			let pi = headRow.findIndex((c, i) => i !== ni && /personal name|birth name/i.test(c.text));
			if (pi < 0 && nameHead) pi = headRow.findIndex((c, i) => i !== ni && /^name$/i.test(c.text.trim())); // "Title" chosen, the personal name is just "Name" (Qi)
			const yearScore = score((c) => !!reign(c.text) && /\d/.test(c.text)).map((v, i) => (notes.has(i) || i === ni ? -1 : v)); // a name cell's "(1897–1938)" are life dates
			if (ri < 0 || yearScore[ri] < body.length / 3) ri = fi >= 0 ? fi : yearScore.indexOf(Math.max(...yearScore));
			// "Pier Luigi / 16 September 1545 – 10 September 1547": the reign in the name cell, no other column has it
			// "Rule" over two cells (start, end) - Lords of Milan. a range in the first one = two chronologies (Zhou), the first counts
			const wide = ri >= 0 && fi < 0 && heads.some((h) => h[ri] && h[ri] === h[ri + 1] && REIGN_HEAD.test(h[ri].text));
			const afterName = (c) => c.text.split("\n").slice(1).join(" ");
			const inName = ni >= 0 && body.filter((r) => r[ni] && /\d.*[-–—].*\d/.test(afterName(r[ni])) && reign(afterName(r[ni]))).length;
			if ((ri < 0 || yearScore[ri] < body.length / 3) && inName >= body.length / 3) ri = ni;
			if (ni < 0) {
				const linkScore = score((c) => !!link(c.html) && !reign(c.text));
				ni = linkScore.indexOf(Math.max(...linkScore));
			}
			// "where": {"Ruling part": "^Kingdom of (Eastern |Western )?Georgia"} keeps the rows whose column matches
			// a table without that column is kept whole (Brandenburg's Luxembourg table)
			const keep = Object.entries(where ?? {}).map(([h, re]) => [headRow.findIndex((c) => c.text.toLowerCase().startsWith(h.toLowerCase())), new RegExp(re, "i")]).filter(([i]) => i >= 0);
			for (const r of body) {
				if (keep.some(([i, re]) => !re.test(r[i]?.text ?? ""))) continue;
				const nc = r[ni];
				const rc = r[ri];
				if (!nc || !rc || (nc === rc && ri !== ni)) continue;
				if (fi >= 0 && ti >= 0 && rc === r[ti] && rc.text.length > 60) continue; // a description across the date columns (Kazakh SSR), not a term
				let span = reign(ri === ni ? afterName(nc) : rc.text, bcCol(ri));
				if (span && fi >= 0 && ti >= 0 && ri === fi && r[ti]) span = { from: span.from, to: reign(r[ti].text, bcCol(ti))?.to ?? span.to };
				else if (span && wide && r[ri + 1] && r[ri + 1] !== rc && span.from === span.to && !/^fl\./.test(rc.text)) span = { from: span.from, to: reign(r[ri + 1].text, bcCol(ri + 1))?.to ?? span.to };
				// "None, known by his personal name", "Unknown", "—": a Chinese or Balhae ruler without a temple or posthumous name
				const other = pi >= 0 && r[pi] && r[pi] !== nc ? r[pi] : null;
				const own = link(nc.html);
				const from = !own && other && /^(none\b|unknown$|[—–-]$)/i.test(nc.text.trim()) ? other : nc;
				const l = own ?? (other && link(other.html));
				const name = ((own ?? link(from.html))?.name || from.text.split("\n")[0]).replace(/\s*\(.*$/, "").replace(INTERLANG, "").trim(); // "Nikolay Georgiev [ bg ]": a link to another language
				if (!span || !name || name.length > 80 || TITLE_ONLY.test(name)) continue;
				// "1330–1332" over "1339–1344" in one cell: two reigns
				const lines = ri === ni || span.from.startsWith("-") ? [] : rc.text.split("\n").filter((x) => x.trim());
				const spans = lines.length > 1 && lines.every((x) => /^\s*\d{3,4}(\s*[–-]\s*\d{3,4})?\s*$/.test(x)) && !(fi >= 0 && ti >= 0) ? lines.map((x) => reign(x)) : [span];
				for (const one of spans) out.push({ name, ...(l && { wiki: l.wiki }), ...one, section: sec.path.join(" / ") });
			}
		}
		if (wanted && out.length === before) for (const r of rulersFromList(sec.html, bcSec)) out.push({ ...r, section: sec.path.join(" / ") });
	}
	return out;
}

/** the "reign" field of an infobox, as plain text */
export function infoboxReign(wikitext) {
	const m = /\|\s*reign\s*=\s*([^\n]*)/.exec(wikitext);
	if (!m) return null;
	return m[1]
		.replace(/\{\{(?:circa|c\.)\|?([^}|]*)[^}]*\}\}/gi, "c. $1")
		.replace(/\{\{[^}]*\}\}/g, " ")
		.replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1")
		.replace(/<[^>]+>/g, " ")
		.replace(/'''?/g, "")
		.trim();
}
