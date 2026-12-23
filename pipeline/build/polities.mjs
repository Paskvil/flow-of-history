// step 3: the polities as the app gets them, and their rulers per top region
import { report, span } from "./common.mjs";
import { endings } from "./ended.mjs";
import { buildRulers } from "./rulers.mjs";

const topOf = (leafId) => leafId.split(".")[0];

/** -> { polities, rulerChunks: top region -> { polity id: rulers[] } } */
export function buildPolities({ sources, overrides, byWd, redirects }) {
	const { ended, warnings } = endings({ sources, byWd, overrides });
	for (const w of warnings) console.warn(`  warning: ${w}`);
	const polities = [];
	const redirectedWd = new Set([...redirects.values()].map((r) => r.wd)); // "member of Ancient Rome" (Byzantium) is dropped
	// a folded period's membership of its own polity (DFY "member of" Yugoslavia) would make the polity a member of itself
	const keptMembership = (s, m) => !redirectedWd.has(m.wd) && byWd.get(m.wd)?.id !== s.id;
	// a polity and its folded periods can hold the same membership (France and the Fourth Republic in NATO): keep the earliest
	for (const s of sources)
		if (s.memberOf) {
			const first = new Map();
			for (const m of [...s.memberOf].sort((a, b) => (a.from ?? "~").localeCompare(b.from ?? "~"))) if (!first.has(m.wd)) first.set(m.wd, m);
			s.memberOf = [...first.values()];
		}
	const rulerChunks = new Map(); // top region -> { polityId: rulers[] }
	for (const s of sources) {
		const sp = span(s.from, s.to);
		if (sp.t !== null && sp.t < sp.f) {
			report.dropped.push(`${s.id}: ends before it starts (${s.from} .. ${s.to})`);
			continue;
		}
		// predecessors, from both directions of the succession links
		const after = new Set();
		for (const r of s.rel ?? []) if ((r.type === "replaces" || r.type === "follows") && byWd.has(r.wd)) after.add(byWd.get(r.wd).id);
		for (const o of sources) for (const r of o.rel ?? []) if ((r.type === "replacedBy" || r.type === "followedBy") && r.wd === s.wd) after.add(o.id);
		after.delete(s.id);
		for (const id of after) if (ended.get(id)?.by === s.id) after.delete(id);

		const rulers = buildRulers(s, sp);
		const chunk = topOf(s.regions[0]);
		polities.push({
			id: s.id,
			name: s.name,
			wiki: s.wiki,
			...(s.nominalTo && { nominalTo: s.nominalTo }), // an override cut the polity to its real end, the name lasted until then (Castile 1230, "in name" 1833)
			wd: s.wd,
			imp: s.importance,
			...sp,
			regions: s.regions,
			...(after.size && { after: [...after].sort() }),
			...(ended.has(s.id) && { ended: ended.get(s.id) }),
			...(rulers.length && { rc: chunk }),
			// folded periods (Francoist Spain in Spain), kept for display later
			...(s.periods && { periods: s.periods.map((per) => ({ ...per, ...span(per.from, per.to) })).sort((a, b) => a.f - b.f) }),
			// leagues, alliances, confederations (and polities we have) it belonged to - `id` when the organisation is one of ours
			...(s.memberOf?.some((m) => keptMembership(s, m)) && {
				memberOf: s.memberOf.filter((m) => keptMembership(s, m)).map((m) => ({ ...(byWd.has(m.wd) ? { id: byWd.get(m.wd).id } : { name: m.name, ...(m.wiki && { wiki: m.wiki }) }), wd: m.wd, ...(m.from && { from: m.from }), ...(m.to && { to: m.to }) })),
			}),
		});
		if (rulers.length) (rulerChunks.get(chunk) ?? rulerChunks.set(chunk, {}).get(chunk))[s.id] = rulers;
	}
	polities.sort((a, b) => a.f - b.f || a.id.localeCompare(b.id));
	// a successor older than its predecessor: a parent that took the land back, or a wrong link, or really a period of it - to review
	const byId = new Map(polities.map((p) => [p.id, p]));
	report.olderSuccessors = polities.flatMap((p) =>
		(p.after ?? []).map((id) => byId.get(id)).filter((q) => q && p.f < q.f).map((q) => `${q.id} (${q.from} .. ${q.to ?? ""}) -> ${p.id} (${p.from} .. ${p.to ?? ""})`),
	);
	return { polities, rulerChunks };
}
