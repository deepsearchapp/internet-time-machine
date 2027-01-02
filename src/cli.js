#!/usr/bin/env node
import './proxy.js'
import { readFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { instant, localArchive, requireThat, research, unprintable, unseen } from './archive.js'
import { limit, web, wiki } from './providers.js'

const help = `Internet Time Machine 1.3.0

  internet-time-machine demo [--json]
  internet-time-machine web URL --as-of DATE [options]
  internet-time-machine wiki TITLE|URL --as-of DATE [options]
  internet-time-machine file PATH --as-of DATE [options]

  --compare DATE    Add a later cutoff
  --max-age DAYS    Reject older captures (whole days)
  --find TEXT       Show lines containing this literal text (wiki and file only)
  --full            Show the whole text, or all lines that --find finds, without cuts
  --json            Emit a single JSON object
  --version         Print the version

Dates end at 23:59:59 UTC. For an exact second use YYYY-MM-DDTHH:mm:ssZ.
web queries the Wayback index. wiki takes the title of an English Wikipedia article, or the
address of an article in any language, such as https://de.wikipedia.org/wiki/Pluto.
demo and file run offline. Exit 0 complete, 2 gap or stale, 1 error.`

async function readArchive(path) {
  const file = await open(path, 'r')
  try {
    const stat = await file.stat()
    requireThat(stat.isFile() && stat.size <= limit, 'Expected a regular JSON file up to 4 MiB')
    let data
    try {
      const bytes = await file.readFile()
      const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8'
      data = JSON.parse(new TextDecoder(encoding, { fatal: true }).decode(bytes))
    } catch {
      throw new Error('Cannot read local JSON')
    }
    return localArchive(data)
  } finally {
    await file.close()
  }
}

function render(report) {
  const out = [
    report.mode === 'demo'
      ? 'Harbor Museum · fictional offline demo'
      : report.mode + ' · ' + report.source,
  ]
  for (const o of report.observations) {
    out.push('', 'As of ' + o.cutoff)
    if (o.status === 'gap') {
      out.push('  No eligible capture returned.')
      if (o.note) out.push('  ' + o.note)
      continue
    }
    const hours = Math.floor(o.ageSeconds / 3600)
    out.push(
      '  ' + o.at + '  (' + Math.floor(hours / 24) + 'd ' + (hours % 24) + 'h before cutoff)',
    )
    if (o.status === 'stale') {
      out.push('  Too old to use.')
      continue
    }
    if (o.nextEdit !== undefined) out.push('  Next edit  ' + (o.nextEdit ?? 'none so far'))
    if (o.lines) {
      for (const line of o.lines)
        out.push(
          '  L' +
            line.number +
            (line.markup ? '  [only in the markup]  ' : '  ') +
            (line.clippedLeft ? '…' : '') +
            line.excerpt +
            (line.clippedRight ? '…' : ''),
        )
      if (!o.lines.length) out.push('  No matching lines in this text.')
      if (o.matchingLines > o.lines.length)
        out.push('  Showing ' + o.lines.length + ' of ' + o.matchingLines + ' lines.')
    } else
      out.push(
        '  Wayback digest  ' +
          (o.archiveDigest ?? 'unavailable') +
          (o.revisit ? '  (unchanged since an earlier capture)' : ''),
      )
    if (o.note) out.push('  ' + o.note)
    out.push('  ' + o.citation)
  }
  if (report.comparison) out.push('', report.comparison.field + ' · ' + report.comparison.outcome)
  out.push(
    report.mode === 'web'
      ? 'Index only. Check the replay and its date before quoting.'
      : 'Capture dates alone cannot establish when a fact changed.',
  )
  return printable(out.join('\n'))
}

function printable(text) {
  return text.replace(/(?![\n\u200C\u200D])[\p{Cc}\p{Cf}]/gu, '�')
}

const args = process.argv.slice(2)
const json = args.includes('--json')
async function run() {
  requireThat(args.filter((x) => x === '--json').length <= 1, 'Duplicate --json')
  const [mode, target, ...rest] = args.filter((arg) => arg !== '--json')
  if (!mode || mode === '--help' || mode === '-h') {
    console.log(json ? JSON.stringify({ help }) : help)
    return
  }
  if (mode === '--version') {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
    console.log(json ? JSON.stringify({ version }) : version)
    return
  }
  let archive, options
  if (mode === 'demo') {
    requireThat(target === undefined, 'demo accepts only --json')
    archive = await readArchive(new URL('demo.json', import.meta.url))
    options = {
      mode,
      cutoffs: ['2024-06-01', '2024-06-04'].map((day) => instant(day, true)),
      find: 'Adult ticket',
    }
  } else {
    requireThat(
      ['wiki', 'web', 'file'].includes(mode) && target && !target.startsWith('--'),
      'Expected web URL, wiki TITLE or file PATH. Try --help',
    )
    const flags = new Map()
    while (rest.length) {
      const key = rest.shift()
      requireThat(
        ['--as-of', '--compare', '--max-age', '--find', '--full'].includes(key),
        key.startsWith('-')
          ? `Unknown option: ${key}. Try --help`
          : `Unexpected argument: ${key}. Put a title of several words in quotation marks`,
      )
      requireThat(!flags.has(key), `${key} was given twice`)
      const value = key === '--full' ? 'yes' : rest.shift()
      requireThat(value?.trim() && !value.startsWith('--'), `Missing value for ${key}`)
      flags.set(key, value)
    }
    requireThat(flags.has('--as-of'), 'Missing --as-of DATE')
    const cutoffs = [instant(flags.get('--as-of'), true)]
    if (flags.has('--compare')) {
      cutoffs.push(instant(flags.get('--compare'), true))
      requireThat(cutoffs[1] > cutoffs[0], '--compare must follow --as-of')
    }
    const find = flags.get('--find')?.replace(unseen, '')
    requireThat(
      find === undefined ||
        (mode !== 'web' && find.trim() && find.length <= 200 && !unprintable.test(find)),
      '--find requires wiki or file and up to 200 printable characters',
    )
    const full = flags.has('--full') || undefined
    requireThat(!full || mode !== 'web', '--full requires wiki or file')
    const days = flags.get('--max-age')
    requireThat(!days || /^\d{1,7}$/.test(days), 'Expected whole days for --max-age')
    options = { mode, cutoffs, find, full, maxAgeDays: days ? Number(days) : undefined }
    archive =
      mode === 'wiki' ? wiki(target) : mode === 'web' ? web(target) : await readArchive(target)
  }
  const report = await research(archive, options)
  console.log(json ? JSON.stringify(report, null, 2) : render(report))
  process.exitCode = report.complete ? 0 : 2
}

await run().catch((error) => {
  const message =
    error.name === 'TimeoutError'
      ? 'Archive request timed out'
      : error.syscall
        ? 'Cannot open archive file'
        : error.message
  console.error(json ? JSON.stringify({ error: message }) : printable(message))
  process.exitCode = 1
})
// A proxy can keep the connection of a request that timed out for minutes, and Node.js would wait for that.
process.stdout.write('', () => process.exit())
