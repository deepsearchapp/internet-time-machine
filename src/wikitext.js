import { unseen } from './archive.js'
import { harmless, local } from './languages.js'

// Wikitext about as its readers saw it, with one entry per line. A template that needs Wikipedia
// to work out its result stays as it is, so nothing disappears without a trace.
// Notes whose text stands elsewhere, and settings of the page.
const footnotes =
  /^(?:sfnm?p?|efn|efn-..|refn|refnest|notetag|#tag:ref|r|rp|anchors?|anker|clear|short description|toc(?:[ -].*|left|right|limit)?|pp-.*|use .* dates|use .* english)$/
// Doubts about a statement. In many languages they contain it, as in {{cn|Nacque nel 1889.}}.
const doubts =
  /^(?:cn|fact|when|who|where|which|why|vague|or|by whom|according to whom|specify|quantify|clarify|dubious|citation needed.*|better source needed|full citation needed|page needed|failed verification|verify source|disputed inline|pov statement|update inline|update after|dead link|pp)$/
const wrappers = /^(?:nowrap|nobr|small|smaller|big|abbr)$/

// Signs that stand for themselves are hidden from U+E100 on, until the markup is gone.
const hide = (text) =>
  text.replace(/['[\]{}|<>]/g, (sign) => String.fromCharCode(0xe100 + sign.charCodeAt(0)))
const show = (text) =>
  text.replace(/[\uE100-\uE17F]/g, (sign) => String.fromCharCode(sign.charCodeAt(0) - 0xe100))
// U+E005 is the place of a footnote, a tag or the end of a link. Apostrophes on both sides of it
// don't count together, as in [[Time (magazine)|''Time'']]'s.
const apart = (text) => '\uE005' + text + '\uE005'
const signs = {
  nbsp: ' ',
  snd: ' – ',
  spnd: ' – ',
  ndash: '–',
  mdash: '—',
  "'": hide("'"),
  "'s": hide("'") + 's',
  co2: 'CO2',
}
// The characters with a name in HTML 4, such as &eacute; in old articles. The first two lists follow
// the numbers of the characters from U+00A0 and U+03B1 on.
const latin =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn ' +
  'sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave ' +
  'Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ' +
  'ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN ' +
  'szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute ' +
  'icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml ' +
  'yacute thorn yuml'
const greek =
  'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf ' +
  'sigma tau upsilon phi chi psi omega'
const others =
  'OElig Œ oelig œ Scaron Š scaron š Yuml Ÿ fnof ƒ circ ˆ tilde ˜ ndash – mdash — lsquo ‘ rsquo ’ ' +
  'sbquo ‚ ldquo “ rdquo ” bdquo „ dagger † Dagger ‡ bull • hellip … permil ‰ prime ′ Prime ″ ' +
  'lsaquo ‹ rsaquo › oline ‾ frasl ⁄ euro € image ℑ weierp ℘ real ℜ trade ™ alefsym ℵ larr ← ' +
  'uarr ↑ rarr → darr ↓ harr ↔ crarr ↵ lArr ⇐ uArr ⇑ rArr ⇒ dArr ⇓ hArr ⇔ forall ∀ part ∂ exist ∃ ' +
  'empty ∅ nabla ∇ isin ∈ notin ∉ ni ∋ prod ∏ sum ∑ minus − lowast ∗ radic √ prop ∝ infin ∞ ang ∠ ' +
  'and ∧ or ∨ cap ∩ cup ∪ int ∫ there4 ∴ sim ∼ cong ≅ asymp ≈ ne ≠ equiv ≡ le ≤ ge ≥ sub ⊂ sup ⊃ ' +
  'nsub ⊄ sube ⊆ supe ⊇ oplus ⊕ otimes ⊗ perp ⊥ sdot ⋅ lceil ⌈ rceil ⌉ lfloor ⌊ rfloor ⌋ lang ⟨ ' +
  'rang ⟩ loz ◊ spades ♠ clubs ♣ hearts ♥ diams ♦ thetasym ϑ upsih ϒ piv ϖ'
const entities = new Map([
  ['quot', '"'],
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['apos', "'"],
  ['ensp', ' '],
  ['emsp', ' '],
  ['thinsp', ' '],
  ['zwnj', '\u200C'],
  ['zwj', '\u200D'],
  ['lrm', ''],
  ['rlm', ''],
])
const capitals = greek.replace('sigmaf', '').replace(/\b[a-z]/g, (sign) => sign.toUpperCase())
for (const [first, names] of [
  [0xa0, latin],
  [0x391, capitals],
  [0x3b1, greek],
])
  names.split(' ').forEach((name, i) => entities.set(name, String.fromCharCode(first + i)))
for (const [, name, sign] of others.matchAll(/(\w+) (\W)/g)) entities.set(name, sign)

// The words in English articles. Other wikis have more of them, and accept these too.
const english = {
  language: 'en',
  pictures: ['File', 'Image'],
  categories: ['Category'],
  options: (
    '$1px thumb thumb=$1 thumbnail thumbnail=$1 frame framed enframed frameless border left right center ' +
    'centre none baseline sub super sup top text-top middle bottom text-bottom upright upright=$1 alt=$1 ' +
    'link=$1 class=$1 lang=$1 page=$1'
  ).split(' '),
}

// Values come in order, as in {{Date|11|janvier|1922}}, or with a name or number, as in {{lang|en|2=word}}.
function parameters(parts) {
  const values = []
  const named = {}
  let next = 0
  for (const part of parts) {
    // The signs of a template that stays can have names and values of their own.
    const [, key, value] = /^([^=\uE000]*)=([^]*)$/.exec(part) ?? []
    const name = key?.trim().toLowerCase()
    if (key === undefined) values[next++] = part
    else if (/^[1-9]$/.test(name)) values[name - 1] = value
    else named[name] = value.trim()
  }
  return { values, named }
}

// {{As of|2014|12|lc=y}} reads "as of December 2014".
const months =
  'January February March April May June July August September October November December'.split(' ')
function asOf(values, named) {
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

// What readers saw in place of a template, if that is known.
function shownBy(name, rest, language, at) {
  const { values: all, named } = parameters(rest)
  const values = Array.from(all, (value = '') => value.trim())
  const table = local[language] ?? {}
  if (Object.hasOwn(table, name)) return table[name](values, named, all, at)
  const english = language === 'en' || language === 'simple'
  if (Object.hasOwn(signs, name) && /^\d*$/.test(values.join(''))) return signs[name]
  if (footnotes.test(name)) return ''
  if (doubts.test(name)) return 'text' in named || (values.length && !english) ? undefined : ''
  if (/^as ?of$/.test(name) && values.length && english) return asOf(values, named)
  // Some wikis show a named value as well, and some add an asterisk to a reconstructed word.
  if (name === 'lang' && values.length === 2 && harmless(named))
    return values[1][0] === '*' || !/-x-/.test(values[0]) ? all[1] : undefined
  if (/^translit(?:eration)?$|^transl$/.test(name) && values.length > 1) return all.at(-1)
  if (name === 'linktext') return values.join('')
  if (/^(?:visible ?anchors?|vanchor|visanc|vanc)$/.test(name)) return named.text || values[0]
  // In some languages {{smaller|80%|text}} gives a size first.
  if (wrappers.test(name) && !(name === 'smaller' && values.length > 1)) return all[0]
}

// Private-use characters stand for {{, | and }} of a template that stays, and for the ends of a picture.
function templates(language, at) {
  return (inner) => {
    const [head, ...rest] = inner.split('|')
    const name = head.trim().toLowerCase().replaceAll('_', ' ')
    const shown = shownBy(name, rest, language, at)
    if (shown !== undefined) return keep(inner, apart(shown))
    return '\uE000' + inner.replaceAll('|', '\uE004') + '\uE001'
  }
}

// The caption of a picture is its last part that is no option, such as "thumb" or "220px".
// A template in it has pipes of its own.
function caption(inner, option) {
  const parts = []
  let depth = 0
  for (const part of inner.split('|')) {
    if (depth > 0) parts.push(parts.pop() + '|' + part)
    else parts.push(part)
    depth = Math.max(depth + part.split('{{').length - part.split('}}').length, 0)
  }
  return parts.slice(1).findLast((part) => !option.test(part.trim())) ?? ''
}

// "$1px" stands for a size such as 220px or 220x150px, "alt=$1" for any text.
const pattern = (word) =>
  word
    .replace(/[.*+?^()|[\]{}\\]/g, '\\$&')
    .replace(/^\$1/, '[\\dx]+\\s*')
    .replace('$1', '[^]*')
    .replace(/[ _]/g, '[ _]')
function links({ pictures, categories, options }) {
  const prefix = (names) => new RegExp('^\\s*(?:' + names.map(pattern).join('|') + ')\\s*:', 'i')
  const picture = prefix(pictures)
  const category = prefix(categories)
  const option = new RegExp('^(?:' + options.map(pattern).join('|') + ')$')
  return (inner) => {
    const [target, ...rest] = inner.split('|')
    if (picture.test(target)) return '\uE002' + keep(inner, caption(inner, option)) + '\uE003'
    // Categories and the links to other languages stand beside an article.
    if (category.test(target) || /^(?:[a-z]{2,3}|simple)(?:-[a-z]+)*:[^|]*$/.test(inner))
      return keep(inner, apart(''))
    // Apostrophes in the text of a link count on their own. In a title they are no marks.
    return keep(
      inner,
      apart(rest.length ? unquote(rest.join('|')) : hide(target.replace(/^\s*:/, ''))),
    )
  }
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
    // Only letters of the English alphabet count, because Wikipedia looks at bytes.
    const before = marks.filter(({ size }) => size === 3).map(({ i }) => i - 1)
    const word =
      before.find((i) => / [!-~]$/.test(parts[i])) ??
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

// Wikipedia shows any other tag as text, as in "<value> if <condition>".
const tag =
  /<\/?(?:abbr|b|bd[io]|big|blockquote|ce|center|chem|cite|code|dd|del|dfn|div|dl|dt|em|font|gallery|h[1-6r]|i|imagemap|includeonly|ins|kbd|li|mapframe|maplink|mark|math|noinclude|nowiki|ol|onlyinclude|p|poem|pre|q|r[bpt]|ref|references|ruby|s|samp|score|section|small|source|span|strike|strong|su[bp]|syntaxhighlight|table|td|templatestyles|th|time|timeline|tr|tt|u|ul|var|wbr)(?![\w-])[^<>\n]*>/gi

// Wikipedia shows what stands in these tags as it is.
const asIs =
  /<!--[\s\S]*?(?:-->|$)|<(nowiki|math|chem|ce|pre|syntaxhighlight|source)(?:\s[^<>]*)?(?<!\/)>(?:(?!<\1\b)[\s\S])*?<\/\1\s*>/gi

// The text as it was shown at some moment. Without one, it is today's.
export function readable(wikitext, words = {}, at = '9999') {
  const language = words.language ?? english.language
  const all = {
    pictures: [...english.pictures, ...(words.pictures ?? [])],
    categories: [...english.categories, ...(words.categories ?? [])],
    options: [...english.options, ...(words.options ?? [])],
  }
  let text = wikitext
    .replace(/\r\n?/g, '\n')
    .replace(/[\uE000-\uE005\uE100-\uE17F]/g, '')
    .replace(asIs, (found, tag) =>
      tag ? apart(hide(found.replace(/^<[^<>]*>|<[^<>]*>$/g, ''))) : keep(found, ''),
    )
    .replace(/<ref(?:\s[^<>]*)?\/>/gi, (found) => keep(found, apart('')))
    .replace(/<ref(?:\s[^<>]*)?>(?:(?!<\/?ref\b)[\s\S])*<\/ref\s*>/gi, (found) =>
      keep(found, apart('')),
    )
  text = resolve(text, /\[\[([^[\]]*)\]\]/g, links(all))
  text = resolve(text, /\{\{([^{}]*)\}\}/g, templates(language, at))
    .replace(/\[(?:https?:)?\/\/[^\s[\]]+(?:[^\S\n]([^[\]\n]*))?\]/gi, (_, shown = '') =>
      apart(shown),
    )
    .split('\n')
    .map(unquote)
    .join('\n')
    .replaceAll('\uE005', '')
    .replace(/<br[^<>\n]*>/gi, ' ')
    .replace(tag, '')
    .replace(
      /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z][a-z\d]{1,8}));/gi,
      (all, decimal, hex, name) => {
        if (name) return entities.get(name) ?? all
        const code = decimal ? Number(decimal) : parseInt(hex, 16)
        // Wikipedia shows the numbers of control codes as text.
        if (code > 126 && code < 160) return all
        // Halves of characters and those that stand for markup in here show nothing.
        const visible = code > 31 && (code < 0xd800 || (code > 0xe17f && code <= 0x10ffff))
        return visible ? String.fromCodePoint(code) : ' '
      },
    )
    .replace(unseen, '')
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
    const prose = !table && /^\s*(?![[{])[\p{L}\p{N}\p{Ps}\p{Pi}\p{Pf}"'¿¡]/u.test(show(outside))
    if (/^\s*\|\}/.test(line)) table = false
    const shown = line.replaceAll('\uE000', '{{').replaceAll('\uE001', '}}').replaceAll('\uE004', '|')
    return { prose, text: show(shown.replace(/[\uE002\uE003]/g, '')).trim() }
  })
}
