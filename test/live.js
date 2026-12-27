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

const index = await research(web('https://example.org/'), {
  mode: 'web',
  cutoffs: ['2020-01-01T23:59:59Z'],
})
assert.ok(index.complete)
assert.ok(index.observations[0].citation.endsWith('/https://example.org/'))
console.log('Wayback', index.observations[0].citation)
