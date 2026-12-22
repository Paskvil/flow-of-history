// shared by the build steps: reading files, the report, and a date pair as numbers
import { readdir, readFile } from "node:fs/promises";
import { parseDate } from "../lib.mjs";

export const root = new URL("../../", import.meta.url);
export const readJson = async (p) => JSON.parse(await readFile(new URL(p, root), "utf8"));
export const readDir = async (dir) => {
	try {
		return (await readdir(new URL(dir, root))).filter((f) => f.endsWith(".json"));
	} catch {
		return [];
	}
};

export const NOW = new Date().getFullYear() + (new Date().getMonth() + 1) / 12; // fractional, so a term that began this November still counts

/** what was dropped, moved or changed on the way: written to .cache/build-report.json */
export const report = { dropped: [], rulersDropped: 0, rulersEndInferred: 0, rulersMerged: 0 };

const round = (x) => Math.round(x * 1000) / 1000;
/** { from, to } as source dates -> the same plus numbers: start, end and the widths of their uncertainty */
export const span = (from, to) => {
	if (to === from) {
		// one date for both ends ("Mursili II (-1300~d)", "Colmán Mór (c. 574)"): the term lasts that day/month/year/decade, a circa is no length.
		// it starts where any term with that start date starts (mid-interval), so it doesn't reach into its neighbours
		const { y, fade } = parseDate(from.replace(/\?$/, ""));
		return { from, to, f: round(y), ff: 0, t: round(y + Math.max(fade, 1 / 365.25)), tf: 0 };
	}
	const f = parseDate(from);
	const t = to ? parseDate(to) : null;
	return { from, to: to ?? null, f: round(f.y), ff: round(f.fade), t: t && round(t.y), tf: t && round(t.fade) };
};
