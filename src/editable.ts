import { isKeyId, parsePath } from "./path.ts";

/** The one place the field-type union lives. */
export type EditFieldType = "text" | "richtext" | "media" | "select" | "number" | "url" | "date" | "tags" | "toggle";

/**
 * Optional extras the chrome reads: the choices for a `select`, a human label for the badge, and the heading levels a
 * `richtext` field allows (`data-edit-headings`; none by default).
 */
export interface EditableFieldAttrs {
  options?: readonly string[];
  label?: string;
  headings?: readonly (2 | 3)[];
  /** `media` only: the types the field takes (`image/*`, `image/png`, `.heic`), for an early refusal. */
  accept?: readonly string[];
  /** `media` only: the largest file in bytes, for an early refusal. The server decides. */
  maxBytes?: number;
}

/**
 * The path of one item of the array at `base`: `base[_key=<id>]` when `item` is an object with an own string
 * `_key` that is a valid id (`[A-Za-z0-9_-]+`, not a forbidden name), else `base.<index>`. Prefer it when
 * rendering list items so a save still lands on the right item after a concurrent reorder (docs/paths.md).
 */
export function itemPath(base: string, item: unknown, index: number): string {
  if (typeof item === "object" && item !== null && !Array.isArray(item) && Object.hasOwn(item, "_key")) {
    const key: unknown = (item as Record<string, unknown>)["_key"];
    if (isKeyId(key)) return `${base}[_key=${key}]`;
  }
  return `${base}.${index}`;
}

/**
 * What a list's chrome reads (see docs/chrome.md, "Lists"). `label` names the list in its tag, `noun` and `plural`
 * fill the button text and messages ("Add artist", "No artists yet"). `min` and `max` bound Add and Remove. `order`
 * is `"manual"` (Move up and Move down) or `"data"` (the host sorts, e.g. by date: no move buttons). `duplicate`
 * turns Duplicate on. `itemLabel` is the field name, relative to an item, whose text names the item in messages.
 */
export interface EditableListAttrs {
  label?: string;
  noun?: string;
  plural?: string;
  min?: number;
  max?: number;
  order?: "manual" | "data";
  duplicate?: boolean;
  itemLabel?: string;
  /**
   * `"value"`: a list of unique strings (document slugs), ordered by value (docs/chrome.md → Lists → Value lists). Its
   * items are named by `data-edit-item-value`; the chrome offers only the drag handle, Move up and Move down.
   */
  keyBy?: "value";
  /**
   * `"stack"`: the items are stacked in one box (a slideshow, a hero). The chrome draws one frame and one strip of
   * chips instead of per-item tools, and shows one item at a time while editing (docs/chrome.md → Lists → Stacked).
   */
  layout?: "stack";
}

/** What `item` takes besides the item: `label` names a value list's item in the chrome's labels and messages. */
export interface EditableItemAttrs {
  label?: string;
}

/** The attribute functions `editable` returns: one per field, plus `list` and `item` for keyed lists. */
export interface Editable {
  (path: string, type: EditFieldType, attrs?: EditableFieldAttrs): Record<string, string>;
  /** The list element's attributes. Its items are the elements carrying `item(...)`. */
  list(path: string, attrs?: EditableListAttrs): Record<string, string>;
  /**
   * The attributes of a wrapper whose plain fields the chrome draws as one dashed outline, with thin dashed lines
   * between the fields (docs/chrome.md, "Groups"). Nothing outside edit mode.
   */
  group(): Record<string, string>;
  /**
   * One item's attributes, addressed with `itemPath` so a keyed item survives a concurrent reorder. A string item also
   * carries its value (`data-edit-item-value`), which a value list (`keyBy: "value"`) orders by; `attrs.label` names it
   * (`data-edit-item-label`).
   */
  item(listPath: string, item: unknown, index: number, attrs?: EditableItemAttrs): Record<string, string>;
  /**
   * The field attributes for one item's fields, addressed through the item (`artists[_key=i3].name`), so an edit stays
   * with its item after an add, remove or move. A keyed item's field addressed by position leaves the list without
   * list actions.
   */
  itemFields(
    listPath: string,
    item: unknown,
    index: number,
  ): (name: string, type: EditFieldType, attrs?: EditableFieldAttrs) => Record<string, string>;
}

