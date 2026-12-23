// shared helpers of the data pipeline

/** "Kingdom_of_France" -> "kingdom-of-france" */
export const slugify = (title) =>
	title
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");

/** a polity's id: its page as a slug, or the Q id when nothing of the title is left ("南宋" -> "q1147043") */
export const polityId = (wiki, wd) => slugify(wiki ?? "") || wd.toLowerCase();

/** "Point(2.35 48.85)" -> [2.35, 48.85] */
export function parsePoint(wkt) {
	const m = /^Point\(([-\d.eE]+) ([-\d.eE]+)\)$/.exec(wkt);
	return m ? [Number(m[1]), Number(m[2])] : null;
}

export const inBox = ([lon, lat], [x0, y0, x1, y1]) => lon >= x0 && lon <= x1 && lat >= y0 && lat <= y1;

/** a leaf region holds a point if any of its boxes does ("box", or "boxes" for regions one box can't fit: Central Asia + Mongolia) */
export const inRegion = (point, leaf) => (leaf.boxes ?? [leaf.box]).some((b) => inBox(point, b));
export const leafRegions = (regions) => regions.flatMap((r) => (r.children ? leafRegions(r.children) : [r]));

/*
 * dates in the source files: astronomical year (1 BC = 0), Gregorian, as precise as known
 *   "1792-09-21" day, "1792-09" month, "1792" year,
 *   "1790~d" decade, "1700~c" century, "1000~m" millennium (Wikidata's own year for that precision),
 *   a trailing "?" = circa
 */
const SUFFIX = { 8: "~d", 7: "~c", 6: "~m" };

/** Wikidata timeValue + precision -> source date string (null for unusable values) */
export function wdDate(t, prec, circa = false) {
	const m = /^(-?\d+)-(\d\d)-(\d\d)T/.exec(t);
	if (!m) return null;
	const y = Number(m[1]);
	const p = Number(prec);
	let s;
	if (p >= 11) s = `${y}-${m[2]}-${m[3]}`;
	else if (p === 10) s = `${y}-${m[2]}`;
	else if (p === 9) s = `${y}`;
	else s = `${y}${SUFFIX[p] ?? "~m"}`;
	return circa ? `${s}?` : s;
}

/** sorts Wikidata time values ("-0321-01-01T00:00:00Z"), earliest first. Date.parse gives NaN for BC years, and as text they sort backwards */
export const byTime = (a, b) => timeKey(a) - timeKey(b) || 0;
const timeKey = (t) => {
	const m = /^([-+]?\d+)-(\d\d)-(\d\d)/.exec(t);
	return m ? Number(m[1]) * 400 + Number(m[2]) * 32 + Number(m[3]) : NaN;
};

/** two values for one date, the first wins - unless the second only says it more exactly ("1092", "1092-04-07") */
export const moreExact = (a, b) => (a === undefined || b?.startsWith(`${a}-`) ? b : a);

/**
 * source date string -> { y, fade }: y is the middle of the interval the date stands for,
 * as a fractional year; fade is that interval's width in years (0 for an exact day)
 */
export function parseDate(s) {
	const m = /^(-?\d+)(?:-(\d\d))?(?:-(\d\d))?(~[dcm])?(\?)?$/.exec(s);
	if (!m) throw new Error(`bad date "${s}"`);
	const y = Number(m[1]);
	let mid, fade;
	if (m[3]) [mid, fade] = [y + (Number(m[2]) - 1) / 12 + (Number(m[3]) - 0.5) / 365.25, 0];
	else if (m[2]) [mid, fade] = [y + (Number(m[2]) - 0.5) / 12, 1 / 12];
	else if (m[4] === "~d") [mid, fade] = [y > 0 ? y + 5 : -Math.floor((1 - y) / 10) * 10 - 4, 10]; // "-1330~d" = the 1330s BC = 1339-1330 BC
	else if (m[4] === "~c") [mid, fade] = [y, 100]; // Wikidata's century year is ambiguous (1700 vs 1701), centre on it
	else if (m[4] === "~m") [mid, fade] = [y, 1000];
	else [mid, fade] = [y + 0.5, 1];
	if (m[5]) {
		// circa: guess the uncertainty from how round the number is ("c. 1200 BC" vs "c. 983")
		const round = y % 100 === 0 ? 100 : y % 10 === 0 ? 20 : 10;
		fade = Math.max(fade, round);
	}
	return { y: mid, fade };
}
