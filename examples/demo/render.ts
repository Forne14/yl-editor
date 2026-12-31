// Server-side rendering of the demo page. Visitors get the published view and no editor markup; editors get the
// draft view, `editable()` attributes on every field and the island.
import { editable, type MediaRender, type StoredDocument } from "@yl/editor";
import {
  INERT_PROJECT,
  PROJECT_CARDS,
  PROJECTS_DOC,
  ROLE_LABELS,
  STATUS_OPTIONS,
  STORY_DOC,
  COVER_DOC,
  type Session,
} from "./content.ts";

/** The accept list the video fields give, as a hint for an early refusal. */
export const VIDEO_ACCEPT = ["video/mp4", "video/webm"];

export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

const attributes = (record: Record<string, string>): string =>
  Object.entries(record)
    .map(([name, value]) => ` ${name}="${escapeHtml(value)}"`)
    .join("");

const payloadOf = (document: StoredDocument | null): Record<string, unknown> => {
  const payload = document?.payload;
  return typeof payload === "object" && payload !== null && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : {};
};

const text = (value: unknown): string =>
  typeof value === "string" ? value : value === undefined || value === null ? "" : JSON.stringify(value);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-11-14" as "14 Nov 2026", so a test can prove the date widget opens from the stored value, not this text. */
export function formatDate(value: unknown): string {
  if (typeof value !== "string") return "";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const month = MONTHS[Number(match[2]) - 1];
  return month ? `${Number(match[3])} ${month} ${match[1]}` : value;
}

export interface PageDocuments {
  home: StoredDocument | null;
  about: StoredDocument | null;
  /** Rendered only with `lists`, so the specs that walk the whole page see the page they expect. */
  team?: StoredDocument | null;
  /** Rendered only with `rowlist`. */
  crew?: StoredDocument | null;
  /** Rendered only with `stack`. */
  stack?: StoredDocument | null;
  /** Rendered only with `valuelist`: the document that stores the order, and each card's document by slug. */
  projects?: StoredDocument | null;
  cards?: Readonly<Record<string, StoredDocument | null>>;
  /** Rendered only with `media`. */
  gallery?: StoredDocument | null;
  /** Rendered only with `video`. */
  cover?: StoredDocument | null;
  /** Rendered only with `publishrule`. */
  story?: StoredDocument | null;
  settings: StoredDocument | null;
}

export interface RenderOptions {
  session: Session;
  /** Render the editor: editable attributes, the stylesheet and the island. */
  editing: boolean;
  scheduling: boolean;
  /** Render the `pages/team` keyed list (`?lists=1`). */
  lists?: boolean;
  /** Render the `pages/crew` keyed list, laid out as a row that wraps into a grid (`?rowlist=1`). */
  rowlist?: boolean;
  /**
   * Render the `pages/stack` hero (`?stack=1`): five slides stacked in one full-bleed `overflow: hidden` box, a keyed
   * list declared `layout: "stack"`. The editor markup follows docs/chrome.md → Lists: every slide is
   * rendered paintable and not `inert` (no `display: none`, `opacity: 0`, `visibility: hidden`), the first on top by
   * the host's own CSS, and no autoplay or slide navigation runs. The chrome hides the slides that aren't current.
   */
  stack?: boolean;
  /** With `stack`, render the hero twice (`?stack=2`): a host that breaks D9. The chrome dresses the first copy and warns. */
  stackTwice?: boolean;
  /** Render the project cards, a value list ordered by `pages/projects:project_order` (`?valuelist=1`). */
  valuelist?: boolean;
  /** Leave the pinned lead card (Lantern) out of the value list, so its first card is one the chrome orders (`?nolead=1`). */
  nolead?: boolean;
  /** Wrap the hero and the facts in field groups (`?groups=1`). */
  groups?: boolean;
  /** Leave `richtext` to the default widget, the plain-text fallback, instead of `@yl/editor/richtext`. */
  richtextFallback?: boolean;
  /** Link `examples/themes/<theme>.css` right after chrome.css, only when editing (`?theme=editorial`). */
  theme?: "editorial";
  /** Render the `pages/gallery` media fields and the footer logo (`?media=1`). */
  media?: boolean;
  /** Render the `pages/cover` video fields: a still under a loop, and a wrapper of an empty video (`?video=1`). */
  video?: boolean;
  /** Render the `stories/atlas` fields its publish rule needs (all but the category), with its credits when it has any (`?publishrule=1`). */
  publishrule?: boolean;
  /** Add the host's SEO panel to the bar (`?seo=1`). */
  seo?: boolean;
  /** The renders of the media ids on the page, resolved by the store at page render. */
  renders?: ReadonlyMap<string, MediaRender>;
  /** `mountEditor({ media: { jobTimeoutMs } })` (`?mediaJobTimeout=`), so a spec can reach the give-up. */
  mediaJobTimeoutMs?: number;
  /** The hero's maxBytes hint instead of HERO_MAX_BYTES (`?heroMaxBytes=`, for specs that need a large body). */
  heroMaxBytes?: number;
}

