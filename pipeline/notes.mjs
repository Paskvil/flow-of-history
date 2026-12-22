// rulers written by hand into an entry's "note" in wp-sources.json ("status": "manual")
import { reign } from "./wikipedia.mjs";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** one end of a hand-written range: "26 Mar 983", "Dec 949", "988/9", "1919" -> { d?, m?, y?, alt? } */
function handEnd(s) {
	const m = /^(?:(\d{1,2})\s+)?(?:([a-z]{3})[a-z]*\.?\s*)?(?:(\d{1,4})(?:\/(\d{1,4}))?)?$/i.exec(s.trim());
	if (!m || !(m[1] || m[2] || m[3])) return null;
	const mi = m[2] ? MONTHS.indexOf(m[2].toLowerCase()) + 1 : 0;
	if (m[2] && !mi) return null;
	// "988/9" = 988 or 989: the alternative takes the earlier year's leading digits
	const alt = m[4] && Number(m[3].slice(0, m[3].length - m[4].length) + m[4]);
	return { d: m[1] && Number(m[1]), m: mi || undefined, y: m[3] && Number(m[3]), alt };
}

const fmtEnd = ({ y, m, d }) => `${y}${m ? `-${String(m).padStart(2, "0")}` : ""}${m && d ? `-${String(d).padStart(2, "0")}` : ""}`;

/** "6-12 Apr 1919", "Dec 949-26 Mar 983", "983-988/9", "1187" -> { from, to } in our date format */
export function handRange(s) {
	// our own format: "-679? - -629?" (astronomical years, "?" = circa)
	const own = /^\s*(-?\d+(?:~[dcm])?\??)\s*(?:[-–—−]\s*(-?\d+(?:~[dcm])?\??))?\s*$/.exec(s);
	if (own && own[1].startsWith("-")) return { from: own[1], to: own[2] ?? own[1] };
	// as Wikipedia writes it: "c. 680 – 630 BC", "27 BC – AD 14"
	if (/\b(BC|BCE|AD|CE)\b|c\.|\?/.test(s)) {
		const r = reign(s.replace(/\?/g, ""));
		const circa = (x) => (/c\.|\?/.test(x) ? "?" : "");
		if (r) {
			const [a, b = ""] = s.split(/\s+[-–—−]\s+|(?<=\d\??)\s*[-–—]\s*(?=c\.|\d|AD|CE)/);
			return { from: r.from.replace(/\?$/, "") + circa(a), to: r.to.replace(/\?$/, "") + circa(b || a) };
		}
	}
	const [a, b = a] = s.replace(/[–—−]/g, "-").split(/\s*-\s*/);
	const from = handEnd(a);
	if (from?.y && /-\s*$/.test(s.replace(/[–—−]/g, "-")) && !b.trim()) return { from: fmtEnd(from), to: "ongoing" }; // "17 nov 2026-"
	const to = handEnd(b);
	if (!to?.y || !from) return null;
	if (from.y && !from.m && !from.d && to.d && from.y <= 31) [from.d, from.y] = [from.y, undefined]; // "6-12 Apr 1919": 6 is a day
	from.y ??= to.y; // the start borrows the end's month and year
	if (from.y === to.y && !from.m && from.d) from.m = to.m;
	return { from: fmtEnd(from), to: fmtEnd({ ...to, y: Math.max(to.y, to.alt ?? 0) }) };
}

/** rulers written into a note by hand: "Name: dates, Name: dates" or "Name (dates), Name (dates)" (";" between entries if names hold commas), after any lead-in ("... -- ", "... - ") */
export function noteRulers(note = "") {
	const out = [];
	// entries separated by ";" may keep commas in their names ("Maurice, Prince of Orange (1585–1625); ...")
	if (note.includes(";")) {
		for (const part of note.split(/\s*;\s*/)) {
			const m = /^(.*?)\s*\(([^()]*\d[^()]*)\)\s*$/.exec(part) ?? /^(.*?):\s*([^:]*\d[^:]*)$/.exec(part); // the last bracket with a digit is the date
			const r = m && handRange(m[2]);
			if (r) out.push({ name: m[1].split(/\s+--?\s+/).at(-1).trim(), ...r });
		}
		return out;
	}
	const name = (s) => s.split(/\s+--?\s+/).at(-1).replace(/^[,;\s]+/, "").trim();
	// a name may hold brackets without digits, "Ekinchi (Khwarazm Shah) (1097)" - like a Wikipedia title
	for (const m of note.matchAll(/((?:[^,()]|\([^()\d]*\))+?)\s*\(([^()]*\d[^()]*)\)/g)) {
		const r = handRange(m[2]);
		if (r) out.push({ name: name(m[1]), ...r });
	}
	if (out.length) return out;
	for (const part of note.split(/,\s+(?=[^,]*:)/)) {
		const m = /^(.*?):\s*(.+)$/.exec(part);
		const r = m && handRange(m[2]);
		if (r) out.push({ name: name(m[1]), ...r });
	}
	return out;
}
