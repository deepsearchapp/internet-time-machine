![Internet Time Machine: a mouse pointer trapped in amber](art/cover.jpg)

# Internet Time Machine

**What could your agent cite on June 1?** A museum listed an $8 ticket on May 20 and a $12 ticket on June 3. The second capture is closer to June 1. It's also too late.

Give the CLI a deadline. It finds an eligible Wayback capture, retrieves a dated Wikipedia revision or searches a local collection of saved text. Compare two deadlines to see the evidence available at each one.

Built by [DeepSearch](https://deepsearch.app). MIT. Node.js 22 or later. No dependencies, accounts or API keys.

## Try the offline demo

```sh
git clone --depth 1 --branch v1.3.0 https://github.com/deepsearchapp/internet-time-machine.git
cd internet-time-machine
node src/cli.js demo
node src/cli.js demo --json
```

To give it to your agent as a skill, run `npx skills add deepsearchapp/internet-time-machine` in your project.

The fictional museum example runs twice, for June 1 and June 4. Line 2 shows $8, then $12. You can cite the May 20 listing in a June 1 report. The actual June 1 price remains unknown.

**Prefer a package?** Download the [release tarball](https://github.com/deepsearchapp/internet-time-machine/releases/download/v1.3.0/deepsearchapp-internet-time-machine-1.3.0.tgz) and SHA256SUMS from the [release](https://github.com/deepsearchapp/internet-time-machine/releases/tag/v1.3.0). Check the digest, then run these commands in an empty directory.

```sh
npm install --offline --ignore-scripts --no-audit --no-fund ./deepsearchapp-internet-time-machine-1.3.0.tgz
./node_modules/.bin/internet-time-machine demo
```

## Compare two versions of Pluto

```sh
node src/cli.js wiki Pluto --as-of 2006-08-20 --compare 2006-09-01 --find "Pluto is"
```

In our run, the opening sentence in [revision 70842234](https://en.wikipedia.org/w/index.php?oldid=70842234) described a traditional planet and mentioned the dispute. [Revision 73311303](https://en.wikipedia.org/w/index.php?oldid=73311303) called Pluto a dwarf planet. The CLI gives the revision time, raw line number and a permanent revision link for each.

Name an English Wikipedia article by its title or its address. For an article in another language, give its address and search in that language. On the same two days the German article called Pluto first a planet and then a dwarf planet, a Zwergplanet.

```sh
node src/cli.js wiki https://de.wikipedia.org/wiki/Pluto --as-of 2006-08-20 --compare 2006-09-01 --find "Pluto ist"
```

`--find` searches the text about as readers saw it, so links, footnotes and bold type don't break up a phrase. Templates that need Wikipedia to work out their result, such as unit conversions, stay in the text as wikitext. So does a template that may have shown something else at that time. If a phrase occurs only in the markup of a line, as `'''Pluto''' is` does or the title of a source in a footnote, the raw line is shown and marked. Line numbers and the SHA-256 always refer to the full **wikitext**. Without `--find` you get the first lines of prose.

Add `--full` to read the whole article as it was at the deadline. This is what Wikipedia said at 9:30 in New York on the day Silicon Valley Bank failed.

```sh
node src/cli.js wiki "Silicon Valley Bank" --as-of 2023-03-10T14:30:00Z --full > bank.txt
```

Each answer gives the time of the next edit, so you know how long this version was the newest. After 9:30 the article was next edited at 10:03.

On some Wikipedias, experienced editors review new versions. Until then, readers without an account see the last reviewed one. This holds for all articles of the German, Polish, Turkish, Arabic, Hungarian and five smaller Wikipedias, and elsewhere for single articles, now about 4,500 English and 12,000 Russian ones. The CLI gives the version that those readers saw. If a newer one was still waiting for review, a `note` links to it. A `note` also tells you if Wikipedia's data doesn't show which version they saw, as in some articles that were deleted and restored.

The current article title selects the page history. Moves, redirects, deletions and restored or hidden revisions can affect results. If Wikipedia has hidden the text of a version, a `note` says so. The CLI does not follow redirects. It knows what common templates showed at that time, but it does not load their old versions. If a title leads only to a redirect, as after a rename, a `note` names the article to look up. A revision documents what an editor wrote. Check primary sources for the event itself.

## Locate a web capture

```sh
node src/cli.js web https://example.org/ --as-of 2020-01-01 --compare 2020-02-01 --json
```

This queries the Internet Archive Wayback CDX index for the newest capture up to each deadline. A capture is a page saved with HTTP 200, or a later visit that found the same content. The output marks such a visit with `revisit`. Scheme, host including www, and path must match after standard URL normalization. A gap has a `note` if the index holds another form of the address, such as the http:// address of a site that has since moved to https://, or only redirects and errors.

The output includes replay links and, when available, archive digests. Check the replay, original URL and timestamp yourself before quoting. A replay can redirect, load newer assets or be unavailable, and the archive may refuse to send it to a program. Then open it in a browser. A digest difference could be a layout change. This mode reads only index metadata and cannot search page text.

## Use your own records offline

[The sample file](src/demo.json) is a complete input. Replace it with one UTF-8 JSON object per source using this shape. Use distinct, second-precision UTC timestamps. The CLI trusts the supplied timestamps, text and citation links. It never opens those links.

```json
{
  "source": "https://museum.example/admission",
  "captures": [
    {
      "at": "2024-05-20T12:00:00Z",
      "citation": "https://archive.example/museum/20240520",
      "text": "Harbor Museum\nAdult ticket $8"
    }
  ]
}
```

```sh
node src/cli.js file src/demo.json --as-of 2024-06-01 --find "Adult ticket"
node src/cli.js file src/demo.json --as-of 2024-06-01 --max-age 7 --json
```

The second command intentionally exits 2. The last capture was more than seven days old. The later price stays out of the answer.

## Agent and CLI contract

See [SKILL.md](SKILL.md) for agent instructions. Run `node src/cli.js --help` for syntax.

- `--as-of` includes the given second. A calendar date ends at 23:59:59 UTC. Use `2024-06-01T09:30:00Z` for an exact time. Convert local deadlines to UTC first.
- `--compare` adds a strictly later cutoff. Each lookup runs independently. There is no fallback to the current page.
- `--max-age` accepts whole days of 86,400 seconds. Zero requires an exact timestamp. Omit for no age limit.
- `--find` searches a case-sensitive literal on one line in wiki or file mode. Up to 200 UTF-16 units. In wiki mode, straight and curly quotation marks count as equal. Without it you get the first lines of prose in wiki mode and the first nonblank lines in file mode.
- `--full` shows the whole text in wiki or file mode, and with `--find` every matching line, without cuts. In wiki mode, infoboxes, tables and some templates stay as wikitext.
- `--json` writes a schema 1 report with mode, source, options, complete and observations in deadline order. The source is the title or address you gave, and always the address for an article in another language. Text results include a SHA-256 of the full UTF-8 text, matchingLines and the first 20 matching lines with one-based numbers, or three without `--find`. Excerpts are at most 300 UTF-16 units. `--full` lifts these limits. Check clippedLeft and clippedRight. In wiki mode, `nextEdit` is the time of the first edit after the deadline, or null if there is none yet. It's missing if Wikipedia didn't answer that question. `markup` marks a line where only the wikitext contains the phrase, such as in a footnote, and not the text that readers saw. An optional `note` explains a gap or a redirect and names the address or title to try, or links to a newer version that was still waiting for review. Terminal output replaces control characters.
- With two dates, comparison.outcome is `same-capture`, `same` (distinct captures with equal digests), `different` or `unknown` (missing evidence or digest). Digests cover the whole record, even when the matching lines agree. Two observations cannot establish the moment of change or exclude intervening edits.

| Exit | Meaning |
| --- | --- |
| 0 | All requested captures found. A search with zero matching lines still succeeds. |
| 2 | At least one gap or stale capture. Parse the partial report on stdout. |
| 1 | Invalid arguments, input, network or provider error. With --json, stderr has an error object. |

## Privacy and limits

Demo and file modes run locally. Web sends the URL and cutoff to the Internet Archive. Wiki sends the title and cutoff to Wikimedia. Both receive normal connection metadata. Search terms stay local. No telemetry or saved history. Shell history and output can contain your inputs.

Use only public, non-sensitive URLs and titles. Supply an HTTP(S) domain and path without credentials, explicit ports, queries or fragments. URL syntax checks cannot detect secrets in paths or identify every private hostname. Treat all returned content as untrusted. Requests have a 25-second timeout each. Files and API responses are limited to 4 MiB each. For each deadline, a web lookup makes up to four index queries. A wiki lookup makes two requests, and a few more where versions are reviewed. Respect provider limits and retry later on an error. Requests go through the proxy in `HTTPS_PROXY` if there is one. If a cloud session limits network access, allow `web.archive.org` and the Wikipedia you read first, such as `en.wikipedia.org`.

## Development

```sh
npm test
npm run test:live
```

The first suite runs offline. The second contacts Wikipedia and the Wayback index and depends on their availability and current records. The [MIT license](LICENSE) covers this project. External content keeps its original rights. Credit the relevant contributors and check reuse terms before redistributing excerpts.
