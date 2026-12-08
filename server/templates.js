/**
 * Category templates: sets of categories a list starts from, or adds to
 * the ones it has, so that nobody types them one by one.
 *
 * Two kinds:
 * · The ready-made ones, the same in every install (SOURCE, below), in three
 *   groups: shops, home and life, and work. The Supermarket's is everyone's:
 *   it is how the shopping list of every new account is set up (seedShopping,
 *   db.js). The rest come with the plan's `templates` (Cronum Work Pro, and
 *   every install without PLANS). A shop's sets the list up like the shopping
 *   and brings that shop's products from the catalog into its suggestions;
 *   the others bring only their categories.
 * · A person's own, saved from a list's categories (tasks_category_templates),
 *   with the same plan. Whoever leaves the plan keeps them —they go in the
 *   copy of their data— but they are not offered until it comes back.
 *
 * A template has no icon or colour of its own: it is used once, when a list
 * starts, and never seen again. Its categories do, as the list shows them.
 * The names are in the catalogs (`templates.names.<id>`,
 * `templates.categories.<id>`) in every language; a shop's products are the
 * catalog's (catalog.js), named here in English and taken from there in each
 * language.
 *
 * Applying one is a starting point, as the Supermarket's always was: the list
 * gets the categories it lacks, by name, and from a shop its products as
 * suggestions. Afterwards it is a list like any other.
 */
import { all, get, run, tx, seedShopping, shoppingSections } from './db.js';
import { CATALOG } from './catalog.js';
import { fromCatalog, LANGUAGES } from './i18n.js';
import { listAccess } from './auth.js';
import { badRequest, notFound, HttpError } from './http-utils.js';
import { suite } from './platform.js';
import { createItemCategory, findItemCategory, listItemCategories } from './store.js';
import { itemKey, norm } from './text-utils.js';

/**
 * Each category a ready-made template uses, with the icon and colour it gets
 * in the list. Its name is `templates.categories.<id>`; one category serves
 * every template that has it (Kitchen in a renovation, a move or the chores).
 */
