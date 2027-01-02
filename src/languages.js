// What readers of each Wikipedia saw in place of common templates, under their names in lower case.
// A template is here only if its parameters already say what it shows. Anything unexpected gives
// undefined, and then the template stays as it is.
// The spaces at the ends of a text count, so it also comes as it was written.
// Signs such as "(en)" after the name of an article in another language are left out, like footnotes.
// `at` is the moment of reading. Many templates looked different before some day. In a list, each
// second day is the first one of a time in which they did so again.
const since = (days, show) => (values, named, all, at) =>
  [days].flat().filter((day) => at >= day).length % 2 ? show(values, named, all, at) : undefined
const gone = () => ''
const kept = () => undefined
const first = (_values, _named, [text]) => text
const join = (values) => values.join('')
// {{j|en|word}} names a language first.
const afterCode = ([, text]) => text
// For a name that stood for another template before some day.
const until = (day, before, after) => (values, named, all, at) =>
  (at < day ? before : after)(values, named, all, at)
// A sentence can need another form than the title, as in {{iw|Обозрение Индии|Обозрении Индии}}.
const second = ([title, text]) => text || title
// {{Не переведено|Риваль, Антуан|Антуан Риваль|en|Antoine Rivalz}} shows the second value. In older
// revisions the article in the other language comes first, then the title and the form to show:
// {{Не переведено|:en:Banburismus|Банбурисмус|«Банбурисмусом»}}.
const moved = ([title = '', text, form], { есть, надо, нужно, текст }, _all, at) =>
  есть || /^:[a-z-]+:/.test(title) || at < '2017-12-12'
    ? текст || form || надо || нужно || text
    : text || title || undefined
// For templates whose named parameters would change the text.
const plain = (show) => (values, named) => (Object.keys(named).length ? undefined : show(values))
const only = (show) => plain(([text, ...more]) => (text && !more.length ? show(text) : undefined))

// A doubt about a statement shows the statement, as in {{Senza fonte|centinaia di volte}}.
const said = (_values, _named, [text = '']) => text
const inside = (_values, { text = '' }) => text
const either = (_values, { text }, [value = '']) => text || value
// Before some day they showed only the doubt.
const doubt = (days, show) => (values, named, all, at) =>
  show(values, named, all) && since(days, show)(values, named, all, at)
const doubts = (days) => {
  const show = doubt(days, said)
  return { cn: show, fact: show, 'citation needed': show }
}

// Many templates name the language of a word, as in "англ. Mount Everest" for
// {{lang-en|Mount Everest}} or "영어: Mount Everest" for {{llang|en|Mount Everest}}.
const codes = 'en fr de es it la grc el ru ja zh ar pt tr nl pl uk'.split(' ')
// Named values that do not change the words, such as |links=no, or that are empty.
export const harmless = (named) =>
  Object.entries(named).every(
    ([name, value]) => !value || /^(?:links?|i|italics?|cat|nocat|rtl|size|script)$/.test(name),
  )
const space = (name, text) => name + ' ' + text
const colon = (name, text) => name + ': ' + text
function word(name, shape, alone) {
  return ([text, ...more], named, _all, at) => {
    const { de, ...others } = named
    if (more.length || !harmless(others)) return
    if (!text) return alone && !de ? name : undefined
    // German articles add a translation, as in englisch bicycle ‚Zweirad‘.
    return shape(name, text, at) + (de ? ` ‚${de}‘` : '')
  }
}
// `days` has the days since which the words read as they do now, `all` for the other languages.
function foreign(templates, shape, names, { alone, days = {} } = {}) {
  const words = {}
  names.split('|').forEach((name, i) => {
    if (name) words[codes[i]] = since(days[codes[i]] ?? days.all ?? '', word(name, shape, alone))
  })
  const table = {}
  for (const template of templates.split(' '))
    if (template.includes('$'))
      for (const code in words) table[template.replace('$', code)] = words[code]
    else
      table[template.replace('_', ' ')] = ([code, ...rest], named, all, at) =>
        Object.hasOwn(words, code) ? words[code](rest, named, all, at) : undefined
  return table
}

// Turkish {{dil|ja|日本}} is "Japonca: 日本" since December 2019, unless it says |dil_adı=hayır.
// Before, the name of the language took |dil_adı=e.
const turkish = foreign(
  'dil',
  colon,
  'İngilizce|Fransızca|Almanca|İspanyolca|İtalyanca|Latince|Grekçe|Yunanca|Rusça|Japonca|Çince|Arapça|Portekizce|Türkçe|Felemenkçe|Lehçe|Ukraynaca',
  { days: { all: '2019-05-09', grc: '2019-06-11', el: '2021-07-26' } },
).dil
const alone = plain(([, text, ...more]) => (more.length ? undefined : text))
const byOption = new Map([
  [undefined, until('2019-12-03', alone, since('2019-12-17', turkish))],
  ['hayır', since('2019-12-17', alone)],
  ['h', since('2024-05-25', alone)],
  ['yok', since('2024-05-25', alone)],
])
const dil = (values, { dil_adı, ...others }, all, at) =>
  (byOption.get(dil_adı) ?? turkish)(values, others, all, at)

