import { instant, publicUrl, requireThat } from './archive.js'

export const limit = 4 * 1024 * 1024
export async function getJson(url, request = fetch) {
  const signal = AbortSignal.timeout(25000)
  const response = await request(url, {
    redirect: 'error',
    signal,
    headers: {
      'User-Agent':
        'InternetTimeMachine/1.0 (https://github.com/deepsearchapp/internet-time-machine)',
      Accept: 'application/json',
    },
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

export function web(raw, get = getJson) {
  const source = publicUrl(raw)
  requireThat(!source.includes('*'), 'Use a single URL without wildcards')
  requireThat(!new URL(source).hostname.endsWith('.example'), 'Use file mode for example domains')
  return {
    source,
    async lookup(cutoff) {
      const url = new URL('https://web.archive.org/cdx/search/cdx')
      const fl = 'timestamp,original,digest,statuscode'
      const to = cutoff.replace(/\D/g, '')
      url.search = new URLSearchParams({
        url: source,
        output: 'json',
        to,
        limit: '-25',
        filter: 'statuscode:200',
        fl,
      })
      const rows = await get(url)
      requireThat(Array.isArray(rows), 'Unexpected Wayback response')
      if (!rows.length) return
      requireThat(Array.isArray(rows[0]) && rows[0].join(',') === fl, 'Unexpected CDX columns')
      let latest, other, conflict
      for (const row of rows.slice(1)) {
        requireThat(Array.isArray(row) && row.length === 4, 'Incomplete CDX row')
        const [stamp, original, digest, status] = row
        if (status !== '200') continue
        let address
        try {
          // Early captures list the default port. URL parsing drops it.
          address = publicUrl(new URL(original).href)
        } catch {
          continue
        }
        if (address !== source) {
          if (stamp <= to && !(stamp < other?.stamp)) other = { stamp, address }
          continue
        }
        const at = timestamp(stamp)
        if (at > cutoff || (latest && at < latest.at)) continue
        const archiveDigest =
          typeof digest === 'string' && /^[A-Z2-7]{32}$/.test(digest) ? digest : null
        if (at === latest?.at && archiveDigest !== latest.archiveDigest) conflict = at
        latest = {
          at,
          archiveDigest,
          citation: 'https://web.archive.org/web/' + stamp + '/' + source,
        }
      }
      requireThat(!latest || latest.at !== conflict, 'Conflicting captures at the same second')
      if (!latest && other)
        return {
          note: `The index has a capture of ${other.address} from ${timestamp(other.stamp)}. Try that address.`,
        }
      return latest
    },
  }
}

export function wiki(source, get = getJson) {
  requireThat(
    typeof source === 'string' &&
      source.trim() &&
      source.length <= 255 &&
      !/[\p{C}|#]/u.test(source),
    'Supply one English Wikipedia article title',
  )
  let pageId
  return {
    source,
    async lookup(cutoff) {
      const url = new URL('https://en.wikipedia.org/w/api.php')
      url.search = new URLSearchParams({
        action: 'query',
        prop: 'revisions|info',
        titles: source,
        rvstart: cutoff,
        rvlimit: 1,
        rvprop: 'ids|timestamp|content',
        rvslots: 'main',
        formatversion: 2,
        format: 'json',
      })
      const data = await get(url)
      const pages = data?.query?.pages
      requireThat(
        !data?.error && !data?.warnings && Array.isArray(pages) && pages.length === 1,
        'Wikipedia API could not resolve a single article',
      )
      const page = pages[0]
      requireThat(page?.ns === 0 && !page.invalid, 'Expected a main namespace article')
      if (page.missing) return { note: 'English Wikipedia has no article with this title now.' }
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
          titles: source,
          redirects: 1,
          formatversion: 2,
          format: 'json',
        })
        const target = (await get(url))?.query?.redirects?.at(-1)?.to
        requireThat(
          typeof target === 'string' && !/\p{C}/u.test(target),
          'Wikipedia API could not resolve a redirect',
        )
        return { note: `This title now redirects to "${target}". Try that title.` }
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
      const target = main.content.match(/^\s*#redirect\s*:?\s*\[\[([^[\]|#\n]{1,255})/i)?.[1].trim()
      return {
        at: instant(rev.timestamp),
        note: target && `This revision is only a redirect to "${target}". Try that title.`,
        text: main.content,
        pageId,
        revision: rev.revid,
        citation: 'https://en.wikipedia.org/w/index.php?oldid=' + rev.revid,
      }
    },
  }
}
