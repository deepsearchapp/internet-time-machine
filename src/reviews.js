// On some Wikipedias experienced editors review new versions. Readers without an account see the
// last reviewed version there by default, from the first day to the second, from the third to the
// fourth and so on. At other times this holds only for single articles.
const days = {
  ar: ['2009-08-06'],
  be: [],
  bn: [],
  bs: ['2010-04-09'],
  ckb: [],
  de: ['2008-05-03'],
  en: [],
  fa: [],
  fi: [],
  hi: [],
  hu: ['2008-11-17', '2018-04-09', '2020-12-10'],
  id: ['2010-06-18', '2021-07-15'],
  ka: ['2011-04-11'],
  mk: ['2010-04-24'],
  pl: ['2008-11-17'],
  pt: [],
  ru: [],
  sq: ['2010-11-07'],
  tr: ['2011-01-31'],
  uk: ['2019-06-24', '2019-09-03'],
  'zh-classical': ['2008-11-18'],
}
export const reviewing = (language) => Object.hasOwn(days, language)

// This log has the settings of single articles.
export const settings = (title) => ({
  list: 'logevents',
  letype: 'stable',
  letitle: title,
  lelimit: 500,
  leprop: 'type|timestamp|details',
})

async function reviewedFirst(query, language, log, cutoff) {
  const entry = log.find(({ timestamp }) => timestamp <= cutoff) ?? log.at(-1)
  // After a move, the older entries stand under the older title.
  if (entry?.action === 'move_stable') {
    const { logevents } = await query(settings(entry.params.oldtitle))
    const older = logevents.filter(({ timestamp }) => timestamp < entry.timestamp)
    return reviewedFirst(query, language, older, cutoff)
  }
  if (entry?.timestamp <= cutoff && entry.action !== 'reset') {
    // Older entries have texts such as "override=1". The oldest have nothing and mean the same.
    const values = Object.values(entry.params ?? {})
    const { override = 1, expiry } = /=/.test(values[0])
      ? Object.fromEntries(values.map((text) => text.split('=')))
      : { ...entry.params }
    if (!(expiry <= cutoff.replace(/\D/g, ''))) return Number(override) === 1
  }
  return days[language].filter((day) => cutoff >= day).length % 2 === 1
}

// Gives the ID of the version that they saw, or nothing if it was the newest in any case.
export async function lastReviewed(query, language, title, log, cutoff) {
  if (!(await reviewedFirst(query, language, log, cutoff))) return
  const { pages, logevents } = await query({
    prop: 'revisions',
    titles: title,
    rvstart: cutoff,
    rvlimit: 500,
    rvprop: 'ids|timestamp|flagged',
    list: 'logevents',
    letype: 'review',
    letitle: title,
    lestart: cutoff,
    ledir: 'newer',
    lelimit: 1,
    leprop: 'type|details',
  })
  // A second review of a version replaces the time of the first one, and some reviews are gone, as
  // after they were withdrawn. The next entry in the log still shows that there had been one.
  const { action, params } = logevents[0] ?? {}
  const [next, before] = Object.values(params ?? {}).map(Number)
  const last = pages[0].revisions.find(
    ({ revid, flagged }) =>
      flagged?.timestamp <= cutoff ||
      (revid === next && action.startsWith('unapprove')) ||
      (revid === before && (revid === next || !flagged)),
  )
  if (last) return last.revid
  // Nothing had been reviewed by then, or the review is too far back or lost.
  const earlier = await query({
    list: 'logevents',
    letype: 'review',
    letitle: title,
    lestart: cutoff,
    lelimit: 1,
  })
  if (earlier.logevents.length) throw Error('The last reviewed version is unknown')
}
