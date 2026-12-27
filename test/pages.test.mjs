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

test("a table caption as section", () => {
	const t = (caption, n) => table(["Name", "Reign"], [a(n), "557–559"]).replace('<table class="wikitable">', `$&<caption><b>${caption}</b></caption>`);
	const html = `${h(2, "Southern dynasties")}${t("Liang dynasty (梁; 502–557)", "A")}${t("Chen dynasty (陳; 557–589)", "B")}`;
	const names = (f) => rulersFromPage(html, f).map((r) => r.name);
	assert.deepEqual(names(["Chen dynasty"]), ["B"]);
	assert.deepEqual(names(["Southern dynasties / Liang dynasty"]), ["A"]);
	assert.deepEqual(names(["Southern dynasties"]), ["A", "B"]);
});

test("headings inside a table split it, each part keeps the header row", () => {
	const html = `${h(3, "Han dynasty")}${table(["Name", "Reign"], [`<td colspan="2">${h(4, "Western Han")}</td>`], [a("A"), "202–195 BC"], [`<td colspan="2">${h(4, "Eastern Han")}</td>`], [a("B"), "25–57"])}`;
	assert.deepEqual(short(rulersFromPage(html, ["Western Han"])), ["A -201..-194"]);
	assert.deepEqual(short(rulersFromPage(html, ["Eastern Han"])), ["B 25..57"]);
	assert.deepEqual(rulersFromPage(html, ["Han dynasty"]).map((r) => r.name), ["A", "B"]);
});

test("Chinese tables: BCE in the header, eras below the reign, no temple name", () => {
	const html = table(["Temple name", "Personal name", "Reign (BCE)"], [a("Wu"), "Ji Fa", "1049–1043"]);
	assert.deepEqual(short(rulersFromPage(html)), ["Wu -1048..-1042"]);
	const han = table(["Posthumous name", "Personal name", "Reign"], [a("Guangwu"), "Liu Xiu", "5 August 25 – 29 March 57 CE<br>(31 years)"], [a("He"), "Liu Zhao", "9 April 88 – 13 February 106 CE"], [a("Ai"), "Liu Xin", "7 May 7 – 15 August 1 BCE<br>Era(s)<br>Yuanshou 2 BCE – 1 CE"], ["—", a("Wang Mang"), "10 January 9 – 6 October 23 CE"], ["Prince of Hongnong", a("Liu Bian"), "15 May – 28 September 189 CE"]);
	assert.deepEqual(short(rulersFromPage(han)), ["Guangwu 25-08-05..57-03-29", "He 88-04-09..106-02-13", "Ai -6..0", "Wang Mang 9-01-10..23-10-06", "Prince of Hongnong 189-05-15..189-09-28"]);
	assert.equal(rulersFromPage(han)[4].wiki, "Liu_Bian");
	const balhae = table(["Posthumous name", "Personal name", "Reign"], [a("Seon"), "Dae In-su", "818–830"], ["Unknown", a("Dae Ijin"), "830–857"]);
	assert.deepEqual(short(rulersFromPage(balhae)), ["Seon 818..830", "Dae Ijin 830..857"]);
	const qi = table(["Title", "Name", "Reign (BCE)"], [a("Duke Xiang"), "Zhu'er", "697–686"], ["none", a("Wuzhi"), "686"]);
	assert.deepEqual(short(rulersFromPage(qi, undefined, undefined, "Title")), ["Duke Xiang -696..-685", "Wuzhi -685..-685"]);
});

test("a reign header over two cells: start and end, or two chronologies (the first counts)", () => {
	const t = (...cells) => `<table class="wikitable"><tr><th rowspan="2">Name</th><th colspan="2">Reign</th></tr><tr><th>X</th><th>Y</th></tr><tr>${[a("A"), ...cells].map((c) => `<td>${c}</td>`).join("")}</tr></table>`;
	assert.deepEqual(short(rulersFromPage(t("1277", "1294"))), ["A 1277..1294"]);
	assert.deepEqual(short(rulersFromPage(t("1042–1021 BC", "1042–1006 BC"))), ["A -1041..-1020"]);
});

test("two reigns in one cell", () => {
	const html = table(["Name", "Reign"], [a("Chunghye"), "1330–1332<br>1339–1344"], [a("Chungseon"), "1298<br>1308–1313"], [a("A"), "1350–<br>1360"]);
	assert.deepEqual(short(rulersFromPage(html)), ["Chunghye 1330..1332", "Chunghye 1339..1344", "Chungseon 1298..1298", "Chungseon 1308..1313", "A 1350..1360"]);
});

test("a bullet with long other names before the reign", () => {
	const html = `<ul><li>${a("King Ping of Chu")} ( 楚平王 ) (Xiong Qiji 熊弃疾 , changed to Xiong Ju 熊居 ) ruled 528–516 BC: younger brother of Zi'ao</li></ul>`;
	assert.deepEqual(short(rulersFromPage(html)), ["King Ping of Chu -527..-515"]);
});

test("the era only in the section heading: BC for the dates below", () => {
	const html = `${h(2, "Antipatrid dynasty (310–294 BC)")}${table(["Name", "Reign"], [a("Cassander"), "310 – 297"], [a("Philip IV"), "297"])}`;
	assert.deepEqual(short(rulersFromPage(html)), ["Cassander -309..-296", "Philip IV -296..-296"]);
	const list = `${h(2, "Kings (254–182 BC)")}<ul><li>${a("Ziaelas")} (254–228)</li></ul>`;
	assert.deepEqual(short(rulersFromPage(list)), ["Ziaelas -253..-227"]);
	// both eras in the heading, or a heading of its own era further in: the dates are left as they are
	const both = `${h(2, "Kings (30 BC – 60 AD)")}${table(["Name", "Reign"], [a("A"), "20 – 60"])}`;
	assert.deepEqual(short(rulersFromPage(both)), ["A 20..60"]);
	const inner = `${h(2, "Kings (from 100 BC)")}${h(3, "Late kings (100–160 AD)")}${table(["Name", "Reign"], [a("B"), "110 – 160"])}`;
	assert.deepEqual(short(rulersFromPage(inner)), ["B 110..160"]);
});