const CATEGORIES = {
  // Shops
  fasteners: ['🔩', '#5a6270'],
  adhesives: ['🧴', '#c2407c'],
  tools: ['🔨', '#2564cf'],
  electrical: ['⚡', '#8a9a1f'],
  lighting: ['💡', '#4f5bd5'],
  plumbing: ['🚰', '#0f8bb2'],
  paint: ['🖌️', '#7b61c9'],
  locks: ['🔐', '#1b6b6b'],
  garden: ['🌱', '#3aab5c'],
  safety: ['🦺', '#c2407c'],
  decor: ['🖼️', '#c2407c'],
  furniture: ['🪑', '#5a6270'],
  storage: ['🗃️', '#8a9a1f'],
  textiles: ['🧵', '#7b61c9'],
  kitchen: ['🍳', '#3aab5c'],
  bathroom: ['🛁', '#0f8bb2'],
  bedrooms: ['🛏️', '#4f5bd5'],
  plants: ['🪴', '#3aab5c'],
  outdoor: ['🌳', '#1b6b6b'],
  medicines: ['💊', '#c2407c'],
  firstAid: ['🩹', '#2564cf'],
  vitamins: ['🍊', '#8a9a1f'],
  hygiene: ['🧼', '#0f8bb2'],
  oralCare: ['🪥', '#4f5bd5'],
  skincare: ['🧴', '#7b61c9'],
  baby: ['👶', '#7b61c9'],
  seeds: ['🌱', '#8a9a1f'],
  pots: ['🏺', '#c2407c'],
  soil: ['🪱', '#5a6270'],
  watering: ['💧', '#0f8bb2'],
  pests: ['🐛', '#1b6b6b'],
  writing: ['✏️', '#2564cf'],
  paper: ['📄', '#5a6270'],
  filing: ['🗂️', '#8a9a1f'],
  crafts: ['✂️', '#c2407c'],
  school: ['🎒', '#7b61c9'],
  printing: ['🖨️', '#0f8bb2'],
  diapers: ['🧷', '#0f8bb2'],
  feeding: ['🍼', '#3aab5c'],
  clothes: ['👕', '#7b61c9'],
  nursery: ['🌙', '#4f5bd5'],
  outings: ['🚼', '#8a9a1f'],
  health: ['🩺', '#c2407c'],
  toys: ['🧸', '#2564cf'],
  petFood: ['🦴', '#8a9a1f'],
  accessories: ['🦮', '#2564cf'],
  // Home and life
  livingRoom: ['🛋️', '#7b61c9'],
  laundry: ['🧺', '#2564cf'],
  errands: ['🛍️', '#c2407c'],
  monday: ['🗓️', '#2564cf'],
  tuesday: ['🗓️', '#3aab5c'],
  wednesday: ['🗓️', '#7b61c9'],
  thursday: ['🗓️', '#0f8bb2'],
  friday: ['🗓️', '#8a9a1f'],
  saturday: ['🗓️', '#c2407c'],
  sunday: ['🗓️', '#1b6b6b'],
  quotes: ['🧾', '#5a6270'],
  permits: ['📜', '#8a9a1f'],
  floors: ['🪵', '#c2407c'],
  doorsWindows: ['🚪', '#1b6b6b'],
  painting: ['🖌️', '#c2407c'],
  cleaning: ['🧽', '#0f8bb2'],
  paperwork: ['📋', '#2564cf'],
  utilities: ['🔌', '#8a9a1f'],
  truck: ['🚚', '#5a6270'],
  boxes: ['📦', '#8a9a1f'],
  newHome: ['🔑', '#3aab5c'],
  documents: ['🛂', '#2564cf'],
  bookings: ['🎫', '#c2407c'],
  transport: ['✈️', '#4f5bd5'],
  money: ['💶', '#3aab5c'],
  toiletries: ['🚿', '#0f8bb2'],
  electronics: ['🔋', '#8a9a1f'],
  activities: ['🗺️', '#1b6b6b'],
  beforeLeaving: ['🏠', '#5a6270'],
  budget: ['💰', '#8a9a1f'],
  venue: ['📍', '#c2407c'],
  guests: ['👥', '#2564cf'],
  catering: ['🍽️', '#3aab5c'],
  outfits: ['👗', '#7b61c9'],
  photoVideo: ['📸', '#0f8bb2'],
  music: ['🎵', '#4f5bd5'],
  flowers: ['💐', '#c2407c'],
  honeymoon: ['🌴', '#1b6b6b'],
  foodDrink: ['🥂', '#3aab5c'],
  suppliers: ['🤝', '#5a6270'],
  eventDay: ['🎉', '#c2407c'],
  bills: ['📨', '#2564cf'],
  subscriptions: ['🔁', '#7b61c9'],
  taxes: ['🏛️', '#5a6270'],
  insurance: ['☂️', '#0f8bb2'],
  banking: ['🏦', '#1b6b6b'],
  savings: ['🐷', '#c2407c'],
  classes: ['🏫', '#2564cf'],
  studyNotes: ['📒', '#8a9a1f'],
  readings: ['📚', '#7b61c9'],
  assignments: ['🖊️', '#0f8bb2'],
  exams: ['🎓', '#c2407c'],
  // Work
  ideas: ['💭', '#8a9a1f'],
  design: ['🎨', '#c2407c'],
  frontend: ['🖥️', '#2564cf'],
  backend: ['⚙️', '#5a6270'],
  database: ['🗄️', '#1b6b6b'],
  api: ['🔗', '#4f5bd5'],
  security: ['🔒', '#c2407c'],
  testing: ['🧪', '#8a9a1f'],
  bugs: ['🐞', '#c2407c'],
  docs: ['📝', '#7b61c9'],
  deploy: ['🚀', '#3aab5c'],
  briefing: ['🎯', '#2564cf'],
  content: ['✍️', '#7b61c9'],
  layout: ['🧩', '#4f5bd5'],
  hosting: ['🌐', '#0f8bb2'],
  seo: ['🔎', '#8a9a1f'],
  legal: ['⚖️', '#5a6270'],
  analytics: ['📊', '#1b6b6b'],
  launch: ['🎉', '#3aab5c'],
  strategy: ['🧭', '#2564cf'],
  social: ['📱', '#c2407c'],
  email: ['✉️', '#0f8bb2'],
  ads: ['📢', '#8a9a1f'],
  metrics: ['📈', '#1b6b6b'],
  script: ['🗒️', '#2564cf'],
  recording: ['🎥', '#c2407c'],
  editing: ['🎞️', '#7b61c9'],
  publishing: ['📤', '#3aab5c'],
  promotion: ['📣', '#8a9a1f'],
  sales: ['💼', '#2564cf'],
  customers: ['🙋', '#3aab5c'],
  invoicing: ['💳', '#7b61c9'],
  marketing: ['📣', '#c2407c'],
  team: ['👔', '#4f5bd5'],
  leads: ['🧲', '#8a9a1f'],
  contacted: ['📞', '#2564cf'],
  proposal: ['📄', '#7b61c9'],
  negotiation: ['💬', '#0f8bb2'],
  won: ['🏆', '#3aab5c'],
  lost: ['❌', '#5a6270'],
};

