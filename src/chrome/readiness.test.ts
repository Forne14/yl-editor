// @vitest-environment happy-dom
// How a check's issue paths reach page fields (host contract 1 on the board, ruled in review round 1): exact path, then
// the nearest field above, keyed or indexed; else every field under the issue's path, in page order; hidden subtrees off
// the page, a publisher without edit access locked out. Markup decides, never layout.
import { expect, test } from "vitest";
import { scanFields } from "./fields.ts";
import { marksOf, resolveIssues } from "./readiness.ts";

const page = (html: string) => {
  document.body.innerHTML = html;
  return scanFields(document.body);
};
const issue = (...path: (string | number)[]) => ({ path, message: `missing ${path.join(".")}` });

test("an issue reaches the field with its exact path", () => {
  const fields = page(`<i data-edit-field="a/b:cover.desktop"></i>`);
  expect(resolveIssues("a/b", [issue("cover", "desktop")], fields, {}, true, true)).toEqual([
    { message: "missing cover.desktop", status: "field", path: "cover.desktop", paths: ["cover.desktop"] },
  ]);
});

test("an issue below a field reaches the nearest field above it", () => {
  const fields = page(`<i data-edit-field="a/b:cover"></i>`);
  expect(resolveIssues("a/b", [issue("cover", "desktop")], fields, {}, true, true)[0]).toMatchObject({ path: "cover" });
});

test("an issue with no field at or above it reaches every field under it, the first in page order first", () => {
  const fields = page(
    `<i data-edit-field="a/b:cover.desktop"></i><i data-edit-field="a/b:covers.x"></i><i data-edit-field="a/b:cover.phone"></i>`,
  );
  // The records' own order is not the page's: a swap appends the fields it brings in.
  expect(resolveIssues("a/b", [issue("cover")], [...fields].reverse(), {}, true, true)).toEqual([
    { message: "missing cover", status: "field", path: "cover.desktop", paths: ["cover.desktop", "cover.phone"] },
  ]);
});

test("a field at or above the issue wins over the fields under it", () => {
  const fields = page(`<i data-edit-field="a/b:cover.desktop"></i><i data-edit-field="a/b:cover"></i>`);
  expect(resolveIssues("a/b", [issue("cover")], fields, {}, true, true)[0]).toMatchObject({
    path: "cover",
    paths: ["cover"],
  });
});

test("an issue on a list item reaches the item's fields under it, keyed or indexed, and no other item's", () => {
  const payload = { team: [{ _key: "ana" }, { _key: "bo" }] };
  const fields = page(
    `<i data-edit-field="a/b:team[_key=ana].photo"></i><i data-edit-field="a/b:team[_key=bo].photo"></i><i data-edit-field="a/b:team[_key=ana].name"></i>`,
  );
  expect(resolveIssues("a/b", [issue("team", 0)], fields, payload, true, true)[0]).toMatchObject({
    status: "field",
    paths: ["team[_key=ana].photo", "team[_key=ana].name"],
  });
});

test("an index in the issue reaches a keyed item field, and an indexed one", () => {
  const payload = { team: [{ _key: "ana" }, {}] };
  const fields = page(`<i data-edit-field="a/b:team[_key=ana].photo"></i><i data-edit-field="a/b:team.1.photo"></i>`);
  const [first, second] = resolveIssues(
    "a/b",
    [issue("team", 0, "photo"), issue("team", 1, "photo")],
    fields,
    payload,
    true,
    true,
  );
  expect(first).toMatchObject({ status: "field", path: "team[_key=ana].photo" });
  expect(second).toMatchObject({ status: "field", path: "team.1.photo" });
});

test("no field, another document's field, or a hidden or inert subtree is off the page", () => {
  const fields = page(
    `<i data-edit-field="x/y:category"></i><div hidden><i data-edit-field="a/b:tags"></i></div><div inert><i data-edit-field="a/b:body"></i></div>`,
  );
  const statuses = resolveIssues(
    "a/b",
    [issue("category"), issue("tags"), issue("body"), issue("none")],
    fields,
    {},
    true,
    true,
  );
  expect(statuses.map((entry) => entry.status)).toEqual(["off", "off", "off", "off"]);
});

test("a publisher without edit access gets locked issues, never a field", () => {
  const fields = page(`<i data-edit-field="a/b:title"></i>`);
  expect(resolveIssues("a/b", [issue("title")], fields, {}, false, true)[0]?.status).toBe("locked");
});

