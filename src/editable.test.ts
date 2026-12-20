import { expect, test } from "vitest";
import { editable, itemPath } from "./editable.ts";
import { getAt, parsePath } from "./path.ts";

test("renders nothing outside edit mode", () => expect(editable(undefined)("title", "text")).toEqual({}));
test("emits the addressing attributes in edit mode", () =>
  expect(editable("projects/scout")("parts.problem.body", "richtext")).toEqual({
    "data-edit-field": "projects/scout:parts.problem.body",
    "data-edit-type": "richtext",
  }));
test("refuses a malformed path even in edit mode", () =>
  expect(() => editable("projects/scout")("a..b", "text")).toThrow());
test("renders nothing outside edit mode even with attrs", () =>
  expect(editable(undefined)("title", "select", { options: ["a"], label: "Title" })).toEqual({}));
test("emits options as a JSON array and the label", () =>
  expect(editable("events/live")("kind", "select", { options: ["gig", "talk"], label: "Kind" })).toEqual({
    "data-edit-field": "events/live:kind",
    "data-edit-type": "select",
    "data-edit-options": '["gig","talk"]',
    "data-edit-label": "Kind",
  }));
test("omits attributes that were not given", () =>
  expect(Object.keys(editable("events/live")("title", "text", {}))).toEqual(["data-edit-field", "data-edit-type"]));
test("accepts a keyed path", () =>
  expect(editable("projects/scout")("sections[_key=a].items[_key=b].title", "text")).toEqual({
    "data-edit-field": "projects/scout:sections[_key=a].items[_key=b].title",
    "data-edit-type": "text",
  }));
test.each(["items[_key=a b].title", "items[_key=__proto__]", "__proto__[_key=a]"])("refuses keyed path %j", (p) =>
  expect(() => editable("projects/scout")(p, "text")).toThrow(),
);
test("itemPath uses the stable key when the item has one", () => {
  const doc = { items: [{ _key: "x" }, { _key: "abc", title: "T" }] };
  const path = `${itemPath("items", doc.items[1], 1)}.title`;
  expect(path).toBe("items[_key=abc].title");
  expect(getAt(doc, parsePath(path))).toBe("T");
});
test.each([
  ["a primitive", "s", 2],
  ["an object without _key", { title: "t" }, 2],
  ["a non-string _key", { _key: 7 }, 2],
  ["an invalid _key", { _key: "a b" }, 2],
  ["a forbidden _key", { _key: "__proto__" }, 2],
  ["null", null, 2],
])("itemPath falls back to the index for %s", (_name, item, index) =>
  expect(itemPath("items", item, index)).toBe("items.2"),
);
test("emits a rich text field's heading levels, and nothing for an empty list", () => {
  expect(editable("pages/home")("lede", "richtext", { headings: [2, 3] })["data-edit-headings"]).toBe("2 3");
  expect(editable("pages/home")("lede", "richtext", { headings: [] })).not.toHaveProperty("data-edit-headings");
});

test("list and item render nothing outside edit mode", () => {
  const edit = editable(undefined);
  expect(edit.list("artists", { label: "Artists", max: 6 })).toEqual({});
  expect(edit.item("artists", { _key: "a1" }, 0)).toEqual({});
});
test("list emits its address and only the attributes given", () =>
  expect(
    editable("artist/list").list("artists", {
      label: "Artists",
      noun: "artist",
      plural: "artists",
      min: 1,
      max: 6,
      order: "manual",
      duplicate: true,
      itemLabel: "name",
    }),
  ).toEqual({
    "data-edit-list": "artist/list:artists",
    "data-edit-list-label": "Artists",
    "data-edit-list-noun": "artist",
    "data-edit-list-plural": "artists",
    "data-edit-list-min": "1",
    "data-edit-list-max": "6",
    "data-edit-list-order": "manual",
    "data-edit-list-duplicate": "",
    "data-edit-list-item-label": "name",
  }));
test("list without attrs is just the address", () =>
  expect(editable("event/list").list("events")).toEqual({ "data-edit-list": "event/list:events" }));
