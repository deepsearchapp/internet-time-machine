// Wikitext about as its readers saw it, with one entry per line. A template that needs Wikipedia
// to work out its result stays as it is, so nothing disappears without a trace.
const footnotes =
  /^(?:sfn|sfnp|sfnm|sfnmp|efn|efn-..|refn|r|rp|cn|fact|when|who|where|which|why|vague|or|by whom|according to whom|specify|quantify|clarify|dubious|citation needed.*|better source needed|full citation needed|page needed|failed verification|verify source|disputed inline|pov statement|update inline|update after|dead link|anchor|clear|short description|toc.*|pp|pp-.*|use .* dates|use .* english)$/
const wrappers = /^(?:nowrap|nobr|lang|transl|transliteration|linktext|small|smaller|big|abbr)$/
// U+E005 is an apostrophe that is no mark for italics, as in ''Time''{{'s}}.
const signs = {
  nbsp: ' ',
  snd: ' – ',
  spnd: ' – ',
  ndash: '–',
  mdash: '—',
  "'": '\uE005',
  "'s": '\uE005s',
}
const entities = {
  nbsp: ' ',
  thinsp: ' ',
  ndash: '–',
  mdash: '—',
  minus: '−',
  times: '×',
  deg: '°',
  hellip: '…',
  quot: '"',
  lt: '<',
  gt: '>',
  amp: '&',
}

// {{As of|2014|12|lc=y}} reads "as of December 2014".
const months =
  'January February March April May June July August September October November December'.split(' ')
function asOf(parts) {
  const named = {}
  const values = []
  for (const part of parts) {
    const [, key, value] = /^\s*([\w-]+)\s*=([^]*)$/.exec(part) ?? []
    if (key) named[key.toLowerCase()] = value.trim()
    else values.push(part.trim())
  }
  if (named.alt) return named.alt
  const yes = (name) => named[name] && !/^(?:no?|false|0)$/i.test(named[name])
  const [year, number, day] = values
  const month = months[number - 1] ?? number
  const date =
    day && /^(?:us|mdy)$/i.test(named.df)
      ? month + ' ' + Number(day) + ', ' + year
      : [day && Number(day), month, year].filter(Boolean).join(' ')
  const words = yes('since') ? 'Since' : 'As of'
  const first = named.bare ? '' : yes('lc') ? words.toLowerCase() : words
  return [first, named.pre, date + (named.post ?? '')].filter(Boolean).join(' ')
}

// Every replacement keeps the line breaks of the original, so that line numbers stay the same.
const count = (text) => text.split('\n').length - 1
const keep = (inner, shown) => '\n'.repeat(count(inner) - count(shown)) + shown

// Private-use characters stand for {{, | and }} of a template that stays, and for the ends of a picture.
function template(inner) {
  const [head, ...rest] = inner.split('|')
  const name = head.trim().toLowerCase().replaceAll('_', ' ')
  if (footnotes.test(name)) return keep(inner, '')
  if (Object.hasOwn(signs, name)) return keep(inner, signs[name])
  if (/^as ?of$/.test(name) && rest.length) return keep(inner, asOf(rest))
  const values = rest.filter((part) => !/^\s*[\w-]+\s*=/.test(part))
  if (wrappers.test(name) && values.length) return keep(inner, values.at(name === 'abbr' ? 0 : -1))
  return '\uE000' + inner.replaceAll('|', '\uE004') + '\uE001'
}

// The last part of a picture is its caption. A template in it has pipes of its own.
function caption(inner) {
  let depth = 0
  for (let i = inner.length - 1; i > 0; i--) {
    const pair = inner.slice(i - 1, i + 1)
    if (pair === '}}' || pair === '{{') {
      depth += pair === '}}' ? 1 : -1
      i--
    } else if (inner[i] === '|' && depth <= 0) return inner.slice(i + 1)
  }
  return ''
}

