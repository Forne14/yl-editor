// The demo's own SEO panel (#98), on with `?seo=1`, as a host would write one: it edits two fields of `pages/about`
// that the page doesn't show, and the About heading that it does. It reads with `api.document` and saves what the
// editor changed with `writeField` or `writeFields`, `basedOn` the version it read. A refused save keeps the text; after
// a conflict it reads again and says what is stored now, so that saving again is a choice. DOM APIs only (strict CSP).
const KEY = "pages/about";
const FIELDS = [
  { path: "title", label: "Page heading", control: "input" },
  { path: "seoTitle", label: "SEO title", control: "input" },
  { path: "seoDescription", label: "SEO description", control: "textarea" },
];

const make = (name, attributes = {}, text = "") => {
  const node = document.createElement(name);
  for (const [attribute, value] of Object.entries(attributes)) node.setAttribute(attribute, value);
  node.textContent = text;
  return node;
};

export const seoPanel = {
  id: "seo",
  label: "SEO",
  mount(root, api) {
    const form = make("form", { class: "seo-panel" });
    const rows = FIELDS.map(({ path, label, control }) => {
      const id = `seo-panel-${path}`;
      // Read-only rather than disabled until the values arrive, so the sheet can focus the first one.
      const input = make(control, { id, class: "cms-input", readonly: "" });
      const hint = make("p", { id: `${id}-stored`, class: "cms-muted seo-panel__stored" });
      hint.hidden = true;
      const row = make("div", { class: "seo-panel__row" });
      row.append(make("label", { for: id }, label), input, hint);
      form.append(row);
      return { path, input, hint, read: "" };
    });
    const save = make("button", { type: "submit", class: "cms-btn cms-btn--primary" }, "Save SEO");
    const problem = make("p", { class: "cms-error", role: "alert" });
    form.append(save, problem);
    root.append(form);

    let version;
    let saving = false;

    /** Takes the document as the editor holds it. A text the editor has changed stays in its control. */
    const read = async ({ sayStored = false } = {}) => {
      const stored = await api.document(KEY);
      for (const row of rows) {
        const value = String(stored.payload[row.path] ?? "");
        const changedElsewhere = value !== row.read;
        if (row.input.value === row.read) row.input.value = value;
        row.read = value;
        row.hint.hidden = !(sayStored && changedElsewhere && row.input.value !== value);
        row.hint.textContent = row.hint.hidden ? "" : `Saved now: ${value}`;
        if (row.hint.hidden) row.input.removeAttribute("aria-describedby");
        else row.input.setAttribute("aria-describedby", row.hint.id);
        row.input.readOnly = false;
      }
      version = stored.version;
    };
    const readFailed = (error) => {
      problem.textContent = `Couldn't read the page: ${error.message}`;
    };

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (saving || version === undefined) return;
      const entries = rows
        .filter((row) => row.input.value !== row.read)
        .map((row) => ({ row, path: row.path, value: row.input.value }));
      if (entries.length === 0) return;
      saving = true;
      problem.textContent = "";
      // Not `disabled`, which would drop the focus of a keyboard user who pressed it.
      save.setAttribute("aria-disabled", "true");
      try {
        const [first] = entries;
        if (entries.length === 1) await api.writeField(KEY, first.path, first.value, { basedOn: version });
        else {
          const written = entries.map(({ path, value }) => ({ path, value }));
          await api.writeFields(KEY, written, { basedOn: version });
        }
        for (const { row, value } of entries) row.read = value;
        await read().catch(readFailed);
      } catch (error) {
        // The bar says why, but for a call refused before it was sent. The controls keep the text.
        if (error.code === "not_found" || error.code === "bad_request") problem.textContent = error.message;
        if (error.code === "conflict") await read({ sayStored: true }).catch(readFailed);
      } finally {
        saving = false;
        save.removeAttribute("aria-disabled");
      }
    });

    read().catch(readFailed);
    return { destroy: () => form.remove() };
  },
};
