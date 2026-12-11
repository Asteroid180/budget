// Categories and the built-in rules that assign them.
// kind: 'spend' counts towards spending, 'income' towards money in,
//       'transfer' is money moving between your own accounts (shown, but not counted).

export const DEFAULT_CATEGORIES = [
  { id: 'shared',     name: 'Shared account',       kind: 'spend' },
  { id: 'amazon',     name: 'Amazon',               kind: 'spend' },
  { id: 'workfood',   name: 'Work food',            kind: 'spend' },
  { id: 'creditcard', name: 'Credit card payments', kind: 'spend' },
  { id: 'groceries',  name: 'Groceries',            kind: 'spend' },
  { id: 'bills',      name: 'Bills & subscriptions',kind: 'spend' },
  { id: 'housing',    name: 'Housing',              kind: 'spend' },
  { id: 'transport',  name: 'Transport',            kind: 'spend' },
  { id: 'eatingout',  name: 'Eating out',           kind: 'spend' },
  { id: 'shopping',   name: 'Shopping',             kind: 'spend' },
  { id: 'other',      name: 'Other',                kind: 'spend' },
  { id: 'salary',     name: 'Salary',               kind: 'income' },
  { id: 'cash',       name: 'Cash deposits',        kind: 'income' },
  { id: 'income',     name: 'Other income',         kind: 'income' },
  { id: 'contrib',    name: 'Contributions',        kind: 'income' },
  { id: 'pots',       name: 'Pots & savings',       kind: 'transfer' },
  { id: 'own',        name: 'Own account transfers',kind: 'transfer' },
];

// Salary arrives as a manual transfer from your own other account near the end of the month
export const DEFAULT_SALARY = { min: 250000, fromDay: 20 }; // pence, day of month

export const DEFAULT_PINNED = {
  personal: ['shared', 'amazon', 'workfood', 'creditcard'],
  shared: ['groceries', 'bills', 'housing', 'eatingout'],
};

// Ordered: first match wins. Each rule tests the raw statement description.
const R = (cat, re, opts = {}) => ({ cat, re, ...opts });
const BUILT_IN = [
  // Pots and internal movements
  R('income', /^Interest for /i),
  // Cash paid in at a PayPoint or Post Office (money in, so purchases there aren't affected)
  R('cash', /paypoint|pay point|post office|cash deposit|cash dep\b|^cash\b/i, { sign: 'in' }),
  R('pots', /^(Deposit|Withdrawal)\b/i, { pot: true }),
  R('pots', /^Transfer (to|from) Pot$/i),
  // Credit cards (Monzo Flex is a credit product, so its repayments and draws net off here)
  R('creditcard', /^Flex$/i),
  R('creditcard', /mastercard|american exp|\bamex\b|barclaycard|capital one|vanquis|aqua card|marbles|newday|\bmbna\b|tesco bank|credit card|\bzopa\b/i),
  // Shared/joint account
  R('contrib', /\((P2P Payment|Faster Payments)\)/i, { book: 'shared', sign: 'in' }),
  R('shared', / & .*\(P2P Payment\)/i, { book: 'personal' }),
  // Amazon (Prime is a subscription, not a purchase)
  R('bills', /amazon prime|prime video/i),
  R('amazon', /amazon|amzn/i),
  // Work canteen (card readers route via PayPal/Zettle) and food near work
  R('workfood', /t ?\(?n\)? ?s catering|greggs wilmslow/i),
  // Transport before housing/bills so car hire and vehicle tax land here
  R('transport', /\buber\b(?! ?eats)|tfgm|bee ?network|paybyphone|parking|ringgo|\bshell\b|\bbp\b|esso|texaco|petrol|enterprise rent|hertz|trainline|northern rail|avanti|transpennine|\btfl\b|\bncp\b|airport|stagecoach|metrolink|bolt\.eu|\bdvla\b/i),
  R('housing', /mortgage|lettings?\b|estate agent|council tax|ground rent|service charge|\brent\b(?! a car)/i),
  R('bills', /\(Direct Debit\)|spotify|netflix|google one|apple\.com|disney|anthropic|openai|^perks$|talkmobile|aviva|safestore|hellosimply|rest is history|now tv|youtube|audible|patreon|octopus|british gas|\bedf\b|e\.on|\bovo\b|united utilities|tv licen|virgin media|\bsky\b|vodafone|\bo2\b|giffgaff|three\.co|icloud/i),
  R('groceries', /tesco|sainsbury|\basda\b|co-?op|costcutter|aldi|lidl|morrisons|waitrose|marks ?& ?spencer|\bm&s\b|iceland|\bspar\b|ocado|one stop|\bnisa\b|farmfoods|budgens|booths/i),
  R('eatingout', /just eat|deliveroo|uber ?eats|mcdonald|greggs|\bkfc\b|nando|\bpret\b|costa|starbucks|caffe? nero|subway|gyros|pizza|domino|burger|wagamama|\bleon\b|itsu|tortilla|five guys|dukes 92|\bcask\b|sandbar|black milk|\bbar\b|\bpub\b|tavern|brewdog|wetherspoon|caf[eé]\b|coffee|kitchen|restaurant|bakery/i),
  R('shopping', /argos|uniqlo|schuh|urban outfitters|\bjysk\b|menkind|toolstation|ikea|primark|h ?& ?m\b|\bzara\b|\bnext\b|boots|superdrug|ebay|etsy|john lewis|b ?& ?q\b|screwfix|wilko|tk ?maxx|currys|post office|dunelm|the range|home bargains|\bb&m\b/i),
];

