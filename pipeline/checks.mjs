// checks on the Wikipedia layer that need no network
import { parseDate } from "./lib.mjs";

// legendary kings (Theseus) aren't "human" on Wikidata but are who the list means - a set of characters or a given name isn't
const LEGENDARY = /king|queen|ruler|khagan|khan\b|legend|myth/i;
const NOT_ONE = /\bset of\b|\bname\b/i;

/** what speaks against this link: the reign has to fall into the person's life. fuzzy dates get their own width as slack */
export function linkProblems(ruler, person) {
	const out = [];
	if (!person.human && (!LEGENDARY.test(person.about ?? "") || NOT_ONE.test(person.about))) out.push("not a person on Wikidata");
	const at = (s) => s && parseDate(s);
	const [from, to, born, died] = [ruler.from, ruler.to, person.born, person.died].map(at);
	const width = (d) => (d.fade >= 100 ? 2 * d.fade : d.fade); // "died -1400~c" is the 14th century BC: up to 100 years off its own year
	const slack = (a, b) => (width(a) + width(b)) / 2 + 1;
	if (died && from.y > died.y + slack(from, died)) out.push(`died ${person.died}, before the reign`);
	if (born && to && to.y < born.y - slack(to, born)) out.push(`born ${person.born}, after the reign`);
	if (born && !died && from.y > born.y + 100 + slack(from, born)) out.push(`born ${person.born}, over 100 years earlier`);
	return out;
}

/** an entry's section filters: "sections": ["A", "B"], or "section": "A" (or "sections": "A") for a single one */
export const sectionsOf = (s) => (s.section || s.sections ? [s.section ?? [], s.sections ?? []].flat() : undefined);

/**
 * a reign known by a single circa date ("circa 458") as the ten years around it, cut where another ruler's dates begin or end
 * ("ends": "decade"). two such decades that overlap meet halfway
 */
export function circaDecades(rulers) {
	const circa = (r) => r.from === r.to && /^-?\d+\?$/.test(r.from);
	const year = (d) => Math.floor(parseDate(d).y);
	const spans = rulers.map((r) => ({ circa: circa(r), from: year(r.from), to: year(r.to ?? r.from) }));
	return rulers.map((r, i) => {
		if (!spans[i].circa) return r;
		const y = spans[i].from;
		let [from, to] = [y - 5, y + 5];
		for (const o of spans) {
			if (o.to < y) from = Math.max(from, o.circa ? Math.ceil((o.to + y) / 2) : o.to);
			if (o.from > y) to = Math.min(to, o.circa ? Math.ceil((o.from + y) / 2) : o.from);
		}
		return { ...r, from: `${from}?`, to: `${to}?` };
	});
}

/**
 * a page used by several polities without "sections" would give each of them all its rulers. only entries in `fresh` (just
 * added by `map`) are marked for that - the others have been reviewed and stay as they are
 */
export function markShared(sources, fresh) {
	const byPage = new Map();
	for (const [id, s] of Object.entries(sources)) if (s.page && !sectionsOf(s)) (byPage.get(s.page) ?? byPage.set(s.page, []).get(s.page)).push(id);
	for (const ids of byPage.values())
		if (ids.length > 1) for (const id of ids) if (fresh.has(id)) Object.assign(sources[id], { status: "suggested", note: `shared with ${ids.filter((x) => x !== id).join(", ")} - add "sections"` });
}
