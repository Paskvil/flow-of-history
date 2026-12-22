// ruler lists on a page: tables, bullet lists, section filters
import assert from "node:assert/strict";
import { test } from "node:test";
import { rulersFromPage } from "../pipeline/wikipedia.mjs";

const h = (level, title) => `<div class="mw-heading mw-heading${level}"><h${level}>${title}</h${level}></div>`;
const a = (title) => `<a href="/wiki/${title.replaceAll(" ", "_")}">${title}</a>`;
const table = (head, ...rows) =>
	`<table class="wikitable"><tr>${head.map((c) => `<th>${c}</th>`).join("")}</tr>${rows.map((r) => `<tr>${r.map((c) => (c.startsWith("<td") ? c : `<td>${c}</td>`)).join("")}</tr>`).join("")}</table>`;
const short = (list) => list.map((r) => `${r.name} ${r.from}..${r.to}`);

test("a table: name and reign columns, footnotes and life dates left out", () => {
	const html = table(["Portrait", "Name (Birth–Death)", "Reign"], ["", `${a("Milan I")} (1854–1901)`, "1882–1889<sup class=\"reference\">[1]</sup>"], ["", a("Peter I"), "1903–1918"]);
	assert.deepEqual(short(rulersFromPage(html)), ["Milan I 1882..1889", "Peter I 1903..1918"]);
});

test("from and until in two columns, a rowspan, a dynasty caption", () => {
	const html = table(["Name", "Reigned from", "Reigned until"], [`<td colspan="3">House of X</td>`], [a("A"), "1100", "1110"], [a("B"), `<td rowspan="2">1110</td>`, "1120"], [a("C"), "1115"]);
	assert.deepEqual(short(rulersFromPage(html)), ["A 1100..1110", "B 1110..1120", "C 1110..1115"]);
});

test("a title link before the name is skipped", () => {
	const html = table(["Name", "Reign"], [`${a("King of Serbia")}<br>${a("Milan I")}`, "1882–1889"]);
	assert.deepEqual(short(rulersFromPage(html)), ["Milan I 1882..1889"]);
});

test("bullet lists, where a section has no table", () => {
	const html = `${h(2, "Kings")}<ul><li>${a("Ziaelas")} 254–228 BC</li><li>${a("Prusias I")} (228–182 BC)</li></ul>`;
	assert.deepEqual(short(rulersFromPage(html)), ["Ziaelas -253..-227", "Prusias I -227..-181"]);
});

test("bullet lists: how often and acting, months, other languages", () => {
	const html = `${h(2, "Governors")}<ul><li>Göran Boije [ et ; sv ] (1st time; 1 August 1577 – 1580)</li><li>Hans Lejon (2nd time, acting; 1600 – 30 January 1601)</li><li>${a("Klas Horn")} (November 1568 – 1570)</li></ul>`;
	assert.deepEqual(short(rulersFromPage(html)), ["Göran Boije 1577-08-01..1580", "Hans Lejon 1600..1601-01-30", "Klas Horn 1568-11..1570"]);
});

test("the name column can be chosen, sidebars are no lists", () => {
	const html = `<table class="sidebar" role="navigation"><tr><td><table><tr><td>${a("Khanate of Khiva")}</td><td>1511–1920</td></tr></table></td></tr></table>${table(["Title", "Personal name", "Reign"], [a("Bumin Qaghan"), "Tumen", "552–553"])}`;
	assert.deepEqual(short(rulersFromPage(html)), ["Tumen 552..553"]);
	assert.deepEqual(short(rulersFromPage(html, undefined, undefined, "Title")), ["Bumin Qaghan 552..553"]);
});

test("sections: prefix match on any level, nested paths, references never", () => {
	const t = (n) => table(["Name", "Reign"], [a(n), "1100–1110"]);
	const html = `${h(2, "Dynasty I")}${t("A")}${h(2, "Dynasty IX")}${t("B")}${h(2, "House of Ascania")}${h(3, "Table of rulers")}${t("C")}${h(2, "House of Welf")}${h(3, "Table of rulers")}${t("D")}${h(2, "References")}${t("E")}`;
	const names = (f) => rulersFromPage(html, f).map((r) => r.name);
	assert.deepEqual(names(["Dynasty I"]), ["A"]);
	assert.deepEqual(names(["House of Ascania / Table of rulers"]), ["C"]);
	assert.deepEqual(names(["Table of rulers"]), ["C", "D"]);
	assert.deepEqual(names(), ["A", "B", "C", "D"]);
});

test("where: only the rows whose column matches", () => {
	const html = table(["Name", "Reign", "Ruling part"], [a("A"), "1100–1110", "Kingdom of Georgia"], [a("B"), "1100–1110", "Kakheti"]);
	assert.deepEqual(rulersFromPage(html, undefined, { "Ruling part": "^Kingdom of Georgia" }).map((r) => r.name), ["A"]);
});

test("a bullet without brackets keeps its month, and the month stays out of the name", () => {
	const html = `<ul><li>${a("Nikolay Matveyev")} December 1921 – 15 November 1922</li><li>Boris Shumyatsky November 1920 – April 1921</li></ul>`;
	assert.deepEqual(short(rulersFromPage(html)), ["Nikolay Matveyev 1921-12..1922-11-15", "Boris Shumyatsky 1920-11..1921-04"]);
});

test("the page title as section: only the part above the first heading", () => {
	const t = (n) => table(["Name", "Reign"], [a(n), "1100–1110"]);
	const html = `${t("A")}${h(2, "Family")}${t("B")}`;
	assert.deepEqual(rulersFromPage(html, ["List of khans"], undefined, undefined, "List of khans").map((r) => r.name), ["A"]);
	assert.deepEqual(rulersFromPage(html, undefined, undefined, undefined, "List of khans").map((r) => r.name), ["A", "B"]);
});

test("a description under a term, across the date columns, is no second term", () => {
	const html = table(["Name", "Took office", "Left office"], [`<td rowspan="2">${a("A")}</td>`, "23 April 1937", "23 May 1938"], [`<td colspan="2">Oversaw early famine relief; arrested in 1938 during the purge and executed in February 1939.</td>`]);
	assert.deepEqual(short(rulersFromPage(html)), ["A 1937-04-23..1938-05-23"]);
});

test("a navbox next to a bullet list is left out", () => {
	const html = `<ul><li>${a("Mahi")} (300–305)</li></ul><div class="navbox"><table class="nowraplinks navbox-inner"><tr><td>${table(["Dates", "India"], ["100–120 CE", a("Abhiraka")])}</td></tr></table></div>`;
	assert.deepEqual(short(rulersFromPage(html)), ["Mahi 300..305"]);
});