/** The accept list and limit the hero field gives, as hints for an early refusal. The server decides. */
export const HERO_ACCEPT = ["image/jpeg", "image/png", "image/webp", "image/avif", "image/heic"];
export const HERO_MAX_BYTES = 8_000_000;

/** A stored media value's render, or undefined when it has none (no value, or an id the store doesn't know). */
function mediaOf(value: unknown, renders: ReadonlyMap<string, MediaRender> | undefined) {
  if (typeof value !== "object" || value === null) return undefined;
  const { id, alt } = value as { id?: unknown; alt?: unknown };
  const render = typeof id === "string" ? renders?.get(id) : undefined;
  return render ? { render, alt: typeof alt === "string" ? alt : "" } : undefined;
}

/** `src`, `srcset`, `alt`, `width` and `height` for an `<img>`, from a render. */
function imageAttributes(media: { render: MediaRender; alt: string }): Record<string, string> {
  const { render, alt } = media;
  return {
    src: render.src,
    ...(render.srcset ? { srcset: render.srcset } : {}),
    alt,
    width: String(render.width),
    height: String(render.height),
  };
}

export function renderPage(documents: PageDocuments, options: RenderOptions): string {
  const { editing } = options;
  const homeField = editable(editing ? "pages/home" : undefined);
  const groupAttributes = options.groups ? attributes(homeField.group()) : "";
  const aboutField = editable(editing ? "pages/about" : undefined);
  const settingsField = editable(editing ? "settings/site" : undefined);
  const home = payloadOf(documents.home);
  const about = payloadOf(documents.about);
  const settings = payloadOf(documents.settings);
  const tags = Array.isArray(home["tags"]) ? home["tags"].map(text) : [];
  const teamField = editable(editing ? "pages/team" : undefined);
  const teamPayload = payloadOf(documents.team ?? null);
  const team = Array.isArray(teamPayload["team"]) ? (teamPayload["team"] as unknown[]) : [];
  const teamItems = team
    .map((member, index) => {
      const record = typeof member === "object" && member !== null ? (member as Record<string, unknown>) : {};
      const memberField = teamField.itemFields("team", member, index);
      return `<li class="team__member"${attributes(teamField.item("team", member, index))}><span class="team__name"${attributes(memberField("name", "text", { label: "Name" }))}>${escapeHtml(text(record["name"]))}</span><span class="team__role"${attributes(memberField("role", "text", { label: "Role" }))}>${escapeHtml(text(record["role"]))}</span></li>`;
    })
    .join("");
  const teamList = teamField.list("team", {
    label: "Team",
    noun: "member",
    plural: "members",
    max: 4,
    duplicate: true,
    itemLabel: "name",
  });

  const crewField = editable(editing ? "pages/crew" : undefined);
  const crewPayload = payloadOf(documents.crew ?? null);
  const crew = Array.isArray(crewPayload["crew"]) ? (crewPayload["crew"] as unknown[]) : [];
  const crewItems = crew
    .map((member, index) => {
      const record = typeof member === "object" && member !== null ? (member as Record<string, unknown>) : {};
      const memberField = crewField.itemFields("crew", member, index);
      return `<li class="crew__member"${attributes(crewField.item("crew", member, index))}><span class="crew__name"${attributes(memberField("name", "text", { label: "Name" }))}>${escapeHtml(text(record["name"]))}</span><span class="crew__role"${attributes(memberField("role", "text", { label: "Role" }))}>${escapeHtml(text(record["role"]))}</span></li>`;
    })
    .join("");
  const crewList = crewField.list("crew", {
    label: "Crew",
    noun: "member",
    plural: "members",
    max: 6,
    duplicate: true,
    itemLabel: "name",
  });

  const stackField = editable(editing ? "pages/stack" : undefined);
  const stackPayload = payloadOf(documents.stack ?? null);
  const slides = Array.isArray(stackPayload["stack"]) ? (stackPayload["stack"] as unknown[]) : [];
  const slideItems = slides
    .map((slide, index) => {
      const record = typeof slide === "object" && slide !== null ? (slide as Record<string, unknown>) : {};
      const slideField = stackField.itemFields("stack", slide, index);
      return `<li class="stack-hero__slide"${attributes(stackField.item("stack", slide, index))}><h2 class="stack-hero__title"${attributes(slideField("title", "text", { label: "Title" }))}>${escapeHtml(text(record["title"]))}</h2><p class="stack-hero__caption"${attributes(slideField("caption", "text", { label: "Caption" }))}>${escapeHtml(text(record["caption"]))}</p></li>`;
    })
    .join("");
  const slideList = stackField.list("stack", {
    label: "Slides",
    noun: "slide",
    plural: "slides",
    max: 8,
    duplicate: true,
    itemLabel: "title",
    layout: "stack",
  });

  const projectsField = editable(editing ? PROJECTS_DOC : undefined);
  const storedOrder = payloadOf(documents.projects ?? null)["project_order"];
  const order = Array.isArray(storedOrder)
    ? storedOrder.filter((value): value is string => typeof value === "string")
    : [];
  // The host's order, as a portfolio renders it: stored cards in stored order, then the cards not stored yet.
  const storedSlugs = order.map((value) => value.replace(/^pages\//, "")).filter((slug) => slug in PROJECT_CARDS);
  const unstoredSlugs = Object.keys(PROJECT_CARDS).filter((slug) => !storedSlugs.includes(slug));
  const projectCard = (slug: string, stored: boolean) => {
    const cardField = editable(editing ? `pages/${slug}` : undefined);
    const title = text(payloadOf(documents.cards?.[slug] ?? null)["title"]);
    const itemAttributes = stored
      ? attributes(
          projectsField.item("project_order", `pages/${slug}`, order.indexOf(`pages/${slug}`), { label: title }),
        )
      : "";
    const inert = slug === INERT_PROJECT ? " inert" : "";
    return `<article class="project" id="project-${slug}"${itemAttributes}${inert}><h3 class="project__title"${attributes(cardField("title", "text", { label: `${title} title` }))}>${escapeHtml(title)}</h3></article>`;
  };
  // The host's pinned lead, first in the grid as a portfolio pins one: its own markup, with no `edit.item`, so the
  // chrome never orders it, and the bands of the cards beside it stop short of it.
  const leadCard = `<article class="project project--lead" id="project-lantern"><h3 class="project__title">Lantern</h3></article>`;
  const projectCards = [
    ...(options.nolead ? [] : [leadCard]),
    ...storedSlugs.map((slug) => projectCard(slug, true)),
    ...unstoredSlugs.map((slug) => projectCard(slug, false)),
  ].join("");
  const projectList = projectsField.list("project_order", { label: "Projects", noun: "project", keyBy: "value" });

  const storyField = editable(editing ? STORY_DOC : undefined);
  const story = payloadOf(documents.story ?? null);
  const cover =
    typeof story["cover"] === "object" && story["cover"] !== null ? (story["cover"] as Record<string, unknown>) : {};
  const galleryField = editable(editing ? "pages/gallery" : undefined);
  const gallery = payloadOf(documents.gallery ?? null);
  const hero = mediaOf(gallery["hero"], options.renders);
  const card = mediaOf(gallery["card"], options.renders);
  const logo = mediaOf(settings["logo"], options.renders);
  // A wrapper, so the hero can be emptied: Remove empties it, and an empty one shows data-cms-empty while editing.
  const heroHtml = `<figure class="gallery__hero"><div class="gallery__frame" id="gallery-hero"${attributes(
    galleryField("hero", "media", {
      label: "Hero image",
      accept: HERO_ACCEPT,
      maxBytes: options.heroMaxBytes ?? HERO_MAX_BYTES,
    }),
  )}>${hero ? `<img${attributes(imageAttributes(hero))}>` : ""}</div></figure>`;
  // The <img> itself: it can't be emptied, so it has no Remove.
  const cardHtml = `<img class="gallery__card" id="gallery-card"${attributes({
    ...galleryField("card", "media", { label: "Card image" }),
    ...(card ? imageAttributes(card) : { alt: "" }),
  })}>`;
  // Only a story that has credits shows them, as the team is shown: a column of people, name and role.
  const credits = Array.isArray(story["credits"]) ? (story["credits"] as unknown[]) : undefined;
  const creditItems = (credits ?? [])
    .map((person, index) => {
      const record = typeof person === "object" && person !== null ? (person as Record<string, unknown>) : {};
      const personField = storyField.itemFields("credits", person, index);
      return `<li class="team__member"${attributes(storyField.item("credits", person, index))}><span class="credit__name"${attributes(personField("name", "text", { label: "Name" }))}>${escapeHtml(text(record["name"]))}</span><span class="credit__role"${attributes(personField("role", "text", { label: "Role" }))}>${escapeHtml(text(record["role"]))}</span></li>`;
    })
    .join("");
  const creditList = storyField.list("credits", {
    label: "Credits",
    noun: "person",
    plural: "people",
    itemLabel: "name",
  });
  const coverField = editable(editing ? COVER_DOC : undefined);
  const coverDoc = payloadOf(documents.cover ?? null);
  const still = mediaOf(coverDoc["still"], options.renders);
  const loop = mediaOf(coverDoc["loop"], options.renders);
  const clip = mediaOf(coverDoc["clip"], options.renders);
  // A video's sources and poster from its render, as a host would write them: each source holds one URL.
  const videoInner = (media: ReturnType<typeof mediaOf>) =>
    media?.render.kind === "video"
      ? (media.render.sources ?? [{ type: "", srcset: media.render.src }])
          .map(
            (source) => `<source${attributes({ src: source.srcset, ...(source.type ? { type: source.type } : {}) })}>`,
          )
          .join("")
      : "";
  const posterOf = (media: ReturnType<typeof mediaOf>): Record<string, string> =>
    media?.render.kind === "video" && media.render.poster ? { poster: media.render.poster } : {};
  const loopFlags = { autoplay: "", muted: "", loop: "", playsinline: "" };
  // The still and the loop share one box; the loop is on top, so it takes the click and the still is reached by Tab.
  const coverHtml = `<div class="cover" id="cover">
          <img class="cover__still" id="cover-still"${attributes({
            ...coverField("still", "media", { label: "Cover still" }),
            ...(still ? imageAttributes(still) : { alt: "" }),
          })}>
          <video class="cover__loop" id="cover-loop"${attributes({
            ...coverField("loop", "media", { label: "Cover loop", accept: VIDEO_ACCEPT }),
            ...posterOf(loop),
            ...loopFlags,
          })}>${videoInner(loop)}</video>
        </div>
        <div class="cover__clip" id="cover-clip"${attributes(
          coverField("clip", "media", { label: "Clip", accept: VIDEO_ACCEPT }),
        )}><video${attributes({ class: "cover__clip-video", ...posterOf(clip), ...loopFlags })}>${videoInner(clip)}</video></div>`;

  const logoHtml = `<div class="footer__logo" id="site-logo"${attributes(
    settingsField("logo", "media", { label: "Logo" }),
  )}>${logo ? `<img${attributes(imageAttributes(logo))}>` : ""}</div>`;

  // The host's own drop zone, file input and a page image outside any field (host-tools.js): the editor's drop guard
  // must leave the first two working, and a drag of the image onto a field must do nothing.
  const hostToolsHtml = `<div class="host-tools" aria-label="Host tools" role="group">
          <img class="host-tools__thumb" id="host-thumb" src="/favicon.svg" alt="Demo Bakery logo" width="48" height="48">
          <div class="host-tools__zone" id="host-drop">Host drop zone</div>
          <div class="host-tools__zone" id="host-draggable" draggable="true">Host draggable, no data</div>
          <label class="host-tools__file">Host file <input type="file" id="host-file"></label>
          <output id="host-result"></output>
        </div>`;

  const head = [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<title>Demo Bakery</title>`,
    `<link rel="icon" href="/favicon.svg" type="image/svg+xml">`,
    `<link rel="stylesheet" href="/site.css">`,
    ...(editing
      ? [
          `<link rel="stylesheet" href="/pkg/chrome/chrome.css">`,
          ...(options.theme === "editorial" ? [`<link rel="stylesheet" href="/themes/editorial.css">`] : []),
          `<script type="module" src="/editor.js"></script>`,
        ]
      : []),
    ...(options.media ? [`<script type="module" src="/host-tools.js"></script>`] : []),
  ].join("\n    ");

  const bodyAttributes = editing
    ? attributes({
        "data-actor-label": `Editing as ${ROLE_LABELS[options.session.role]}`,
        ...(options.scheduling ? { "data-scheduling": "1" } : {}),
        ...(options.richtextFallback ? { "data-richtext": "fallback" } : {}),
        ...(options.seo ? { "data-seo": "1" } : {}),
        ...(options.mediaJobTimeoutMs !== undefined
          ? { "data-media-job-timeout": String(options.mediaJobTimeoutMs) }
          : {}),
      })
    : "";

  return `<!doctype html>
<html lang="en">
  <head>
    ${head}
  </head>
  <body${bodyAttributes}>
    <main class="page">
      <section class="hero" aria-labelledby="home-title"${groupAttributes}>
        <h1 id="home-title"${attributes(homeField("title", "text", { label: "Heading" }))}>${escapeHtml(text(home["title"]))}</h1>
        <div class="lede"${attributes(homeField("lede", "richtext", { label: "Lede", headings: [2, 3] }))}>${text(home["lede"])}</div>
      </section>
      <dl class="facts"${groupAttributes}>
        <dt>Open</dt>
        <dd id="home-live"${attributes(homeField("live", "toggle", { label: "Open" }))}>${home["live"] === true ? "Live" : "Off"}</dd>
        <dt>Status</dt>
        <dd id="home-status"${attributes(homeField("status", "select", { label: "Status", options: STATUS_OPTIONS }))}>${escapeHtml(text(home["status"]))}</dd>
        <dt>Price</dt>
        <dd id="home-price"${attributes(homeField("price", "number", { label: "Price" }))}>${escapeHtml(text(home["price"]))}</dd>
        <dt>Tags</dt>
        <dd id="home-tags"${attributes(homeField("tags", "tags", { label: "Tags" }))}>${escapeHtml(tags.join(", "))}</dd>
        <dt>Next bake</dt>
        <dd id="home-date"${attributes(homeField("date", "date", { label: "Next bake" }))}>${escapeHtml(formatDate(home["date"]))}</dd>
        <dt>Menu</dt>
        <dd id="home-link"${attributes(homeField("link", "url", { label: "Menu link" }))}>${escapeHtml(text(home["link"]))}</dd>
      </dl>
      <section class="about" aria-labelledby="about-title">
        <h2 id="about-title"${attributes(aboutField("title", "text", { label: "About heading" }))}>${escapeHtml(text(about["title"]))}</h2>
        <p id="about-body"${attributes(aboutField("body", "text", { label: "About text" }))}>${escapeHtml(text(about["body"]))}</p>
      </section>${
        options.lists
          ? `
      <section class="team-section" aria-label="Team">
        <ul class="team" id="team-list"${attributes(teamList)}>${teamItems}</ul>
      </section>`
          : ""
      }${
        options.rowlist
          ? `
      <section class="crew-section" aria-label="Crew">
        <ul class="crew" id="crew-list"${attributes(crewList)}>${crewItems}</ul>
      </section>`
          : ""
      }${
        options.stack
          ? `
      <section class="stack-hero" aria-label="Slides">
        <ul class="stack-hero__slides" id="hero-list"${attributes(slideList)}>${slideItems}</ul>
      </section>${
        options.stackTwice
          ? `
      <section class="stack-hero" aria-label="Slides, again">
        <ul class="stack-hero__slides" id="hero-list-2"${attributes(slideList)}>${slideItems}</ul>
      </section>`
          : ""
      }`
          : ""
      }${
        options.valuelist
          ? `
      <section class="projects-section" aria-label="Projects">
        <div class="projects" id="project-list"${attributes(projectList)}>${projectCards}</div>
      </section>`
          : ""
      }${
        options.media
          ? `
      <section class="gallery" aria-labelledby="gallery-title">
        <h2 id="gallery-title"${attributes(galleryField("title", "text", { label: "Gallery heading" }))}>${escapeHtml(text(gallery["title"]))}</h2>
        ${heroHtml}
        ${cardHtml}
        ${hostToolsHtml}
      </section>`
          : ""
      }${
        options.video
          ? `
      <section class="cover-section" aria-labelledby="cover-title">
        <h2 id="cover-title"${attributes(coverField("title", "text", { label: "Cover heading" }))}>${escapeHtml(text(coverDoc["title"]))}</h2>
        ${coverHtml}
      </section>`
          : ""
      }${
        options.publishrule
          ? `
      <section class="story" aria-labelledby="story-title">
        <h2 id="story-title"${attributes(storyField("title", "text", { label: "Story heading" }))}>${escapeHtml(text(story["title"]))}</h2>
        <p id="story-desktop"${attributes(storyField("cover.desktop", "text", { label: "Desktop image" }))}>${escapeHtml(text(cover["desktop"]))}</p>
        <p id="story-phone"${attributes(storyField("cover.phone", "text", { label: "Phone image" }))}>${escapeHtml(text(cover["phone"]))}</p>${
          credits
            ? `
        <ul class="team" id="story-credits"${attributes(creditList)}>${creditItems}</ul>`
            : ""
        }
      </section>`
          : ""
      }
    </main>
    <footer class="footer">${options.media ? `\n      ${logoHtml}` : ""}
      <p id="site-footer"${attributes(settingsField("footer", "text", { label: "Footer" }))}>${escapeHtml(text(settings["footer"]))}</p>
    </footer>
  </body>
</html>
`;
}

/** A page whose inline `style` attribute the CSP refuses: the guard's own detection test loads it. */
export const cspViolationPage = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>CSP violation</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  </head>
  <body>
    <p id="styled" style="color: red">This inline style must be refused.</p>
  </body>
</html>
`;

/** A page whose script logs a console error and then throws, for the guard's detection test. */
export const consoleErrorPage = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>Console error</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml">
    <script type="module" src="/__test/console-error.js"></script>
  </head>
  <body>
    <p>Logs an error.</p>
  </body>
</html>
`;

export const consoleErrorScript = `console.error("demo console error");
setTimeout(() => {
  throw new Error("demo page error");
});
`;
