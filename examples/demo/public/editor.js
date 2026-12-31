// The editor island, loaded only for signed-in editors. It imports the built chrome straight from dist/ (served at
// /pkg/) and reads its options from data-* attributes on <body>, so the page needs no inline script. The rich text
// widget comes bundled with TipTap from /richtext.js (see richtext-bundle.ts), unless the page asks for the fallback.
import { mountEditor } from "/pkg/chrome/index.js";

const { actorLabel, scheduling, richtext, mediaJobTimeout, seo } = document.body.dataset;
const widgets = richtext === "fallback" ? {} : { richtext: (await import("/richtext.js")).richTextWidget };
const lists = {
  "pages/team:team": { newItem: () => ({ name: "New member", role: "" }) },
  "pages/stack:stack": { newItem: () => ({ title: "New slide", caption: "" }) },
};
// `?mediaJobTimeout=` shortens the job poll's give-up, so a spec can reach "still processing" in seconds.
const media = mediaJobTimeout ? { jobTimeoutMs: Number(mediaJobTimeout) } : undefined;
// `?seo=1` adds the host's own SEO panel (#98) to the bar.
const panels = seo === "1" ? [(await import("/seo-panel.js")).seoPanel] : [];
const editor = mountEditor({ actorLabel, scheduling: scheduling === "1", widgets, lists, media, panels });

// Specs reach the handle through `window.demoEditor` and wait on `data-editor-ready` instead of sleeping.
window.demoEditor = editor;
editor.ready.then(
  () => {
    document.documentElement.dataset.editorReady = "true";
  },
  (error) => {
    document.documentElement.dataset.editorReady = "failed";
    console.error("[demo] editor failed to load", error);
  },
);
