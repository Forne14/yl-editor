// @vitest-environment happy-dom
// How a check's issue paths reach page fields (host contract 1 on the board): exact path, then the nearest field above,
// keyed or indexed, hidden subtrees off the page, a publisher without edit access locked out.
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
  expect(resolveIssues("a/b", [issue("cover", "desktop")], fields, {}, true)).toEqual([
    { message: "missing cover.desktop", status: "field", path: "cover.desktop" },
  ]);
});

test("an issue below a field reaches the nearest field above it", () => {
  const fields = page(`<i data-edit-field="a/b:cover"></i>`);
  expect(resolveIssues("a/b", [issue("cover", "desktop")], fields, {}, true)[0]).toMatchObject({ path: "cover" });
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
  );
  expect(statuses.map((entry) => entry.status)).toEqual(["off", "off", "off", "off"]);
});

test("a publisher without edit access gets locked issues, never a field", () => {
  const fields = page(`<i data-edit-field="a/b:title"></i>`);
  expect(resolveIssues("a/b", [issue("title")], fields, {}, false)[0]?.status).toBe("locked");
});

test("two issues on one field give one marker with both messages", () => {
  const marks = marksOf([
    { message: "one", status: "field", path: "cover" },
    { message: "two", status: "field", path: "cover" },
    { message: "three", status: "off" },
  ]);
  expect(marks).toEqual([{ path: "cover", messages: ["one", "two"] }]);
});
