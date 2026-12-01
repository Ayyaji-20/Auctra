/** Keys and values are in `normalizeText` form. */

export const CITY_ALIASES: Readonly<Record<string, string>> = {
  bangalore: 'bengaluru',
  bengaluru: 'bengaluru',
  bombay: 'mumbai',
  madras: 'chennai',
  calcutta: 'kolkata',
  gurgaon: 'gurugram',
  poona: 'pune',
  trivandrum: 'thiruvananthapuram',
  cochin: 'kochi',
  ernakulam: 'kochi',
  mysore: 'mysuru',
  mangalore: 'mangaluru',
  belgaum: 'belagavi',
  hubli: 'hubballi',
  baroda: 'vadodara',
  allahabad: 'prayagraj',
  benares: 'varanasi',
  banaras: 'varanasi',
  pondicherry: 'puducherry',
  vizag: 'visakhapatnam',
  vishakhapatnam: 'visakhapatnam',
  'new delhi': 'delhi',
  secunderabad: 'hyderabad'
}

const STATES: ReadonlyArray<readonly [string, ...string[]]> = [
  ['andhra pradesh', 'ap'],
  ['arunachal pradesh', 'ar'],
  ['assam', 'as'],
  ['bihar', 'br'],
  ['chhattisgarh', 'cg', 'ct', 'chattisgarh'],
  ['goa', 'ga'],
  ['gujarat', 'gj'],
  ['haryana', 'hr'],
  ['himachal pradesh', 'hp'],
  ['jharkhand', 'jh'],
  ['karnataka', 'ka'],
  ['kerala', 'kl'],
  ['madhya pradesh', 'mp'],
  ['maharashtra', 'mh'],
  ['manipur', 'mn'],
  ['meghalaya', 'ml'],
  ['mizoram', 'mz'],
  ['nagaland', 'nl'],
  ['odisha', 'od', 'or', 'orissa'],
  ['punjab', 'pb'],
  ['rajasthan', 'rj'],
  ['sikkim', 'sk'],
  ['tamil nadu', 'tn', 'tamilnadu'],
  ['telangana', 'tg', 'ts'],
  ['tripura', 'tr'],
  ['uttar pradesh', 'up'],
  ['uttarakhand', 'uk', 'ut', 'uttaranchal'],
  ['west bengal', 'wb'],
  ['andaman and nicobar islands', 'an', 'andaman nicobar islands'],
  ['chandigarh', 'ch'],
  [
    'dadra and nagar haveli and daman and diu',
    'dh',
    'dn',
    'dd',
    'dadra nagar haveli'
  ],
  ['delhi', 'dl', 'nct of delhi', 'new delhi'],
  ['jammu and kashmir', 'jk', 'jammu kashmir'],
  ['ladakh', 'la'],
  ['lakshadweep', 'ld'],
  ['puducherry', 'py', 'pondicherry']
]

export const STATE_ALIASES: Readonly<Record<string, string>> =
  Object.fromEntries(
    STATES.flatMap(([name, ...aliases]) =>
      [name, ...aliases].map((alias) => [alias, name])
    )
  )

export const ADDRESS_WORD_ALIASES: Readonly<Record<string, string>> = {
  rd: 'road',
  st: 'street',
  ln: 'lane',
  nr: 'near',
  opp: 'opposite',
  apt: 'apartment',
  apts: 'apartments',
  appt: 'apartment',
  bldg: 'building',
  soc: 'society',
  chs: 'society',
  sec: 'sector',
  ph: 'phase',
  blk: 'block',
  extn: 'extension',
  ext: 'extension',
  no: '',
  number: ''
}

export const NAME_DROP_WORDS: ReadonlySet<string> = new Set([
  'mr',
  'mrs',
  'ms',
  'miss',
  'shri',
  'sri',
  'shree',
  'smt',
  'kumari',
  'km',
  'late',
  'dr',
  'sh',
  'the'
])

export const NAME_WORD_ALIASES: Readonly<Record<string, string>> = {
  pvt: 'private',
  ltd: 'limited',
  co: 'company',
  corp: 'corporation',
  bros: 'brothers',
  intl: 'international'
}