// Three digits stand together, as in 12 600.
const thousands = (whole, least = 4, sign = ' ') =>
  whole.length < least || whole.length > 30 ? whole : whole.replace(/\B(?=(?:\d{3})+$)/g, sign)

// French articles show -2372.5 as −2 372,5. Two numbers with a sign between them, powers of ten and
// numbers with two points have rules of their own.
const special = /(?:^|\d\s*)e[-+]?\d|(?:^|[^\d])[.,]\d|\d\s*[-–/×x±*^:]\s*\d|[.,]\d+[.,]\d/i
const number = (text) =>
  special.test(text)
    ? undefined
    : text
        .replace(/(^|\s)-(?=\d)/g, '$1−')
        .replace(
          /(\d+)(?:[.,](\d+))?/g,
          (_, whole, rest) =>
            thousands(whole) + (rest ? ',' + rest.replace(/\d{3}(?=\d)/g, '$& ') : ''),
        )

// {{unité|900|m|3}} is 900 m3 and {{unité|2.5|et=5|tonnes}} is 2,5 et 5 tonnes.
const between = new Map([
  ['et', ' et '],
  ['à', ' à '],
  ['ou', ' ou '],
  ['–', '–'],
  ['-', '–'],
])
function quantity([value = '', unit = '', power = '', ...more], named, _all, at) {
  const [[sign, end = ''] = [], ...others] = Object.entries(named)
  const shown = [value, end].map(number)
  if (!value || shown.includes(undefined) || more.length || others.length) return
  // In older articles the second number did not show.
  if (sign !== undefined && !(between.has(sign) && end && at >= '2019-01-01')) return
  const size = unit.replace('²', '2').replace('³', '3') + power.replace('-', '−')
  return shown.join(between.get(sign) ?? '') + (size && ' ' + size)
}

// {{tmp|20|°C}} is 20 °C and {{tmp|-1|47|°C}} is −1 à 47 °C.
const temperature = plain((values) => {
  const numbers = values.slice(0, -1)
  const whole = numbers.length === 2 ? /^-?\d+$/ : /^[-+]?\d+(?:[.,]\d+)?$/
  if (values.at(-1) === '°C' && numbers.length < 3 && numbers.every((value) => whole.test(value)))
    return numbers.length ? numbers.map(number).join(' à ') + ' °C' : undefined
})

// {{Date|1|janvier|1922|en science}} is 1er janvier 1922. The fourth value is only for the link.
const mois =
  'janvier février mars avril mai juin juillet août septembre octobre novembre décembre'.split(' ')
function date(values, named, _all, at) {
  if (Object.keys(named).length) return
  const text = (values.length > 1 ? values.slice(0, 3) : values).join(' ').trim()
  const [, day, name, year] = /^(?:(\d\d?)(?:er)? )?(\p{L}+)(?: (\d{3,4}))?$/u.exec(text) ?? []
  const month = name?.toLowerCase()
  const most = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mois.indexOf(month)]
  // At first, a date in one value as in {{Date|1 janvier 1922}} did not work.
  const start = values.length < 2 ? '2015-04-23' : day > 1 ? '2006-01-31' : '2007-01-04'
  if (!most || day < 1 || day > most || at < start) return
  // Without a day, {{Date|Mai 1989}} keeps its capital letter.
  const shown = day ? month : name[0] + month.slice(1)
  return [day && (Number(day) === 1 ? '1er' : Number(day)), shown, year].filter(Boolean).join(' ')
}
// {{1er}} janvier and {{1er|janvier}} are both 1er janvier. At first, only the number showed.
const ordinal =
  (text) =>
  ([noun, ...more], named, _all, at) => {
    if (more.length || Object.keys(named).length || (noun && at < '2011-10-18')) return
    return noun ? text + ' ' + noun : text
  }