function link(inner) {
  const [target, ...rest] = inner.split('|')
  if (/^\s*(?:file|image)\s*:/i.test(target)) return '\uE002' + keep(inner, caption(inner)) + '\uE003'
  // Categories and the links to other languages stand beside an article.
  if (/^\s*category\s*:/i.test(target) || /^(?:[a-z]{2,3}|simple)(?:-[a-z]+)*:[^|]*$/.test(inner))
    return keep(inner, '')
  return keep(inner, rest.length ? rest.join('|') : target.replace(/^\s*:/, ''))
}

// Two apostrophes begin or end italics, three bold type and five both. In ''Time'''s the third one is
// an apostrophe. This finds it by the rules of Wikipedia, which look at each line on its own.
function unquote(line) {
  const parts = line.split(/(''+)/)
  const marks = []
  for (let i = 1; i < parts.length; i += 2) {
    const more = parts[i].length === 4 ? 1 : Math.max(parts[i].length - 5, 0)
    parts[i - 1] += "'".repeat(more)
    marks.push({ i, size: parts[i].length - more })
  }
  const odd = (size) => marks.filter((mark) => mark.size === size || mark.size === 5).length % 2
  if (odd(2) && odd(3)) {
    // It stands after a word of one letter, as in l'''amour'', or else after the first word.
    const before = marks.filter(({ size }) => size === 3).map(({ i }) => i - 1)
    const word =
      before.find((i) => / [^ ]$/.test(parts[i])) ??
      before.find((i) => !parts[i].endsWith(' ')) ??
      before[0]
    if (word !== undefined) parts[word] += "'"
  }
  return parts.filter((_, i) => i % 2 === 0).join('')
}

// Replace the innermost pairs first, until nothing changes.
function resolve(text, pair, replace) {
  for (let depth = 0; depth < 40; depth++) {
    const next = text.replace(pair, (_, inner) => replace(inner))
    if (next === text) break
    text = next
  }
  return text
}

export function readable(wikitext) {
  let text = wikitext
    .replace(/\r\n?/g, '\n')
    .replace(/[\uE000-\uE005]/g, '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, (all) => keep(all, ''))
    .replace(/<ref(?:\s[^<>]*)?\/>/gi, (all) => keep(all, ''))
    .replace(/<ref(?:\s[^<>]*)?>(?:(?!<\/?ref\b)[\s\S])*<\/ref\s*>/gi, (all) => keep(all, ''))
  text = resolve(text, /\[\[([^[\]]*)\]\]/g, link)
  text = resolve(text, /\{\{([^{}]*)\}\}/g, template)
    .replace(/\[(?:https?:)?\/\/[^\s[\]]+(?:[^\S\n]([^[\]\n]*))?\]/gi, '$1')
    .split('\n')
    .map(unquote)
    .join('\n')
    .replaceAll('\uE005', "'")
    .replace(/<br[^<>\n]*>/gi, ' ')
    .replace(/<\/?[a-z][^<>\n]*>/gi, '')
    .replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi, (all, decimal, hex, name) => {
      if (name) return entities[name.toLowerCase()] ?? all
      const code = decimal ? Number(decimal) : parseInt(hex, 16)
      return code > 31 && code <= 0x10ffff ? String.fromCodePoint(code) : ' '
    })
    .replace(/[^\S\n]+/g, ' ')
  let depth = 0
  let table = false
  return text.split('\n').map((line) => {
    if (/^\s*\{\|/.test(line)) table = true
    let outside = ''
    for (const part of line.split(/([\uE000-\uE003])/)) {
      if (/^[\uE000\uE002]/.test(part)) depth++
      else if (/^[\uE001\uE003]/.test(part)) depth--
      else if (!depth) outside += part
    }
    const prose = !table && /^\s*[\p{L}\p{N}"'(]/u.test(outside)
    if (/^\s*\|\}/.test(line)) table = false
    const shown = line.replaceAll('\uE000', '{{').replaceAll('\uE001', '}}').replaceAll('\uE004', '|')
    return { prose, text: shown.replace(/[\uE002\uE003]/g, '').trim() }
  })
}