/**
 * The ready-made templates, by group and in the order they are offered. A
 * shop's (`shop`) sets the list up like the shopping (SHOPPING_SETTINGS) and
 * its categories carry the catalog's products, by their English name; the
 * others are only categories. `free`: offered on every plan.
 */
const SOURCE = [
  { id: 'supermarket', group: 'shops', shop: true, free: true },
  {
    id: 'hardware', group: 'shops', shop: true,
    categories: {
      fasteners: ['Screws', 'Wall anchors'],
      adhesives: ['Duct tape', 'Silicone sealant', 'Strong glue'],
      tools: [],
      electrical: ['Electrical tape', 'Cable ties', 'Power strips', 'Batteries'],
      lighting: ['Light bulbs'],
      plumbing: [],
      paint: ['Sandpaper'],
      locks: [],
      garden: [],
      safety: ['Work gloves'],
    },
  },
  {
    id: 'home', group: 'shops', shop: true,
    categories: {
      decor: ['Tealights', 'Photo frames'],
      furniture: [],
      storage: ['Hangers', 'Storage boxes', 'Tote bags'],
      textiles: ['Cushion covers'],
      kitchen: [],
      bathroom: [],
      bedrooms: [],
      lighting: ['Light bulbs'],
      plants: [],
      outdoor: [],
    },
  },
  {
    id: 'pharmacy', group: 'shops', shop: true,
    categories: {
      medicines: ['Paracetamol', 'Ibuprofen'],
      firstAid: ['Adhesive bandages', 'Rubbing alcohol', 'Hydrogen peroxide', 'Saline solution', 'Gauze', 'Thermometer'],
      vitamins: ['Vitamin C'],
      hygiene: ['Face masks'],
      oralCare: ['Toothpaste', 'Toothbrush', 'Mouthwash'],
      skincare: ['Moisturizer', 'Sunscreen'],
      baby: ['Diapers', 'Baby wipes'],
    },
  },
  {
    id: 'garden', group: 'shops', shop: true,
    categories: {
      plants: [],
      seeds: ['Seeds'],
      pots: ['Plant pots'],
      soil: ['Potting soil', 'Fertilizer'],
      watering: ['Watering can'],
      tools: ['Garden gloves', 'Pruning shears'],
      pests: ['Plant insecticide'],
      outdoor: [],
    },
  },
  {
    id: 'stationery', group: 'shops', shop: true,
    categories: {
      writing: ['Pens', 'Pencils', 'Markers'],
      paper: ['Notebook', 'Printer paper', 'Envelopes'],
      filing: [],
      crafts: ['Glue', 'Scissors', 'Clear tape'],
      school: [],
      printing: [],
    },
  },
  {
    id: 'baby', group: 'shops', shop: true,
    categories: {
      diapers: ['Diapers', 'Baby wipes'],
      feeding: ['Baby food', 'Infant formula'],
      clothes: [],
      nursery: [],
      outings: [],
      health: [],
      toys: [],
    },
  },
  {
    id: 'pets', group: 'shops', shop: true,
    categories: {
      petFood: ['Dog food', 'Cat food', 'Pet treats'],
      hygiene: ['Cat litter'],
      health: [],
      toys: [],
      accessories: [],
    },
  },
  { id: 'chores', group: 'life', categories: ['kitchen', 'bathroom', 'livingRoom', 'bedrooms', 'laundry', 'plants', 'outdoor', 'errands'] },
  { id: 'meals', group: 'life', categories: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] },
  {
    id: 'renovation', group: 'life',
    categories: ['quotes', 'permits', 'kitchen', 'bathroom', 'livingRoom', 'bedrooms', 'floors', 'doorsWindows', 'electrical', 'plumbing', 'painting', 'cleaning'],
  },
  {
    id: 'moving', group: 'life',
    categories: ['paperwork', 'utilities', 'truck', 'boxes', 'kitchen', 'livingRoom', 'bedrooms', 'bathroom', 'cleaning', 'newHome'],
  },
  {
    id: 'travel', group: 'life',
    categories: ['documents', 'bookings', 'transport', 'money', 'clothes', 'toiletries', 'firstAid', 'electronics', 'activities', 'beforeLeaving'],
  },
  {
    id: 'wedding', group: 'life',
    categories: ['budget', 'venue', 'guests', 'catering', 'outfits', 'photoVideo', 'music', 'flowers', 'paperwork', 'honeymoon'],
  },
  { id: 'event', group: 'life', categories: ['budget', 'venue', 'guests', 'foodDrink', 'decor', 'music', 'suppliers', 'eventDay'] },
  { id: 'finances', group: 'life', categories: ['bills', 'subscriptions', 'taxes', 'insurance', 'banking', 'savings'] },
  { id: 'studies', group: 'life', categories: ['classes', 'studyNotes', 'readings', 'assignments', 'exams', 'paperwork'] },
  {
    id: 'software', group: 'work',
    categories: ['ideas', 'design', 'frontend', 'backend', 'database', 'api', 'security', 'testing', 'bugs', 'docs', 'deploy'],
  },
  {
    id: 'website', group: 'work',
    categories: ['briefing', 'content', 'design', 'layout', 'hosting', 'seo', 'legal', 'analytics', 'launch'],
  },
  { id: 'marketing', group: 'work', categories: ['strategy', 'content', 'social', 'email', 'ads', 'seo', 'metrics'] },
  { id: 'creator', group: 'work', categories: ['ideas', 'script', 'recording', 'editing', 'publishing', 'promotion', 'metrics'] },
  { id: 'business', group: 'work', categories: ['sales', 'customers', 'suppliers', 'invoicing', 'taxes', 'marketing', 'team', 'legal'] },
  { id: 'sales', group: 'work', categories: ['leads', 'contacted', 'proposal', 'negotiation', 'won', 'lost'] },
];

