// step 3a: the ruler track of one polity
import { parseDate } from "../lib.mjs";
import { NOW, report, span } from "./common.mjs";

const RULER_SLACK = 25; // years a ruler's term may stick out of its polity's span (fuzzy dates)

/** did somebody else rule in the gap between two terms of one person? (Henry VI in 1470-71, between Edward IV's reigns) */
function someoneBetween(terms, wd, end, start) {
	if (end === null || start <= end) return false; // no gap
	const DAYS = 0.02; // a week: lists count the day of a handover differently
	return terms.some((o) => {
		if (o.wd === wd || !o.to) return false;
		const { f, t } = span(o.from, o.to);
		return f >= end - DAYS && t <= start + DAYS && t > f;
	});
}

const DAY = 1 / 365.25;
const EXACT_DAY = /^-?\d+-\d\d-\d\d$/;
const COARSE = /^-?\d+(-\d\d)?$/; // a bare year or month
/** is `date` the day (or month) that the bare year or month `unit` stands for? "1500-07-20" in "1500-07", "1500-07" in "1500" */
const refines = (date, unit) => !!date && date.startsWith(`${unit}-`);
const sameUnit = (date, unit) => date === unit || refines(date, unit);

/** nobody rules after their death. "..1790" of somebody who died on 1790-02-20 ends that day (the next one may have to be elected
 * first), also "..0685-07" - not if the successor came earlier in that year or month (deposed, killed later) or the person came back.
 * a reign that goes on after the death ends with it too, if it's by less than two years (Wikidata has the successor's start there):
 * more than that is more likely the wrong person, listed in the report. up to 12 days can be a mix-up of the calendars */
function endAtDeath(terms, id) {
	for (const r of terms) {
		if (!r.died || !r.to || r.from === r.to || r.died === r.to || r.fix || !EXACT_DAY.test(r.died)) continue;
		const d = parseDate(r.died).y;
		const late = r.t - r.tf / 2 - d;
		const line = `${id}: ${r.name} (${r.wd}) ${r.from} .. ${r.to} -> ${r.died}`;
		if (refines(r.died, r.to)) {
			if (terms.some((o) => o !== r && (o.wd === r.wd ? o.f > r.f && o.f < d + 1 : EXACT.test(o.from) && sameUnit(o.from, r.to) && o.f < d - 12 * DAY))) continue;
		} else if (late <= 12 * DAY) continue;
		else if (late > 2 || d <= r.f) {
			(report.reignAfterDeath ??= []).push(line);
			continue;
		}
		if (d <= r.f) continue;
		if (!r.src) (report.endsFromDeath ??= []).push(line); // Wikidata could have the date too
		Object.assign(r, span(r.from, r.died));
	}
	return terms;
}

const EXACT = /^-?\d+-\d\d/; // a month is enough

/** "..1682" next to "1682-06-08..", "..1500-07" next to "1500-07-20..": a bare year or month is drawn at its middle, so it overlaps
 * its neighbour or leaves a gap. it takes the neighbour's more exact date instead, if that lies within it - only in the numbers, the
 * dates as text stay what the source says. left alone where it isn't clear who followed whom: somebody else came or went in the
 * same year (or month) without a more exact date, or alongside */
function meetNeighbours(terms) {
	const same = terms.map((r) => ({ ...r })); // decide on the dates as they were
	// 31 December rounds up; a term of one single month can reach into the next one
	const within = (y, unit) => {
		const u = parseDate(unit);
		return Math.abs(y - u.y) <= u.fade / 2 + 0.01;
	};
	for (const [i, a] of same.entries()) {
		if (a.from === a.to) continue;
		if (a.to && COARSE.test(a.to)) {
			const starts = same.filter((o, j) => j !== i && sameUnit(o.from, a.to));
			const next = starts.reduce((x, o) => (x && x.f <= o.f ? x : o), null);
			const others = same.some((o, j) => j !== i && next && o !== next && o.f < next.f && o.to && sameUnit(o.to, a.to)); // who did `next` follow?
			if (next && next.wd !== a.wd && starts.every((o) => refines(o.from, a.to)) && !others && next.f > a.f && within(next.f, a.to)) Object.assign(terms[i], { t: next.f, tf: next.ff });
		}
		if (COARSE.test(a.from)) {
			const ends = same.filter((o, j) => j !== i && o.to && sameUnit(o.to, a.from));
			const prev = ends.reduce((x, o) => (x && x.t >= o.t ? x : o), null);
			const others = same.some((o, j) => j !== i && prev && (o.t ?? Infinity) > prev.t && sameUnit(o.from, a.from));
			if (prev && prev.wd !== a.wd && ends.every((o) => refines(o.to, a.from)) && !others && prev.t < (a.t ?? Infinity) && within(prev.t, a.from)) Object.assign(terms[i], { f: prev.t, ff: prev.tf });
		}
	}
	return terms.sort((a, b) => a.f - b.f);
}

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
			// a guess never goes past the death ("next" can be a century later). a few days can be a mix-up of the calendars
			if (r.died && (COARSE.test(r.died) || EXACT_DAY.test(r.died))) {
				const d = parseDate(r.died);
				const guess = to ? parseDate(to) : { y: NOW, fade: 0 };
				if (d.y + d.fade / 2 >= r.f && d.y + d.fade / 2 < guess.y - guess.fade / 2 - 12 * DAY) to = r.died;
			}
			if (to) report.rulersEndInferred++;
		}
		const rs = span(r.from, to);
		const [lo, hi] = bounds(r);
		const end = rs.t ?? hi;
		if (end < lo || rs.f > hi || end < rs.f) {
			report.rulersDropped++; // outside the polity (shared office) or broken dates
			continue;
		}
		// the same person again (several office items, re-dated terms): merge overlapping or adjacent terms,
		// unless somebody else ruled in between
		const prev = out.findLast((o) => o.wd === r.wd);
		if (prev && rs.f <= (prev.t ?? Infinity) + 1 && !someoneBetween(terms, r.wd, prev.t, rs.f)) {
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
	return meetNeighbours(endAtDeath(out, s.id));
}
