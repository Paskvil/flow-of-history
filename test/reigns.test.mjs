// reigns as Wikipedia writes them, and as they're written by hand into a note. each case broke something once
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRulers } from "../pipeline/build/rulers.mjs";
import { handRange, noteRulers } from "../pipeline/notes.mjs";
import { reign } from "../pipeline/wikipedia.mjs";

const cases = (fn, list) => {
	for (const [text, from, to] of list) assert.deepEqual(fn(text), from === null ? null : { from, to }, text);
};

test("reign: two dates on two lines", () =>
	cases(reign, [
		["November 1276\nDecember 1282", "1276-11", "1282-12"], // not the 76th of December
		["January 1430\nMarch 1440", "1430-01", "1440-03"],
		["20 March\n9 October 1619", "1619-03-20", "1619-10-09"], // not the year 9
		["20 March 9 October 1619", "1619-03-20", "1619-10-09"],
	]));

test("reign: years, eras, circa", () =>
	cases(reign, [
		["1255–1260", "1255", "1260"],
		["1255–56", "1255", "1256"],
		["109–89 BC", "-108", "-88"], // two years, not 109-189
		["c. 1250 – 1230 BC", "-1249?", "-1229"],
		["1230s BC", "-1238", "-1229"], // was read as AD 1230
		["55–34 BC", "-54", "-33"],
		["27 BC – AD 14", "-26", "14"],
		["1 – 58", "1", "58"], // Iberia
		["r. c. 1335 BC (MC) r. c. 1232 BC (SC)", "-1334?", "-1334?"], // one date in two chronologies (Mitanni)
		["r. c. 1271– BC (MC) r. c. 1261– BC (SC)", "-1270?", "-1270?"],
		["(c. 21 years)", null],
		["unknown", null],
	]));

test("reign: days and months", () =>
	cases(reign, [
		["21 March 1919 – 1 August 1919", "1919-03-21", "1919-08-01"],
		["March 21, 1919 – August 1, 1919", "1919-03-21", "1919-08-01"],
		["8 February – 2 September 421", "421-02-08", "421-09-02"], // the start takes the end's year (Constantius III)
		["November – 3 February 1920", "1919-11", "1920-02-03"],
		["c. March 51–13 January 47 BC", "-50", "-46"], // 13 is the day (a circa counts only right before the year)
	]));

test("handRange", () =>
	cases(handRange, [
		["574-583", "574", "583"],
		["c. 574", "574?", "574?"],
		["6-12 Apr 1919", "1919-04-06", "1919-04-12"],
		["Dec 949-26 Mar 983", "949-12", "983-03-26"],
		["983-988/9", "983", "989"],
		["c. 680 – 630 BC", "-679?", "-629"],
		["-679? - -629?", "-679?", "-629?"],
		["-1330~d", "-1330~d", "-1330~d"],
		["17 nov 2026-", "2026-11-17", "ongoing"],
		["1500 – 2 December 1510", "1500", "1510-12-02"],
	]));

test("noteRulers: the ways a note lists rulers", () => {
	const names = (note) => noteRulers(note).map((r) => r.name);
	assert.deepEqual(names("Oliver Cromwell (1653-1658), Richard Cromwell (1658-1659)"), ["Oliver Cromwell", "Richard Cromwell"]);
	assert.deepEqual(names("Maurice, Prince of Orange (1585–1625); William II of Orange (1647 – 1650)"), ["Maurice, Prince of Orange", "William II of Orange"]);
	assert.deepEqual(names("Ekinchi (Khwarazm Shah) (1097), Qutb (1097-1127)"), ["Ekinchi (Khwarazm Shah)", "Qutb"]); // a title's own brackets
	assert.deepEqual(names("a union, sharing rulers -- Christian III (1537–1559), Frederick II (1559–1588)"), ["Christian III", "Frederick II"]);
	assert.deepEqual(names("Mieszko: 960-992, Bolesław: 992-1025"), ["Mieszko", "Bolesław"]);
	assert.deepEqual(names("only a city, no rulers"), []);
});

test("two reigns of one person less than a year apart are one, unless somebody else ruled in between", () => {
	const r = (wd, from, to) => ({ wd, name: wd, from, to });
	const terms = (...rulers) => buildRulers({ rulers }, { f: 1400, t: 1800 }).map((t) => `${t.wd} ${t.from}..${t.to}`);
	assert.deepEqual(terms(r("Edward IV", "1461-03-04", "1470-10-03"), r("Henry VI", "1470-10-03", "1471-04-11"), r("Edward IV", "1471-04-11", "1483-04-09")), [
		"Edward IV 1461-03-04..1470-10-03",
		"Henry VI 1470-10-03..1471-04-11",
		"Edward IV 1471-04-11..1483-04-09",
	]);
	// nobody in the gap, and a co-ruler whose reign is longer than the gap
	assert.deepEqual(terms(r("A", "1500", "1510"), r("A", "1511", "1520")), ["A 1500..1520"]);
	assert.deepEqual(terms(r("A", "1500", "1510"), r("B", "1505", "1515"), r("A", "1511", "1520")), ["A 1500..1520", "B 1505..1515"]);
});