/** The groups the templates are offered in, in their order. */
export const TEMPLATE_GROUPS = Object.freeze(['shops', 'life', 'work']);

/** The catalog's products by their English name, with their text in each of its languages. */
const PRODUCTS = new Map(CATALOG.flatMap((category) => category.products.en.map((en, i) => [
  en, Object.fromEntries(Object.entries(category.products).map(([lang, texts]) => [lang, texts[i]])),
])));

/**
 * The ready-made templates, checked: an unknown group or category, or a
 * product the catalog doesn't have, stops the start: it is a bug in the data.
 */
export const PRESETS = Object.freeze(SOURCE.map((preset) => {
  if (!TEMPLATE_GROUPS.includes(preset.group)) throw new Error(`Templates: "${preset.id}" is in the unknown group "${preset.group}"`);
  const entries = Array.isArray(preset.categories)
    ? preset.categories.map((id) => [id, []])
    : Object.entries(preset.categories || {});
  return Object.freeze({
    ...preset,
    categories: entries.map(([id, products]) => {
      if (!CATEGORIES[id]) throw new Error(`Templates: "${preset.id}" uses the unknown category "${id}"`);
      for (const name of products) {
        if (!PRODUCTS.has(name)) throw new Error(`Templates: "${preset.id}" names "${name}", which the catalog doesn't have`);
      }
      return { id, icon: CATEGORIES[id][0], color: CATEGORIES[id][1], products };
    }),
  });
}));

