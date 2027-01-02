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
const pages = (page) => ({ query: { pages: [{ ns: 0, pageid: 12, ...page }], logevents: [] } })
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
test('a revision comes with the time of the next edit', async () => {
  const nextEdit = async (answer) => {
    const a = wiki('A', async (url) => {
      if (!url.searchParams.has('rvdir')) return pages({ revisions: [rev] })
      assert.equal(url.searchParams.get('rvstart'), '2024-06-02T00:00:00Z')
      assert.equal(url.searchParams.get('rvdir'), 'newer')
      return answer()
    })
    return (await a.lookup(cutoff)).nextEdit
  }
  assert.equal(await nextEdit(() => pages({ revisions: [{ timestamp: later }] })), later)
  assert.equal(await nextEdit(() => pages({})), null)
  // Without an answer to this second request, the revision is found all the same.
  for (const answer of [
    () => Promise.reject(Error('503')),
    () => ({}),
    () => pages({ revisions: [rev] }),
  ])
    assert.equal(await nextEdit(answer), undefined)
})
// An article with a version from 10:00 that was reviewed at once and one from 12:00 that was
// reviewed at 15:00. Gives the number of the version that readers without an account saw.
const seen = async (language, day, hour, { settings = {}, reviews = [] } = {}) => {
  const at = (time) => `${day}T${time}:00:00Z`
  const versions = [
    { ...rev, revid: 2, timestamp: at(12), flagged: { timestamp: at(15) } },
    { ...rev, revid: 1, timestamp: at(10), flagged: { timestamp: at(10) } },
  ]
  const a = wiki(`https://${language}.wikipedia.org/wiki/A`, async ({ searchParams }) => {
    const { revids, rvstart, rvdir, rvlimit, letype, letitle } = Object.fromEntries(searchParams)
    const answer = pages({
      revisions: versions
        .filter(({ revid, timestamp }) =>
          revids ? revid === +revids : !rvdir && timestamp <= rvstart,
        )
        .slice(0, +rvlimit || 1),
    })
    answer.query.logevents = letype === 'stable' ? (settings[letitle] ?? []) : reviews
    return answer
  })
  const { revision, note, citation } = await a.lookup(at(hour))
  assert.ok(citation.endsWith('oldid=' + revision))
  // The newer version is named.
  if (revision === 1 && hour >= 12) assert.match(note, /from .*T12:00:00Z, .* review: .*oldid=2$/)
  else assert.equal(note, undefined)
  return revision
}
test('where versions are reviewed first, readers saw the last reviewed one', async () => {
  assert.equal(await seen('de', '2020-06-25', 11), 1)
  assert.equal(await seen('de', '2020-06-25', 13), 1)
  assert.equal(await seen('de', '2020-06-25', 15), 2)
  // Hungarian readers saw the newest version from April 2018 to December 2020.
  assert.equal(await seen('hu', '2018-04-08', 13), 1)
  assert.equal(await seen('hu', '2019-04-09', 13), 2)
  assert.equal(await seen('hu', '2020-12-11', 13), 1)
  for (const language of ['fr', 'en', 'ru']) assert.equal(await seen(language, '2020-06-25', 13), 2)

  // The next entry in the log names a version and the one that had been reviewed until then.
  for (const [expected, action, params] of [
    [1, 'approve', { 0: '2', 1: '1', 2: '20220518120000' }],
    [2, 'approve', [3, 2]],
    [2, 'approve-a', [2, 2]],
    [2, 'unapprove', [2, 1]],
  ])
    assert.equal(await seen('ar', '2022-05-18', 13, { reviews: [{ action, params }] }), expected)
})
test('single articles can have reviews of their own', async () => {
  const entry = (timestamp, params, action = 'config') => ({ timestamp, action, params })
  const on = { override: 1, autoreview: 'autoconfirmed', expiry: 'infinity' }
  const off = entry('2022-08-20T00:00:00Z', { override: 0, expiry: 'infinity' }, 'reset')
  const shown = (log, language = 'en', more) =>
    seen(language, '2022-08-21', 13, { settings: { A: log, ...more } })
  assert.equal(await shown([entry('2022-08-01T00:00:00Z', on)]), 1)
  assert.equal(await shown([entry('2022-08-22T00:00:00Z', on)]), 2)
  assert.equal(await shown([off, entry('2022-08-01T00:00:00Z', on)]), 2)
  // After a reset the article is like all others.
  assert.equal(await shown([entry('2022-08-20T00:00:00Z', {}, 'reset')], 'ru'), 2)
  assert.equal(await shown([off], 'de'), 1)
  const until = (expiry) => shown([entry('2022-08-01T00:00:00Z', { ...on, expiry })])
  assert.equal(await until('20220821140000'), 1)
  assert.equal(await until('20220821130000'), 2)
  // Older entries have a list of texts, and the oldest nothing.
  const texts = { 0: 'override=1', 1: 'autoreview=', 2: 'expiry=20220821120000' }
  assert.equal(await shown([entry('2016-08-01T00:00:00Z', texts)], 'ru'), 2)
  assert.equal(
    await shown([entry('2016-08-01T00:00:00Z', { ...texts, 2: 'expiry=infinity' })], 'ru'),
    1,
  )
  assert.equal(await shown([entry('2009-08-01T00:00:00Z', {})], 'ru'), 1)
  // An article can also be an exception where all others are reviewed first.
  assert.equal(await shown([entry('2022-08-01T00:00:00Z', { ...on, override: 0 })], 'bs'), 2)

  // A move takes the setting along, but the older entries stay under the older title.
  const moved = (timestamp) => entry(timestamp, { oldtitle: 'B' }, 'move_stable')
  const before = {
    B: [entry('2023-08-01T00:00:00Z', off.params, 'reset'), entry('2022-08-01T00:00:00Z', on)],
  }
  assert.equal(await shown([moved('2022-08-02T00:00:00Z')], 'ru', before), 1)
  assert.equal(await shown([moved('2022-09-02T00:00:00Z')], 'ru', before), 1)
  assert.equal(
    await shown([moved('2022-09-02T00:00:00Z')], 'ru', { B: [moved('2022-09-03T00:00:00Z')] }),
    2,
  )
})
test('without an answer about the reviews, the newest version is given with a note', async () => {
  // In the third case, the log has an earlier review, but none of the versions does.
  for (const fails of ['stable', 'review', undefined]) {
    const a = wiki('https://de.wikipedia.org/wiki/A', async ({ searchParams }) => {
      const asked = searchParams.get('letype')
      if (asked && asked === fails) throw Error('503')
      const answer = pages({ revisions: [rev] })
      if (asked === 'review' && !searchParams.has('ledir')) answer.query.logevents = [{}]
      return answer
    })
    const { revision, note } = await a.lookup(cutoff)
    assert.equal(revision, 11)
    assert.match(note, /not clear whether readers saw this version/)
  }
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
test('apostrophes beside links, footnotes and tags count as they do on Wikipedia', async () => {
  for (const [line, text] of [
    [
      "[[Time (magazine)|''Time'']]'s and [[Newsweek|''Newsweek'']]'s list.",
      "Time's and Newsweek's list.",
    ],
    [
      "[http://a.example ''Times'']'s and [http://a.example ''Post'']'s site.",
      "Times's and Post's site.",
    ],
    [
      "It was ''big''<ref>x</ref>''.'' And {{nowrap|''small''}}'s end.",
      "It was big. And small's end.",
    ],
    [
      "<nowiki>''</nowiki>[[Blank Space]]<nowiki>''</nowiki> and <nowiki>{{cn}}</nowiki>",
      "''Blank Space'' and {{cn}}",
    ],
    [
      "Write <value> for <math>f''(x)</math> in <small>''x''</small>.",
      "Write <value> for f''(x) in x.",
    ],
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
  for (const other of ['https://de.wiktionary.org/wiki/Pluto', 'https://en.wikipedia.org/wiki/%FF'])
    assert.throws(() => wiki(other), /English Wikipedia article title or link/)
})
const german = {
  namespaces: { 6: { id: 6, name: 'Datei' }, 14: { id: 14, name: 'Kategorie' } },
  namespacealiases: [{ id: 6, alias: 'Bild' }],
  magicwords: [
    { name: 'img_thumbnail', aliases: ['mini', 'thumb'] },
    { name: 'img_upright', aliases: ['hochkant', 'hochkant=$1'] },
    { name: 'img_width', aliases: ['$1px'] },
  ],
}
// One article of another Wikipedia, as its API answers.
const foreign = async (address, content, options, at = cutoff) => {
  const old = { ...rev, timestamp: at, slots: { main: { content, contentmodel: 'wikitext' } } }
  const answer = pages({ revisions: [old] })
  const a = wiki(address, async () => ({ query: { ...answer.query, ...german } }))
  return (await research(a, { mode: 'wiki', cutoffs: [at], ...options })).observations[0]
}
test('an article in another language is read from its own wiki', async () => {
  const asked = []
  const a = wiki('https://de.m.wikipedia.org/wiki/Was_ist_was%3F?x=1#Geschichte', async (url) => {
    asked.push(url)
    return pages({ missing: true })
  })
  assert.equal(a.source, 'https://de.wikipedia.org/wiki/Was_ist_was%3F')
  const { note } = await a.lookup(cutoff)
  assert.equal(note, 'de.wikipedia.org has no article with this title now.')
  assert.equal(asked[0].host, 'de.wikipedia.org')
  assert.equal(asked[0].searchParams.get('titles'), 'Was ist was?')
  for (const [address, source] of [
    ['zh.wikipedia.org/zh-tw/%E5%86%A5', 'https://zh.wikipedia.org/wiki/%E5%86%A5'],
    ['https://zh-min-nan.wikipedia.org/wiki/A', 'https://zh-min-nan.wikipedia.org/wiki/A'],
    // Persian words need the sign U+200C.
    [
      'https://fa.wikipedia.org/wiki/%D8%A2%D8%A8%E2%80%8C%D9%88',
      'https://fa.wikipedia.org/wiki/%D8%A2%D8%A8%E2%80%8C%D9%88',
    ],
  ])
    assert.equal(wiki(address).source, source)

  const o = await foreign(
    'https://de.wikipedia.org/wiki/Pluto',
    [
      '[[Datei:Pluto.jpg|mini|hochkant=1.2|Pluto im Jahr 2015]]',
      '[[Bild:Pluto.jpg|mini|220px]]',
      "„'''Pluto'''“ ist ein [[Zwergplanet]] im Kuiper&shy;gürtel, seit {{As of|2006}}.",
      '[[Kategorie:Zwergplanet]]',
    ].join('\n'),
    { full: true },
  )
  assert.equal(o.citation, 'https://de.wikipedia.org/w/index.php?oldid=11')
  assert.deepEqual(
    o.lines.map((line) => line.excerpt),
    ['Pluto im Jahr 2015', '„Pluto“ ist ein Zwergplanet im Kuipergürtel, seit {{As of|2006}}.'],
  )
  const first = await foreign(
    'https://de.wikipedia.org/wiki/Pluto',
    '[[Datei:A.jpg|mini|B]]\n„C“ ist D.',
  )
  assert.equal(first.lines[0].number, 2)

  const moved = await foreign(
    'https://de.wikipedia.org/wiki/Birma',
    '#WEITERLEITUNG [[Myanmar (Land)]]',
  )
  assert.equal(
    moved.note,
    'This revision is only a redirect to "Myanmar (Land)". Try https://de.wikipedia.org/wiki/Myanmar_(Land)',
  )
})
test('common templates of other languages read as they did, others stay', async () => {
  for (const [language, line, text] of [
    [
      'fr',
      'Le {{Date|11|janvier|1922}}, le {{date|1 mai 1940|en France}}.',
      'Le 11 janvier 1922, le {{date|1 mai 1940|en France}}.',
    ],
    [
      'fr',
      'Le {{date|01|mai|1940|en France}} et en {{date||mars|1941}}.',
      'Le 1er mai 1940 et en mars 1941.',
    ],
    [
      'fr',
      'Le {{date|4/5/2002}}, le {{date|31|juin|2002}} à {{unité|1.27 e14|m}}.',
      'Le {{date|4/5/2002}}, le {{date|31|juin|2002}} à {{unité|1.27 e14|m}}.',
    ],
    ['fr', 'Il a {{unité|16400.5|m|3}}, {{nombre|5|à=3|pays}}.', 'Il a 16 400,5 m3, 5 à 3 pays.'],
    [
      'fr',
      'De {{nombre|10|–=12|ans}}, {{unité|0,12345|m²}}, {{nb|15000 à 20000 ans}}, {{nb|2-3}}.',
      'De 10–12 ans, 0,123 45 m2, 15 000 à 20 000 ans, {{nb|2-3}}.',
    ],
    [
      'fr',
      'De {{unité|3|ou plus=x|km}} à {{tmp|-80|°C}}.',
      'De {{unité|3|ou plus=x|km}} à −80 °C.',
    ],
    [
      'fr',
      "Au {{s-|XIX}}, {{s|I|er}}, {{citation|l'eau}}<ref>a</ref>{{,}}<ref>b</ref>.",
      "Au XIXe siècle, Ier siècle, « l'eau ».",
    ],
    ['it', 'A {{M|-26.1|u=°C}} e {{M|1|e=3|u=m}}.', 'A −26,1 °C e {{M|1|e=3|u=m}}.'],
    [
      'es',
      'El {{siglo|XX||s}}, {{siglo|V|a}}, {{esd|8848 m}}.{{Harvnp|Hotta|2015}}',
      'El siglo XX, V a. C., 8848 m.',
    ],
    [
      'ru',
      'В {{iw|Обозрение Индии|Обозрении Индии|en|Survey}} {{s|11 м}}.',
      'В Обозрении Индии 11 м.',
    ],
    [
      'ru',
      'И {{не переведено|Риваль, Антуан|Антуан Риваль|en|Rivalz}}, {{Не переведено|:en:Rope|Верёвка|верёвке}}.',
      'И Антуан Риваль, верёвке.',
    ],
    ['pl', 'To {{K|de|Bezirk}}.{{odn|Jarosz|2022}}', 'To Bezirk.'],
    ['ro', 'În {{Ill-wd|Q1|3=Africa}} și {{Ill-wd|Q2}}.', 'În Africa și {{Ill-wd|Q2}}.'],
    ['ro', 'Are {{dim|1600|m}}, {{dim|1.5|2.5|km}}.', 'Are 1.600 m, 1,5–2,5 km.'],
    [
      'fr',
      'De {{tmp|-1|47|°C}} à {{tmp|50|°F}} en {{date|Mai 1989}}.',
      'De −1 à 47 °C à {{tmp|50|°F}} en Mai 1989.',
    ],
    ['es', 'La {{ord|2|ª}} y {{ord}}.', 'La 2ª y {{ord}}.'],
    ['ja', 'A{{Anchor|B|C}}、{{Anchor|D}}。', 'AC、D。'],
    ['de', 'Das {{s|XX}} und {{constructor|x}}.', 'Das {{s|XX}} und {{constructor|x}}.'],
    ['de', '{{Anker|Nuklein|Kern}}Das Nuklein', 'Das Nuklein'],
    ['hu', 'A {{vhorgony|a|pont}}{{horgony|b}} és {{vhorgony|kör}}.', 'A pont és kör.'],
    ['he', '{{עוגן|א}}המילה {{עוגן|ב|הראשונה}}', 'המילה הראשונה'],
    ['pt', '{{âncora|a}}O {{âncora visível|ponto}}.', 'O ponto.'],
  ]) {
    const o = await foreign(`https://${language}.wikipedia.org/wiki/A`, line, { full: true })
    assert.equal(o.lines[0].excerpt, text)
  }
})
test('templates read as they did at that time, or stay', async () => {
  for (const [language, line, ...times] of [
    [
      'es',
      'A {{lang-fr|mot}}',
      ['2015', 'A en francés: mot'],
      ['2016', 'A {{lang-fr|mot}}'],
      ['2018', 'A en francés, mot'],
      ['2023', 'A en francés: mot'],
    ],
    [
      'ru',
      'Гора {{lang|en|Everest}}, {{lang-pl|Czomolungma}}.',
      ['2023', 'Гора Everest, {{lang-pl|Czomolungma}}.'],
      ['2025', 'Гора Everest, пол. Czomolungma.'],
      ['2026', 'Гора англ. Everest, пол. Czomolungma.'],
    ],
    ['ko', '{{llang|tr|Ağrı}}', ['2022', '{{llang|tr|Ağrı}}'], ['2023', '튀르키예어: Ağrı']],
    [
      'tr',
      '{{lang|ja|日本}}, {{dil|ja|日本|dil_adı=e}}',
      ['2018', '日本, {{dil|ja|日本|dil_adı=e}}'],
      ['2019-07-01', '日本, Japonca: 日本'],
      ['2020', 'Japonca: 日本, Japonca: 日本'],
    ],
    ['pl', 'To {{fakt|stoi}}.{{fakt}}', ['2009', 'To {{fakt|stoi}}.'], ['2012', 'To stoi.']],
    [
      'pt',
      '{{japonês|metrópole|都|to}}',
      ['2010', '{{japonês|metrópole|都|to}}'],
      ['2012', 'metrópole (都 to)'],
      ['2016', 'metrópole (都, to)'],
      ['2022', 'metrópole (都 to)'],
    ],
    ['id', 'A {{lang-en|b}}', ['2012', 'A bahasa Inggris: b'], ['2024', 'A {{lang-en|b}}']],
    [
      'simple',
      'An {{clarify|text=old}} house{{clarify}}.',
      ['2016', 'An {{clarify|text=old}} house.'],
      ['2025', 'An old house.'],
    ],
    [
      'ru',
      'О {{не переведено|Rope|Верёвка|верёвке|нем.}} и {{не переведено|есть=:en:Ink|надо=Чернила}}.',
      ['2012', 'О верёвке и Чернила.'],
    ],
    [
      'ru',
      '{{якорь|a}}У {{видимый якорь|остов|остова}} и {{якорь2|b|text=рамы}}.',
      ['2017', 'У остова и рамы.'],
      ['2019', 'У остов и рамы.'],
    ],
    [
      'fr',
      'Le {{1er|mai}}, {{unité|2.5|km}}, {{unité|2.5|et=5|tonnes}}.',
      ['2010', 'Le {{1er|mai}}, 2,5 km, {{unité|2.5|et=5|tonnes}}.'],
      ['2020', 'Le 1er mai, 2,5 km, 2,5 et 5 tonnes.'],
    ],
    [
      'fr',
      'Le {{date|2|mai|1989}} et {{date|mai 1989}}.',
      ['2014', 'Le 2 mai 1989 et {{date|mai 1989}}.'],
      ['2016', 'Le 2 mai 1989 et mai 1989.'],
    ],
  ])
    for (const [time, text] of times) {
      const address = `https://${language}.wikipedia.org/wiki/A`
      const day = (time + '-04-01').slice(0, 10)
      const o = await foreign(address, line, { full: true }, day + 'T00:00:00Z')
      assert.equal(o.lines[0].excerpt, text, day)
    }
})
test('a doubt about a statement does not remove the statement', async () => {
  for (const [line, text] of [
    [
      'The museum {{citation needed span|text=opened in 1901|date=May 2020}} and{{cns| closed}}.',
      'The museum opened in 1901 and closed.',
    ],
    [
      'The {{clarify|text=old|date=May 2020}} house has {{update after|2020|text=five rooms}}.',
      'The old house has five rooms.',
    ],
    [
      '{{According to whom|Experts}} call it {{vague|text=big}}.{{cn|date=May 2020}}{{dubious|Size}}',
      'Experts call it big.',
    ],
    [
      'A new mark {{verify source|text=with words}}.',
      'A new mark {{verify source|text=with words}}.',
    ],
  ])
    assert.equal((await article(line, undefined, true)).lines[0].excerpt, text)
  for (const [language, line, text] of [
    [
      'it',
      '{{Senza fonte|Nacque nel 1889.}} Morì{{citazione necessaria| a Cambridge}}{{cn}}.',
      'Nacque nel 1889. Morì a Cambridge.',
    ],
    ['zh', '{{Fact|全球不允许起降。|time=2019}}', '全球不允许起降。'],
    ['tr', 'Bu {{cn|çok büyük}} bir ev.{{kaynak belirt}}', 'Bu {{cn|çok büyük}} bir ev.'],
  ]) {
    const o = await foreign(`https://${language}.wikipedia.org/wiki/A`, line, { full: true })
    assert.equal(o.lines[0].excerpt, text)
  }
})
test('a word in another language has the name of the language where readers saw it', async () => {
  for (const [language, line, text] of [
    [
      'ru',
      '{{lang-en|Mount Everest}}, {{lang|fr|Everest}}, {{lang-xx|a}}',
      'англ. Mount Everest, Everest, {{lang-xx|a}}',
    ],
    [
      'ko',
      '({{llang|en|Mount Everest}}, {{llang|en|a|b}})',
      '(영어: Mount Everest, {{llang|en|a|b}})',
    ],
    [
      'de',
      '{{lang|en|Everest}}, {{EnS|bicycle|de=Zweirad}}, {{EnS|a|neu=b}}',
      'Everest, englisch bicycle ‚Zweirad‘, {{EnS|a|neu=b}}',
    ],
    ['simple', '{{lang-de|Pluto}}', 'German: Pluto'],
    ['tr', '{{dil|ja|日本}}, {{dil|ja|日本|dil_adı=hayır}}', 'Japonca: 日本, 日本'],
    [
      'ca',
      'Del {{lang|la|Nilus|tr=}}, {{lang|grc|Νεῖλος|tr=Neilos}}',
      'Del Nilus, {{lang|grc|Νεῖλος|tr=Neilos}}',
    ],
  ]) {
    const o = await foreign(`https://${language}.wikipedia.org/wiki/A`, line, { full: true })
    assert.equal(o.lines[0].excerpt, text)
  }
})
test('a template shows the value that readers saw', async () => {
  for (const [line, text] of [
    ['{{big|one|two}} {{nowrap|2=two|1=one}} {{small|2=x|one}}', 'one one one'],
    ['{{smaller|80%|one}} {{small|a=b}}', '{{smaller|80%|one}} {{small|a=b}}'],
    ['{{lang|la|2=Roma}} {{nowrap|{{convert|5|km|abbr=on}}}}', 'Roma {{convert|5|km|abbr=on}}'],
    ['{{lang|la|Roma|x}} {{lang|Roma}}', '{{lang|la|Roma|x}} {{lang|Roma}}'],
    ['{{lang|ine-x-proto|ped}} {{lang|ine-x-proto|*ped}}', '{{lang|ine-x-proto|ped}} *ped'],
    // Places that links lead to. Some of them show a text.
    [
      "{{anchor|A}}{{Anchors|B|C}}{{anc|D}}The {{vanchor|round|first round}} or {{Visible anchor|E|text=''Series'' A}}.",
      'The round or Series A.',
    ],
  ])
    assert.equal((await article(line, undefined, true)).lines[0].excerpt, text)
})
test('a character can be written as a name or a number', async () => {
  const names =
    'Caf&eacute; &Eacute;cole &amp; &alpha; &Omega; 5 m&sup2; &rarr; &bull; &apos;&#8212;&#x41;'
  assert.equal(
    (await article(names, undefined, true)).lines[0].excerpt,
    "Café École & α Ω 5 m² → • '—A",
  )
  const text = 'A&unknown; &constructor; 1999&#150;2001'
  assert.equal((await article(text, undefined, true)).lines[0].excerpt, text)
  assert.equal((await article('A &#xE000;B&#xD800; C', undefined, true)).lines[0].excerpt, 'A B C')
})
test('a picture shows its caption, not its options', async () => {
  for (const [line, text] of [
    ['[[File:A.jpg|thumb|upright=1.2|Peter Minuit|alt=A pen drawing]]', 'Peter Minuit'],
    ['[[File:A.jpg|thumb|At {{convert|5|km|mi}}|220x150px]]', 'At {{convert|5|km|mi}}'],
    ['Written BTC and [[File:B.svg|11px|link=]].', 'Written BTC and .'],
  ])
    assert.equal((await article(line, undefined, true)).lines[0].excerpt, text)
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
test('a long run of spaces, open tags or values does not stop it', async () => {
  const start = performance.now()
  const o = await article('#REDIRECT' + ' '.repeat(80_000) + '<nowiki>'.repeat(50_000))
  assert.equal(o.status, 'found')
  const long = '{{date|' + '|'.repeat(500_000) + '}}'
  const french = await foreign('https://fr.wikipedia.org/wiki/A', long, { full: true })
  assert.equal(french.lines[0].excerpt, long)
  assert.ok(performance.now() - start < 4000)
})
test('a version with hidden text is a gap with a reason', async () => {
  const hidden = { ...rev, slots: { main: { texthidden: true } } }
  const a = wiki('A', async () => pages({ revisions: [hidden] }))
  const { complete, observations } = await research(a, { mode: 'wiki', cutoffs: [cutoff] })
  assert.equal(complete, false)
  assert.equal(observations[0].status, 'gap')
  assert.match(observations[0].note, new RegExp(`hidden .* ${cutoff}: https:.*oldid=11$`))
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
