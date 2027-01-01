import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { instant, localArchive, publicUrl, research } from '../src/archive.js'
import { getJson, web, wiki, limit } from '../src/providers.js'

const cutoff = '2024-06-01T23:59:59Z'
const later = '2024-06-04T23:59:59Z'
const source = 'https://example.org/'
const citation = 'https://archive.example/1'
const row = { text: 'public', at: cutoff, citation }
const file = (...captures) => localArchive({ source, captures })
const cli = (...args) => spawnSync(process.execPath, ['src/cli.js', ...args], { encoding: 'utf8' })
const common = { mode: 'file', cutoffs: [cutoff, later] }

test('strict UTC and leap years', () => {
  assert.equal(instant('2024-02-29', true), '2024-02-29T23:59:59Z')
  for (const bad of [
    '2024-02-31',
    '2023-02-29',
    '2024-01-01T24:00:00Z',
    '2024-06-01T00:00:00',
    '2024-01-01Z',
    null,
  ]) {
    assert.throws(() => instant(bad, true))
  }
  assert.throws(() => instant('2024-02-29'))
})
test('rejects credentials, IPs, local names, ports and queries', () => {
  for (const bad of [
    'file:///secret',
    'https://me@example.org/',
    'https://localhost',
    'http://0x7f000001',
    'https://127.0.0.1',
    'https://a.local',
    'https://a.org:8080',
    'https://a.org?key=123',
    source + '#secret',
    source + '\n',
  ]) {
    assert.throws(() => publicUrl(bad))
  }
  assert.throws(() => web('https://museum.example/'))
})
test('unsorted records, inclusive cutoff and same text across captures', async () => {
  const r = await research(file({ ...row, at: later }, row), common)
  assert.deepEqual(
    r.observations.map((o) => o.at),
    [cutoff, later],
  )
  assert.equal(r.comparison.outcome, 'same')
})
test('later-only evidence stays out of earlier observations', async () => {
  const r = await research(file({ ...row, at: later }), common)
  assert.deepEqual(r.observations[0], { cutoff, status: 'gap' })
  assert.equal(r.comparison.outcome, 'unknown')
})
test('a reused capture differs from two matching captures', async () => {
  assert.equal((await research(file(row), common)).comparison.outcome, 'same-capture')
})
test('age limit is inclusive to the second and hides stale evidence', async () => {
  const r = await research(file(row), { ...common, maxAgeDays: 3 })
  assert.ok(r.complete)
  const stale = await research(file({ ...row, at: '2024-06-01T23:59:58Z' }), {
    ...common,
    maxAgeDays: 3,
  })
  assert.deepEqual(stale.observations[1], {
    cutoff: later,
    status: 'stale',
    at: '2024-06-01T23:59:58Z',
    ageSeconds: 259201,
  })
})
test('duplicate times and malformed records fail closed', () => {
  assert.throws(() => file(row, row))
  assert.throws(() => file({ ...row, text: 42 }))
  assert.throws(() => file({ ...row, citation: 'javascript:void(0)' }))
})
test('matches are literal and count CRLF lines beyond excerpt limit', async () => {
  const text = 'a\r\n' + 'x'.repeat(500) + '[.*]' + '\n[.*]'.repeat(21)
  const [o] = (await research(file({ ...row, text }), { ...common, find: '[.*]' })).observations
  assert.equal(o.matchingLines, 22)
  assert.equal(o.lines.length, 20)
  assert.equal(o.lines[0].number, 2)
  assert.ok(o.lines[0].clippedLeft && o.lines[0].excerpt.endsWith('[.*]'))
})
test('no matching lines is a complete lookup', async () => {
  const r = await research(file(row), { ...common, find: 'PUBLIC' })
  assert.equal(r.observations[0].matchingLines, 0)
  assert.ok(r.complete)
})
const header = ['timestamp', 'original', 'digest', 'statuscode']
const cdx = (time, url = source, digest = 'A'.repeat(32), status = '200') => [
  time,
  url,
  digest,
  status,
]
test('exact CDX URL, status and cutoff even with unsorted aliases', async () => {
  const a = web(source, async (url) => {
    assert.equal(url.hostname, 'web.archive.org')
    assert.equal(url.searchParams.get('to'), '20240601235959')
    assert.equal(url.searchParams.get('limit'), '-25')
    return [
      header,
      cdx('20240602000000'),
      cdx('20240601235959', 'http://example.org/'),
      cdx('20240601235959', 'https://www.example.org/'),
      cdx('20240601235959', source, null, '302'),
      cdx('20240530110000'),
      cdx('20240528000000'),
    ]
  })
  const r = await a.lookup(cutoff)
  assert.equal(r.at, '2024-05-30T11:00:00Z')
  assert.equal(r.citation, 'https://web.archive.org/web/20240530110000/https://example.org/')
})
test('a default port in the index is the same address, another port is not', async () => {
  for (const [address, recorded] of [
    ['http://example.org/', 'http://example.org:80/'],
    [source, 'https://example.org:443/'],
  ]) {
    const a = web(address, async () => [
      header,
      cdx('20010531131321', recorded),
      cdx('20010601000000', address.replace('org/', 'org:8080/')),
    ])
    const r = await a.lookup(cutoff)
    assert.equal(r.at, '2001-05-31T13:13:21Z')
    assert.equal(r.citation, 'https://web.archive.org/web/20010531131321/' + address)
  }
})
test('a gap names another address that was captured in time', async () => {
  const a = web(source, async () => [
    header,
    cdx('20240501000000', 'http://www.example.org/'),
    cdx('20240530110000', 'http://example.org:80/'),
    cdx('20240531000000', 'http://user:secret@example.org/'),
    cdx('20240602000000', 'http://later.example.org/'),
  ])
  const r = await research(a, { mode: 'web', cutoffs: [cutoff] })
  assert.equal(r.complete, false)
  assert.deepEqual(r.observations, [
    {
      cutoff,
      status: 'gap',
      note: 'The index has a capture of http://example.org/ from 2024-05-30T11:00:00Z. Try that address.',
    },
  ])
})
test('unknown digests cannot prove equality', async () => {
  const a = web(source, async () => [header, cdx('20240101000000', source, '-')])
  assert.equal((await research(a, { ...common, mode: 'web' })).comparison.outcome, 'unknown')
})
test('distinct index digests', async () => {
  const a = web(source, async (url) => [
    header,
    url.searchParams.get('to') === '20240601235959'
      ? cdx('20240101000000')
      : cdx('20240602000000', source, 'B'.repeat(32)),
  ])
  assert.equal((await research(a, { ...common, mode: 'web' })).comparison.outcome, 'different')
})
test('empty CDX vs invalid response', async () => {
  assert.equal(await web(source, async () => []).lookup(cutoff), undefined)
  await assert.rejects(web(source, async () => [{}]).lookup(cutoff))
  await assert.rejects(web(source, async () => [header, cdx('20240231000000')]).lookup(cutoff))
})
test('conflicting captures', async () => {
  await assert.rejects(
    web(source, async () => [
      header,
      cdx('20240101000000'),
      cdx('20240101000000', source, 'B'.repeat(32)),
    ]).lookup(cutoff),
  )
})
test('older captures that conflict do not hide a newer one', async () => {
  const a = web(source, async () => [
    header,
    cdx('20240101000000'),
    cdx('20240101000000', source, 'B'.repeat(32)),
    cdx('20240530110000', source, 'C'.repeat(32)),
  ])
  assert.equal((await a.lookup(cutoff)).at, '2024-05-30T11:00:00Z')
})
test('a visit that found the same page counts as a capture', async () => {
  const a = web(source, async (url) => {
    assert.deepEqual(url.searchParams.getAll('filter'), ['statuscode:200|-'])
    return [header, cdx('20240101000000'), cdx('20240530110000', source, 'A'.repeat(32), '-')]
  })
  const r = await research(a, { mode: 'web', cutoffs: [cutoff], maxAgeDays: 7 })
  assert.equal(r.observations[0].at, '2024-05-30T11:00:00Z')
  assert.equal(r.observations[0].revisit, true)
  assert.ok(r.observations[0].citation.includes('/web/20240530110000/'))
})
test('an unchanged visit needs a page with the same digest', async () => {
  for (const [known, at, revisit] of [
    [[], '2024-05-01T00:00:00Z', undefined],
    [[cdx('20200101000000', source, 'B'.repeat(32))], '2024-05-30T11:00:00Z', true],
  ]) {
    const filters = []
    const a = web(source, async (url) => {
      filters.push(url.searchParams.getAll('filter'))
      if (filters.length > 1) return known.length ? [header, ...known] : []
      return [
        header,
        cdx('20240501000000'),
        cdx('20240530110000', source, 'B'.repeat(32), '-'),
        cdx('20240530120000', source, null, '-'),
      ]
    })
    const r = await a.lookup(cutoff)
    assert.deepEqual([r.at, r.revisit], [at, revisit])
    assert.deepEqual(filters[1], ['statuscode:200', 'digest:' + 'B'.repeat(32)])
  }
})
test('other forms of the address cannot hide a capture', async () => {
  const page = 'https://example.org/a.b(c)'
  const a = web(page, async (url) => {
    const [, original] = url.searchParams.getAll('filter')
    if (!original) return [header, ...Array(25).fill(cdx('20240530110000', 'http://example.org/a.b(c)'))]
    const exact = new RegExp('^' + original.replace('original:(?i)', '') + '$')
    assert.ok(exact.test(page) && exact.test('https://example.org:443/a.b(c)'))
    assert.ok(!exact.test('http://example.org/a.b(c)') && !exact.test('https://example.org/axb(c)'))
    return [header, cdx('20230101000000', page)]
  })
  assert.equal((await a.lookup(cutoff)).at, '2023-01-01T00:00:00Z')
  // Neither can 25 visits that found the same redirect.
  const moved = web(source, async (url) => {
    const filters = url.searchParams.getAll('filter')
    if (filters.length === 1)
      return [header, ...Array(25).fill(cdx('20240530110000', source, 'B'.repeat(32), '-'))]
    return filters[1].startsWith('digest:') ? [] : [header, cdx('20230101000000')]
  })
  assert.equal((await moved.lookup(cutoff)).at, '2023-01-01T00:00:00Z')
})
test('a gap says when the index has only redirects', async () => {
  const a = web(source, async (url) =>
    url.searchParams.has('filter')
      ? []
      : [
          header,
          cdx('20240501000000', source, 'B'.repeat(32), '301'),
          cdx('20240502000000', source, 'B'.repeat(32), '-'),
          cdx('20240602000000', source, 'B'.repeat(32), '404'),
        ],
  )
  const { note, at } = await a.lookup(cutoff)
  assert.equal(at, undefined)
  assert.match(note, /only redirects and errors.* 301 from 2024-05-01T00:00:00Z.*\/web\/20240501000000\/https:\/\/example.org\/$/)
})
const pages = (page) => ({ query: { pages: [{ ns: 0, pageid: 12, ...page }] } })
const rev = {
  revid: 11,
  timestamp: cutoff,
  slots: { main: { content: 'sample', contentmodel: 'wikitext' } },
}
test('Wikipedia pins the revision and keeps search terms local', async () => {
  const a = wiki('A & B', async (url) => {
    assert.equal(url.searchParams.get('titles'), 'A & B')
    assert.equal(url.searchParams.get('rvstart'), cutoff)
    assert.ok(!url.href.includes('sample'))
    return pages({ revisions: [rev] })
  })
  const [o] = (await research(a, { mode: 'wiki', cutoffs: [cutoff], find: 'sample' })).observations
  assert.equal(o.citation, 'https://en.wikipedia.org/w/index.php?oldid=11')
  assert.equal(o.lines[0].excerpt, 'sample')
})
const article = async (content, find, full) => {
  const old = { ...rev, slots: { main: { content, contentmodel: 'wikitext' } } }
  const a = wiki('A', async () => pages({ revisions: [old] }))
  return (await research(a, { mode: 'wiki', cutoffs: [cutoff], find, full })).observations[0]
}
const pluto = [
  '{{short description|Dwarf planet}}',
  '{{Infobox planet',
  "| name = '''Pluto''' <!-- not [[Disney]] -->",
  '}}',
  '[[File:Pluto.jpg|thumb|Pluto seen by',
  '[[New Horizons]] from {{convert|768,000|km}} in 2015]]',
  '{| class="wikitable"',
  'Pluto in a table',
  '|}',
  "'''Pluto''' is a [[dwarf planet]]&nbsp;in the<ref name=a>A {{cite web|url=x}}",
  "second line</ref> [[Kuiper belt|belt]]{{citation needed|date=May 2024}}, {{convert|39|AU}} out.",
  '',
  "It was found by [[Clyde Tombaugh|Tombaugh]].<ref name=a /> It's ''small''.",
  '[[Category:Dwarf planets]]',
  '[[de:Pluto]]',
].join('\r\n')
test('a phrase is found the way readers saw it', async () => {
  for (const [find, number, excerpt] of [
    ['Pluto is a dwarf planet in the', 10, 'Pluto is a dwarf planet in the'],
    ['dwarf planet  in the', 10, 'Pluto is a dwarf planet in the'],
    ['belt, {{convert|39|AU}} out', 11, 'belt, {{convert|39|AU}} out.'],
    ["by Tombaugh. It's small.", 13, "It was found by Tombaugh. It's small."],
    ['It’s small', 13, "It was found by Tombaugh. It's small."],
    ['Pluto seen by', 5, 'Pluto seen by'],
    ['from {{convert|768,000|km}} in', 6, 'New Horizons from {{convert|768,000|km}} in 2015'],
    ["'''Pluto''' is", 10, "'''Pluto''' is a [[dwarf planet]]&nbsp;in the<ref name=a>A {{cite web|url=x}}"],
    ['[[Disney]]', 3, "| name = '''Pluto''' <!-- not [[Disney]] -->"],
  ]) {
    const { lines, sha256 } = await article(pluto, find)
    assert.deepEqual([lines[0]?.number, lines[0]?.excerpt], [number, excerpt], find)
    assert.equal(sha256, createHash('sha256').update(pluto).digest('hex'))
  }
  assert.equal((await article(pluto, 'dwarf planets')).matchingLines, 0)
})
test('a phrase that only the markup contains is marked', async () => {
  const { lines, matchingLines } = await article(
    "Pluto orbits the Sun.<ref>{{cite web|title=Pluto is small}}</ref>\n'''Pluto''' is small.\n<!-- Pluto is small -->",
    'Pluto is small',
  )
  assert.equal(matchingLines, 3)
  assert.deepEqual(
    lines.map((line) => [line.number, line.markup]),
    [
      [1, true],
      [2, undefined],
      [3, true],
    ],
  )
})
test('without a phrase an article begins with its prose', async () => {
  const o = await article(pluto)
  assert.deepEqual(
    o.lines.map((line) => line.number),
    [10, 11, 13],
  )
  assert.equal(o.matchingLines, 3)
  // A page without prose still shows something.
  assert.equal((await article('\n#REDIRECT [[Pluto]]')).lines[0].excerpt, '#REDIRECT Pluto')
})
test('the whole article comes without cuts, in the words that readers saw', async () => {
  const long = 'word '.repeat(100) + 'end.'
  const text = pluto + '\r\n==Later==\r\n* ' + long
  const { lines, matchingLines } = await article(text, undefined, true)
  assert.deepEqual(
    lines.map((line) => [line.number, line.excerpt]),
    [
      [2, '{{Infobox planet'],
      [3, '| name = Pluto'],
      [4, '}}'],
      [5, 'Pluto seen by'],
      [6, 'New Horizons from {{convert|768,000|km}} in 2015'],
      [7, '{| class="wikitable"'],
      [8, 'Pluto in a table'],
      [9, '|}'],
      [10, 'Pluto is a dwarf planet in the'],
      [11, 'belt, {{convert|39|AU}} out.'],
      [13, "It was found by Tombaugh. It's small."],
      [16, '==Later=='],
      [17, '* ' + long],
    ],
  )
  assert.equal(matchingLines, lines.length)
  assert.ok(lines.every((line) => !line.clippedLeft && !line.clippedRight))

  const found = await article(('x'.repeat(500) + ' Pluto ' + long + '\n').repeat(30), 'Pluto', true)
  assert.equal(found.lines.length, 30)
  assert.equal(found.lines[29].excerpt, 'x'.repeat(500) + ' Pluto ' + long)
})
test('dates in "As of" read as they did in the article', async () => {
  for (const [template, text] of [
    ['{{As of|2014}}', 'As of 2014'],
    ['{{as of|2014|12|lc=y}}', 'as of December 2014'],
    ['{{As of|2014|12|31}}', 'As of 31 December 2014'],
    ['{{As of|2014|12|05|df=US|lc=no}}', 'As of December 5, 2014'],
    ['{{asof|2014|March|since=yes}}', 'Since March 2014'],
    ['{{As of|2014|pre=early|post=,|lc=y}}', 'as of early 2014,'],
    ['{{As of|2014|bare=yes}}', '2014'],
    ['{{As of|2014|alt=In 2014}}', 'In 2014'],
  ]) {
    const { lines } = await article('Two. ' + template + ', it has one.', 'it has')
    assert.equal(lines[0].excerpt, 'Two. ' + text + ', it has one.')
  }
})
test('an apostrophe beside italics stays', async () => {
  for (const [line, text] of [
    ["It was in ''Time'''s list.", "It was in Time's list."],
    ["''Forbes''{{'s}} list and ''[[Time (magazine)|Time]]''{{'s}}", "Forbes's list and Time's"],
    ["The ''word'' of l'''amour''.", "The word of l'amour."],
    ["'''Pluto''', ''the'' '''''ninth''''', ''''so''''.", "Pluto, the ninth, 'so'."],
  ])
    assert.equal((await article(line, undefined, true)).lines[0].excerpt, text)
})
test('the address of an article names it', async () => {
  for (const address of [
    'https://en.wikipedia.org/wiki/New_York_City',
    'http://en.m.wikipedia.org/wiki/New%20York_City?x=1#History',
    'en.wikipedia.org/wiki/New_York_City',
  ])
    assert.equal(wiki(address).source, 'New York City')
  assert.equal(wiki('AC/DC').source, 'AC/DC')
  for (const other of ['https://de.wikipedia.org/wiki/Pluto', 'https://en.wikipedia.org/wiki/%FF'])
    assert.throws(() => wiki(other), /English Wikipedia article title or link/)
})
test('no revisions yet', async () => {
  assert.equal(await wiki('A', async () => pages({})).lookup(cutoff), undefined)
})
test('a gap names the article that a renamed title points to', async () => {
  const urls = []
  const a = wiki('Swaziland', async (url) => {
    urls.push(new URL(url))
    return url.searchParams.has('redirects')
      ? { query: { redirects: [{ from: 'Swaziland', to: 'Eswatini' }] } }
      : pages({ redirect: true })
  })
  assert.deepEqual(await a.lookup(cutoff), {
    note: 'This title now redirects to "Eswatini". Try that title.',
  })
  assert.equal(urls.length, 2)
  assert.equal(urls[1].searchParams.get('titles'), 'Swaziland')
})
test('a missing title and a redirect revision are explained', async () => {
  const absent = wiki('Plutoo', async () => ({ query: { pages: [{ ns: 0, missing: true }] } }))
  assert.match((await absent.lookup(cutoff)).note, /no article with this title/)
  const content = '#REDIRECT [[Charles, Prince of Wales#Early life]]'
  const old = { ...rev, slots: { main: { content, contentmodel: 'wikitext' } } }
  const a = wiki('Prince Charles', async () => pages({ revisions: [old] }))
  const [o] = (await research(a, { mode: 'wiki', cutoffs: [cutoff], find: 'born' })).observations
  assert.equal(o.status, 'found')
  assert.match(o.note, /only a redirect to "Charles, Prince of Wales"/)
})
test('future revisions are never evidence', async () => {
  const a = wiki('A', async () => pages({ revisions: [{ ...rev, timestamp: later }] }))
  await assert.rejects(research(a, common), /future/)
})
test('changed page identity aborts comparison', async () => {
  let id = 1
  await assert.rejects(
    research(
      wiki('A', async () => pages({ pageid: id++, revisions: [rev] })),
      common,
    ),
    /page ID/,
  )
})
test('a failure at Wikipedia is not taken for a wrong title', async () => {
  const error = { code: 'internal_api_error_DBQueryTimeoutError', info: 'Database query timed out' }
  await assert.rejects(
    wiki('A', async () => ({ error })).lookup(cutoff),
    /^Error: Wikipedia could not answer: Database query timed out$/,
  )
})
test('invalid, hidden or ambiguous sources', async () => {
  assert.throws(() => wiki('A|B'))
  for (const data of [
    { error: {} },
    pages({ ns: 2 }),
    pages({ revisions: [{ ...rev, slots: {} }] }),
  ]) {
    await assert.rejects(wiki('A', async () => data).lookup(cutoff))
  }
})
test('transport blocks redirects, HTTP errors and invalid or oversized bodies', async () => {
  await assert.rejects(
    getJson(source, async (_, options) => {
      assert.equal(options.redirect, 'error')
      return new Response('', { status: 429 })
    }),
    /429/,
  )
  await assert.rejects(
    getJson(source, async () => new Response('bad')),
    /JSON/,
  )
  await assert.rejects(
    getJson(source, async () => new Response('x'.repeat(limit + 1))),
    /4 MiB/,
  )
})
test('only a refused lookup says that a retry will not help', async () => {
  for (const [status, message] of [
    [403, /403.*will not help/],
    [429, /429.*Try again later/],
  ])
    await assert.rejects(
      getJson(source, async () => new Response('', { status })),
      message,
    )
})
test('offline demo returns both exact prices and the full text comparison', () => {
  const r = cli('demo', '--json')
  assert.equal(r.status, 0)
  const data = JSON.parse(r.stdout)
  assert.deepEqual(
    data.observations.map((o) => o.lines[0].excerpt),
    ['Adult ticket $8', 'Adult ticket $12'],
  )
  assert.equal(data.comparison.outcome, 'different')
})
test('machine-readable gap or stale exits 2', () => {
  for (const day of ['2024-01-01', '2024-06-01']) {
    const r = cli('file', 'src/demo.json', '--as-of', day, '--max-age', '1', '--json')
    assert.equal(r.status, 2)
    assert.equal(JSON.parse(r.stdout).complete, false)
  }
})
test('invalid arguments produce JSON on stderr without a lookup', () => {
  for (const args of [
    ['--as-of', '2023-02-29'],
    ['--as-of', cutoff, '--compare', cutoff],
    ['--as-of', cutoff, '--find', 'a'],
    ['--as-of', cutoff, '--max-age', '-1'],
    ['--as-of', cutoff, '--as-of', later],
  ]) {
    const r = cli('web', source, ...args, '--json')
    assert.equal(r.status, 1)
    assert.ok(JSON.parse(r.stderr).error)
    assert.equal(r.stdout, '')
  }
})
test('an error names the option that is wrong', () => {
  for (const [args, message] of [
    [['wiki', 'New', 'York', '--as-of', '2023-03-10'], /^Unexpected argument: York\. .*quotation/],
    [['wiki', 'A', '\u001b[31mB'], /^Unexpected argument: �\[31mB/],
    [['wiki', 'Pluto', '--find', 'x'], /^Missing --as-of DATE/],
    [['wiki', 'Pluto', '--as-of', '2023-03-10', '--fnd', 'x'], /^Unknown option: --fnd/],
    [['wiki', 'Pluto', '--as-of', '2023-03-10', '--find', ''], /^Missing value for --find/],
    [['wiki', 'Pluto', '--as-of', '--find', 'x'], /^Missing value for --as-of/],
    [['wiki', 'Pluto', '--full', '--full', '--as-of', '2023-03-10'], /^--full was given twice/],
    [['web', source, '--as-of', '2023-03-10', '--full'], /^--full requires wiki or file/],
  ]) {
    const r = cli(...args)
    assert.equal(r.status, 1)
    assert.match(r.stderr, message)
  }
})
test('file mode shows the whole saved text', () => {
  const r = cli('file', 'src/demo.json', '--as-of', '2024-06-01', '--full')
  const { captures } = JSON.parse(readFileSync('src/demo.json'))
  const { text } = captures.find((capture) => capture.at.startsWith('2024-05-20'))
  assert.equal(r.status, 0)
  for (const line of text.split('\n')) assert.ok(r.stdout.includes('  ' + line + '\n'))
})
test('a URL cannot expand into a prefix search', () => {
  assert.throws(() => web(source + '*'))
})
test('zero-day age accepts an exact cutoff', async () => {
  const r = await research(file(row), { mode: 'file', cutoffs: [cutoff], maxAgeDays: 0 })
  assert.equal(r.observations[0].ageSeconds, 0)
  assert.ok(r.complete)
})
test('file mode reports no secrets on parse or file errors', () => {
  const r = cli('file', 'missing-secret.json', '--as-of', cutoff, '--json')
  assert.equal(r.status, 1)
  assert.doesNotMatch(r.stderr, /secret/)
})
test('file mode reads what Windows PowerShell saves and refuses other encodings', async () => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'itm-'))
  try {
    const path = join(dir, 'data.json')
    const json = JSON.stringify({ source, captures: [{ ...row, text: 'Café open' }] })
    const read = async (text, encoding) => {
      await writeFile(path, text, encoding)
      return cli('file', path, '--as-of', cutoff, '--find', 'Café', '--json')
    }
    for (const encoding of ['utf8', 'utf16le']) {
      const r = await read('\ufeff' + json, encoding)
      assert.equal(r.status, 0, r.stderr)
      assert.equal(JSON.parse(r.stdout).observations[0].lines[0].excerpt, 'Café open')
    }
    assert.equal((await read(json, 'latin1')).status, 1)
  } finally {
    await rm(dir, { recursive: true })
  }
})
test('terminal output neutralizes archive control codes', async () => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'itm-'))
  try {
    const path = join(dir, 'data.json')
    await writeFile(
      path,
      JSON.stringify({ source, captures: [{ ...row, text: '\x1b[31mtest\u202e' }] }),
    )
    const r = cli('file', path, '--as-of', cutoff)
    assert.equal(r.status, 0)
    assert.doesNotMatch(r.stdout, /[\x1b\u202e]/)
    assert.match(r.stdout, /test/)
  } finally {
    await rm(dir, { recursive: true })
  }
})