// Turns "PayPal_*T n S Catering Leamington Sp GBR" into "T n S Catering Leamington Sp"
export function cleanName(desc) {
  return desc
    .replace(/\s*Reference:.*$/i, '')
    .replace(/\s*\((Faster Payments|Direct Debit|P2P Payment|Standing Order|Bank Transfer)\)/ig, '')
    .replace(/^(PayPal_?\s?\*|Zettle_?\s?\*|SQ \*|SumUp \*|TM \*|PADDLE\.NET\* ?|IZ \*|SP \*)/i, '')
    .replace(/\\.*$/, '')
    .replace(/(\s+[A-Z]{3})+$/, m => (/^\s+(GBR|USA|IRL|NLD|DEU|FRA|ESP|ITA|LUX|GBRGBR)/.test(m) ? '' : m))
    .replace(/GBRGBR$|\s+GBR$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const PLACES = /^(manchester|manchest\w*|london|salford|stockport|wilmslow|cheshire|handforth|leamington|egham|swansea|perth|dublin|groningen|wilmington|milton|keynes|fallowfield|withington|hulme|haywards|uk|ltd|limited|plc)$/i;

// Display name: cleaned, place names trimmed off the end, shouting toned down
export function displayName(desc) {
  const words = cleanName(desc).split(' ');
  while (words.length > 1 && PLACES.test(words[words.length - 1].replace(/[^\w]/g, ''))) words.pop();
  const s = words.join(' ');
  return s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s\-/.(&*])([a-z])/g, (m, a, b) => a + b.toUpperCase()) : s;
}

// Default "match text" offered when the user teaches a rule: a contiguous chunk of the
// description (so it can be found again) of up to two meaningful words, stopping at place names
export function suggestKey(desc) {
  const words = cleanName(desc).split(' ');
  const out = []; let meaningful = 0;
  for (const w of words) {
    if (out.length && PLACES.test(w.replace(/[^\w]/g, ''))) break;
    out.push(w);
    if (/[A-Za-z]{3,}/.test(w)) meaningful++;
    if (meaningful >= 2) break;
  }
  return out.join(' ');
}

function holderTokens(holder) {
  if (!holder) return null;
  const parts = holder.toUpperCase().replace(/\b(MR|MRS|MS|MISS|DR)\b/g, '').split(/\s+/).filter(Boolean);
  return parts.length >= 2 ? [parts[0], parts[parts.length - 1]] : null;
}

// Returns a category id for a transaction.
// Order: manual override → your taught rules → built-in rules → Other.
export function categorise(t, { overrides = {}, rules = [], holder = null, salary = DEFAULT_SALARY } = {}) {
  if (overrides[t.id]) return overrides[t.id];
  const d = t.description;
  const up = d.toUpperCase();
  for (const r of rules) {
    if (r.book && r.book !== t.book) continue;
    if (r.text && up.includes(r.text.toUpperCase())) return r.cat;
  }
  const isPot = t.account.startsWith('Pot:');
  const sign = t.amount > 0 ? 'in' : 'out';
  // Money to/from yourself
  const ht = holderTokens(holder);
  const isSelf = ht && !d.includes('&') && ht.every(tok => up.includes(tok));
  if (isSelf && t.book === 'personal' && t.amount >= salary.min && +t.date.slice(8, 10) >= salary.fromDay) return 'salary';
  for (const r of BUILT_IN) {
    if (r.pot && !isPot) continue;
    if (r.book && r.book !== t.book) continue;
    if (r.sign && r.sign !== sign) continue;
    if (r.cat === 'contrib' && isSelf && t.book === 'personal') continue;
    if (r.re.test(d)) return r.cat;
  }
  if (isSelf) return t.book === 'shared' ? (sign === 'in' ? 'contrib' : 'own') : 'own';
  return 'other';
}
