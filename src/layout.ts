// lane packing: polities that don't overlap in time share a lane, a successor prefers its predecessor's lane

import { endOf, type Polity, type Region } from "./data";

export interface Lane {
	polities: Polity[];
	end: number;
}

export interface Group {
	region: Region; // top-level region, or the pinned band
	y: number; // top of the group header, px from the top of its area (band or scrolling content)
	lanes: Lane[];
	pinned: boolean;
}

export interface Layout {
	groups: Group[]; // the scrolling content
	band: Group | null; // pinned lineages, frozen under the top axis
	laneOf: Map<string, { group: Group; lane: number }>;
	height: number; // of the scrolling content
}

export const HEADER = 26; // group header height
export const NAME_H = 13; // name line at the top of a lane
export const WARS_H = 15; // between name and bar: up to 3 rows of war bars (the selected polity's events)
export const BAR_Y = NAME_H + WARS_H; // bar top, relative to the lane
export const BAR_H = 19;
export const WAR_PITCH = 5; // a war row: 4 px bar + 1 px gap
export const LANE = BAR_Y + BAR_H + 3; // lane height
const GAP_YEARS = 2; // minimum gap between two polities in one lane

const PINNED: Region = { id: "pinned", name: "pinned" };

export function layout(polities: Polity[], regions: Region[], visible: (p: Polity) => boolean, lineages: Polity[][]): Layout {
	const laneOf = new Map<string, { group: Group; lane: number }>();
	// packs members into `group`, using only lanes from `base` on (each pinned lineage gets lanes of its own)
	const packInto = (group: Group, members: Polity[], base = 0) => {
		for (const p of [...members].sort((a, b) => a.f - b.f || b.imp - a.imp)) {
			const start = p.f - p.ff / 2;
			const free = (l: Lane) => l.end + GAP_YEARS <= start;
			// predecessor's lane if it's free (a same-year handover is fine there), else the first free lane, else a new one
			let lane = -1;
			for (const pred of p.after ?? []) {
				const at = laneOf.get(pred);
				if (at?.group === group && at.lane >= base && group.lanes[at.lane].end <= start + 1) {
					lane = at.lane;
					break;
				}
			}
			if (lane < 0) lane = group.lanes.findIndex((l, i) => i >= base && free(l));
			if (lane < 0) lane = group.lanes.push({ polities: [], end: -Infinity }) - 1;
			group.lanes[lane].polities.push(p);
			group.lanes[lane].end = endOf(p) + (p.tf ?? 0) / 2;
			laneOf.set(p.id, { group, lane });
		}
		// terms sticking out of a bar (Wikidata's Valens in the Byzantine Empire, which starts in 395) are drawn only
		// where the lane is free, never over a lane-mate's bar - its own bar always stays free
		for (const l of group.lanes)
			l.polities.forEach((p, i) => {
				const prev = l.polities[i - 1];
				const next = l.polities[i + 1];
				p.free = [
					Math.min(prev ? endOf(prev) + (prev.tf ?? 0) / 2 : -Infinity, p.f - p.ff / 2),
					Math.max(next ? next.f - next.ff / 2 : Infinity, endOf(p) + (p.tf ?? 0) / 2),
				];
			});
		return group;
	};
	const pack = (region: Region, members: Polity[], y: number) => packInto({ region, y, lanes: [], pinned: false }, members);

	const pinned = new Set(lineages.flat().map((p) => p.id));
	let band: Group | null = null;
	if (lineages.length) {
		band = { region: PINNED, y: 0, lanes: [], pinned: true };
		const done = new Set<string>();
		for (const chain of lineages) {
			const fresh = chain.filter((p) => !done.has(p.id)); // lineages can share polities
			fresh.forEach((p) => done.add(p.id));
			packInto(band, fresh, band.lanes.length);
		}
	}
	const groups: Group[] = [];
	let y = 0;
	for (const region of regions) {
		const members = polities.filter((p) => !pinned.has(p.id) && visible(p) && topRegion(p) === region.id);
		if (!members.length) continue;
		const g = pack(region, members, y);
		groups.push(g);
		y += groupHeight(g);
	}
	return { groups, band, laneOf, height: y };
}

export const groupHeight = (g: Group) => HEADER + g.lanes.length * LANE;

/** the top-level region a polity is grouped under: its first region */
export const topRegion = (p: Polity) => p.regions[0].split(".")[0];

/** y of a lane's top, px from the top of its area */
export const laneY = (g: Group, lane: number) => g.y + HEADER + lane * LANE;