/** The ids a request can name, the Supermarket's included. */
export const PRESET_IDS = Object.freeze(PRESETS.map((preset) => preset.id));

const productIn = (name, lang) => PRODUCTS.get(name)[lang] || PRODUCTS.get(name).en;

/**
 * A ready-made template in `lang`: `{ id, name, group, shop, pro, categories:
 * [{ name, icon, color, products: [titles] }] }`, the Supermarket's with the
 * sections a shopping list gets. Shared objects: not to be changed.
 */
function presetIn(preset, lang) {
  return fromCatalog(`template:${preset.id}`, lang, (t) => {
    const categories = preset.id === 'supermarket'
      ? shoppingSections(lang).map((section) => ({ ...section, products: [] }))
      : preset.categories.map((category) => ({
        name: t(`templates.categories.${category.id}`),
        icon: category.icon,
        color: category.color,
        products: category.products.map((name) => productIn(name, lang)),
      }));
    return {
      id: preset.id, name: t(`templates.names.${preset.id}`), group: preset.group,
      shop: Boolean(preset.shop), pro: !preset.free, categories,
    };
  });
}

/** What the Supermarket's brings to suggest: the catalog's products, except a particular shop's. */
const SUPERMARKET_PRODUCTS = CATALOG.filter((category) => !category.onlyIfExists)
  .reduce((n, category) => n + category.products.en.length, 0);

/** What is shown of a ready-made template: its categories without the products, and how many those are. */
const describePreset = (template) => ({
  ...template,
  categories: template.categories.map(({ name, icon, color }) => ({ name, icon, color })),
  products: template.id === 'supermarket'
    ? SUPERMARKET_PRODUCTS
    : template.categories.reduce((n, category) => n + category.products.length, 0),
});

/* ------------------------------ own templates ----------------------------- */

/** How many templates a person can keep: plenty, and still a bound on what a script could pile up. */
export const MAX_OWN_TEMPLATES = 100;
/** And categories in one: a list with more is not a template anyone reads. */
const MAX_CATEGORIES = 200;
const COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * A stored template's categories as the app uses them: `[{ name, icon, color }]`,
 * in their order, without what doesn't fit (also what a copy of someone's data
 * brings, which anyone can write).
 */
export function parseTemplateCategories(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of parsed) {
    const name = typeof entry?.name === 'string' ? entry.name.trim().slice(0, 60) : '';
    if (!name || seen.has(norm(name))) continue;
    seen.add(norm(name));
    out.push({
      name,
      icon: typeof entry.icon === 'string' && entry.icon.trim() ? entry.icon.trim().slice(0, 8) : '🏷️',
      color: COLOR.test(entry.color || '') ? entry.color.toLowerCase() : '#5a6270',
    });
    if (out.length === MAX_CATEGORIES) break;
  }
  return out;
}

const describeOwn = (row) => ({
  id: row.id,
  name: row.name,
  categories: parseTemplateCategories(row.categories),
  created_at: row.created_at,
  updated_at: row.updated_at,
});

/** A person's own templates, by name. */
export function ownTemplates(userId) {
  return all('SELECT * FROM tasks_category_templates WHERE user_id = ? ORDER BY name COLLATE NOCASE, id', userId)
    .map(describeOwn);
}

/** Whether the person's plan offers the templates beyond the Supermarket's, and their own. */
export const templatesAllowed = (user) => suite.entitlements.can(user, 'templates');

/**
 * What a person is offered, in `lang`: the ready-made templates (only the
 * Supermarket's without the plan) and their own (none without it).
 */
export function templatesFor(user, lang = 'en') {
  const allowed = templatesAllowed(user);
  return {
    templates: PRESETS.filter((preset) => preset.free || allowed).map((preset) => describePreset(presetIn(preset, lang))),
    own: allowed ? ownTemplates(user.id) : [],
  };
}