test('--version matches package.json', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  const result = spawnSync(process.execPath, ['src/cli.js', '--version'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), version)
})

const needsProxySupport = !process.allowedNodeEnvironmentFlags.has('--use-env-proxy') && 'needs Node.js 22.21'
test('the proxy from the environment is used, and a blocked site is named', {skip: needsProxySupport}, async () => {
  const asked = []
  const proxy = createServer().on('connect', (request, socket) => {
    asked.push(request.url)
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
  })
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve))
  const address = '127.0.0.1:' + proxy.address().port
  const env = {...process.env, https_proxy: address, HTTPS_PROXY: address, no_proxy: '', NO_PROXY: '', NODE_USE_ENV_PROXY: ''}
  const run = promisify(execFile)(process.execPath, ['src/cli.js', 'wiki', 'Pluto', '--as-of', '2006-08-20'], {env})
  const {code, stderr} = await run.catch(error => error)
  proxy.close()
  assert.deepEqual(asked, ['en.wikipedia.org:443'])
  assert.equal(code, 1)
  assert.match(stderr, /^Could not reach en\.wikipedia\.org: .*403/)
})

const blocked = 'data:text/javascript,globalThis.fetch=async()=>new Response("",{status:403,headers:{"x-deny-reason":"host_not_allowed"}})'
test('a proxy that answers in place of the site is recognized', () => {
  const {status, stderr} = spawnSync(process.execPath, ['--import', blocked, 'src/cli.js', 'wiki', 'Pluto', '--as-of', '2006-08-20'], {encoding: 'utf8'})
  assert.equal(status, 1)
  assert.match(stderr, /^Could not reach en\.wikipedia\.org: a proxy blocked the request/)
})

