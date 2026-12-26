# flow-of-history

history as a river - polities as lanes over a time axis, with their rulers, so you can see who existed (and who ruled) at the same time as whom

## running it

```sh
npm install
npm run data:build   # data/ -> public/data/ (manifest + hashed chunks)
npm run dev
```

## data

- `pipeline/fetch.mjs` (`npm run data:fetch`) pulls polities, their succession links and their heads of state from [Wikidata](https://www.wikidata.org/) into `data/wd/`, one file per polity. queries are cached in `.cache/wdqs/`, delete it to refetch
- `pipeline/fetch-events.mjs` (also run by `npm run data:fetch`) pulls the wars, battles, sieges and treaties our polities took part in into `data/wd-events/`, one file per century
- `pipeline/fetch-wp.mjs` fills the rulers of polities Wikidata has none for from English Wikipedia: ruler lists (tables or bullet lists, optionally only some `sections` (`"section": "X"` = `"sections": ["X"]`; a heading, a table's caption, the page title for the part above the first heading, or a nested path like `"House of Ascania / Table of rulers"`), plus more pages in `"also": [{ "page", "sections", "where" }]`, and per-ruler fixes: `"drop": ["name as on the page"]`, `"add": [{ "name", "from", "to", "why" }]` (dates as `1535-10-24`, `1535-10`, `1535`, circa `-679?`, decade `1530~d`, checked at fetch/import), or only the table rows whose column matches a regex: `"where": { "Ruling part": "^Kingdom of Georgia" }`, or another column for the names: `"name": "Title"`), or a category's articles with their infobox reign. `"ends": "next"` runs reigns with a single date until the next ruler, `"ends": "decade"` gives a single circa date the ten years around it (less where another ruler's dates begin or end). Wikipedia rulers fill only polities Wikidata has none for, unless the entry says `"rulers": "merge"` (then both lists count, a person's overlapping terms merge). `data/curated/wp-sources.json` says which page to use per polity (`status`: `ok` is fetched, `suggested` waits for a check, `manual` takes the rulers written into the `note` ("Name (dates), Name (dates)", `;` between them if names hold commas), `none` has no ruler list). `map` seeds it (`--min-importance N`, `--region asia.china,...` for a part; what it adds gets `"new": true`, to be removed once reviewed), `fetch` (`npm run data:wp`, or `node pipeline/fetch-wp.mjs fetch <id> ...` for some) writes `data/wp/`. it links names to people and prints a `check:` line for a new link that looks wrong (not a person, or dead before the reign), `"unlink": ["name"]` removes such a link for good. every ruler keeps its source page and revision. requests are cached in `.cache/wp/` and paced (`WP_PAUSE` ms, default 2000)
- `data/curated/offices.json` adds a head-of-state office to a polity where Wikidata's own link is broken, with the reason (fetched like the polity's own offices)
- `data/curated/places.json` places what Wikidata can't: `"regions": [...]` for an item without any point (own, capital, location ...), `"include": true` for an item outside the polity classes, each with a `why` (read by `fetch.mjs` - a new item changes the query batches, so the next fetch runs mostly uncached)
- `data/overrides/<id>.json` fixes a polity by hand (sources apply in the order Wikidata < Wikipedia < overrides): its top-level keys replace the fetched ones, `"exclude": true` drops it (with `"redirect": ["<id>", ...]` its events go to whichever of those exists at the event's date - Ancient Rome to the Kingdom, Republic or Empire), `"keep": true` keeps it below the importance cut, `"periodOf": "<id>"` folds it into another polity as a period, `"to"` + `"nominalTo"` cut it to its real end while the panel says how long the name lasted (Castile 1230, in name until 1833), `"unlink": ["<Q id>"]` removes a fetched successor that was none (lost territory, a mix-up), `"ended": { "how": "conquered" | "annexed" | "overthrown" | "dissolved", "by": "<Wikidata id>", "note" }` says how it ended (shown in both panels, `by` and `note` are optional) and drops the succession link to `by`, since a conquest is no succession, and `"rulerFixes": { "drop": [...], "move": { "<key>": "<polity id>" }, "add": [{ "name", "from", "to", "wd", "why" }] }` fixes the ruler track as shown - after the periods fold in, so a key matches any ruler on it: a Wikidata id, the name as shown, or `"via:<period id>"` for everything a period brought. press `c` in the app (or `#cur=1`) for the curation view: Wikidata ids (click copies) and where each ruler came from
- `data/regions.json` holds the regions and their boxes (`"box"`, or `"boxes"` for a region one box can't fit), a polity gets every region whose box holds its coordinates (or its capital's)
- `pipeline/build.mjs` (steps in `pipeline/build/`, `npm run data:build`, `--min-importance N`) writes the app's data: `manifest.json` plus content-hashed chunks, so they can be cached forever
- `pipeline/show.mjs <Q id | slug | name>` prints everything known about a polity (or why it isn't shown), `pipeline/diff.mjs [commit]` what changed on the timeline since a commit, `npm test` runs the parser tests
- dates are astronomical years (1 BC = year 0) in the Gregorian calendar, with their precision: `1792-09-21`, `1792-09`, `1792`, `1790~d` (decade), `1700~c` (century), `1000~m` (millennium), a trailing `?` for circa

## licence

- code: BSD 2-Clause, see `LICENSE`
- data in `data/`: [CC0](https://creativecommons.org/publicdomain/zero/1.0/), like the Wikidata it comes from
- fonts (Martian Mono, Schibsted Grotesk, via `paskvil-design`): SIL Open Font License
