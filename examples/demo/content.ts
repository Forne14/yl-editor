// The demo site's content model: two document types, their schemas, the default seed, and who may do what.
import { createAccessEngine, documentAccess, holds, type Catalogue } from "@yl/editor/access";
import { keyedItems, mediaValue, richText, uniqueItems, type RegistryEntry, type SchemaRegistry } from "@yl/editor";
import { z } from "zod";

export const STATUS_OPTIONS = ["draft", "live", "archived"] as const;

/** Lenient on purpose: every value a default widget can commit validates, so only raw seeds make invalid drafts. */
export const pageSchema = z.object({
  title: z.string(),
  // Sanitised on every write and validated read, so the page can render it as HTML.
  lede: richText({ headings: [2, 3] }).optional(),
  live: z.boolean().optional(),
  status: z.enum(STATUS_OPTIONS).optional(),
  price: z.number().nullable().optional(),
  tags: z.array(z.string()).optional(),
  date: z.string().nullable().optional(),
  link: z.string().nullable().optional(),
  body: z.string().optional(),
  // Edited only by the SEO panel (`?seo=1`): the page doesn't show them.
  seoTitle: z.string().optional(),
  seoDescription: z.string().optional(),
  // A keyed list: the chrome adds, removes, reorders and duplicates its items.
  team: keyedItems(z.object({ name: z.string(), role: z.string().optional() })).optional(),
  // A second keyed list, laid out as a row that wraps into a grid (`?rowlist=1`).
  crew: keyedItems(z.object({ name: z.string(), role: z.string().optional() })).optional(),
  // A stacked keyed list (`?stack=1`): five slides in one full-bleed, overflow-hidden hero, shown one at a time.
  stack: keyedItems(z.object({ title: z.string(), caption: z.string().optional() })).optional(),
  // A value list (`?valuelist=1`): the keys of the project documents, in the order the page shows them.
  project_order: uniqueItems(z.string()).optional(),
  // Media fields (`?media=1`): a hero in a wrapper, which may be emptied, and a card that is the <img> itself.
  hero: mediaValue().nullable().optional(),
  card: mediaValue().optional(),
  // Video fields (`?video=1`, #90): a cover with a still <img> under a <video> loop, and a wrapper of an empty <video>.
  still: mediaValue().nullable().optional(),
  loop: mediaValue().nullable().optional(),
  clip: mediaValue().nullable().optional(),
});

/**
 * The project cards of `?valuelist=1`, each its own `pages/<slug>` document with a title. `pages/projects` stores the
 * order: `ghost` is stored but has no card, `moss` has a card but isn't stored, and `kiln` is stored but rendered
 * `inert`, as a host's filter would.
 */
export const PROJECTS_DOC = "pages/projects";
export const PROJECT_CARDS = { scout: "Scout", atlas: "Atlas", harbor: "Harbor", kiln: "Kiln", moss: "Moss" } as const;
export const INERT_PROJECT = "kiln";
export const PROJECT_ORDER = ["pages/scout", "pages/ghost", "pages/atlas", "pages/harbor", "pages/kiln"] as const;

/** The ids the demo's media store holds from the start, in the order it stores them (see server.ts). */
export const SEEDED_MEDIA = { hero: "m1", card: "m2" } as const;
/** `pages/cover` of `?video=1`. */
export const COVER_DOC = "pages/cover";

export const settingsSchema = z.object({
  footer: z.string(),
  // Only `owner` may edit settings: the locked media field of `?media=1`.
  logo: mediaValue().nullable().optional(),
});

/**
 * `stories/atlas` of `?publishrule=1`: a draft may leave the cover and the category empty, publishing may not. The
 * cover is on the page; the category is not (an admin-only rule: "Not on this page"). The credits are a keyed list whose
 * every item needs a role to go live; the page shows the list only when the story has one. Nothing is seeded: a spec
 * seeds it.
 */
export const storySchema = z.object({
  title: z.string(),
  cover: z.object({ desktop: z.string().optional(), phone: z.string().optional() }).optional(),
  category: z.string().optional(),
  credits: keyedItems(z.object({ name: z.string(), role: z.string().optional() })).optional(),
});
export const storyPublishSchema = z.object({
  cover: z.object({
    desktop: z.string({ error: "Add a desktop image" }).min(1, "Add a desktop image"),
    phone: z.string({ error: "Add a phone image" }).min(1, "Add a phone image"),
  }),
  category: z.string({ error: "Pick a category" }).min(1, "Pick a category"),
  credits: z
    .array(z.object({ role: z.string({ error: "Add a role for this person" }).min(1, "Add a role for this person") }))
    .optional(),
});
export const STORY_DOC = "stories/atlas";

const entries: RegistryEntry[] = [
  { type: "page", collection: "pages", schema: pageSchema },
  { type: "story", collection: "stories", schema: storySchema, publishSchema: storyPublishSchema },
  { type: "settings", collection: "settings", schema: settingsSchema },
];

export const registry: SchemaRegistry = {
  entry: (type) => entries.find((entry) => entry.type === type),
  byCollection: (collection) => entries.find((entry) => entry.collection === collection),
};

export interface SeedContent {
  type: string;
  slug: string;
  payload: Record<string, unknown>;
}