const templateName = (value) => {
  const name = String(value ?? '').trim();
  if (!name) throw badRequest('field_required', { field: 'name' });
  if (name.length > 80) throw badRequest('field_too_long', { field: 'name', max: 80 });
  return name;
};

/** One of the person's own templates, or 404: someone else's is not there for them. */
function ownTemplate(userId, id) {
  const row = get('SELECT * FROM tasks_category_templates WHERE id = ? AND user_id = ?', Number(id), userId);
  if (!row) throw notFound('template_not_found');
  return row;
}

/** The person's template with that name, written any way (accents, case), if they have one. */
const sameName = (userId, name, exceptId = 0) => all(
  'SELECT * FROM tasks_category_templates WHERE user_id = ? AND id != ?', userId, exceptId,
).find((row) => norm(row.name) === norm(name)) || null;

/**
 * Saves a list's categories as one of the person's templates (the categories
 * window's "Save as template"). Seeing the list is enough. A name they already
 * have is a 409 (`template_exists`) unless `replace` says to overwrite that
 * template's categories: the web asks first. Returns `{ template, replaced }`.
 */
export function saveOwnTemplate(user, { name, listId, replace = false }) {
  suite.entitlements.require(user, 'templates');
  const clean = templateName(name);
  const { list } = listAccess(Number(listId), user.id);
  const categories = listItemCategories(list.id).map(({ name: n, icon, color }) => ({ name: n, icon, color }));
  if (!categories.length) throw badRequest('source_list_empty');
  const stored = JSON.stringify(parseTemplateCategories(JSON.stringify(categories)));
  const existing = sameName(user.id, clean);
  if (existing) {
    if (replace !== true) throw new HttpError(409, 'template_exists', { name: existing.name, id: existing.id });
    run("UPDATE tasks_category_templates SET categories = ?, updated_at = datetime('now') WHERE id = ?", stored, existing.id);
    return { template: describeOwn(ownTemplate(user.id, existing.id)), replaced: true };
  }
  const count = Number(get('SELECT COUNT(*) AS n FROM tasks_category_templates WHERE user_id = ?', user.id).n);
  if (count >= MAX_OWN_TEMPLATES) throw badRequest('too_many_templates', { max: MAX_OWN_TEMPLATES });
  const { lastInsertRowid } = run(
    'INSERT INTO tasks_category_templates (user_id, name, categories) VALUES (?, ?, ?)',
    user.id, clean, stored,
  );
  return { template: describeOwn(ownTemplate(user.id, lastInsertRowid)), replaced: false };
}

/**
 * Renames one of the person's templates. Their own data: it needs no plan,
 * as deleting doesn't, though without one they are not offered.
 */
export function updateOwnTemplate(user, id, { name }) {
  const row = ownTemplate(user.id, id);
  if (name != null) {
    const clean = templateName(name);
    if (sameName(user.id, clean, row.id)) throw badRequest('template_name_taken', { name: clean });
    run("UPDATE tasks_category_templates SET name = ?, updated_at = datetime('now') WHERE id = ?", clean, row.id);
  }
  return describeOwn(ownTemplate(user.id, row.id));
}

export function deleteOwnTemplate(user, id) {
  const row = ownTemplate(user.id, id);
  run('DELETE FROM tasks_category_templates WHERE id = ?', row.id);
  return { ok: true };
}

/* -------------------------------- applying -------------------------------- */

/**
 * The template a request names, or null when it names none:
 * · `template`, a ready-made one's id ("hardware"…; "supermarket" is the one
 *   `preset: "shopping"` has always set up), or
 * · `template_id`, one of the person's own.
 * An unknown id is a 400, someone else's template a 404, and one the plan
 * doesn't include a 402 (plan_feature, with `templates`).
 * Returns `{ preset }` or `{ own }`, as `applyTemplate` takes them.
 */
