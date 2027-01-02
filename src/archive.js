import { createHash } from 'node:crypto'

export function requireThat(pass, message) {
  if (!pass) throw new Error(message)
}

// Marks that nobody sees, such as soft hyphens and the direction of the text.
// U+200C and U+200D are no such marks. Persian and Hindi words need them.
export const unseen = /[\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g
export const unprintable = /(?![\u200C\u200D])\p{C}/u

export function instant(value, allowDay = false) {
  const v = allowDay && /^\d{4}-\d\d-\d\d$/.test(value) ? value + 'T23:59:59Z' : value
  requireThat(
    typeof v === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v) &&
      Number.isFinite(Date.parse(v)) &&
      new Date(v).toISOString() === v.slice(0, -1) + '.000Z',
    'Expected a valid UTC timestamp YYYY-MM-DDTHH:mm:ssZ' + (allowDay ? ' or date YYYY-MM-DD' : ''),
  )
  return v
}

export function publicUrl(raw) {
  const error = 'Use a public HTTP(S) domain and path without credentials, port, query or fragment'
  requireThat(
    typeof raw === 'string' &&
      raw.length <= 2048 &&
      /^https?:\/\/[^/:@?#\\]+(?:\/[^?#\\]*)?$/i.test(raw) &&
      !/[\s\p{C}]/u.test(raw),
    error,
  )
  let u
  try {
    u = new URL(raw)
  } catch {
    throw new Error(error)
  }
  requireThat(
    /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(u.hostname) &&
      !/\.(local|localhost|internal|lan|home|onion|invalid|test)$/.test(u.hostname),
    error,
  )
  return u.href
}

export function localArchive(data) {
  const source = publicUrl(data?.source)
  requireThat(Array.isArray(data.captures), 'Expected a captures array')
  const seen = new Set()
  const records = data.captures
    .map((row) => {
      const at = instant(row?.at)
      requireThat(!seen.has(at), 'Ambiguous duplicate timestamp')
      seen.add(at)
      requireThat(typeof row.text === 'string', 'Expected text for each capture')
      return { at, text: row.text, citation: publicUrl(row.citation) }
    })
    .sort((a, b) => b.at.localeCompare(a.at))
  return { source, lookup: async (cutoff) => records.find((row) => row.at <= cutoff) }
}

// Quotation marks and apostrophes that look alike count as equal.
const plain = (text) => text.replace(/[‘’‚‛]/g, "'").replace(/[“”„‟]/g, '"')

// Return bounded excerpts, including the match even deep in a long line, or every line in full.
// An article has a second view of its lines, without markup. It is searched first and shows where
// the prose begins.
function excerpts(text, find, view, full) {
  const lines = []
  const most = full ? Infinity : find ? 20 : 3
  let count = 0,
    number = 0
  const prose = !find && !full && view?.some((line) => line.prose)
  for (const raw of text.split(/\r\n?|\n/)) {
    const shown = view?.[number]
    number++
    if (prose && !shown.prose) continue
    let line = shown?.text ?? raw
    let markup = false
    let position = !find
      ? line.search(/\S/)
      : shown
        ? plain(line).indexOf(plain(find.replace(/\s+/g, ' ')))
        : line.indexOf(find)
    if (position < 0 && shown) {
      line = raw
      markup = true
      position = find ? line.indexOf(find) : -1
    }
    if (position < 0) continue
    count++
    if (lines.length >= most) continue
    let start = full ? 0 : Math.max(position - 72, 0)
    if (/[\uDC00-\uDFFF]/.test(line[start])) start--
    let end = full ? line.length : Math.min(start + 300, line.length)
    if (/[\uD800-\uDBFF]/.test(line[end - 1])) end--
    lines.push({
      number,
      excerpt: line.slice(start, end),
      clippedLeft: start > 0,
      clippedRight: end < line.length,
      // Readers of the article did not see the phrase here. It can be part of a footnote.
      ...(markup && { markup }),
    })
  }
  return { matchingLines: count, lines }
}

export async function research(archive, { mode, cutoffs, maxAgeDays, find, full }) {
  const observations = []
  for (const cutoff of cutoffs) {
    const row = await archive.lookup(cutoff)
    if (!row?.at) {
      observations.push({ cutoff, status: 'gap', ...row })
      continue
    }
    requireThat(instant(row.at) <= cutoff, 'Archive returned a future capture')
    const ageSeconds = (Date.parse(cutoff) - Date.parse(row.at)) / 1000
    if (maxAgeDays != null && ageSeconds > maxAgeDays * 86400) {
      observations.push({ cutoff, status: 'stale', at: row.at, ageSeconds })
      continue
    }
    const { text, view, ...metadata } = row
    const result = { cutoff, status: 'found', ageSeconds, ...metadata }
    if (text !== undefined) {
      result.sha256 = createHash('sha256').update(text).digest('hex')
      Object.assign(result, excerpts(text, find, view, full))
    }
    observations.push(result)
  }
  const complete = observations.every((o) => o.status === 'found')
  const report = {
    schema: 1,
    mode,
    source: archive.source,
    find,
    full,
    maxAgeDays,
    complete,
    observations,
  }
  if (observations.length === 2) {
    const [a, b] = observations
    const field = mode === 'web' ? 'archiveDigest' : 'sha256'
    report.comparison = {
      field,
      outcome:
        !complete || !a[field] || !b[field]
          ? 'unknown'
          : a.at === b.at && a.revision === b.revision && a[field] === b[field]
            ? 'same-capture'
            : a[field] === b[field]
              ? 'same'
              : 'different',
    }
  }
  return report
}
