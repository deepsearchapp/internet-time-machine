import { instant, publicUrl, requireThat, unprintable, unseen } from './archive.js'
import { readable } from './wikitext.js'

export const limit = 4 * 1024 * 1024
export async function getJson(url, request = fetch) {
  const signal = AbortSignal.timeout(25000)
  const response = await request(url, {
    redirect: 'error',
    signal,
    headers: {
      'User-Agent':
        'InternetTimeMachine/1.1 (https://github.com/deepsearchapp/internet-time-machine)',
      Accept: 'application/json',
    },
  }).catch((error) => {
    if (error.name === 'TimeoutError') throw error
    // Node.js only says "fetch failed". The reason is behind it, such as a proxy that blocks the site.
    while (error.cause) error = error.cause
    throw Error('Could not reach ' + new URL(url).host + ': ' + (error.message || error.code))
  })
  requireThat(
    response.ok,
    'Archive HTTP ' +
      response.status +
      (response.status === 403
        ? '. The archive refused this lookup. Trying again will not help.'
        : '. Try again later.'),
  )
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    requireThat(size <= limit, 'Archive response exceeds 4 MiB')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('Invalid JSON from archive')
  }
}

function timestamp(raw) {
  requireThat(typeof raw === 'string' && /^\d{14}$/.test(raw), 'Invalid CDX timestamp')
  return instant(raw.replace(/(....)(..)(..)(..)(..)(..)/, '$1-$2-$3T$4:$5:$6Z'))
}

// Ask the index for the last 25 records up to a time that match every filter.
async function captures(get, source, to, ...filters) {
  const url = new URL('https://web.archive.org/cdx/search/cdx')
  const fl = 'timestamp,original,digest,statuscode'
  url.search = new URLSearchParams([
    ['url', source],
    ['output', 'json'],
    ['to', to],
    ['limit', '-25'],
    ...filters.map((filter) => ['filter', filter]),
    ['fl', fl],
  ])
  const rows = await get(url)
  requireThat(Array.isArray(rows), 'Unexpected Wayback response')
  if (!rows.length) return []
  requireThat(Array.isArray(rows[0]) && rows[0].join(',') === fl, 'Unexpected CDX columns')
  return rows.slice(1).map((row) => {
    requireThat(Array.isArray(row) && row.length === 4, 'Incomplete CDX row')
    const [stamp, original, digest, status] = row
    let address
    try {
      // Early captures list the default port. URL parsing drops it.
      address = publicUrl(new URL(original).href)
    } catch {}
    return { stamp, address, status, digest: /^[A-Z2-7]{32}$/.test(digest) ? digest : null }
  })
}