export function requestedTemplate(user, { template = null, template_id: ownId = null } = {}) {
  if (ownId != null && ownId !== '') {
    const id = Number(ownId);
    if (!Number.isInteger(id) || id <= 0) throw badRequest('field_invalid', { field: 'template_id' });
    const row = ownTemplate(user.id, id);
    suite.entitlements.require(user, 'templates');
    return { own: describeOwn(row) };
  }
  if (template == null || template === '') return null;
  const preset = PRESETS.find((each) => each.id === template);
  if (!preset) throw badRequest('field_invalid', { field: 'template', options: [...PRESET_IDS] });
  if (!preset.free) suite.entitlements.require(user, 'templates');
  return { preset };
}

/** A chosen template's name, and whether it is a shop's (it sets the list up like the shopping). */
export function templateLook(chosen, lang = 'en') {
  if (chosen.own) return { name: chosen.own.name, shop: false };
  const { name, shop } = presetIn(chosen.preset, lang);
  return { name, shop };
}

/**
 * The categories a request keeps of a template: the names left after taking
 * some off in the new-list dialog. Not an array, all of them.
 */
export function keptCategories(value) {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length > MAX_CATEGORIES || value.some((name) => typeof name !== 'string')) {
    throw badRequest('field_invalid', { field: 'categories' });
  }
  return new Set(value.map(norm).filter(Boolean));
}

/**
 * Brings a template into a list: the categories it lacks, by name, at the end
 * and in the template's order, and from a shop its products as suggestions
 * (with no uses, as the catalog's: what is really added goes ahead), each in
 * its category. `keep` (from `keptCategories`) leaves out the categories taken
 * off before creating the list, and their products. The Supermarket's only
 * goes into a list without categories, as it always has: its sections would
 * mix with somebody else's way of shopping.
 * Returns `{ added, skipped, products }`: categories created, categories the
 * list already had, and products that came in.
 */
export function applyTemplate(listId, chosen, { lang = 'en', keep = null } = {}) {
  if (chosen.preset?.id === 'supermarket') {
    const existing = Number(get('SELECT COUNT(*) AS n FROM item_categories WHERE list_id = ?', listId).n);
    if (existing > 0) throw badRequest('list_has_categories');
    const { categories, products } = seedShopping(listId, lang, { keep });
    return { added: categories, skipped: 0, products };
  }
  const categories = chosen.own ? chosen.own.categories : presetIn(chosen.preset, lang).categories;
  return tx(() => {
    let added = 0;
    let skipped = 0;
    let products = 0;
    for (const category of categories) {
      if (keep && !keep.has(norm(category.name))) continue;
      let target = findItemCategory(listId, category.name, { exact: true });
      if (target) skipped += 1;
      else {
        target = createItemCategory(listId, { name: category.name, icon: category.icon, color: category.color });
        added += 1;
      }
      for (const title of category.products || []) {
        const key = itemKey(title);
        if (!key) continue;
        // The column does not admit nulls: "never used" is an impossible date, as in seedCatalog.
        products += run(
          `INSERT INTO item_history (list_id, item_key, title, item_category_id, uses, last_used)
           VALUES (?, ?, ?, ?, 0, '1970-01-01 00:00:00')
           ON CONFLICT (list_id, item_key) DO NOTHING`,
          listId, key, title, target.id,
        ).changes;
      }
    }
    return { added, skipped, products };
  });
}

/**
 * A template by its name or id, as an assistant says it: a ready-made one's id
 * or its name in any language ("shopping" too, as `preset` has always named the
 * Supermarket's), or one of the person's own by name. Null when none is called
 * that; one the plan doesn't include is a 402, as from the web.
 */
export function templateByName(user, value) {
  const needle = norm(value);
  if (!needle) return null;
  const preset = PRESETS.find((each) => each.id === String(value).trim().toLowerCase())
    || PRESETS.find((each) => LANGUAGES.some((lang) => norm(presetIn(each, lang).name) === needle))
    || (needle === 'shopping' ? PRESETS.find((each) => each.id === 'supermarket') : null);
  if (preset) return requestedTemplate(user, { template: preset.id });
  const own = all('SELECT id, name FROM tasks_category_templates WHERE user_id = ?', user.id)
    .find((row) => norm(row.name) === needle);
  return own ? requestedTemplate(user, { template_id: own.id }) : null;
}
