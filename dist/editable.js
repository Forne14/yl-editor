import { isKeyId, parsePath } from "./path.js";
/**
 * The path of one item of the array at `base`: `base[_key=<id>]` when `item` is an object with an own string
 * `_key` that is a valid id (`[A-Za-z0-9_-]+`, not a forbidden name), else `base.<index>`. Prefer it when
 * rendering list items so a save still lands on the right item after a concurrent reorder (docs/paths.md).
 */
export function itemPath(base, item, index) {
    if (typeof item === "object" && item !== null && !Array.isArray(item) && Object.hasOwn(item, "_key")) {
        const key = item["_key"];
        if (isKeyId(key))
            return `${base}[_key=${key}]`;
    }
    return `${base}.${index}`;
}
function limit(value, name) {
    if (value === undefined)
        return undefined;
    if (!Number.isInteger(value) || value < 0)
        throw new RangeError(`${name} must be a whole number of 0 or more`);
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
export function editable(docKey) {
    const field = (path, type, attrs) => {
        if (docKey === undefined)
            return {};
        parsePath(path);
        const result = { "data-edit-field": `${docKey}:${path}`, "data-edit-type": type };
        if (attrs?.options !== undefined)
            result["data-edit-options"] = JSON.stringify(attrs.options);
        if (attrs?.label !== undefined)
            result["data-edit-label"] = attrs.label;
        if (attrs?.headings !== undefined && attrs.headings.length > 0)
            result["data-edit-headings"] = attrs.headings.join(" ");
        if (attrs?.accept !== undefined && attrs.accept.length > 0)
            result["data-edit-accept"] = attrs.accept.join(",");
        if (attrs?.maxBytes !== undefined) {
            if (!Number.isSafeInteger(attrs.maxBytes) || attrs.maxBytes <= 0)
                throw new RangeError("maxBytes must be a whole number of bytes above 0");
            result["data-edit-max-bytes"] = String(attrs.maxBytes);
        }
        return result;
    };
    const list = (path, attrs = {}) => {
        if (docKey === undefined)
            return {};
        parsePath(path);
        const min = limit(attrs.min, "min");
        const max = limit(attrs.max, "max");
        if (attrs.min !== undefined && attrs.max !== undefined && attrs.min > attrs.max)
            throw new RangeError("min must not be more than max");
        const result = { "data-edit-list": `${docKey}:${path}` };
        if (attrs.label !== undefined)
            result["data-edit-list-label"] = attrs.label;
        if (attrs.noun !== undefined)
            result["data-edit-list-noun"] = attrs.noun;
        if (attrs.plural !== undefined)
            result["data-edit-list-plural"] = attrs.plural;
        if (min !== undefined)
            result["data-edit-list-min"] = min;
        if (max !== undefined)
            result["data-edit-list-max"] = max;
        if (attrs.order !== undefined)
            result["data-edit-list-order"] = attrs.order;
        if (attrs.duplicate === true)
            result["data-edit-list-duplicate"] = "";
        if (attrs.itemLabel !== undefined)
            result["data-edit-list-item-label"] = attrs.itemLabel;
        if (attrs.keyBy === "value")
            result["data-edit-list-key-by"] = "value";
        if (attrs.layout === "stack")
            result["data-edit-list-layout"] = "stack";
        return result;
    };
    const item = (listPath, value, index, attrs = {}) => {
        if (docKey === undefined)
            return {};
        const path = itemPath(listPath, value, index);
        parsePath(path);
        const result = { "data-edit-item": `${docKey}:${path}` };
        if (typeof value === "string")
            result["data-edit-item-value"] = value;
        if (attrs.label !== undefined)
            result["data-edit-item-label"] = attrs.label;
        return result;
    };
    const itemFields = (listPath, value, index) => {
        const base = itemPath(listPath, value, index);
        return (name, type, attrs) => field(`${base}.${name}`, type, attrs);
    };
    const group = () => (docKey === undefined ? {} : { "data-edit-group": "" });
    return Object.assign(field, { list, item, itemFields, group });
}
//# sourceMappingURL=editable.js.map