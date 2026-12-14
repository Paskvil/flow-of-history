// lane packing: polities that don't overlap in time share a lane, a successor prefers its predecessor's lane

import { endOf, type Polity, type Region } from "./data";

export interface Lane {
	polities: Polity[];
	end: number;
}

export interface Group {
	region: Region; // top-level region
	y: number; // top of the group header, px from the top of the content
	lanes: Lane[];
}

export interface Layout {
	groups: Group[];
	laneOf: Map<string, { group: Group; lane: number }>;
	height: number;
}

export const HEADER = 26; // group header height
export const LANE = 36; // lane height: name line + bar
export const NAME_H = 13; // name line above the bar
export const BAR_H = 19;
const GAP_YEARS = 2; // minimum gap between two polities in one lane

export function layout(polities: Polity[], regions: Region[], visible: (p: Polity) => boolean): Layout {
	const groups: Group[] = [];
	const laneOf = new Map<string, { group: Group; lane: number }>();
	let y = 0;
	for (const region of regions) {
		const members = polities.filter((p) => visible(p) && topRegion(p) === region.id).sort((a, b) => a.f - b.f || b.imp - a.imp);
		if (!members.length) continue;
		const group: Group = { region, y, lanes: [] };
		for (const p of members) {
			const start = p.f - p.ff / 2;
			const free = (l: Lane) => l.end + GAP_YEARS <= start;
			// predecessor's lane if it's free, else the first free lane, else a new one
			let lane = -1;
			for (const pred of p.after ?? []) {
				const at = laneOf.get(pred);
				if (at?.group === group && free(group.lanes[at.lane])) {
					lane = at.lane;
					break;
				}
			}
			if (lane < 0) lane = group.lanes.findIndex(free);
			if (lane < 0) lane = group.lanes.push({ polities: [], end: -Infinity }) - 1;
			group.lanes[lane].polities.push(p);
			group.lanes[lane].end = endOf(p) + (p.tf ?? 0) / 2;
			laneOf.set(p.id, { group, lane });
		}
		groups.push(group);
		y += HEADER + group.lanes.length * LANE;
	}
	return { groups, laneOf, height: y };
}

/** the top-level region a polity is grouped under: its first region */
export const topRegion = (p: Polity) => p.regions[0].split(".")[0];

/** y of a lane's top, px from the top of the content */
export const laneY = (g: Group, lane: number) => g.y + HEADER + lane * LANE;