test("an issue with an empty path (a root-level refine) is the document's: message only, whatever the page or access", () => {
  const fields = page(`<i data-edit-field="a/b:title"></i>`);
  const root = { path: [], message: "Fill in the page" };
  for (const canEdit of [true, false])
    expect(resolveIssues("a/b", [root], fields, {}, canEdit, true)).toEqual([
      { message: "Fill in the page", status: "document" },
    ]);
});

test("while not editing no issue reaches a field: message only, no Go to field and no note", () => {
  const fields = page(`<i data-edit-field="a/b:title"></i>`);
  const statuses = resolveIssues("a/b", [issue("title"), issue("none")], fields, {}, true, false);
  expect(statuses).toEqual([
    { message: "missing title", status: "notEditing" },
    { message: "missing none", status: "notEditing" },
  ]);
  expect(resolveIssues("a/b", [issue("title")], fields, {}, false, false)[0]?.status).toBe("notEditing");
});

test("two issues on one field give one marker with both messages", () => {
  const marks = marksOf([
    { message: "one", status: "field", path: "cover", paths: ["cover"] },
    { message: "two", status: "field", path: "cover", paths: ["cover"] },
    { message: "three", status: "off" },
  ]);
  expect(marks).toEqual([{ path: "cover", messages: ["one", "two"] }]);
});

test("an issue that reaches several fields marks each of them with its message", () => {
  const marks = marksOf([
    { message: "Add a cover", status: "field", path: "cover.desktop", paths: ["cover.desktop", "cover.phone"] },
    { message: "Add a phone image", status: "field", path: "cover.phone", paths: ["cover.phone"] },
  ]);
  expect(marks).toEqual([
    { path: "cover.desktop", messages: ["Add a cover"] },
    { path: "cover.phone", messages: ["Add a cover", "Add a phone image"] },
  ]);
});

// Review round 4 of #101 (feat(chrome): publish readiness on the Publish sheet), ruling 2A: the server names the field,
// and the chrome matches on it with the same rule (exact, nearest above, else every field under), no payload needed.
const named = (field: string, ...path: (string | number)[]) => ({ path, field, message: `missing ${field}` });

test("an issue's field reaches the keyed item's field with no payload at hand (a draft that fails its schema)", () => {
  const fields = page(
    `<i data-edit-field="a/b:team[_key=ana].photo"></i><i data-edit-field="a/b:team[_key=bo].photo"></i>`,
  );
  expect(
    resolveIssues("a/b", [named("team[_key=bo].photo", "team", 1, "photo")], fields, undefined, true, true)[0],
  ).toMatchObject({ status: "field", path: "team[_key=bo].photo", paths: ["team[_key=bo].photo"] });
});

test("an issue's field reaches the nearest field above it, keyed", () => {
  const fields = page(`<i data-edit-field="a/b:team[_key=ana]"></i>`);
  expect(
    resolveIssues(
      "a/b",
      [named("team[_key=ana].photo.alt", "team", 0, "photo", "alt")],
      fields,
      undefined,
      true,
      true,
    )[0],
  ).toMatchObject({ status: "field", path: "team[_key=ana]" });
});

test("an issue's field on a keyed item reaches every field under that item only", () => {
  const fields = page(
    `<i data-edit-field="a/b:team[_key=ana].photo"></i><i data-edit-field="a/b:team[_key=bo].photo"></i><i data-edit-field="a/b:team[_key=ana].name"></i>`,
  );
  expect(resolveIssues("a/b", [named("team[_key=ana]", "team", 0)], fields, undefined, true, true)[0]).toMatchObject({
    status: "field",
    paths: ["team[_key=ana].photo", "team[_key=ana].name"],
  });
});

test("a page that writes a keyed item by index is still reached from the issue's own path", () => {
  const fields = page(`<i data-edit-field="a/b:team.0.photo"></i>`);
  expect(
    resolveIssues("a/b", [named("team[_key=ana].photo", "team", 0, "photo")], fields, undefined, true, true)[0],
  ).toMatchObject({ status: "field", path: "team.0.photo" });
});

test("the field wins over the cached payload: a stale cache never sends the issue to another item", () => {
  // The cache still has the old order; the server checked the new one, where index 0 is bo.
  const stale = { team: [{ _key: "ana" }, { _key: "bo" }] };
  const fields = page(
    `<i data-edit-field="a/b:team[_key=ana].photo"></i><i data-edit-field="a/b:team[_key=bo].photo"></i>`,
  );
  expect(
    resolveIssues("a/b", [named("team[_key=bo].photo", "team", 0, "photo")], fields, stale, true, true)[0],
  ).toMatchObject({ path: "team[_key=bo].photo" });
});
