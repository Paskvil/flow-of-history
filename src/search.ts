// search over polity and ruler names: word-prefix matching, every query word must match

import type { Period, Polity, Ruler } from "./data";

export interface Entry {
	name: string;
	key: string; // normalized name
	polity: Polity;
	ruler?: Ruler;
	period?: Period; // a folded period (SFR Yugoslavia in Yugoslavia): picking it shows the polity, zoomed to the period
	also?: number; // the same person's terms in other polities (Charles V: Spain, Aragon, ...)
}

// letters that are no base letter + accent, so NFKD keeps them ("Głogów", "Ørsted", "Đurađ", "Æthelred", "Sığırcık")
const LETTERS: Record<string, string> = { ł: "l", ø: "o", đ: "d", ð: "d", þ: "th", ß: "ss", æ: "ae", œ: "oe", ı: "i", ħ: "h", ŀ: "l" };

export const normalize = (s: string) =>
	s
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/[łøđðþßæœıħŀ]/g, (c) => LETTERS[c]);

export function buildIndex(polities: Polity[]): Entry[] {
	const out: Entry[] = [];
	for (const p of polities) {
		out.push({ name: p.name, key: normalize(p.name), polity: p });
		for (const per of p.periods ?? []) out.push({ name: per.name, key: normalize(per.name), polity: p, period: per });
		for (const r of p.rulers ?? []) out.push({ name: r.name, key: normalize(r.name), polity: p, ruler: r });
	}
	return out;
}

/** best matches first: whole-name prefix, then word prefixes, then substrings; ties go to the more important (more Wikipedia languages) */
export function search(index: Entry[], query: string, kinds = { polities: true, rulers: true }, limit = 40) {
	const words = normalize(query).split(/\s+/).filter(Boolean);
	if (!words.length) return { top: [], all: [] };
	const scored: [Entry, number][] = [];
	for (const e of index) {
		if (!(e.ruler ? kinds.rulers : kinds.polities)) continue; // a folded period counts as a polity
		let score = 0;
		for (const w of words) {
			const at = e.key.indexOf(w);
			if (at < 0) {
				score = -1;
				break;
			}
			score += at === 0 ? 3 : /[\s,(-]/.test(e.key[at - 1]) ? 2 : 1;
		}
		if (score > 0) scored.push([e, score]);
	}
	const imp = (e: Entry) => (e.ruler ? (e.ruler.imp ?? 0) : e.polity.imp);
	scored.sort(([a, sa], [b, sb]) => sb - sa || imp(b) - imp(a) || a.name.length - b.name.length);
	// one row per person: their most important polity first, the rest counted
	const top: Entry[] = [];
	const byPerson = new Map<string, Entry>();
	// a person is their Wikidata item: names repeat (two Antonio de Bonas in Ragusa) and article titles vary (redirects).
	// a ruler with an article but no item ("wp:...") is matched to the item of the same article
	const items = new Map<string, string>();
	for (const [{ ruler: r }] of scored) if (r?.wiki && /^Q\d/.test(r.wd)) items.set(r.wiki, r.wd);
	const personOf = (r: Ruler) => (/^Q\d/.test(r.wd) ? r.wd : ((r.wiki && items.get(r.wiki)) ?? r.wd));
	for (const [e] of scored) {
		const person = e.ruler ? personOf(e.ruler) : null;
		const first = person && byPerson.get(person);
		if (first) first.also = (first.also ?? 0) + 1;
		else {
			const row = { ...e, also: 0 };
			if (person) byPerson.set(person, row);
			if (top.length < limit) top.push(row);
		}
	}
	return { top, all: scored.map(([e]) => e) };
}