export function web(raw, get = getJson) {
  const source = publicUrl(raw)
  requireThat(!source.includes('*'), 'Use a single URL without wildcards')
  requireThat(!new URL(source).hostname.endsWith('.example'), 'Use file mode for example domains')
  const port = source.startsWith('https:') ? '(:443)?' : '(:80)?'
  const exact = source
    .replace(/[.+$^()|[\]{}]/g, '\\$&')
    .replace(/^(https?:\/\/[^/]+)/, (site) => '(?i)' + site + port)
  return {
    source,
    async lookup(cutoff) {
      const to = cutoff.replace(/\D/g, '')
      const query = (...filters) => captures(get, source, to, ...filters)
      const here = (row) => row.address === source
      const newest = (list) => list.reduce((a, b) => (b.stamp < a?.stamp ? a : b), undefined)

      let rows = await query('statuscode:200|-')
      // Other forms of the address, such as http:// for https://, can take up all 25 records.
      if (rows.length >= 25 && !rows.some(here))
        rows = [...rows, ...(await query('statuscode:200|-', 'original:' + exact))]

      // A visit that found nothing new has no status of its own. Its digest tells whether the
      // earlier content was a page, because redirects and errors can stay the same too.
      const pages = new Set()
      const learn = (list) => {
        for (const { status, digest } of list) if (status === '200' && digest) pages.add(digest)
      }
      learn(rows)
      const usable = (row) =>
        row.address &&
        row.stamp <= to &&
        (row.status === '200' || (row.status === '-' && pages.has(row.digest)))
      let latest = newest(rows.filter((row) => here(row) && usable(row)))
      const unclear = rows.filter(
        (row) => here(row) && !usable(row) && row.digest && !(row.stamp < latest?.stamp),
      )
      if (unclear.length) {
        const digests = [...new Set(unclear.map((row) => row.digest))]
        learn(await query('statuscode:200', 'digest:' + digests.join('|')))
        latest = newest(rows.filter((row) => here(row) && usable(row)))
      }
      if (!latest && rows.length >= 25)
        latest = newest((await query('statuscode:200', 'original:' + exact)).filter(here))
      if (!latest) {
        const other = newest(rows.filter(usable))
        if (other)
          return {
            note: `The index has a capture of ${other.address} from ${timestamp(other.stamp)}. Try that address.`,
          }
        const last = newest(
          (await query()).filter((row) => here(row) && row.stamp <= to && /^[3-5]/.test(row.status)),
        )
        return (
          last && {
            note: `The index has only redirects and errors for this address. The newest is a ${last.status} from ${timestamp(last.stamp)}. Its replay shows where a redirect led: https://web.archive.org/web/${last.stamp}/${source}`,
          }
        )
      }
      requireThat(
        !rows.some(
          (row) => here(row) && usable(row) && row.stamp === latest.stamp && row.digest !== latest.digest,
        ),
        'Conflicting captures at the same second',
      )
      return {
        at: timestamp(latest.stamp),
        archiveDigest: latest.digest,
        revisit: latest.status === '-' || undefined,
        citation: 'https://web.archive.org/web/' + latest.stamp + '/' + source,
      }
    },
  }
}

const usage =
  'Supply one English Wikipedia article title or link, or the link of an article in another language'

