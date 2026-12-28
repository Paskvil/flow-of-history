// lane packing: polities linked to each other form a cluster, packed on its own and then placed as one piece (like in Tetris),
// the biggest first - smaller clusters and unlinked polities fill the space around them

import { endOf, type Polity, type Region } from "./data";

export interface Lane {
	polities: Polity[]; // by start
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
	clusterOf: Map<string, Set<string>>; // the ids of a polity's cluster (all linked to each other, directly or not), itself included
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

const startOf = (p: Polity) => p.f - p.ff / 2;
const stopOf = (p: Polity) => endOf(p) + (p.tf ?? 0) / 2;

/** groups polities linked by `after`, directly or through others: the biggest first, then by start */
function clusters(members: Polity[]): Polity[][] {
	const parent = new Map(members.map((p) => [p.id, p.id]));
	const root = (id: string) => {
		while (parent.get(id) !== id) id = parent.get(id)!;
		return id;
	};
	for (const p of members) for (const a of p.after ?? []) if (parent.has(a)) parent.set(root(p.id), root(a));
	const byRoot = new Map<string, Polity[]>();
	// sorted members: a cluster's first is its earliest
	for (const p of [...members].sort((a, b) => a.f - b.f || b.imp - a.imp)) {
		const r = root(p.id);
		(byRoot.get(r) ?? byRoot.set(r, []).get(r)!).push(p);
	}
	return [...byRoot.values()].sort((a, b) => b.length - a.length || a[0].f - b[0].f || b[0].imp - a[0].imp);
}

interface Piece {
	p: Polity;
	lane: number; // within the cluster
	from: number; // years it takes up in its lane
	to: number;
}

/** packs one cluster (sorted by start): the predecessor's lane if it's free, else the free lane closest to it, else a new one */
function packCluster(members: Polity[]): Piece[] {
	const at = new Map<string, Piece>();
	const last: Piece[] = []; // the last piece in each lane
	for (const p of members) {
		const start = startOf(p);
		const preds = (p.after ?? []).flatMap((id) => at.get(id) ?? []);
		// a same-year handover is fine in the predecessor's lane
		const pred = preds.find((q) => last[q.lane] === q && q.to <= start + 1);
		let lane = pred ? pred.lane : -1;
		if (lane < 0) {
			const near = preds[0]?.lane ?? 0;
			last.forEach((q, i) => {
				if (q.to + GAP_YEARS <= start && (lane < 0 || Math.abs(i - near) < Math.abs(lane - near))) lane = i;
			});
		}
		if (lane < 0) lane = last.length;
		// the gap after its predecessor stays free, for the line between them
		const piece = { p, lane, from: pred ? Math.min(pred.to, start) : start, to: stopOf(p) };
		last[lane] = piece;
		at.set(p.id, piece);
	}
	return [...at.values()];
}

export function layout(polities: Polity[], regions: Region[], visible: (p: Polity) => boolean, lineages: Polity[][]): Layout {
	const laneOf = new Map<string, { group: Group; lane: number }>();
	const clusterOf = new Map<string, Set<string>>();
	const mark = (cluster: Polity[]) => {
		const ids = new Set(cluster.map((p) => p.id));
		for (const id of ids) clusterOf.set(id, ids);
	};
	const put = (group: Group, pieces: Piece[], base: number) => {
		for (const { p, lane } of pieces) {
			while (group.lanes.length <= base + lane) group.lanes.push({ polities: [] });
			group.lanes[base + lane].polities.push(p);
			laneOf.set(p.id, { group, lane: base + lane });
		}
	};
	// terms sticking out of a bar (Wikidata's Valens in the Byzantine Empire, which starts in 395) are drawn only
	// where the lane is free, never over a lane-mate's bar - its own bar always stays free
	const finish = (group: Group) => {
		for (const l of group.lanes) {
			l.polities.sort((a, b) => a.f - b.f);
			l.polities.forEach((p, i) => {
				const prev = l.polities[i - 1];
				const next = l.polities[i + 1];
				p.free = [Math.min(prev ? stopOf(prev) : -Infinity, startOf(p)), Math.max(next ? startOf(next) : Infinity, stopOf(p))];
			});
		}
		return group;
	};
	const pack = (region: Region, members: Polity[], y: number) => {
		const group: Group = { region, y, lanes: [], pinned: false };
		const taken: [number, number][][] = []; // per lane
		for (const cluster of clusters(members)) {
			mark(cluster);
			const pieces = packCluster(cluster);
			// the first height where the whole piece fits
			let base = 0;
			const fits = ({ lane, from, to }: Piece) => !taken[base + lane]?.some(([a, b]) => from < b + GAP_YEARS && a < to + GAP_YEARS);
			while (!pieces.every(fits)) base++;
			for (const { lane, from, to } of pieces) (taken[base + lane] ??= []).push([from, to]);
			put(group, pieces, base);
		}
		return finish(group);
	};

	const pinned = new Set(lineages.flat().map((p) => p.id));
	let band: Group | null = null;
	if (lineages.length) {
		band = { region: PINNED, y: 0, lanes: [], pinned: true };
		const done = new Set<string>();
		for (const chain of lineages) {
			const fresh = chain.filter((p) => !done.has(p.id)); // lineages can share polities
			fresh.forEach((p) => done.add(p.id));
			// lanes of its own for each lineage
			put(band, packCluster(fresh.sort((a, b) => a.f - b.f || b.imp - a.imp)), band.lanes.length);
		}
		finish(band);
		clusters([...new Set(lineages.flat())]).forEach(mark);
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
	return { groups, band, laneOf, clusterOf, height: y };
}

export const groupHeight = (g: Group) => HEADER + g.lanes.length * LANE;

/** the top-level region a polity is grouped under: its first region */
export const topRegion = (p: Polity) => p.regions[0].split(".")[0];

/** y of a lane's top, px from the top of its area */
export const laneY = (g: Group, lane: number) => g.y + HEADER + lane * LANE;