/** What every new or reset tenant starts with. Each document is created and then published. */
export const defaultSeed: readonly SeedContent[] = [
  {
    type: "page",
    slug: "home",
    payload: {
      title: "Welcome to the demo",
      lede: "<p>Fresh bread <strong>every morning</strong>.</p>",
      live: true,
      status: "live",
      price: 12,
      tags: ["bakery", "local"],
      date: "2026-11-14",
      link: "https://example.com/menu",
    },
  },
  {
    type: "page",
    slug: "about",
    payload: { title: "About us", body: "A small bakery on the corner." },
  },
  {
    type: "page",
    slug: "team",
    payload: {
      title: "Team",
      team: [
        { _key: "ana", name: "Ana", role: "Baker" },
        { _key: "ben", name: "Ben", role: "Front of house" },
      ],
    },
  },
  {
    type: "page",
    slug: "crew",
    payload: {
      title: "Crew",
      crew: [
        { _key: "ana", name: "Ana", role: "Baker" },
        { _key: "ben", name: "Ben", role: "Front of house" },
        { _key: "cleo", name: "Cleo", role: "Pastry" },
        { _key: "dee", name: "Dee", role: "Deliveries" },
      ],
    },
  },
  {
    type: "page",
    slug: "stack",
    payload: {
      title: "Stack",
      stack: [
        { _key: "salt", title: "Salt flats", caption: "Before the tide, 05:40" },
        { _key: "harbour", title: "Harbour", caption: "The first ferry" },
        { _key: "kiln", title: "Kiln room", caption: "Forty hours at 1260 degrees" },
        { _key: "market", title: "Market", caption: "Saturday, stall nine" },
        { _key: "lisbon", title: "Lisbon", caption: "Graca, 18:00" },
      ],
    },
  },
  { type: "page", slug: "projects", payload: { title: "Projects", project_order: [...PROJECT_ORDER] } },
  ...Object.entries(PROJECT_CARDS).map(([slug, title]) => ({ type: "page", slug, payload: { title } })),
  {
    type: "page",
    slug: "gallery",
    payload: {
      title: "Gallery",
      hero: { id: SEEDED_MEDIA.hero, alt: "A sourdough loaf on a floured board" },
      card: { id: SEEDED_MEDIA.card, alt: "Cardamom buns cooling on a rack" },
    },
  },
  {
    type: "page",
    slug: "cover",
    payload: {
      title: "Cover",
      still: { id: SEEDED_MEDIA.hero, alt: "A sourdough loaf on a floured board" },
      // The demo media store's built-in loop (media-video.ts), served from public/video/.
      loop: { id: "loop", alt: "", decorative: true },
    },
  },
  { type: "settings", slug: "site", payload: { footer: "Demo Bakery Ltd" } },
];

// `anonymous` is nobody signed in; `cron` is the scheduler, which may only run publish-due.
export const ROLES = ["anonymous", "contributor", "editor", "owner", "cron"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  anonymous: "Visitor",
  contributor: "Contributor",
  editor: "Editor",
  owner: "Owner",
  cron: "Scheduler",
};

export const isRole = (value: unknown): value is Role => typeof value === "string" && ROLES.includes(value as Role);

const atom = (name: string, label: string) => ({ atom: name, label, family: name.split(".")[0] ?? name });

const catalogue: Catalogue = {
  atoms: [
    atom("pages.edit", "Change page copy as a draft"),
    atom("pages.publish", "Put page changes live"),
    atom("settings.manage", "Change site settings"),
    atom("owner.transfer", "Transfer ownership"),
  ],
  ownerReserved: ["owner.transfer"],
  ownerRoleId: "owner",
  roles: [
    { id: "owner", label: "Owner", line: "Everything", atoms: ["*"], builtin: true },
    { id: "editor", label: "Editor", line: "Edits and publishes pages", atoms: ["pages.*"], builtin: true },
    { id: "contributor", label: "Contributor", line: "Edits pages", atoms: ["pages.edit"], builtin: true },
    { id: "cron", label: "Scheduler", line: "Runs scheduled publishes", atoms: [], builtin: true },
  ],
};

const engine = createAccessEngine(catalogue);

export interface Session {
  role: Role;
  /** Resolved once per request, as a host would at sign-in. Null for nobody signed in. */
  atoms: ReadonlySet<string> | null;
  actor: string | undefined;
}

export function sessionFor(role: Role): Session {
  if (role === "anonymous") return { role, atoms: null, actor: undefined };
  return { role, atoms: engine.atomsOfRole(role), actor: `${ROLE_LABELS[role]} (demo)` };
}

/** True when the role may edit at least one document type, so `?edit=1` renders the editor. */
export function canEditAnything(session: Session): boolean {
  if (session.atoms === null) return false;
  return holds(session.atoms, "pages.edit") || holds(session.atoms, "settings.manage");
}

export const access = documentAccess({
  atomsOf: (locals) => (locals as Session | null)?.atoms ?? null,
  map: {
    page: { edit: "pages.edit", publish: "pages.publish" },
    story: { edit: "pages.edit", publish: "pages.publish" },
    settings: { edit: "settings.manage", publish: "settings.manage" },
  },
});