test('a command ends with its answer or when it is stopped, even if the proxy never answers', {skip: needsProxySupport}, async t => {
  const proxy = createServer().on('connect', (request, socket) => {
    socket.on('error', () => {})
    t.after(() => socket.destroy())
  })
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve))
  t.after(() => proxy.close())
  const address = '127.0.0.1:' + proxy.address().port
  const env = {...process.env, https_proxy: address, HTTPS_PROXY: address, no_proxy: '', NO_PROXY: '', NODE_USE_ENV_PROXY: ''}
  const args = ['src/cli.js', 'wiki', 'Pluto', '--as-of', '2006-08-20']
  const soon = 'data:text/javascript,const{timeout}=AbortSignal;AbortSignal.timeout=()=>timeout.call(AbortSignal,500)'
  const run = promisify(execFile)(process.execPath, ['--import', soon, ...args], {env, timeout: 10000})
  const {code, stderr} = await run.catch(error => error)
  assert.equal(code, 1)
  assert.match(stderr, /Archive request timed out/)

  // Windows can't replace one process with another, so there the second one goes on for a while.
  if (process.platform === 'win32') return
  const child = spawn(process.execPath, args, {env})
  await once(proxy, 'connect')
  child.kill('SIGKILL')
  // The output stays open as long as any process can write to it.
  await once(child, 'close', {signal: AbortSignal.timeout(5000)})
})
