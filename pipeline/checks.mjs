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

/**
 * a page used by several polities without "sections" would give each of them all its rulers. only entries in `fresh` (just
 * added by `map`) are marked for that - the others have been reviewed and stay as they are
 */
export function markShared(sources, fresh) {
	const byPage = new Map();
	for (const [id, s] of Object.entries(sources)) if (s.page && !s.sections) (byPage.get(s.page) ?? byPage.set(s.page, []).get(s.page)).push(id);
	for (const ids of byPage.values())
		if (ids.length > 1) for (const id of ids) if (fresh.has(id)) Object.assign(sources[id], { status: "suggested", note: `shared with ${ids.filter((x) => x !== id).join(", ")} - add "sections"` });
}