// A title means English Wikipedia. The address of an article names it, too, in any language.
// Chinese and Serbian articles have addresses for each script, such as /zh-tw/ in place of /wiki/.
function article(input) {
  const [, language = 'en', path] =
    /^(?:https?:\/\/)?(?!www\.)([a-z-]{2,12})\.(?:m\.)?wikipedia\.org\/(?:wiki|zh|[a-z]{2,3}-[a-z]+)\/([^?#]+)/i.exec(
      input,
    ) ?? []
  requireThat(path || !/^https?:/i.test(input), usage)
  try {
    const title = path ? decodeURIComponent(path).replaceAll('_', ' ') : input
    return { title: title.replace(unseen, ''), language: language.toLowerCase() }
  } catch {
    throw new Error(usage)
  }
}

// What a wiki calls its pictures (6), its categories (14) and the options of a picture, as in
// [[Datei:Pluto.jpg|mini|links]].
export function words(language, { namespaces, namespacealiases, magicwords } = {}) {
  const names = (id) => [
    namespaces?.[id]?.name,
    ...(namespacealiases ?? []).filter((alias) => alias.id === id).map(({ alias }) => alias),
  ]
  const options = (magicwords ?? [])
    .filter(({ name }) => /^img_/.test(name))
    .flatMap(({ aliases }) => aliases)
  const text = (list) => list.filter((word) => typeof word === 'string' && word)
  return { language, pictures: text(names(6)), categories: text(names(14)), options: text(options) }
}

export function wiki(input, get = getJson) {
  const { title, language } = typeof input === 'string' ? article(input.trim()) : {}
  requireThat(
    title?.trim() && title.length <= 255 && !/[|#]/.test(title) && !unprintable.test(title),
    usage,
  )
  const english = language === 'en'
  const site = language + '.wikipedia.org'
  const address = (name) =>
    'https://' + site + '/wiki/' + encodeURI(name.replaceAll(' ', '_')).replaceAll('?', '%3F')
  const hint = (name) => 'Try ' + (english ? 'that title.' : address(name))
  let pageId
  return {
    source: english ? title : address(title),
    async lookup(cutoff) {
      const url = new URL('https://' + site + '/w/api.php')
      url.search = new URLSearchParams({
        action: 'query',
        prop: 'revisions|info',
        titles: title,
        rvstart: cutoff,
        rvlimit: 1,
        rvprop: 'ids|timestamp|content',
        rvslots: 'main',
        ...(!english && { meta: 'siteinfo', siprop: 'namespaces|namespacealiases|magicwords' }),
        formatversion: 2,
        format: 'json',
      })
      const data = await get(url)
      // Wikipedia reports a failure, such as a database that is busy, with HTTP 200.
      const { code, info } = data?.error ?? {}
      requireThat(!code, `Wikipedia could not answer: ${String(info ?? code).slice(0, 200)}`)
      const pages = data?.query?.pages
      requireThat(
        !data?.error && !data?.warnings && Array.isArray(pages) && pages.length === 1,
        'Wikipedia API could not resolve a single article',
      )
      const page = pages[0]
      requireThat(page?.ns === 0 && !page.invalid, 'Expected a main namespace article')
      if (page.missing)
        return {
          note: (english ? 'English Wikipedia' : site) + ' has no article with this title now.',
        }
      requireThat(
        Number.isSafeInteger(page.pageid) &&
          page.pageid > 0 &&
          (pageId === undefined || pageId === page.pageid),
        'Missing or changed Wikipedia page ID',
      )
      pageId = page.pageid
      if (page.revisions === undefined || page.revisions?.length === 0) {
        if (!page.redirect) return
        url.search = new URLSearchParams({
          action: 'query',
          titles: title,
          redirects: 1,
          formatversion: 2,
          format: 'json',
        })
        const target = (await get(url))?.query?.redirects?.at(-1)?.to
        requireThat(
          typeof target === 'string' && !/\p{C}/u.test(target),
          'Wikipedia API could not resolve a redirect',
        )
        return { note: `This title now redirects to "${target}". ${hint(target)}` }
      }
      const rev = page.revisions?.[0]
      const main = rev?.slots?.main
      requireThat(
        Number.isSafeInteger(rev?.revid) &&
          rev.revid > 0 &&
          main?.contentmodel === 'wikitext' &&
          typeof main.content === 'string',
        'Revision content unavailable',
      )
      // This version stayed the newest until the next edit. Without that date, the lookup still holds.
      const from = new Date(Date.parse(cutoff) + 1000).toISOString().replace('.000', '')
      url.search = new URLSearchParams({
        action: 'query',
        prop: 'revisions',
        titles: title,
        rvstart: from,
        rvdir: 'newer',
        rvlimit: 1,
        rvprop: 'timestamp',
        formatversion: 2,
        format: 'json',
      })
      const later = (await get(url).catch(() => {}))?.query?.pages?.[0]
      const nextEdit =
        later?.pageid === pageId ? (later.revisions?.[0]?.timestamp ?? null) : undefined
      // Other languages have words of their own for #REDIRECT.
      const word = english ? 'redirect' : '[^\\s[\\]]+'
      const target = main.content
        .match(new RegExp(`^\\s*#${word}\\s*(?::\\s*)?\\[\\[([^[\\]|#\\n]{1,255})`, 'i'))?.[1]
        .trim()
      return {
        at: instant(rev.timestamp),
        nextEdit: nextEdit === null || nextEdit > cutoff ? nextEdit : undefined,
        note: target && `This revision is only a redirect to "${target}". ${hint(target)}`,
        text: main.content,
        view: readable(main.content, english ? undefined : words(language, data.query), cutoff),
        pageId,
        revision: rev.revid,
        citation: 'https://' + site + '/w/index.php?oldid=' + rev.revid,
      }
    },
  }
}