test("item addresses a keyed item by its _key and an unkeyed one by index", () => {
  expect(editable("artist/list").item("artists", { _key: "a1b2" }, 3)).toEqual({
    "data-edit-item": "artist/list:artists[_key=a1b2]",
  });
  expect(editable("artist/list").item("artists", { name: "x" }, 3)).toEqual({
    "data-edit-item": "artist/list:artists.3",
  });
});
test("a value list opts in with keyBy; a list without it is unchanged", () => {
  expect(editable("settings").list("project_order", { label: "Projects", keyBy: "value" })).toEqual({
    "data-edit-list": "settings:project_order",
    "data-edit-list-label": "Projects",
    "data-edit-list-key-by": "value",
  });
  expect(editable("settings").list("project_order")).not.toHaveProperty("data-edit-list-key-by");
});
test("a stacked list declares its layout in markup; a list without one is unchanged (#83, R1)", () => {
  expect(editable("home").list("hero", { label: "Slides", layout: "stack" })).toEqual({
    "data-edit-list": "home:hero",
    "data-edit-list-label": "Slides",
    "data-edit-list-layout": "stack",
  });
  expect(editable("home").list("hero")).not.toHaveProperty("data-edit-list-layout");
  expect(editable(undefined).list("hero", { layout: "stack" })).toEqual({});
});
test("a string item keeps its index address and adds its value and label (#68, D1 and D4)", () => {
  expect(editable("settings").item("project_order", "projects/scout", 2, { label: "Scout" })).toEqual({
    "data-edit-item": "settings:project_order.2",
    "data-edit-item-value": "projects/scout",
    "data-edit-item-label": "Scout",
  });
  expect(editable("settings").item("project_order", "projects/scout", 2)).toEqual({
    "data-edit-item": "settings:project_order.2",
    "data-edit-item-value": "projects/scout",
  });
  expect(editable(undefined).item("project_order", "projects/scout", 2, { label: "Scout" })).toEqual({});
});
test("an item that isn't a string carries no value; a keyed one is addressed as before", () => {
  expect(editable("artist/list").item("artists", { _key: "a1" }, 0)).toEqual({
    "data-edit-item": "artist/list:artists[_key=a1]",
  });
  expect(editable("settings").item("counts", 3, 0)).toEqual({ "data-edit-item": "settings:counts.0" });
});
test("list refuses a malformed path and a bad limit", () => {
  expect(() => editable("artist/list").list("a..b")).toThrow();
  expect(() => editable("artist/list").list("artists", { min: 3, max: 2 })).toThrow();
  expect(() => editable("artist/list").list("artists", { max: -1 })).toThrow();
});

test("itemFields addresses an item's fields through the item, and renders nothing outside edit mode", () => {
  expect(editable("artist/list").itemFields("artists", { _key: "i3" }, 2)("name", "text")).toEqual({
    "data-edit-field": "artist/list:artists[_key=i3].name",
    "data-edit-type": "text",
  });
  expect(editable(undefined).itemFields("artists", { _key: "i3" }, 2)("name", "text")).toEqual({});
});

test("group marks a wrapper in edit mode and renders nothing outside it", () => {
  expect(editable("pages/home").group()).toEqual({ "data-edit-group": "" });
  expect(editable(undefined).group()).toEqual({});
});

test("a media field carries its accept and maxBytes hints", () =>
  expect(
    editable("pages/home")("hero", "media", { label: "Hero", accept: ["image/jpeg", ".heic"], maxBytes: 40_000_000 }),
  ).toEqual({
    "data-edit-field": "pages/home:hero",
    "data-edit-type": "media",
    "data-edit-label": "Hero",
    "data-edit-accept": "image/jpeg,.heic",
    "data-edit-max-bytes": "40000000",
  }));
test("an empty accept list sets no attribute", () =>
  expect(editable("pages/home")("hero", "media", { accept: [] })).not.toHaveProperty("data-edit-accept"));
test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60])("maxBytes %s is a RangeError", (maxBytes) =>
  expect(() => editable("pages/home")("hero", "media", { maxBytes })).toThrow(RangeError),
);