function hour([hours, minutes = '', ...more]) {
  if (/^\d\d?$/.test(hours) && /^(?:\d\d?)?$/.test(minutes) && !more.length)
    return Number(hours) + ' h' + (minutes && ' ' + Number(minutes))
}
// {{souverain2|Louis XVI}} is Louis XVI. A country after the number does not show.
const reign = only((name) => (/^[\p{L} -]+ [IVX]+$/u.test(name) ? name : undefined))
// {{s|XIX}} and, in older articles, {{s|XIX|e}} are XIXe siècle. `first` is the day since which
// the first century is Ier and not Ie.
const century =
  (after, first = '2006-05-23') =>
  ([roman, ending = '', ...more], named, _all, at) => {
    if (!/^[IVX]+$/.test(roman) || !/^(?:er?)?$/.test(ending) || at < '2006-05-23') return
    if (more.length || Object.keys(named).length || (roman === 'I' && at < first)) return
    return roman + (roman === 'I' ? 'er' : 'e') + ' siècle' + after
  }

// Romanian articles show {{dim|1600|m}} as 1.600 m and {{dim|1.5|2.5|km}} as 1,5–2,5 km.
const dimension = plain((values) => {
  const numbers = values.slice(0, -1)
  if (numbers.length < 1 || numbers.length > 2) return
  if (!numbers.every((value) => /^\d{1,15}(?:[.,]\d\d?)?$/.test(value))) return
  const shown = numbers.map((value) => value.replace('.', ',').split(','))
  return (
    shown.map(([whole, ...rest]) => [thousands(whole, 4, '.'), ...rest].join(',')).join('–') +
    ' ' +
    values.at(-1)
  )
})

// Italian articles show {{M|-26.1|u=°C}} as −26,1 °C and {{M|377974|ul=km2}} as 377974 km².
const units =
  /^(?:|%|[€$]|°C|[kcmn]?m|k?m[²³]|[kKMGT]?Wh?|[kMGT]?eV|[kMG]?Hz|[km]?g|k?m\/[hs]|m\/s²|k?g\/c?m³|ab\.\/km²|t|K|s|h|min|anni|al|au|pc|ha|m?[lL]|V|A|N|[kMh]?Pa|bar|dB|[kM]?J)$/
