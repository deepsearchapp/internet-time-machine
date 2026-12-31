import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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
  const text = 'a\r\n' + 'x'.repeat(500) + '[.*]\n[.*]\n[.*]\n[.*]'
  const [o] = (await research(file({ ...row, text }), { ...common, find: '[.*]' })).observations
  assert.equal(o.matchingLines, 4)
  assert.equal(o.lines.length, 3)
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
