// how a polity ended, from its override: "ended": { "how": "conquered", "by": "<Q id>", "note": "..." }
// a conquest is no succession: the link from a polity to who ended it is dropped, whichever side it comes from
const HOW = ["conquered", "annexed", "overthrown", "dissolved"]; // overthrown: from within, by someone not on the timeline
export const FORWARD = ["replacedBy", "followedBy"];
export const BACK = ["replaces", "follows"];

/** -> { ended: polity id -> { how, by?: polity id, note? }, warnings } */
export function endings({ sources, byWd, overrides }) {
	const ended = new Map();
	const warnings = [];
	for (const s of sources) {
		if (!s.ended) continue;
		const { how, by, note } = s.ended;
		if (!HOW.includes(how)) throw new Error(`${s.id}: ended "${how}": use ${HOW.join(", ")} (and "note" for the rest)`);
		const who = by && byWd.get(by);
		if (by && !who) warnings.push(`${s.id}: ended by ${by}, which isn't built`);
		if (who === s) warnings.push(`${s.id}: ended by itself`);
		if (!s.to) warnings.push(`${s.id}: "ended", but it has no end date`);
		const known = who && who !== s;
		ended.set(s.id, { how, ...(known && { by: who.id }), ...(note && { note }) });
		// fetched links are expected to be wrong, one written into an override contradicts a decision
		const linked = (rel, types, wd) => rel?.some((r) => types.includes(r.type) && r.wd === wd);
		if (known && (linked(overrides.get(s.id)?.rel, FORWARD, by) || linked(overrides.get(who.id)?.rel, BACK, s.wd)))
			warnings.push(`${s.id} -> ${who.id}: linked by an override, but "ended" says ${how} - link dropped`);
	}
	return { ended, warnings };
}
