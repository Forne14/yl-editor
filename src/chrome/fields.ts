// Finding the editable fields and dressing them. The host's elements are borrowed, never replaced: the chrome adds
// classes, a tabindex and an aria-describedby while editing, and `detach` puts every one of them back.
import type { EditFieldType } from "../editable.ts";
import { addHostClass, element, removeHostClass, uniqueId } from "./dom.ts";
import type { FieldInfo } from "./types.ts";

export interface FieldRecord {
  element: HTMLElement;
  info: FieldInfo;
  /** `<key>:<path>`, the save slot id. */
  id: string;
  editable: boolean;
  reason?: string;
  /**
   * Set while the field's text is emptied because its value was removed from the content. `editValue` is the
   * `data-edit-value` it had then, which held the removed value: it stays on the host's element, but it's stale. One
   * the host writes after that counts.
   */
  cleared?: { editValue: string | undefined } | undefined;
  description: HTMLElement;
  /** The state a dressed field shows now, as `data-cms-state` says it: written by `showState`, gone with the dressing. */
  shown?: string | undefined;
  detach?: () => void;
}

/** `<docKey>:<path>`, split on the last colon: the grammar of `data-edit-field`, `data-edit-list` and `data-edit-item`. */
export function splitAddress(address: string): { key: string; path: string } | null {
  const separator = address.lastIndexOf(":");
  if (separator <= 0 || separator === address.length - 1) return null;
  return { key: address.slice(0, separator), path: address.slice(separator + 1) };
}

export function parseField(target: HTMLElement): FieldInfo | null {
  const address = splitAddress(target.dataset.editField ?? "");
  if (!address) return null;
  const info: FieldInfo = {
    ...address,
    // Kept as written: an unknown type still gets a highlight and a "No editor registered" message.
    type: (target.dataset.editType ?? "text") as EditFieldType,
  };
  if (target.dataset.editLabel) info.label = target.dataset.editLabel;
  if (target.dataset.editOptions) {
    try {
      const options: unknown = JSON.parse(target.dataset.editOptions);
      if (Array.isArray(options)) info.options = options.map(String);
    } catch {
      // A malformed list leaves the select with only its current value.
    }
  }
  return info;
}

/** Every `[data-edit-field]` under `root`, outside the chrome's own surfaces, that `wanted` accepts. */
export function scanFields(root: HTMLElement, wanted: (element: HTMLElement) => boolean = () => true): FieldRecord[] {
  const records: FieldRecord[] = [];
  const candidates = [
    ...(root.matches("[data-edit-field]") ? [root] : []),
    ...root.querySelectorAll<HTMLElement>("[data-edit-field]"),
  ];
  for (const target of candidates) {
    if (target.closest(".cms-root") || !wanted(target)) continue;
    const info = parseField(target);
    if (!info) continue;
    records.push({
      element: target,
      info,
      id: `${info.key}:${info.path}`,
      editable: false,
      description: element("span", { id: uniqueId("cms-field-desc") }),
    });
  }
  return records;
}

export function groupByDocument(records: readonly FieldRecord[]): Map<string, FieldRecord[]> {
  const groups = new Map<string, FieldRecord[]>();
  for (const record of records) {
    const group = groups.get(record.info.key) ?? [];
    group.push(record);
    groups.set(record.info.key, group);
  }
  return groups;
}

export function badgeText(record: FieldRecord): string {
  const parts = [record.info.label ?? record.info.path, record.info.type];
  if (!record.editable && record.reason) parts.push(record.reason);
  return parts.join(" · ");
}

/** What an unmarked field with no upload is described as: `hint` only where Enter opens it. */
export const describeField = (record: FieldRecord, hint: string): string =>
  record.editable ? `${badgeText(record)} · ${hint}` : badgeText(record);

/** Adds the highlight. `hint` is read to assistive technology after the field's own content. */
export function attach(record: FieldRecord, hint: string): void {
  record.detach?.();
  const target = record.element;
  const previousTabindex = target.getAttribute("tabindex");
  const previousDescribedBy = target.getAttribute("aria-describedby");
  record.description.textContent = describeField(record, hint);
  addHostClass(target, "cms-field");
  target.classList.toggle("cms-field--locked", !record.editable);
  target.dataset.cmsState = "idle";
  record.shown = "idle";
  if (previousTabindex === null) target.tabIndex = 0;
  target.setAttribute(
    "aria-describedby",
    previousDescribedBy ? `${previousDescribedBy} ${record.description.id}` : record.description.id,
  );
  record.detach = () => {
    removeHostClass(
      target,
      "cms-field",
      "cms-field--locked",
      "cms-field--editing",
      "cms-field--saving",
      "cms-field--saved",
      "cms-field--failed",
      "cms-field--drop",
    );
    delete target.dataset.cmsState;
    if (previousTabindex === null) target.removeAttribute("tabindex");
    if (previousDescribedBy === null) target.removeAttribute("aria-describedby");
    else target.setAttribute("aria-describedby", previousDescribedBy);
    record.description.remove();
    record.shown = undefined;
    record.detach = undefined;
  };
}

/**
 * Shows a save state on a dressed field. An undressed one (not editing) is the host's markup: nothing is written, and
 * the mount shows the slot's state again when it dresses the field.
 */
export function showState(record: FieldRecord, state: string): void {
  if (record.detach === undefined) return;
  const target = record.element;
  target.dataset.cmsState = state;
  record.shown = state;
  for (const name of ["saving", "saved", "failed"]) target.classList.toggle(`cms-field--${name}`, name === state);
}

/** What the badge says of a field, and whether that is the messages of its marks (#102). */
export interface BadgeWords {
  text: string;
  unready: boolean;
}

/** One floating badge, moved to one field at a time. Positioned through custom properties. */
export class Badge {
  readonly node = element("div", { class: "cms-badge", "aria-hidden": "true", hidden: true });

  /** `box` is the element the field is seen as (`seenBox`): the badge goes above its rendered box. */
  show(record: FieldRecord, { text, unready }: BadgeWords, box: Element): void {
    const rect = box.getBoundingClientRect();
    this.node.textContent = text;
    this.node.classList.toggle("cms-badge--locked", !record.editable);
    this.node.classList.toggle("cms-badge--unready", unready);
    this.node.style.setProperty("--cms-badge-top", `${rect.top}px`);
    this.node.style.setProperty("--cms-badge-left", `${rect.left}px`);
    this.node.hidden = false;
  }

  hide(): void {
    this.node.hidden = true;
  }
}
