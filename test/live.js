import assert from 'node:assert/strict'
import { wiki, web } from '../src/providers.js'
import { research } from '../src/archive.js'

const pluto = await research(wiki('Pluto'), {
  mode: 'wiki',
  find: "'''Pluto''' is",
  cutoffs: ['2006-08-20T23:59:59Z', '2006-09-01T23:59:59Z'],
})
assert.ok(pluto.complete)
assert.match(pluto.observations[0].lines[0].excerpt, /ninth/)
assert.match(pluto.observations[1].lines[0].excerpt, /dwarf planet/)
console.log(
  'Wikipedia',
  pluto.observations.map((o) => o.citation),
)

const found = await research(wiki('https://en.wikipedia.org/wiki/Pluto'), {
  mode: 'wiki',
  find: 'Pluto is a dwarf planet',
  cutoffs: ['2006-09-01T23:59:59Z'],
})
assert.equal(found.observations[0].lines[0].number, 6)
console.log('As read', found.observations[0].lines[0].excerpt.slice(0, 80))

const german = await research(wiki('https://de.wikipedia.org/wiki/Pluto'), {
  mode: 'wiki',
  find: 'Pluto ist ein Zwergplanet',
  cutoffs: ['2006-08-20T23:59:59Z', '2006-09-01T23:59:59Z'],
})
assert.deepEqual(
  german.observations.map((o) => o.matchingLines),
  [0, 1],
)
console.log('In German', german.observations[1].citation)

const reviewed = await research(wiki('https://de.wikipedia.org/wiki/Wirecard'), {
  mode: 'wiki',
  cutoffs: ['2020-06-25T18:11:30Z'],
})
assert.equal(reviewed.observations[0].revision, 201301969)
assert.match(reviewed.observations[0].note, /oldid=201302106$/)
console.log('Reviewed first', reviewed.observations[0].citation)

const index = await research(web('https://example.org/'), {
  mode: 'web',
  cutoffs: ['2020-01-01T23:59:59Z'],
})
assert.ok(index.complete)
assert.ok(index.observations[0].citation.endsWith('/https://example.org/'))
console.log('Wayback', index.observations[0].citation)

const early = await research(web('http://www.nytimes.com/'), {
  mode: 'web',
  cutoffs: ['2001-06-01T23:59:59Z'],
})
assert.ok(early.complete)
console.log('Early Wayback', early.observations[0].citation)

const unchanged = await research(web('https://www.w3.org/TR/png/'), {
  mode: 'web',
  cutoffs: ['2023-06-13T23:59:59Z'],
  maxAgeDays: 7,
})
assert.ok(unchanged.observations[0].revisit)
console.log('Unchanged visit', unchanged.observations[0].citation)

const renamed = await research(wiki('Swaziland'), { mode: 'wiki', cutoffs: ['2015-01-01T23:59:59Z'] })
assert.match(renamed.observations[0].note, /Eswatini/)
console.log('Renamed article', renamed.observations[0].note)