function limit(value: number | undefined, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < 0) throw new RangeError(`${name} must be a whole number of 0 or more`);
  return String(value);
}

/**
 * Addressing: `data-edit-field="<docKey>:<json.path>"`, where the path may use
 * stable-key segments (`items[_key=abc].title`, see docs/paths.md). Pass `undefined` outside edit mode so anonymous HTML
 * carries no editor attributes at all (spec §3.4).
 *
 * Call it once per document and spread the result on each field. For a visitor pass `undefined` and every call returns
 * `{}`, so the page carries no editor markup.
 *
 * @example
 * ```ts
 * import { editable } from "@yl/editor";
 *
 * const field = editable(editing ? "pages/home" : undefined);
 * `<h1${attributes(field("title", "text", { label: "Heading" }))}>${escapeHtml(title)}</h1>`;
 * ```
 * @see docs/chrome.md → `editable(docKey)(path, type, attrs?)`
 */
export function editable(docKey: string | undefined): Editable {
  const field = (path: string, type: EditFieldType, attrs?: EditableFieldAttrs): Record<string, string> => {
    if (docKey === undefined) return {};
    parsePath(path);
    const result: Record<string, string> = { "data-edit-field": `${docKey}:${path}`, "data-edit-type": type };
    if (attrs?.options !== undefined) result["data-edit-options"] = JSON.stringify(attrs.options);
    if (attrs?.label !== undefined) result["data-edit-label"] = attrs.label;
    if (attrs?.headings !== undefined && attrs.headings.length > 0)
      result["data-edit-headings"] = attrs.headings.join(" ");
    if (attrs?.accept !== undefined && attrs.accept.length > 0) result["data-edit-accept"] = attrs.accept.join(",");
    if (attrs?.maxBytes !== undefined) {
      if (!Number.isSafeInteger(attrs.maxBytes) || attrs.maxBytes <= 0)
        throw new RangeError("maxBytes must be a whole number of bytes above 0");
      result["data-edit-max-bytes"] = String(attrs.maxBytes);
    }
    return result;
  };
  const list = (path: string, attrs: EditableListAttrs = {}): Record<string, string> => {
    if (docKey === undefined) return {};
    parsePath(path);
    const min = limit(attrs.min, "min");
    const max = limit(attrs.max, "max");
    if (attrs.min !== undefined && attrs.max !== undefined && attrs.min > attrs.max)
      throw new RangeError("min must not be more than max");
    const result: Record<string, string> = { "data-edit-list": `${docKey}:${path}` };
    if (attrs.label !== undefined) result["data-edit-list-label"] = attrs.label;
    if (attrs.noun !== undefined) result["data-edit-list-noun"] = attrs.noun;
    if (attrs.plural !== undefined) result["data-edit-list-plural"] = attrs.plural;
    if (min !== undefined) result["data-edit-list-min"] = min;
    if (max !== undefined) result["data-edit-list-max"] = max;
    if (attrs.order !== undefined) result["data-edit-list-order"] = attrs.order;
    if (attrs.duplicate === true) result["data-edit-list-duplicate"] = "";
    if (attrs.itemLabel !== undefined) result["data-edit-list-item-label"] = attrs.itemLabel;
    if (attrs.keyBy === "value") result["data-edit-list-key-by"] = "value";
    if (attrs.layout === "stack") result["data-edit-list-layout"] = "stack";
    return result;
  };
  const item = (
    listPath: string,
    value: unknown,
    index: number,
    attrs: EditableItemAttrs = {},
  ): Record<string, string> => {
    if (docKey === undefined) return {};
    const path = itemPath(listPath, value, index);
    parsePath(path);
    const result: Record<string, string> = { "data-edit-item": `${docKey}:${path}` };
    if (typeof value === "string") result["data-edit-item-value"] = value;
    if (attrs.label !== undefined) result["data-edit-item-label"] = attrs.label;
    return result;
  };
  const itemFields = (listPath: string, value: unknown, index: number) => {
    const base = itemPath(listPath, value, index);
    return (name: string, type: EditFieldType, attrs?: EditableFieldAttrs) => field(`${base}.${name}`, type, attrs);
  };
  const group = (): Record<string, string> => (docKey === undefined ? {} : { "data-edit-group": "" });
  return Object.assign(field, { list, item, itemFields, group });
}
