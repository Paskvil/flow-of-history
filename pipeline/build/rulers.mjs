// step 3a: the ruler track of one polity
import { parseDate } from "../lib.mjs";
import { NOW, report, span } from "./common.mjs";

const RULER_SLACK = 25; // years a ruler's term may stick out of its polity's span (fuzzy dates)

/** a polity's ruler terms: outside ones dropped, missing ends inferred, one person's adjacent terms merged */
export function buildRulers(s, sp) {
	// Wikipedia lists often cover more than the polity (all presidents of Czechoslovakia): there only overlapping terms count
	const bounds = (r) => (r.wp ? [sp.f, sp.t ?? NOW] : [sp.f - RULER_SLACK, (sp.t ?? NOW) + RULER_SLACK]);
	const seen = new Set();
	const terms = (s.rulers ?? [])
		.filter((r) => r.from)
		.filter((r) => !seen.has(`${r.wd}|${r.office}|${r.from}`) && seen.add(`${r.wd}|${r.office}|${r.from}`))
		.map((r) => ({ ...r, f: parseDate(r.from).y }))
		.sort((a, b) => a.f - b.f);
	report.rulersDropped += (s.rulers?.length ?? 0) - terms.length;
	const out = [];
	for (let [i, r] of terms.entries()) {
		let to = r.to;
		if (!to) {
			// no end: until the next holder of the same office, else (last holder) until the polity ends
			const next = terms.slice(i + 1).find((n) => n.office === r.office && n.f > r.f);
			to = next ? next.from : s.to;
			if (to) report.rulersEndInferred++;
		}
		const rs = span(r.from, to);
		const [lo, hi] = bounds(r);
		const end = rs.t ?? hi;
		if (end < lo || rs.f > hi || end < rs.f) {
			report.rulersDropped++; // outside the polity (shared office) or broken dates
			continue;
		}
		// the same person again (several office items, re-dated terms): merge overlapping or adjacent terms
		const prev = out.findLast((o) => o.wd === r.wd);
		if (prev && rs.f <= (prev.t ?? Infinity) + 1) {
			if (prev.t !== null && (rs.t === null || rs.t > prev.t)) Object.assign(prev, { to: rs.to, t: rs.t, tf: rs.tf });
			report.rulersMerged++;
			continue;
		}
		// a merged Wikipedia term of a Wikidata ruler takes the Wikidata name and life dates
		if (r.wp) r = { ...r, ...terms.find((t) => !t.wp && t.wd === r.wd), from: r.from, f: r.f };
		// where it came from, for the curation view: a folded period or moved from another polity, the Wikipedia layer, an override
		const origin = { ...(r.via && { via: r.via }), ...(r.fix ? { src: "fix" } : r.wp ? { src: "wp" } : {}) };
		out.push({ wd: r.wd, name: r.name, ...(r.wiki && { wiki: r.wiki }), ...(r.importance && { imp: r.importance }), ...(r.born && { born: r.born }), ...(r.died && { died: r.died }), ...origin, ...rs });
	}
	return out;
}
