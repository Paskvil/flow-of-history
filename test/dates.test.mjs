// the source date format, both ways: parseDate (pipeline) and formatDate (app)
import assert from "node:assert/strict";
import { test } from "node:test";
import { byTime, moreExact, parseDate, polityId, wdDate } from "../pipeline/lib.mjs";
import { formatDate } from "../src/data.ts";

test("parseDate: the middle of the interval and its width", () => {
	const near = (s, y, fade) => {
		const d = parseDate(s);
		assert.ok(Math.abs(d.y - y) < 0.01, `${s}: ${d.y}, not ${y}`);
		assert.ok(Math.abs(d.fade - fade) < 0.01, `${s}: fade ${d.fade}, not ${fade}`);
	};
	near("1453", 1453.5, 1);
	near("1453-05", 1453.375, 1 / 12);
	near("1453-05-29", 1453.41, 0);
	near("1790~d", 1795, 10);
	near("-1330~d", -1334, 10); // the 1330s BC = 1339-1330 BC (Seha River Land)
	near("1700~c", 1700, 100);
	near("-679?", -678.5, 10);
	near("-1199?", -1198.5, 10);
	near("1200?", 1200.5, 100); // round numbers are vaguer
	assert.throws(() => parseDate("c. 1200"));
});

test("wdDate: Wikidata precision to our format", () => {
	assert.equal(wdDate("-0043-03-13T00:00:00Z", 11), "-43-03-13");
	assert.equal(wdDate("1453-05-01T00:00:00Z", 10), "1453-05");
	assert.equal(wdDate("-1330-01-01T00:00:00Z", 8), "-1330~d");
	assert.equal(wdDate("0987-01-01T00:00:00Z", 9, true), "987?");
	assert.equal(wdDate("nonsense", 9), null);
});

test("byTime: Wikidata times in order, BC too", () => {
	const t = ["0014-08-19T00:00:00Z", "-0296-01-01T00:00:00Z", "-0321-01-01T00:00:00Z", "-0321-06-01T00:00:00Z", "1200-01-01T00:00:00Z"];
	assert.deepEqual([...t].sort(byTime).map((x) => x.slice(0, x[0] === "-" ? 8 : 4)), ["-0321-01", "-0321-06", "-0296-01", "0014", "1200"]);
});

test("moreExact: the first value, or the exact day within it", () => {
	assert.equal(moreExact(undefined, "1092"), "1092");
	assert.equal(moreExact("1092", "1092-04-07"), "1092-04-07");
	assert.equal(moreExact("1092", "1093-04-07"), "1092");
	assert.equal(moreExact("1092-04-07", "1092"), "1092-04-07");
	assert.equal(moreExact("109", "1092"), "109");
	assert.equal(moreExact("1092", undefined), "1092");
});

test("formatDate", () => {
	for (const [s, shown] of [
		["-43", "44 BC"],
		["0", "1 BC"],
		["1792-09-21", "21 Sep 1792"],
		["1790~d", "1790s"],
		["-1330~d", "1330s BC"],
		["1700~c?", "c. 17th century"],
		["-679?", "c. 680 BC"],
	])
		assert.equal(formatDate(s), shown);
	assert.equal(formatDate(null), "today");
});

test("a polity whose title has no Latin letters gets its Q id", () => {
	assert.equal(polityId("Kingdom_of_France", "Q142"), "kingdom-of-france");
	assert.equal(polityId("南宋", "Q1147043"), "q1147043");
});