function measure([value = '', ...more], { u = '', ul = u, ...others }) {
  const unit = ul.replace(/2$/, '²').replace(/3$/, '³').replace(/^ab\//, 'ab./')
  if (more.length || Object.keys(others).length || !units.test(unit)) return
  if (!/^-?\d+(?: \d{3})*(?:[.,]\d+)?$/.test(value)) return
  const shown = value.replace('-', '−').replace('.', ',').replaceAll(' ', '')
  return shown + (/^%?$/.test(unit) ? '' : ' ') + unit
}

// {{nihongo|Tokyo|東京|Tōkyō}} is Tokyo (東京, Tōkyō). In some years it had no comma.
const japanese = (comma, space) => (values, named, all, at) => {
  const show = (sign) =>
    plain(([text, signs, latin, ...more]) =>
      text && signs && !more.length
        ? `${text} (${[signs, latin].filter(Boolean).join(sign)})`
        : undefined,
    )
  return (
    since(comma, show(', '))(values, named, all, at) ??
    since(space, show(' '))(values, named, all, at)
  )
}

const japonês = japanese(
  ['2013-06-10', '2019-09-03', '2025-01-24'],
  ['2011-10-01', '2013-06-09', '2019-09-04', '2025-01-23'],
)

// {{siglo|V|a|s}} is siglo V a. C.
const siglo = new Map([
  ['', ''],
  ['s', 'siglo '],
  ['S', 'Siglo '],
])
const eras = new Map([
  ['', ''],
  ['a', ' a. C.'],
  ['d', ' d. C.'],
])

// {{link-en|美國派 (專輯)|American Pie (album)|美國派}} names an article in English before the text.
const third = since('2008-10-05', ([title, , text]) => text || title)

const russian =
  'англ.|фр.|нем.|исп.|итал.|лат.|др.-греч.|греч.|рус.|яп.|кит.|араб.|порт.|тур.|нид.|пол.|укр.'
const hindi = 'अंग्रेज़ी|फ़्रांसीसी|जर्मन|स्पेनी||लातिन|||रूसी|जापानी||अरबी|पुर्तगाली||डच||यूक्रेनी'

const english = {
  ...foreign(
    'lang-$ langx',
    colon,
    'English|French|German|Spanish|Italian|Latin|Ancient Greek|Greek|Russian|Japanese|Chinese|Arabic|Portuguese|Turkish|Dutch|Polish|Ukrainian',
  ),
  'according to whom': doubt('2012-08-07', said),
  'citation needed inline': either,
  'citation needed span': doubt('2013-03-10', either),
  'citation needed-span': doubt('2013-03-10', either),
  cns: doubt('2013-03-10', either),
  cnspan: doubt('2013-03-10', either),
  clarify: doubt('2014-07-08', inside),
  'clarify span': either,
  'update after': doubt('2014-05-02', inside),
  vague: doubt('2023-02-01', inside),
}

export const local = {
  ar: {
    ...doubts(['2013-07-25', '2015-12-03', '2015-12-24']),
    ...foreign(
      'langx اللغة',
      colon,
      'الإنجليزية|الفرنسية|الألمانية|الإسبانية|الإيطالية|اللاتينية|الإغريقية|اليونانية|الروسية|اليابانية|الصينية|العربية|البرتغالية|التركية|الهولندية|البولندية|الأوكرانية',
      { days: { all: '2025-05-27', grc: '2025-06-17' } },
    ),
    ...foreign(
      'lang-$',
      (name, text) => `(${name}: ${text})`,
      'بالإنجليزية|بالفرنسية|بالألمانية|بالإسبانية|بالإيطالية|باللاتينية|بالإغريقية|باليونانية|الروسية|باليابانية|بالصينية|بالعربية|بالبرتغالية|بالتركية|بالهولندية|بالبولندية|بالأوكرانية',
      {
        days: {
          all: '2025-05-27',
          en: ['2006-12-15', '2013-01-14', '2020-02-05'],
          grc: '2025-06-17',
        },
      },
    ),
    'ill-wd2': ([title], { id, text }) => (id ? text || title : undefined),
    'اقتباس مضمن': only((text) => `«${text}»`),
    'صفحات مرجع': gone,
    للهامش: gone,
    وإو: first,
  },
  ca: {
    ...foreign(
      'lang-$ langx',
      colon,
      'anglès|francès|alemany|castellà|italià|llatí|grec antic|grec|rus|japonès|xinès|àrab|portuguès|turc||polonès|ucraïnès',
      { days: { all: '2022-04-24', en: ['2006-11-17', '2009-12-04', '2020-03-29'] } },
    ),
    'better source needed': kept,
    'citation needed': doubt('2010-01-03', said),
    cn: kept,
    fact: doubt('2010-01-03', said),
    segle: only((roman) => 'segle ' + roman.toLowerCase()),
  },
  cs: {
    ...foreign(
      'vjazyce2',
      space,
      'anglicky|francouzsky|německy|španělsky|italsky|latinsky|starořecky|řecky|rusky|japonsky|čínsky|arabsky|portugalsky|turecky|nizozemsky|polsky|ukrajinsky',
      { days: { grc: '2009-01-06' } },
    ),
    cizojazyčně: afterCode,
    'doplňte zdroj': gone,
    r: kept,
    ujasnit: doubt('2023-08-29', inside),
  },
  da: {
    ...foreign(
      'lang-$',
      colon,
      'engelsk|fransk|tysk|spansk|italiensk|latin|oldgræsk|græsk|russisk|japansk|kinesisk|arabisk|portugisisk|tyrkisk|nederlandsk|polsk|ukrainsk',
      { days: { ru: '2008-03-03' } },
    ),
    illsup: ([, title, , text]) => text || title,
    'kilde mangler': gone,
  },
  de: {
    ...foreign(
      '$s',
      space,
      'englisch|französisch|deutsch|spanisch|italienisch|lateinisch|altgriechisch|griechisch|russisch|japanisch|chinesisch|arabisch|portugiesisch|türkisch|niederländisch|polnisch|ukrainisch',
      { alone: true },
    ),
    'art.': since(
      '2008-11-13',
      plain(([article, law, ...more]) => (law && more.length < 2 ? 'Art. ' + article : undefined)),
    ),
    "'": kept,
    lang: ([, ...rest], named, _all, at) =>
      named.de && at < '2016-10-29' ? undefined : word('', (_, text) => text)(rest, named),
  },
  el: {
    ...doubts('2011-12-15'),
    ...foreign(
      'lang-$',
      colon,
      'αγγλικά|γαλλικά|γερμανικά|ισπανικά|ιταλικά|λατινικά|αρχαία ελληνικά|ελληνικά|ρωσικά|ιαπωνικά|κινεζικά|αραβικά|πορτογαλικά|τουρκικά|ολλανδικά|πολωνικά|ουκρανικά',
      {
        days: {
          all: '2017-06-15',
          en: '2015-06-20',
          de: '2015-06-20',
          el: '2022-11-29',
          tr: '2018-03-04',
        },
      },
    ),
    fn: gone,
  },
  en: english,
  es: {
    ...doubts('2010-11-05'),
    // For some years a comma stood in place of the colon.
    ...foreign(
      'lang-$',
      (name, text, at) => name + (at >= '2016-04-12' && at < '2023-03-13' ? ', ' : ': ') + text,
      'en inglés|en francés|en alemán|en español|en italiano|en latín|en griego antiguo|en griego|en ruso|en japonés|en chino|en árabe|en portugués|en turco|en neerlandés|en polaco|en ucraniano',
      {
        days: {
          all: ['2009-09-30', '2015-10-21', '2016-04-12'],
          la: ['2009-09-30', '2016-04-12', '2016-08-14'],
          grc: '2021-02-08',
          el: ['2009-09-30', '2015-10-21', '2016-08-29'],
          ja: ['2010-12-23', '2016-04-12', '2021-02-08'],
          zh: '2022-04-18',
          ar: ['2009-09-30', '2016-04-12', '2017-06-30'],
        },
      },
    ),
    abbr: since('2019-12-22', first),
    'cita requerida': doubt('2010-11-05', said),
    // {{esd|1,5|km}} is 1,5 km. In older articles only the number showed, and at first only a space.
    esd: (values, named, _all, at) => {
      const day = values.length > 1 ? '2019-03-31' : values.length ? '2014-04-15' : ''
      return Object.keys(named).length || at < day ? undefined : values.join(' ') || ' '
    },
    harvnp: gone,
    ord: plain(([number, sign = '', ...more]) =>
      number && !more.length ? number + sign : undefined,
    ),
    r: since('2019-01-01', gone),
    sfnp: kept,
    siglo: since(
      '2018-01-11',
      plain(([roman, era = '', style = '']) => {
        const [before, after] = [siglo.get(style), eras.get(era)]
        return roman && before !== undefined && after !== undefined
          ? before + roman + after
          : undefined
      }),
    ),
  },
  fa: {
    ...foreign(
      'lang-$ langx',
      colon,
      'انگلیسی|فرانسوی|آلمانی|اسپانیایی|ایتالیایی|لاتین|یونانی باستان|یونانی|روسی|ژاپنی|چینی|عربی|پرتغالی|ترکی استانبولی|هلندی|لهستانی|اوکراینی',
      {
        days: {
          fr: '2012-07-13',
          de: '2011-08-10',
          la: '2015-05-25',
          grc: '2020-10-20',
          el: ['', '2020-12-14', '2021-08-29', '2024-10-27', '2024-11-26'],
          ru: '2012-01-05',
          tr: '2013-10-18',
          nl: '2011-08-10',
          pl: '2014-02-18',
        },
      },
    ),
    انگلیسی: only((text) => `(به انگلیسی: ${text})`),
    'به انگلیسی': only((text) => `(به انگلیسی: ${text})`),
    مدرک: gone,
    'نیازمند منبع': gone,
  },
  fi: {
    ...foreign(
      'k-$',
      space,
      'engl.|ransk.|saks.|esp.|ital.|lat.|m.kreik.|kreik.|ven.|jap.|kiin.|arab.|port.|turk.|holl.|puol.|ukr.',
      { days: { grc: '2016-02-06' } },
    ),
    lähde: gone,
  },
  fr: {
    ...doubts('2006-11-13'),
    ...foreign(
      'lang-$ langx',
      (name, text) => name + ' : ' + text,
      'anglais|français|allemand|espagnol|italien|latin|grec ancien|grec moderne|russe|japonais|chinois|arabe|portugais|turc|néerlandais|polonais|ukrainien',
      {
        days: {
          all: '2007-01-22',
          fr: ['2007-01-22', '2009-06-21', '2010-01-06'],
          grc: '2011-02-10',
        },
      },
    ),
    ',': gone,
    '1er': ordinal('1er'),
    '1re': ordinal('1re'),
    '1ère': since('2007-09-30', ordinal('1re')),
    '-s': century(' av. J.-C.'),
    '-s-': century(' av. J.-C.', '2016-08-03'),
    abréviation: first,
    'abréviation discrète': first,
    citation: since(
      ['2007-02-06', '2020-04-10', '2020-06-05'],
      only((text) => `« ${text} »`),
    ),
    code: first,
    date,
    'date+': date,
    'date-': date,
    'dioxyde de carbone': () => 'CO2',
    exp: first,
    fchim: join,
    'formule chimique': join,
    'grec ancien': since(
      '2015-02-09',
      plain(([greek, latin, ...more]) =>
        greek && latin && !more.length ? greek + ' / ' + latin : undefined,
      ),
    ),
    heure: since(['', '2009-11-07', '2010-03-18'], plain(hour)),
    incise: only((text) => `— ${text} —`),
    ind: first,
    langue: ([, text], { texte = text, ...others }) =>
      Object.keys(others).length ? undefined : texte,
    lien: ([title], { fr, texte }) => texte || fr || title,
    nb: quantity,
    noble: only((name) => name.replace(/ \([^()]*\)$/, '')),
    nombre: quantity,
    note: gone,
    opération: plain(([name, link]) => (link === 'lien' ? 'opération ' + name : undefined)),
    'pas clair': doubt('2011-01-29', said),
    'passage évasif': said,
    'précision nécessaire': said,
    quand: said,
    qui: said,
    quoi: said,
    r: kept,
    refnec: doubt('2006-11-13', said),
    refsou: said,
    'référence nécessaire': doubt('2006-11-13', said),
    'référence souhaitée': said,
    s: century(''),
    's-': century(''),
    'sap-': century(' apr. J.-C.'),
    souverain2: reign,
    'souverain-': reign,
    tmp: temperature,
    unité: quantity,
    'unité/2': quantity,
  },
  he: {
    אנ: doubt('2008-09-25', ([, text = '']) => text),
    ה: since('2011-10-13', first),
    'דרוש מקור': gone,
    הערה: gone,
    כ: gone,
    מקור: gone,
    נבחרת: first,
    ציטוטון: since(
      '2022-08-28',
      only((text) => `”${text}”`),
    ),
  },
  hi: {
    ...foreign('lang-$', colon, hindi, {
      days: {
        all: '2013-01-07',
        fr: '2025-03-23',
        de: ['2011-04-05', '2013-04-21', '2021-12-19'],
      },
    }),
    ...foreign('langx', colon, hindi, { days: { all: '2025-04-25', uk: '2026-05-24' } }),
  },
  hu: {
    ...doubts('2010-04-05'),
    ...foreign(
      'ny-$',
      colon,
      'angolul|franciául|németül|spanyolul|olaszul|latinul|ógörögül|görögül|oroszul|japánul|||portugálul|törökül|hollandul|lengyelül|ukránul',
      {
        days: {
          all: '2013-08-03',
          de: '2015-01-16',
          la: '2016-06-10',
          ru: '2014-05-11',
          pl: '2014-06-08',
        },
      },
    ),
    jegyzet: gone,
    refhely: gone,
    szám: since(
      '2022-11-23',
      plain(([value, unit, ...more]) =>
        /^\d{1,15}(?:\.\d+)?$/.test(value) && !more.length
          ? thousands(value.split('.')[0], 5) +
            value.slice(value.split('.')[0].length).replace('.', ',') +
            (unit ? ' ' + unit : '')
          : undefined,
      ),
    ),
    wd: gone,
  },
  id: {
    ...foreign(
      'lang-$',
      (name, text) => 'bahasa ' + name + ': ' + text,
      'Inggris|Prancis|Jerman|Spanyol|Italia|Latin|Yunani Kuno|Yunani|Rusia|Jepang||Arab|Portugis|Turki|Belanda|Polandia|Ukraina',
      {
        days: {
          all: '2026-02-01',
          en: ['2008-07-10', '2024-02-10', '2024-05-04'],
          fr: ['2019-02-06', '2023-11-09', '2024-05-06'],
          de: ['2008-04-09', '2023-11-09', '2024-06-20'],
          ja: ['2009-08-24', '2019-10-01', '2026-06-10'],
          pt: '2026-02-26',
        },
      },
    ),
    r: since('2014-01-01', gone),
    refpage: gone,
    translit: since('2026-02-01', (_values, _named, all) => all.at(-1)),
  },
  it: {
    ...doubts('2007-05-28'),
    'citazione necessaria': doubt('2007-05-28', said),
    m: since('2020-03-23', measure),
    nihongo: japanese('2024-01-15', ['2014-06-29', '2024-01-14']),
    or: kept,
    'senza fonte': doubt('2007-05-28', said),
    wc: only((year) => 'campionato del mondo ' + year),
  },
  ja: {
    ...foreign(
      'lang-$',
      colon,
      '英語|フランス語|ドイツ語|スペイン語|イタリア語|ラテン語|古代ギリシア語|ギリシア語|ロシア語|日本語|中国語|アラビア語|ポルトガル語|トルコ語|オランダ語|ポーランド語|ウクライナ語',
      { days: { all: '2008-07-21', grc: '2014-05-14' } },
    ),
    ...foreign('lang-$-short', colon, '英|仏|独|西|伊|羅|古希|希|露|日|中|阿|葡|土|蘭|波|宇', {
      days: { all: '2008-08-15', ar: '2021-08-01' },
    }),
    anchor: ([name, text]) => text ?? name,
    en: first,
    ill2: (values, { label }) => label || values[0],
    仮リンク: (values, { label }) => label || values[0],
    要出典範囲: said,
  },
  ko: {
    ...doubts('2011-07-01'),
    ...foreign(
      'llang',
      colon,
      '영어|프랑스어|독일어|스페인어|이탈리아어|라틴어|고대 그리스어|그리스어|러시아어|일본어|중국어|아랍어|포르투갈어|튀르키예어|네덜란드어|폴란드어|우크라이나어',
      { days: { all: '2007-08-22', tr: '2022-06-27' } },
    ),
    'as of': only((time) => time + '년 기준'),
    출처: doubt('2011-07-01', said),
  },
  nl: { 'bron?': gone, cn: kept, or: kept },
  no: {
    ...foreign(
      'lang-$',
      colon,
      'engelsk|fransk|tysk|spansk|italiensk||||russisk|japansk||arabisk|||nederlandsk||ukrainsk',
      { days: { ru: '2012-11-11', ar: '2010-03-14', uk: '2016-03-10' } },
    ),
    fk: first,
    når: gone,
    tr: gone,
  },
  pl: {
    ...doubts('2010-02-04'),
    ...foreign(
      'w_języku',
      space,
      'ang.|fr.|niem.|hiszp.|wł.|łac.|stgr.|gr.|ros.|jap.|chiń.|arab.|port.|tur.|niderl.|pol.|ukr.',
      { days: { all: '2013-07-22' } },
    ),
    'ang.': since('2012-06-23', word('ang.', space)),
    fakt: doubt('2010-02-04', said),
    j: afterCode,
    k: afterCode,
    lang: kept,
    'link-interwiki': (values, { tekst }) => tekst || values[0],
    odn: (_values, { ref }) => (ref ? undefined : ''),
  },
  pt: {
    ...foreign(
      'lang-$ langx',
      (name, text) => 'em ' + name + ': ' + text,
      'inglês|francês|alemão|castelhano|italiano|latim|grego clássico|grego|russo|japonês||árabe|português|turco|neerlandês||ucraniano',
      { days: { all: '2009-05-25', es: '2013-10-04', grc: '2020-11-09' } },
    ),
    'carece de fontes': gone,
    japonês,
    nihongo: japonês,
    fmtn: only((value) => (/^\d{1,15}$/.test(value) ? thousands(value) : undefined)),
    'nota de rodapé': gone,
    séc: only((roman) => 'século ' + roman),
  },
  ro: {
    ...doubts('2008-02-22'),
    ...foreign(
      'lang-$ $',
      space,
      'engleză|franceză|germană|spaniolă|italiană|latină|greacă veche|greacă|rusă|japoneză||arabă|portugheză|turcă|neerlandeză|poloneză|ucraineană',
      {
        days: { all: '2013-10-20', es: '2016-11-15', grc: '2020-03-22', el: '2014-07-02' },
      },
    ),
    dim: since('2008-08-09', dimension),
    'ill-wd': ([, , text]) => text,
    transliteration: kept,
  },
  ru: {
    ...foreign('lang-$', space, russian, {
      days: { grc: '2006-09-18', ru: '2011-06-07', nl: '2025-09-28', pl: '2024-05-18' },
    }),
    // {{lang|en|Everest}} shows the language only since January 2026.
    lang: until(
      '2026-01-03',
      afterCode,
      foreign('lang', space, russian, { days: { all: '2026-01-10' } }).lang,
    ),
    // This one marks the stressed vowel, as in Наполео́н.
    "'": () => '\u0301',
    iw: since('2012-11-13', second),
    'не переведено': moved,
    'нет аи': gone,
    'нет аи 2': first,
    dubious: kept,
    or: kept,
    переход: gone,
    'ref+': gone,
    s: first,
    уточнить: doubt('2026-01-06', said),
  },
  simple: {
    ...english,
    clarify: doubt('2024-12-15', inside),
    'update after': doubt('2023-08-24', inside),
    vague: doubt('2024-12-15', inside),
  },
  sr: {
    ...foreign(
      'lang-$',
      space,
      'енгл.|фр.|нем.|шп.|итал.|лат.|стгрч.|грч.|рус.|јап.||арап.|порт.|тур.|хол.|пољ.|укр.',
      {
        days: {
          all: '2013-01-15',
          en: ['2007-12-09', '2015-06-11', '2015-11-13'],
          fr: ['2007-12-09', '2015-12-11', '2024-09-05'],
          de: '',
          la: '2007-05-18',
          ru: '',
        },
      },
    ),
    'јез-енг': since(['2007-12-09', '2015-06-11', '2015-11-13'], word('енгл.', space)),
    'јез-енгл': since(['2007-12-09', '2015-06-11', '2015-11-13'], word('енгл.', space)),
    'јез-лат': since('2007-05-18', word('лат.', space)),
    'јез-нем': word('нем.', space),
    'јез-рус': word('рус.', space),
    'јез-фр': since(['2007-12-09', '2015-12-11', '2024-09-05'], word('фр.', space)),
    напомена: gone,
    translit: kept,
    чињеница: gone,
  },
  sv: {
    ...foreign(
      'lang-$',
      colon,
      'engelska|franska|tyska|spanska|italienska|latin|klassisk grekiska|grekiska|ryska|japanska|kinesiska|arabiska|portugisiska|turkiska|nederländska|polska|ukrainska',
    ),
    clarify: kept,
    förtydliga: gone,
    'källa behövs': gone,
    nobr: kept,
    när: gone,
    or: kept,
    vem: gone,
  },
  tr: {
    dil,
    lang: dil,
    langx: dil,
    "'s": kept,
    'diller arası bağlantı': since('2020-04-08', first),
    'kaynak belirt': gone,
    küçük: since('2009-03-10', first),
    'ref label': gone,
  },
  uk: {
    ...doubts('2013-02-04'),
    ...foreign(
      'lang-$ langx',
      space,
      'англ.|фр.|нім.|ісп.|італ.|лат.|д.-грец.|грец.|рос.|яп.||араб.|порт.|тур.|нід.|пол.|укр.',
      { days: { all: '2007-05-05', it: '2011-11-14', grc: '2026-10-22' } },
    ),
    'джерело?': doubt('2013-02-04', said),
    коли: gone,
    'link-interwiki': second,
    нп: since('2015-04-30', second),
    s: first,
  },
  vi: foreign(
    'langx',
    (name, text) => 'tiếng ' + name + ': ' + text,
    'Anh|Pháp|Đức|Tây Ban Nha|Ý|Latinh|Hy Lạp cổ|Hy Lạp|Nga|Nhật|Trung Quốc|Ả Rập|Bồ Đào Nha|Thổ Nhĩ Kỳ|Hà Lan|Ba Lan|Ukraina',
    { days: { all: '2024-12-25' } },
  ),
  zh: {
    ...doubts('2009-08-19'),
    ...foreign(
      'langx',
      (name, text) => name + '：' + text,
      '英語|法語|德語|西班牙語|義大利語|拉丁語|古希臘語|希臘語|俄語|日語|中文|阿拉伯語|葡萄牙語|土耳其語|荷蘭語|波蘭語|烏克蘭語',
    ),
    le: since('2010-02-17', third),
    'link-de': third,
    'link-en': third,
    'link-ja': third,
    tsl: since('2012-06-09', ([, title, text, shown]) => shown || text || title),
    translit: kept,
    注释: gone,
    注釋: gone,
    註釋: gone,
  },
}

// Places in the text that links can lead to. The first ones show nothing, the others a text, as in
// {{vanchor|Backstop}}. Names that are the same in all languages are in wikitext.js.
const shown = ([name], { text }) => text || name
const anchors = {
  ar: ['علامة موقع|أنجر|spanid', 'أنجر مرئي'],
  ca: ['àncora'],
  cs: ['kotva'],
  en: ['anc', 'va'],
  es: ['ancla|anclar', 'anclavis'],
  fa: ['لنگر|عنوان بخش|پیوند', 'لنگر نمایان|قلاب|anchord'],
  fr: ['ancre'],
  he: ['', 'עוגן', ([, text = '']) => text],
  hu: ['horgony|volt', 'vhorgony', second],
  id: ['jangkar|àncora', 'va'],
  it: ['ancora', 'ancora visibile|visibile ancora'],
  ja: ['アンカー', '見えるアンカー'],
  ko: ['앵커|닻', '보이는 앵커|va'],
  pl: ['kotwica'],
  pt: ['âncora|âncoras', 'âncora visível|ancorav'],
  ru: [
    'якорь',
    'видимый якорь|якорь2|якорь 2|anchor2|visible anchor|visibleanchor|vanchor|va',
    ([name, form], { text, текст }, _all, at) =>
      text || текст || (at < '2018-07-30' && form) || name,
  ],
  sr: ['сидро|anchor-lat'],
  sv: ['ankare|omdirigeringsankare'],
  tr: ['çengel', 'görünür çengel'],
  uk: ['якір|якорець|якірець|якорь', 'якір2|visible anchor|vanchor', second],
  vi: ['', 'va'],
  zh: ['錨點'],
}
for (const [language, [hidden, visible = '', show = shown]] of Object.entries(anchors))
  for (const [names, rule] of [
    [hidden, gone],
    [visible, show],
  ])
    for (const name of names.split('|').filter(Boolean)) local[language][name] = rule
