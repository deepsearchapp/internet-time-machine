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
  requireThat(response.ok, 'Archive HTTP ' + response.status + '. Try again later.')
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
      url.search = new URLSearchParams({
        url: source,
        output: 'json',
        to: cutoff.replace(/\D/g, ''),
        limit: '-25',
        filter: 'statuscode:200',
        fl,
      })
      const rows = await get(url)
      requireThat(Array.isArray(rows), 'Unexpected Wayback response')
      if (!rows.length) return
      requireThat(Array.isArray(rows[0]) && rows[0].join(',') === fl, 'Unexpected CDX columns')
      let latest
      for (const row of rows.slice(1)) {
        requireThat(Array.isArray(row) && row.length === 4, 'Incomplete CDX row')
        const [stamp, original, digest, status] = row
        if (status !== '200') continue
        let normalized
        try {
          normalized = publicUrl(original)
        } catch {
          continue
        }
        if (normalized !== source) continue
        const at = timestamp(stamp)
        if (at > cutoff || (latest && at < latest.at)) continue
        const archiveDigest =
          typeof digest === 'string' && /^[A-Z2-7]{32}$/.test(digest) ? digest : null
        requireThat(
          at !== latest?.at || latest.archiveDigest === archiveDigest,
          'Conflicting captures at the same second',
        )
        latest = {
          at,
          archiveDigest,
          citation: 'https://web.archive.org/web/' + stamp + '/' + source,
        }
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
        prop: 'revisions',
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
      if (page.missing) return
      requireThat(
        Number.isSafeInteger(page.pageid) &&
          page.pageid > 0 &&
          (pageId === undefined || pageId === page.pageid),
        'Missing or changed Wikipedia page ID',
      )
      pageId = page.pageid
      if (page.revisions === undefined || page.revisions?.length === 0) return
      const rev = page.revisions?.[0]
      const main = rev?.slots?.main
      requireThat(
        Number.isSafeInteger(rev?.revid) &&
          rev.revid > 0 &&
          main?.contentmodel === 'wikitext' &&
          typeof main.content === 'string',
        'Revision content unavailable',
      )
      return {
        at: instant(rev.timestamp),
        text: main.content,
        pageId,
        revision: rev.revid,
        citation: 'https://en.wikipedia.org/w/index.php?oldid=' + rev.revid,
      }
    },
  }
}
